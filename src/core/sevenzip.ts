import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'

/**
 * Writes password-protected .7z files that 7-Zip, Ark, Keka and others can open.
 * Contents and names are both encrypted with AES-256. Each file is packed on its own,
 * so damage to one part of the archive doesn't take the rest with it.
 */

export interface Item {
  path: string
  time: number
  /** Null for a folder. */
  read: (() => Promise<Uint8Array>) | null
}

const deflate = promisify(deflateRaw) as (data: Uint8Array) => Promise<Buffer>

/** 2^22 rounds of SHA-256: eight times 7-Zip's own default, and within what it accepts. */
const POWER = 22

async function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  const pw = Buffer.from(password, 'utf16le')
  const unit = salt.length + pw.length + 8
  const per = 1 << 14
  const block = Buffer.alloc(unit * per)
  for (let i = 0; i < per; i++) {
    salt.copy(block, i * unit)
    pw.copy(block, i * unit + salt.length)
  }
  const hash = createHash('sha256')
  for (let n = 0; n < 2 ** POWER; n += per) {
    for (let i = 0; i < per; i++) block.writeUInt32LE(n + i, (i + 1) * unit - 8)
    hash.update(block)
    if (n % (per * 16) === 0) await new Promise((r) => setImmediate(r)) // let the app breathe
  }
  block.fill(0)
  pw.fill(0)
  return hash.digest()
}

/** 7z's variable-length integer: leading ones in the first byte count the bytes that follow. */
function num(value: number): Buffer {
  let v = BigInt(value)
  let first = 0
  let mask = 0x80
  const rest: number[] = []
  for (let i = 0; i < 8; i++) {
    if (v < 1n << BigInt(7 * (i + 1) - 8 * i)) {
      first |= Number(v)
      break
    }
    rest.push(Number(v & 0xffn))
    v >>= 8n
    first |= mask
    mask >>= 1
  }
  return Buffer.from([first, ...rest])
}

function u32(n: number) {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}
function u64(n: bigint) {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(n)
  return b
}
function bits(flags: boolean[]) {
  const b = Buffer.alloc(Math.ceil(flags.length / 8))
  for (const [i, f] of flags.entries()) if (f) b[i >> 3]! |= 0x80 >> (i & 7)
  return b
}
const bytes = (...n: number[]) => Buffer.from(n)
const prop = (id: number, data: Buffer) => Buffer.concat([bytes(id), num(data.length), data])

interface Packed {
  iv: Buffer
  packed: number
  deflated: number
  size: number
  crc: number
}

function streamsInfo(at: number, all: Packed[], salt: Buffer, files = false): Buffer {
  const coders = (p: Packed) =>
    Buffer.concat([
      bytes(2),
      bytes(0x24, 0x06, 0xf1, 0x07, 0x01, 34, POWER | 0xc0, 0xff),
      salt,
      p.iv, // AES-256, with a 16-byte salt and IV
      bytes(0x03, 0x04, 0x01, 0x08), // Deflate
      bytes(1, 0), // Deflate reads what AES puts out
    ])
  return Buffer.concat([
    bytes(0x06),
    num(at),
    num(all.length),
    bytes(0x09),
    ...all.map((p) => num(p.packed)),
    bytes(0),
    bytes(0x07, 0x0b),
    num(all.length),
    bytes(0),
    ...all.map(coders),
    bytes(0x0c),
    ...all.flatMap((p) => [num(p.deflated), num(p.size)]),
    bytes(0x0a, 1),
    ...all.map((p) => u32(p.crc)),
    bytes(0),
    // One file per stream. 7-Zip silently skips the checksums unless this section is here.
    ...(files ? [bytes(0x08, 0)] : []),
    bytes(0),
  ])
}

function filesInfo(items: { item: Item; packed: Packed | null }[]): Buffer {
  const none = items.filter((x) => !x.packed)
  const all = bytes(1, 0) // set for every file, stored right here
  return Buffer.concat([
    bytes(0x05),
    num(items.length),
    ...(none.length
      ? [prop(0x0e, bits(items.map((x) => !x.packed))), prop(0x0f, bits(none.map((x) => x.item.read !== null)))]
      : []),
    prop(0x11, Buffer.concat([bytes(0), ...items.map((x) => Buffer.from(x.item.path + '\0', 'utf16le'))])),
    prop(
      0x14,
      Buffer.concat([all, ...items.map((x) => u64((BigInt(Math.round(x.item.time)) + 11644473600000n) * 10000n))]),
    ),
    // Windows attributes, with Unix permissions above them: only the owner can read what's extracted.
    prop(
      0x15,
      Buffer.concat([
        all,
        ...items.map((x) => u32(x.item.read ? 0x8020 + 0o100600 * 65536 : 0x8010 + 0o040700 * 65536)),
      ]),
    ),
    bytes(0),
  ])
}

/** Only encrypted data is ever written to disk. The file appears under its name once it's complete. */
export async function write7z(
  file: string,
  password: string,
  items: Item[],
  progress: (done: number) => void = () => {},
): Promise<void> {
  const salt = randomBytes(16)
  const key = await deriveKey(password, salt)
  const dir = path.dirname(file)
  await mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.tmp-${randomBytes(6).toString('hex')}`)
  const fh = await open(tmp, 'wx', 0o600)
  try {
    let at = 32
    const put = async (data: Uint8Array) => {
      for (let n = 0; n < data.length; ) n += (await fh.write(data, n, data.length - n, at + n)).bytesWritten
      at += data.length
    }
    const pack = async (data: Uint8Array): Promise<Packed> => {
      const small = await deflate(data)
      const iv = randomBytes(16)
      const aes = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(false)
      const out = Buffer.concat([aes.update(small), aes.update(Buffer.alloc(-small.length & 15)), aes.final()])
      await put(out)
      return { iv, packed: out.length, deflated: small.length, size: data.length, crc: crc32(data) }
    }

    const done: { item: Item; packed: Packed | null }[] = []
    for (const item of items) {
      const data = await item.read?.()
      done.push({ item, packed: data?.length ? await pack(data) : null })
      progress(done.length)
    }
    const streams = done.flatMap((x) => x.packed ?? [])
    const header = Buffer.concat([
      bytes(0x01),
      ...(streams.length ? [bytes(0x04), streamsInfo(0, streams, salt, true)] : []),
      filesInfo(done),
      bytes(0),
    ])
    // The list of names goes through the same encryption as the files.
    const where = at - 32
    const end = Buffer.concat([bytes(0x17), streamsInfo(where, [await pack(header)], salt)])
    const start = Buffer.concat([u64(BigInt(at - 32)), u64(BigInt(end.length)), u32(crc32(end))])
    await put(end)
    at = 0
    await put(Buffer.concat([bytes(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4), u32(crc32(start)), start]))
    await fh.sync()
    await fh.close()
    await rename(tmp, file)
  } catch (e) {
    await fh.close().catch(() => {})
    await rm(tmp, { force: true })
    throw e
  } finally {
    key.fill(0)
  }
}
