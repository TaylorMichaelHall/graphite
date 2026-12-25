import _sodium from 'libsodium-wrappers-sumo'

/**
 * Every file Graphite writes, apart from vault.json, is a sealed box:
 *
 *   "GPH2" | kind (1 byte) | key name (8 bytes) | nonce (24 bytes) | XChaCha20-Poly1305 ciphertext
 *
 * The kind and the file's logical name are authenticated, so a storage
 * provider can't swap one file for another without being noticed. See
 * docs/FORMAT.md, which also covers "GPH1", the format before it.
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
/** In GPH1 only: an object that was gzipped before it was encrypted. */
export const KIND_PACKED = 3

export interface KdfParams {
  alg: 'argon2id13'
  ops: number
  mem: number
  salt: string
}

export interface VaultHeader {
  format: 'graphite-vault'
  /** 2 once the master key has been replaced. */
  version: 1 | 2
  id: string
  /** Goes up each time the password changes. */
  revision: number
  kdf: KdfParams
  /** The random master key, encrypted with a key derived from the password. */
  key: { nonce: string; box: string }
  /** In version 2: the master keys before this one, encrypted with it. */
  older?: { nonce: string; box: string }
  /** Keyed hash of everything above, so other devices can trust a new header. */
  mac: string
}

export interface VaultKeys {
  master: Uint8Array
  enc: Uint8Array
  id: Uint8Array
  mac: Uint8Array
  older: Uint8Array
  /** Public. Says which key a file needs. */
  name: Uint8Array
}

/** Every master key the vault has had, newest first. There's always at least one. */
export type Keyring = [VaultKeys, ...VaultKeys[]]

export const DEFAULT_KDF = { ops: 3, mem: 256 * 1024 * 1024 }
const MIN_KDF = { ops: 2, mem: 64 * 1024 * 1024 }
const MAX_KDF = { ops: 20, mem: 1024 * 1024 * 1024 }

export class WrongPassword extends Error {
  constructor() {
    super('That password doesn’t open this vault.')
  }
}

/** Encrypted with a master key this device hasn't been given. */
export class UnknownKey extends Error {
  constructor() {
    super('Another device is using a new key for this vault.')
  }
}

const TOO_NEW = 'This was written by a newer version of Graphite. Update Graphite on this device.'

const b64 = (u: Uint8Array) => sodium.to_base64(u, sodium.base64_variants.ORIGINAL)
const unb64 = (s: string) => sodium.from_base64(s, sodium.base64_variants.ORIGINAL)

function deriveKeys(master: Uint8Array): VaultKeys {
  const sub = (n: number) => sodium.crypto_kdf_derive_from_key(32, n, 'graphite', master)
  return { master, enc: sub(1), id: sub(2), mac: sub(3), older: sub(4), name: sub(5).slice(0, 8) }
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
    ...(h.older ? [h.older.nonce, h.older.box] : []),
  ])
  return b64(sodium.crypto_generichash(32, sodium.from_string(text), keys.mac))
}

function sealHeader(
  id: string,
  revision: number,
  password: string,
  ring: Keyring,
  cost: { ops: number; mem: number },
): VaultHeader {
  const kdf: KdfParams = {
    alg: 'argon2id13',
    ops: cost.ops,
    mem: cost.mem,
    salt: b64(sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES)),
  }
  const kek = passwordKey(password, kdf)
  const lock = (data: Uint8Array, key: Uint8Array) => {
    const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES)
    return { nonce: b64(nonce), box: b64(sodium.crypto_secretbox_easy(data, nonce, key)) }
  }
  const [keys, ...older] = ring
  const key = lock(keys.master, kek)
  sodium.memzero(kek)
  const h = {
    format: 'graphite-vault' as const,
    version: older.length ? (2 as const) : (1 as const),
    id,
    revision,
    kdf,
    key,
    ...(older.length ? { older: lock(Buffer.concat(older.map((k) => k.master)), keys.older) } : {}),
  }
  return { ...h, mac: headerMac(h, keys) }
}

export function createHeader(password: string, cost = DEFAULT_KDF): { header: VaultHeader; keys: Keyring } {
  const keys: Keyring = [deriveKeys(sodium.randombytes_buf(32))]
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
  if (h.version !== 1 && h.version !== 2)
    throw new Error('This vault was made by a newer version of Graphite. Update Graphite to open it.')
  return h
}

export function openHeader(h: VaultHeader, password: string): Keyring {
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
  if (!verifyHeader(h, keys) || (h.version === 2) !== !!h.older)
    throw new Error('vault.json has been altered. Restore it from a backup or from S3.')
  if (!h.older) return [keys]
  const all = sodium.crypto_secretbox_open_easy(unb64(h.older.box), unb64(h.older.nonce), keys.older)
  const older = Array.from({ length: all.length / 32 }, (_, i) => deriveKeys(all.slice(i * 32, (i + 1) * 32)))
  sodium.memzero(all)
  return [keys, ...older]
}

export function verifyHeader(h: VaultHeader, keys: VaultKeys): boolean {
  return headerMac(h, keys) === h.mac
}

export function rewrapHeader(h: VaultHeader, ring: Keyring, password: string): VaultHeader {
  return sealHeader(h.id, h.revision + 1, password, ring, {
    ops: Math.max(h.kdf.ops, MIN_KDF.ops),
    mem: Math.max(h.kdf.mem, MIN_KDF.mem),
  })
}

/** Starts a new master key. Nothing in the app does this yet; see docs/FORMAT.md for what it has to take care of. */
export function replaceKey(h: VaultHeader, ring: Keyring, password: string): { header: VaultHeader; keys: Keyring } {
  const keys: Keyring = [deriveKeys(sodium.randombytes_buf(32)), ...ring]
  return { header: rewrapHeader(h, keys, password), keys }
}

export function wipe(ring: Keyring): void {
  for (const keys of ring) for (const k of Object.values(keys)) sodium.memzero(k)
}

/** Object names are keyed hashes: equal content dedupes, but the name reveals nothing without the key. */
export function objectId(data: Uint8Array, keys: VaultKeys): string {
  return sodium.to_hex(sodium.crypto_generichash(32, data, keys.id))
}

const MIN_SIZE = 256

/** Padmé: rounds a size up by at most 12%, so that it says little about the content. */
export function paddedSize(n: number): number {
  if (n <= MIN_SIZE) return MIN_SIZE
  const e = Math.floor(Math.log2(n))
  const step = 2 ** (e - Math.floor(Math.log2(e)) - 1)
  return Math.ceil(n / step) * step
}

function encrypt(head: Uint8Array, ad: string, data: Uint8Array, keys: VaultKeys): Uint8Array {
  const nonce = sodium.randombytes_buf(24)
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(data, sodium.from_string(ad), null, nonce, keys.enc)
  const out = new Uint8Array(head.length + 24 + ct.length)
  out.set(head, 0)
  out.set(nonce, head.length)
  out.set(ct, head.length + 24)
  return out
}

/** Encrypts with the newest key. `packed` says whether the data is gzipped. */
export function seal(kind: number, name: string, data: Uint8Array, packed: boolean, ring: Keyring): Uint8Array {
  const plain = new Uint8Array(paddedSize(data.length + 2))
  plain[0] = packed ? 1 : 0
  plain.set(data, 1)
  plain[data.length + 1] = 0x80
  const head = new Uint8Array([...sodium.from_string('GPH2'), kind, ...ring[0].name])
  return encrypt(head, `GPH2/${kind}/${name}`, plain, ring[0])
}

/** The format before key names and padding. */
export function sealV1(kind: number, name: string, data: Uint8Array, keys: VaultKeys): Uint8Array {
  return encrypt(new Uint8Array([...sodium.from_string('GPH1'), kind]), `GPH1/${kind}/${name}`, data, keys)
}

export interface Opened {
  data: Uint8Array
  /** Whether the data is gzipped. */
  packed: boolean
  /** The key it was encrypted with, which also made its name if it's an object. */
  keys: VaultKeys
}

export function open(kind: number, name: string, box: Uint8Array, ring: Keyring): Opened {
  const damaged = `Encrypted file ${name.slice(0, 12)} is damaged.`
  const magic = String.fromCharCode(...box.subarray(0, 4))
  if (box.length < 45 || !/^GPH[1-9]$/.test(magic)) throw new Error(damaged)
  const v1 = magic === 'GPH1'
  const found = box[4]!
  if ((!v1 && magic !== 'GPH2') || found > (v1 ? KIND_PACKED : KIND_DEVICE)) throw new Error(TOO_NEW)
  if (found !== kind && !(v1 && kind === KIND_OBJECT && found === KIND_PACKED)) throw new Error(damaged)
  const keys = v1 ? ring.at(-1)! : ring.find((k) => k.name.every((b, i) => box[5 + i] === b))
  if (!keys) throw new UnknownKey()
  const at = v1 ? 5 : 13
  const ad = sodium.from_string(`${magic}/${found}/${name}`)
  let plain: Uint8Array
  try {
    plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      box.subarray(at + 24),
      ad,
      box.subarray(at, at + 24),
      keys.enc,
    )
  } catch {
    throw new Error(`Encrypted file ${name.slice(0, 12)} is damaged or was altered.`)
  }
  if (v1) return { data: plain, packed: found !== KIND_OBJECT, keys }
  if (plain[0]! > 1) throw new Error(TOO_NEW)
  let end = plain.length - 1
  while (end > 0 && plain[end] === 0) end--
  if (end < 1 || plain[end] !== 0x80) throw new Error(damaged)
  return { data: plain.subarray(1, end), packed: plain[0] === 1, keys }
}

export const randomId = (bytes: number) => sodium.to_hex(sodium.randombytes_buf(bytes))
