import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { listBackups, readMark } from '../core/backup.ts'
import { deviceOfKey, Folder, HEADER_KEY, isVault, objectOfKey } from '../core/store.ts'
import { Vault } from '../core/vault.ts'
import { isHidden, isMarkdown } from '../shared/paths.ts'
import { SYNC_PATH } from '../shared/types.ts'
import { newDeviceId } from './config.ts'

/** Opening a vault writes a device manifest. Always work on a private copy. */
export async function recoverCopy(
  source: string,
  parent: string,
  password: string,
  expectedId?: string,
  signal?: AbortSignal,
) {
  const mark = await readMark(source)
  if (!mark || (expectedId && expectedId !== mark.vault) || !(await isVault(source)))
    throw new Error('Choose a dated Graphite backup folder.')
  const root = await realpath(source)
  const dest = await realpath(parent)
  if (dest === root || dest.startsWith(root + path.sep) || (await isVault(dest)))
    throw new Error('Choose a destination outside the backup and any vault.')
  const dir = await mkdtemp(path.join(dest, 'Graphite restored '))
  let vault: Vault | undefined
  try {
    for (const { key } of await new Folder(root).list()) {
      signal?.throwIfAborted()
      if (key !== HEADER_KEY && !deviceOfKey(key) && !objectOfKey(key)) continue
      const target = path.join(dir, key)
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await copyFile(path.join(root, key), target)
    }
    signal?.throwIfAborted()
    if (!(await isVault(dir))) throw new Error('The backup is incomplete.')
    vault = await Vault.open(dir, password, {
      deviceId: newDeviceId(),
      deviceName: hostname(),
      verifyBackup: true,
      signal,
    })
    signal?.throwIfAborted()
    if (vault.header.id !== mark.vault) throw new Error('The backup does not match its vault.')
    // The source can have old credentials. Never contact its bucket on recovery.
    if (vault.exists(SYNC_PATH)) {
      const cfg = JSON.parse((await vault.readText(SYNC_PATH)).text)
      await vault.write(SYNC_PATH, JSON.stringify({ ...cfg, enabled: false }, null, 2))
    }
    return vault
  } catch (e) {
    await vault?.close()
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}

export class Recovery {
  private copy: Vault | null = null
  private controller: AbortController | null = null
  private pending: Promise<string[]> | null = null
  constructor(
    private current: Vault,
    private folder: () => string | null,
  ) {}
  async list() {
    const folder = this.folder()
    return folder ? listBackups(folder, this.current.header.id) : []
  }
  inspect(source: string, password: string) {
    if (this.pending) throw new Error('A backup is already being checked.')
    this.controller = new AbortController()
    this.pending = this.load(source, password, this.controller.signal).finally(() => {
      this.controller = null
      this.pending = null
    })
    return this.pending
  }
  private async load(source: string, password: string, signal: AbortSignal) {
    await this.discard()
    if (!(await this.list()).some((b) => b.path === source)) throw new Error('This backup is no longer available.')
    signal.throwIfAborted()
    const copy = await recoverCopy(source, tmpdir(), password, this.current.header.id, signal)
    if (signal.aborted) {
      await this.remove(copy)
      throw new Error('Backup preview closed.')
    }
    this.copy = copy
    return copy
      .list()
      .filter((f) => !isHidden(f.path))
      .map((f) => f.path)
  }
  private file(p: string) {
    if (!this.copy || isHidden(p) || !this.copy.exists(p)) throw new Error('Select a file from the backup.')
    return this.copy
  }
  async preview(p: string) {
    if (!isMarkdown(p)) throw new Error('Select a Markdown note.')
    return (await this.file(p).readText(p)).text
  }
  async restore(p: string) {
    const copy = this.file(p)
    const data = await copy.readBytes(p)
    if (copy !== this.copy) throw new Error('Backup preview closed.')
    return this.current.createUnique(p, data)
  }
  private async remove(v: Vault) {
    await v.close()
    await rm(v.folder.root, { recursive: true, force: true })
  }
  private async discard() {
    const v = this.copy
    this.copy = null
    if (v) await this.remove(v)
  }
  async close() {
    this.controller?.abort()
    await this.pending?.catch(() => {})
    return this.discard()
  }
}
