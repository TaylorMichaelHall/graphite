import { LinkResolver } from '../shared/links.ts'
import type { FileInfo } from '../shared/types.ts'

/** The current file list, readable from places React doesn't reach, like the editor. */
export const files = {
  current: { list: [] as FileInfo[], resolver: new LinkResolver([]) },
  set(list: FileInfo[]) {
    files.current = { list, resolver: new LinkResolver(list.map((f) => f.path)) }
    return files.current
  },
}
export type Files = typeof files.current
