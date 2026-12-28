import { isNewer, latestRelease } from '../core/releases.ts'
import type { UpdateStatus } from '../shared/types.ts'

const HOUR = 3600_000

/** Looks for new versions once a day, if that's been turned on. It never downloads them. */
export class Updates {
  private timer: NodeJS.Timeout | null = null
  private tried = 0
  private checked: number | null = null
  private newer: string | null = null

  constructor(
    private version: string,
    private changed: (s: UpdateStatus) => void,
  ) {}

  status = (): UpdateStatus => ({ newer: this.newer, checked: this.checked })

  /** Turns the daily check on or off. */
  use(on: boolean) {
    if (on === !!this.timer) return
    if (this.timer) clearInterval(this.timer)
    this.timer = on ? setInterval(this.look, HOUR / 4) : null
    if (on) this.look()
  }

  private look = () => {
    const now = Date.now()
    // Offline, try again in an hour. Unlocking often doesn't mean asking often.
    if (now - (this.checked ?? 0) < 24 * HOUR || now - this.tried < HOUR) return
    void this.check().catch(() => {})
  }

  async check(): Promise<UpdateStatus> {
    this.tried = Date.now()
    const latest = await latestRelease()
    this.checked = Date.now()
    this.newer = isNewer(latest, this.version) ? latest : null
    this.changed(this.status())
    return this.status()
  }
}
