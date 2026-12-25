import _sodium from 'libsodium-wrappers-sumo'

/**
 * Every file Graphite writes, apart from vault.json, is a sealed box:
 *
 *   "GPH1" | kind (1 byte) | nonce (24 bytes) | XChaCha20-Poly1305 ciphertext
 *
 * The first five bytes and the file's logical name are authenticated, so a
 * storage provider can't swap one file for another without being noticed.
 */

export type Sodium = typeof _sodium
let sodium: Sodium

export async function ready(): Promise<Sodium> {
  await _sodium.ready
  sodium = _sodium
  return sodium
}

export const KIND_OBJECT = 1
export const KIND_DEVICE = 2
/** An object that was gzipped before it was encrypted. */
export const KIND_PACKED = 3

const MAGIC = new Uint8Array([0x47, 0x50, 0x48, 0x31])

export interface KdfParams {
  alg: 'argon2id13'
  ops: number
  mem: number
  salt: string
}

export interface VaultHeader {
  format: 'graphite-vault'
  version: 1
  id: string
  /** Goes up each time the password changes. */
  revision: number
  kdf: KdfParams
  /** The random master key, encrypted with a key derived from the password. */
  key: { nonce: string; box: string }
  /** Keyed hash of everything above, so other devices can trust a new header. */
  mac: string
}

export interface VaultKeys {
  master: Uint8Array
  enc: Uint8Array
  id: Uint8Array
  mac: Uint8Array
}

export const DEFAULT_KDF = { ops: 3, mem: 256 * 1024 * 1024 }
const MIN_KDF = { ops: 2, mem: 64 * 1024 * 1024 }
const MAX_KDF = { ops: 20, mem: 1024 * 1024 * 1024 }

export class WrongPassword extends Error {
  constructor() {
    super('That password doesn’t open this vault.')
  }
}

const b64 = (u: Uint8Array) => sodium.to_base64(u, sodium.base64_variants.ORIGINAL)
const unb64 = (s: string) => sodium.from_base64(s, sodium.base64_variants.ORIGINAL)

function deriveKeys(master: Uint8Array): VaultKeys {
  const sub = (n: number) => sodium.crypto_kdf_derive_from_key(32, n, 'graphite', master)
  return { master, enc: sub(1), id: sub(2), mac: sub(3) }
}

function passwordKey(password: string, kdf: KdfParams): Uint8Array {
  if (
    kdf.alg !== 'argon2id13' ||
    !(kdf.ops >= MIN_KDF.ops && kdf.ops <= MAX_KDF.ops) ||
    !(kdf.mem >= MIN_KDF.mem && kdf.mem <= MAX_KDF.mem)
  )
    throw new Error('This vault’s vault.json has key settings Graphite doesn’t accept. It may have been tampered with.')
  return sodium.crypto_pwhash(
    32,
    password.normalize('NFKC'),
    unb64(kdf.salt),
    kdf.ops,
    kdf.mem,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  )
}

function headerMac(h: Omit<VaultHeader, 'mac'>, keys: VaultKeys): string {
  const text = JSON.stringify([
    h.format,
    h.version,
    h.id,
    h.revision,
    h.kdf.alg,
    h.kdf.ops,
    h.kdf.mem,
    h.kdf.salt,
    h.key.nonce,
    h.key.box,
  ])
  return b64(sodium.crypto_generichash(32, sodium.from_string(text), keys.mac))
}

function sealHeader(
  id: string,
  revision: number,
  password: string,
  keys: VaultKeys,
  cost: { ops: number; mem: number },
): VaultHeader {
  const kdf: KdfParams = {
    alg: 'argon2id13',
    ops: cost.ops,
    mem: cost.mem,
    salt: b64(sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES)),
  }
  const kek = passwordKey(password, kdf)
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES)
  const box = sodium.crypto_secretbox_easy(keys.master, nonce, kek)
  sodium.memzero(kek)
  const h = {
    format: 'graphite-vault' as const,
    version: 1 as const,
    id,
    revision,
    kdf,
    key: { nonce: b64(nonce), box: b64(box) },
  }
  return { ...h, mac: headerMac(h, keys) }
}

export function createHeader(password: string, cost = DEFAULT_KDF): { header: VaultHeader; keys: VaultKeys } {
  const keys = deriveKeys(sodium.randombytes_buf(32))
  const id = sodium.to_hex(sodium.randombytes_buf(16))
  return { header: sealHeader(id, 1, password, keys, cost), keys }
}

export function parseHeader(json: string): VaultHeader {
  let h: VaultHeader
  try {
    h = JSON.parse(json)
  } catch {
    throw new Error('vault.json is damaged and can’t be read.')
  }
  if (h?.format !== 'graphite-vault' || typeof h.id !== 'string' || !h.kdf || !h.key)
    throw new Error('This isn’t a Graphite vault.')
  if (h.version !== 1)
    throw new Error('This vault was made by a newer version of Graphite. Update Graphite to open it.')
  return h
}

export function openHeader(h: VaultHeader, password: string): VaultKeys {
  const kek = passwordKey(password, h.kdf)
  let master: Uint8Array
  try {
    master = sodium.crypto_secretbox_open_easy(unb64(h.key.box), unb64(h.key.nonce), kek)
  } catch {
    throw new WrongPassword()
  } finally {
    sodium.memzero(kek)
  }
  const keys = deriveKeys(master)
  if (!verifyHeader(h, keys)) throw new Error('vault.json has been altered. Restore it from a backup or from S3.')
  return keys
}

export function verifyHeader(h: VaultHeader, keys: VaultKeys): boolean {
  return headerMac(h, keys) === h.mac
}

export function rewrapHeader(h: VaultHeader, keys: VaultKeys, password: string): VaultHeader {
  return sealHeader(h.id, h.revision + 1, password, keys, {
    ops: Math.max(h.kdf.ops, MIN_KDF.ops),
    mem: Math.max(h.kdf.mem, MIN_KDF.mem),
  })
}

export function wipe(keys: VaultKeys): void {
  for (const k of Object.values(keys)) sodium.memzero(k)
}

/** Object names are keyed hashes: equal content dedupes, but the name reveals nothing without the key. */
export function objectId(data: Uint8Array, keys: VaultKeys): string {
  return sodium.to_hex(sodium.crypto_generichash(32, data, keys.id))
}

export function seal(kind: number, name: string, data: Uint8Array, keys: VaultKeys): Uint8Array {
  const nonce = sodium.randombytes_buf(24)
  const head = new Uint8Array([...MAGIC, kind])
  const ad = sodium.from_string(`GPH1/${kind}/${name}`)
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(data, ad, null, nonce, keys.enc)
  const out = new Uint8Array(5 + 24 + ct.length)
  out.set(head, 0)
  out.set(nonce, 5)
  out.set(ct, 29)
  return out
}

export function open(kind: number, name: string, box: Uint8Array, keys: VaultKeys): Uint8Array {
  if (box.length < 45 || MAGIC.some((b, i) => box[i] !== b) || box[4] !== kind)
    throw new Error(`Encrypted file ${name.slice(0, 12)} is damaged.`)
  const ad = sodium.from_string(`GPH1/${kind}/${name}`)
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, box.subarray(29), ad, box.subarray(5, 29), keys.enc)
  } catch {
    throw new Error(`Encrypted file ${name.slice(0, 12)} is damaged or was altered.`)
  }
}

export const randomId = (bytes: number) => sodium.to_hex(sodium.randombytes_buf(bytes))
