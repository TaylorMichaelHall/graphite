import { afterEach, expect, test, vi } from 'vitest'
import { isNewer, latestRelease, RELEASES } from '../src/core/releases.ts'
import { Updates } from '../src/main/updates.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const answer = (location?: string) => {
  const f = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(null, { status: 302, headers: location ? { location } : {} }),
  )
  vi.stubGlobal('fetch', f)
  return f
}

test('compares versions as numbers', () => {
  expect(isNewer('0.10.0', '0.9.9')).toBe(true)
  expect(isNewer('1.0.0', '0.9.9')).toBe(true)
  expect(isNewer('0.3.0', '0.3.0')).toBe(false)
  expect(isNewer('0.2.9', '0.3.0')).toBe(false)
  expect(isNewer('0.4.0-beta', '0.3.0')).toBe(false)
  expect(isNewer('', '0.3.0')).toBe(false)
})

test('only believes a redirect to one of our releases, and sends nothing extra', async () => {
  const f = answer(`${RELEASES}/tag/v0.4.0`)
  expect(await latestRelease()).toBe('0.4.0')
  const [url, init] = f.mock.calls[0]!
  expect(url).toBe(`${RELEASES}/latest`)
  expect(init.headers ?? init.body).toBeUndefined()
  for (const bad of [undefined, 'https://example.com/tag/v9.0.0', `${RELEASES}/tag/v9.0.0/../../x`, RELEASES]) {
    answer(bad)
    await expect(latestRelease()).rejects.toThrow('didn’t say')
  }
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
  await expect(latestRelease()).rejects.toThrow('Can’t reach')
})

test('asks once a day while it’s on, and never while it’s off', async () => {
  vi.useFakeTimers({ now: new Date(2026, 0, 1) })
  const f = answer(`${RELEASES}/tag/v0.4.0`)
  const hours = (n: number) => vi.advanceTimersByTimeAsync(n * 3600_000)
  const u = new Updates('0.3.0', () => {})
  u.use(false)
  await hours(100)
  expect(f).toHaveBeenCalledTimes(0)
  u.use(true)
  await hours(1)
  expect(u.status().newer).toBe('0.4.0')
  // Locking and unlocking doesn't ask again.
  u.use(false)
  u.use(true)
  await hours(22)
  expect(f).toHaveBeenCalledTimes(1)
  await hours(2)
  expect(f).toHaveBeenCalledTimes(2)
  u.use(false)
  await hours(100)
  expect(f).toHaveBeenCalledTimes(2)
})
