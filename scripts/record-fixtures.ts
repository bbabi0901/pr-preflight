// Records the upstream data for each fixture repo so tests run without the network.
// Usage: npm run record -- owner/name [owner/name ...]
import { writeFileSync } from 'node:fs'
import { collectRepo } from '../src/collect.ts'
import { settings } from '../src/github.ts'

settings.noCache = true
for (const repo of process.argv.slice(2)) {
  try {
    const data = await collectRepo(repo)
    writeFileSync(new URL(`../fixtures/${repo.replace('/', '__')}.json`, import.meta.url), JSON.stringify(data, null, 1))
    console.log(repo, 'docs', data.docs.map((d) => d.path).join(','), '| tpl', data.prTemplates.length, '| wf', data.workflows.length, '| sample', data.sample.length)
  } catch (e) {
    console.error(repo, 'FAILED', (e as Error).message)
  }
}
