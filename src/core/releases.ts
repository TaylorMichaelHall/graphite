export const RELEASES = 'https://github.com/TaylorMichaelHall/graphite/releases'

const parse = (v: string) =>
  v
    .match(/^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/)
    ?.slice(1)
    .map(Number)

/** Whether one version comes after another. Anything but plain numbers never does. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parse(a), parse(b)]
  if (!x || !y) return false
  const i = x.findIndex((n, k) => n !== y[k])
  return i >= 0 && x[i]! > y[i]!
}

/**
 * Asks GitHub which release is the latest. Its page for that redirects to one
 * named after the version, so nothing is downloaded, and nothing is sent but
 * the address.
 */
export async function latestRelease(): Promise<string> {
  const res = await fetch(`${RELEASES}/latest`, {
    method: 'HEAD',
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => {
    throw new Error('Can’t reach GitHub. Check your connection.')
  })
  const to = res.headers.get('location') ?? ''
  const version = to.startsWith(`${RELEASES}/tag/v`) ? to.slice(`${RELEASES}/tag/v`.length) : ''
  if (!parse(version)) throw new Error('GitHub didn’t say which version is the latest. Try again later.')
  return version
}
