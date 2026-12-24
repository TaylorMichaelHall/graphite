// Keeps CHANGELOG.md in step with releases.
//   check             fails unless something is written under "Unreleased"
//   release           names that section after the version in package.json, dated today
//   notes <version>   prints what's written about a version

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const file = path.join(root, 'CHANGELOG.md')
const text = readFileSync(file, 'utf8')

/** What's under a "## name" heading, which may have a date after the name. */
function section(name) {
  const parts = text.split(/^## /m).slice(1)
  const part = parts.find((p) => p.split('\n', 1)[0].split(' ')[0] === name)
  const body = part?.slice(part.indexOf('\n')).trim()
  if (!body) {
    console.error(`CHANGELOG.md says nothing about ${name}. Write what changed there first.`)
    process.exit(1)
  }
  return body
}

const [what, version] = process.argv.slice(2)
if (what === 'check') section('Unreleased')
else if (what === 'release') {
  section('Unreleased')
  const next = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version
  const today = new Date().toLocaleDateString('sv')
  writeFileSync(file, text.replace(/^## Unreleased$/m, `## Unreleased\n\n## ${next} (${today})`))
} else if (what === 'notes' && version) console.log(section(version))
else {
  console.error('Use: changelog.mjs check | release | notes <version>')
  process.exit(1)
}
