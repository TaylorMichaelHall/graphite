import { createHash } from 'node:crypto'
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { AwsClient } from 'aws4fetch'
import type { S3Config } from '../shared/types.ts'

// Node gives each of a server's addresses a quarter of a second to answer, and
// then fails with ETIMEDOUT. Weak wifi often needs longer.
setDefaultAutoSelectFamilyAttemptTimeout(2500)

/** The connection or the server is having trouble. Trying again later should work. */
export class Unreachable extends Error {}

/** How long to wait before each new try at a request that got no answer. */
const RETRIES = [1000, 2000, 4000]
const PATIENCE = 60_000

export interface RemoteItem {
  key: string
  etag: string
  size: number
}

/** What sync needs from a storage provider: plain reads and writes, nothing conditional. */
export interface Remote {
  list(prefix: string): Promise<RemoteItem[]>
  /** Null if there's no such object. */
  get(key: string): Promise<{ data: Uint8Array; etag: string } | null>
  put(key: string, data: Uint8Array): Promise<{ etag: string }>
  delete(key: string): Promise<void>
}

const decode = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    hex
      ? String.fromCodePoint(parseInt(hex, 16))
      : dec
        ? String.fromCodePoint(+dec)
        : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[(name as string).toLowerCase()]!,
  )

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))
  return m ? decode(m[1]!) : null
}

const encode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())

const text = (d: Uint8Array) => new TextDecoder().decode(d)
const cleanTag = (s: string | null) => (s ?? '').replace(/^W\//, '').replace(/"/g, '')

export class S3 implements Remote {
  private client: AwsClient
  private base: string
  private prefix: string

  constructor(
    cfg: S3Config,
    private signal?: AbortSignal,
  ) {
    const region = cfg.region.trim() || 'us-east-1'
    let endpoint = cfg.endpoint.trim().replace(/\/+$/, '') || `https://s3.${region}.amazonaws.com`
    if (!/^https?:\/\//i.test(endpoint)) endpoint = 'https://' + endpoint
    if (!URL.canParse(endpoint)) throw new Error('The endpoint isn’t a valid address.')
    if (!cfg.bucket.trim()) throw new Error('Enter a bucket name.')
    if (!cfg.accessKeyId.trim() || !cfg.secretAccessKey.trim()) throw new Error('Enter an access key and secret key.')
    this.base = `${endpoint}/${encode(cfg.bucket.trim())}`
    const p = cfg.prefix.trim().replace(/^\/+|\/+$/g, '')
    this.prefix = p ? p + '/' : ''
    this.client = new AwsClient({
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim(),
      region,
      service: 's3',
      retries: 3,
    })
  }

  /** One request and its whole answer. Every request here is safe to repeat. */
  private async send(method: string, url: string, headers: Record<string, string>, body?: Uint8Array) {
    const stuck = new AbortController()
    // An upload shows no progress, so allow for 10 kB a second. A download only has to keep moving.
    const timer = setTimeout(() => stuck.abort(), PATIENCE + (body?.length ?? 0) / 10)
    try {
      const res = await this.client.fetch(url, {
        method,
        headers,
        body: body as BodyInit | undefined,
        signal: this.signal ? AbortSignal.any([stuck.signal, this.signal]) : stuck.signal,
      })
      const parts: Uint8Array[] = []
      if (res.body)
        for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
          parts.push(part)
          timer.refresh()
        }
      return { status: res.status, ok: res.ok, headers: res.headers, data: new Uint8Array(Buffer.concat(parts)) }
    } catch (e) {
      if (this.signal?.aborted) throw new Error('Sync stopped.')
      const why = stuck.signal.aborted ? 'no answer' : (e as { cause?: { code?: string } }).cause?.code
      throw Object.assign(new Unreachable(`Can’t reach ${new URL(url).host}${why ? ` (${why})` : ''}.`), {
        stuck: stuck.signal.aborted,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  private async call(method: string, url: string, body?: Uint8Array) {
    const headers: Record<string, string> = {
      'x-amz-content-sha256': createHash('sha256')
        .update(body ?? '')
        .digest('hex'),
    }
    if (body) headers['content-type'] = 'application/octet-stream'
    let res: Awaited<ReturnType<S3['send']>>
    for (let i = 0; ; i++) {
      try {
        res = await this.send(method, url, headers, body)
        break
      } catch (e) {
        // One that got stuck has already waited long enough.
        if (!(e instanceof Unreachable) || (e as { stuck?: boolean }).stuck || i === RETRIES.length) throw e
        await sleep(RETRIES[i], undefined, { signal: this.signal }).catch(() => {
          throw new Error('Sync stopped.')
        })
      }
    }
    if (res.ok || (method === 'GET' && res.status === 404)) return res
    const xml = text(res.data)
    const code = tag(xml, 'Code')
    const known: Record<string, string> = {
      InvalidAccessKeyId: 'The access key isn’t recognized.',
      SignatureDoesNotMatch: 'The secret key is wrong, or the region doesn’t match.',
      AccessDenied: 'These keys aren’t allowed to use this bucket.',
      NoSuchBucket: 'That bucket doesn’t exist.',
      RequestTimeTooSkewed: 'This computer’s clock is wrong, so the server refused the request.',
    }
    const busy = res.status >= 500 || res.status === 429 || res.status === 408
    throw new (busy ? Unreachable : Error)(
      (code && known[code]) ||
        `The server answered ${res.status}${code ? ` ${code}` : ''}: ${tag(xml, 'Message') ?? 'no reason given'}`,
    )
  }

  private url(key: string) {
    return `${this.base}/${(this.prefix + key).split('/').map(encode).join('/')}`
  }

  async list(prefix: string): Promise<RemoteItem[]> {
    const out: RemoteItem[] = []
    let token: string | null = null
    do {
      const q: string[] = ['list-type=2', `prefix=${encode(this.prefix + prefix)}`]
      if (token) q.unshift(`continuation-token=${encode(token)}`)
      const res = await this.call('GET', `${this.base}?${q.join('&')}`)
      const xml = text(res.data)
      if (res.status === 404 || !xml.includes('<ListBucketResult'))
        throw new Error(
          tag(xml, 'Code') === 'NoSuchBucket' || res.status === 404
            ? 'That bucket doesn’t exist.'
            : 'The server’s answer isn’t S3. Check the endpoint.',
        )
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = tag(m[1]!, 'Key')
        if (key?.startsWith(this.prefix))
          out.push({
            key: key.slice(this.prefix.length),
            etag: cleanTag(tag(m[1]!, 'ETag')),
            size: Number(tag(m[1]!, 'Size')),
          })
      }
      token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : null
    } while (token)
    return out
  }

  async get(key: string) {
    const res = await this.call('GET', this.url(key))
    if (res.status === 404) {
      const xml = text(res.data)
      if (tag(xml, 'Code') === 'NoSuchBucket') throw new Error('That bucket doesn’t exist.')
      return null
    }
    return { data: res.data, etag: cleanTag(res.headers.get('etag')) }
  }

  async put(key: string, data: Uint8Array) {
    const res = await this.call('PUT', this.url(key), data)
    return { etag: cleanTag(res.headers.get('etag')) }
  }

  async delete(key: string) {
    await this.call('DELETE', this.url(key))
  }
}

/** Checks that the keys can list, write, read and delete. */
export async function testRemote(remote: Remote): Promise<void> {
  const key = `test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const data = new TextEncoder().encode('graphite connection test')
  await remote.list('devices/')
  await remote.put(key, data)
  try {
    const got = await remote.get(key)
    if (!got || Buffer.compare(got.data, data)) throw new Error('The bucket didn’t return what was written to it.')
  } finally {
    await remote.delete(key)
  }
}
