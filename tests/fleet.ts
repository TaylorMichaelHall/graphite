import { cp } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { Syncer } from '../src/core/sync.ts'
import type { OpenOptions } from '../src/core/vault.ts'
import { Vault } from '../src/core/vault.ts'
import { contents, device, FAST, MemoryRemote, PASSWORD, rng, tmp } from './helpers.ts'

export interface Dev {
  v: Vault
  s: Syncer
}
export const attach = (v: Vault, r: MemoryRemote): Dev => ({ v, s: new Syncer(v, r, { pollMs: 0 }) })

/** Small enough that the devices keep starting new indexes, each at its own pace. */
const small = (n: string, now?: () => number): OpenOptions => ({
  ...device(n, now),
  changesLimit: 400 + 400 * Number(n.slice(1)),
})

export async function fleet(n: number, r: MemoryRemote, now?: () => number, make = small): Promise<Dev[]> {
  const first = await Vault.create(await tmp(), PASSWORD, make('d0', now), FAST)
  const out = [attach(first, r)]
  for (let i = 1; i < n; i++) {
    const dir = await tmp()
    await cp(path.join(first.folder.root, 'vault.json'), path.join(dir, 'vault.json'))
    out.push(attach(await Vault.open(dir, PASSWORD, make('d' + i, now)), r))
  }
  return out
}
export async function settle(devs: Dev[]) {
  for (let i = 0; i < 4; i++) for (const d of devs) await d.s.sync()
  const all = await Promise.all(devs.map((d) => contents(d.v)))
  for (const x of all) expect(x).toEqual(all[0])
  return all[0]!
}

export function simulate(seeds: number[]) {
  test.each(seeds)(
    'random edits over a flaky network converge without losing text (seed %i)',
    async (seed) => {
      const rand = rng(seed)
      const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!
      let t = 1_700_000_000_000
      const r = new MemoryRemote()
      r.random = rand
      const devs = await fleet(3, r, () => (t += 1 + Math.floor(rand() * 400_000)))
      r.flaky = 0.06
      const written = new Set<string>()
      const deleting = seed % 3 === 0
      for (let step = 0; step < 220; step++) {
        const d = pick(devs)
        const paths = d.v.paths()
        const roll = rand()
        if (roll < 0.3) await d.s.sync().catch(() => {})
        else if (roll < 0.35 && paths.length) await d.v.rename([[pick(paths), `r${step}-${d.v.deviceName}.md`]])
        else if (roll < 0.4 && paths.length && deleting) await d.v.remove([pick(paths)])
        else if (roll > 0.95 && deleting && d.v.deleted().length) await d.v.erase([pick(d.v.deleted()).path])
        else if (roll > 0.92 && deleting && d.v.deleted().length) await d.v.undelete([pick(d.v.deleted()).path])
        else if (roll < 0.43) {
          // Crash and reopen.
          await d.s.stop()
          await d.v.close()
          d.v = await Vault.open(
            d.v.folder.root,
            PASSWORD,
            small(d.v.deviceName, () => (t += 1000)),
          )
          d.s = attach(d.v, r).s
        } else {
          const p = rand() < 0.7 ? `note${Math.floor(rand() * 4)}.md` : `daily/${Math.floor(rand() * 3)}.md`
          const token = `tok${seed}x${step}`
          written.add(token)
          const cur = d.v.exists(p) ? (await d.v.readText(p)).text : ''
          const lines = cur.split('\n')
          if (rand() < 0.5) lines.splice(Math.floor(rand() * (lines.length + 1)), 0, `new ${token}`)
          else lines[Math.floor(rand() * lines.length)] += ` ${token}`
          await d.v.write(p, lines.join('\n'))
        }
      }
      r.flaky = 0
      const end = Object.values(await settle(devs)).join('\n')
      if (!deleting) for (const w of written) expect(end).toMatch(new RegExp(`\\b${w}\\b`))
    },
    30_000,
  )
}
