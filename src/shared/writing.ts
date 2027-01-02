import { isoDate } from './daily.ts'
import { titleOf } from './paths.ts'

export const clockTime = (now: Date) => now.toTimeString().slice(0, 5)

export function expandTemplate(text: string, path: string, now: Date, daily = false) {
  const title = titleOf(path)
  const values = { date: daily ? title : isoDate(now), title, time: clockTime(now) }
  return text.replace(/\{\{(date|title|time)(?::[^}]*)?\}\}/g, (_, key: keyof typeof values) => values[key])
}

export interface OpenTask {
  offset: number
  label: string
}
export interface TaskGroup {
  path: string
  blob: string
  tasks: OpenTask[]
}
