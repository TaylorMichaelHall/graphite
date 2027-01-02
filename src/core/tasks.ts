import { GFM, parser } from '@lezer/markdown'
import { body } from '../shared/parts.ts'
import type { OpenTask } from '../shared/writing.ts'

const markdown = parser.configure(GFM)

export function openTasks(text: string): OpenTask[] {
  const tasks: OpenTask[] = []
  if (!text.includes('[ ]')) return tasks
  const source = body(text)
  const start = text.length - source.length
  markdown.parse(source).iterate({
    enter({ name, from, to }) {
      if (name !== 'TaskMarker' || source.slice(from, to) !== '[ ]') return
      const end = source.indexOf('\n', to)
      tasks.push({ offset: start + from, label: source.slice(to, end < 0 ? undefined : end).trim() })
    },
  })
  return tasks
}
