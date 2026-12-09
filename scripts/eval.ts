// Compares the tool's reading of each held-out repo (eval/tool/*.json, from `pr-preflight conventions --json`)
// with labels made by reading the repos' documents without the tool (eval/labels.json).
// Usage: npm run eval
import { readFileSync } from 'node:fs'
import type { Report } from '../src/types.ts'

type Label = {
  repo: string
  aiLevel: string
  agentBlocked: boolean
  disclosureRequired: boolean
  issueRequired: boolean
  trailerForbidden: boolean
  dcoRequired: boolean
  claRequired: boolean
  labelGate: string | null
}

const dir = process.argv[2] ?? 'tool-v2'
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../eval/${path}`, import.meta.url), 'utf8'))
const labels = read<Label[]>('labels.json')

const rows = labels.map((label) => {
  const report = read<Report>(`${dir}/${label.repo.replace('/', '__')}.json`)
  const has = (id: string) => report.findings.some((f) => f.id === id)
  return {
    label,
    tool: {
      aiLevel: report.policy.aiLevel,
      agentBlocked: ['banned', 'human-voice'].includes(report.policy.aiLevel),
      // The tool said it could not read where the rules live, so its silence is not a pass.
      unread: report.findings.some((f) => f.id === 'policy.unread' && f.severity === 'warn'),
      // The tool found limits on AI use it could not classify and told the caller to read them.
      flagged: report.findings.some((f) => f.id === 'policy.ai-rules' && f.severity === 'warn'),
      disclosureRequired: has('body.ai-disclosure'),
      issueRequired: report.findings.some((f) => f.id === 'body.issue-link' && f.message.includes('required')),
      trailerForbidden: has('commit.ai-trailer'),
      dcoRequired: report.policy.dco,
      claRequired: report.policy.cla,
      labelGate: has('issue.label-gate'),
    },
  }
})

function score(name: string, truth: (r: (typeof rows)[number]) => boolean, guess: (r: (typeof rows)[number]) => boolean) {
  const tp = rows.filter((r) => truth(r) && guess(r))
  const fp = rows.filter((r) => !truth(r) && guess(r))
  const fn = rows.filter((r) => truth(r) && !guess(r))
  const ratio = (a: number, b: number) => (a + b ? `${Math.round((100 * a) / (a + b))}% (${a}/${a + b})` : 'n/a')
  console.log(`${name.padEnd(20)} precision ${ratio(tp.length, fp.length).padEnd(13)} recall ${ratio(tp.length, fn.length).padEnd(13)}`)
  if (fp.length) console.log(`  false alarm: ${fp.map((r) => r.label.repo).join(', ')}`)
  if (fn.length) console.log(`  missed:      ${fn.map((r) => r.label.repo).join(', ')}`)
}

console.log(`${rows.length} held-out repos\n`)
score('agent blocked', (r) => r.label.agentBlocked, (r) => r.tool.agentBlocked)
score('disclosure required', (r) => r.label.disclosureRequired, (r) => r.tool.disclosureRequired)
score('issue required', (r) => r.label.issueRequired, (r) => r.tool.issueRequired)
score('AI trailer forbidden', (r) => r.label.trailerForbidden, (r) => r.tool.trailerForbidden)
score('DCO required', (r) => r.label.dcoRequired, (r) => r.tool.dcoRequired)
score('CLA required', (r) => r.label.claRequired, (r) => r.tool.claRequired)
score('label gate', (r) => !!r.label.labelGate, (r) => r.tool.labelGate)

const exact = rows.filter((r) => r.label.aiLevel === r.tool.aiLevel)
console.log(`\nAI level exact match: ${exact.length}/${rows.length}`)
for (const r of rows.filter((r) => r.label.aiLevel !== r.tool.aiLevel)) console.log(`  ${r.label.repo}: label ${r.label.aiLevel}, tool ${r.tool.aiLevel}${r.tool.unread ? ' (+unread warning)' : ''}`)

const blocked = rows.filter((r) => r.label.agentBlocked)
const silent = blocked.filter((r) => !r.tool.agentBlocked && !r.tool.unread && !r.tool.flagged)
console.log(`\nOf ${blocked.length} repos where an agent PR breaks the rules: blocked ${blocked.filter((r) => r.tool.agentBlocked).length}, told to read the rules ${blocked.filter((r) => !r.tool.agentBlocked && (r.tool.unread || r.tool.flagged)).length}, passed silently ${silent.length}`)
for (const r of silent) console.log(`  silent: ${r.label.repo}`)
const free = rows.filter((r) => !r.label.agentBlocked)
const noisy = free.filter((r) => r.tool.agentBlocked || r.tool.unread || r.tool.flagged)
console.log(`Of ${free.length} repos where it does not: clean ${free.length - noisy.length}, warned anyway ${noisy.length}`)
for (const r of noisy) console.log(`  warned: ${r.label.repo}`)
