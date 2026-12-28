/** Vault paths are relative, '/'-separated and NFC-normalised. */

export const isMarkdown = (p: string) => /\.md$/i.test(p)
export const isImage = (p: string) => /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(p)
export const isVideo = (p: string) => /\.(3gp|mp4|m4v|mov|mkv|webm|ogv)$/i.test(p)
/** Sound and video that Graphite can play. */
export const isPlayable = (p: string) => isVideo(p) || /\.(mp3|wav|m4a|ogg|oga|opus|flac|aac)$/i.test(p)
export const isPdf = (p: string) => /\.pdf$/i.test(p)
/** Pictures, sound, video and PDFs. */
export const isMedia = (p: string) => isImage(p) || isPlayable(p) || isPdf(p) || /\.(tiff?|heic|ico|avi)$/i.test(p)
export const isHidden = (p: string) => p.split('/').some((s) => s.startsWith('.'))
export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)
export const titleOf = (p: string) => basename(p).replace(/\.md$/i, '')

/** Characters that would break links or can't be exported as file names on every OS. */
const FORBIDDEN = /[\\:*?"<>|#^[\]\u0000-\u001f]/

export function normalizePath(input: string): string {
  const parts = input
    .normalize('NFC')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s && s !== '.')
  if (!parts.length) throw new Error('Enter a name.')
  if (parts.includes('..')) throw new Error('Names can’t contain “..”.')
  return parts.join('/')
}

/** Stricter check for names a person types; imported files may be looser. */
export function checkName(input: string): string {
  const path = normalizePath(input)
  const bad = path.match(FORBIDDEN)
  if (bad) throw new Error(`Names can’t contain ${bad[0]}`)
  return path
}
