import type { Report } from './types.ts'

const MARK = { block: '✗ BLOCK', warn: '! WARN ', info: 'ℹ INFO ' }

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => `         ${line}`)
    .join('\n')
}

/** Plain text for terminals and for the MCP text content. */
export function formatReport(report: Report, heading = `${report.repo}  (base: ${report.base})`): string {
  const out: string[] = [`pr-preflight  ${heading}`, '']
  for (const f of report.findings) {
    out.push(`${MARK[f.severity]}  ${f.id}${f.confidence === 'heuristic' ? '  (heuristic: read the quoted rule)' : ''}`)
    out.push(indent(f.message))
    if (f.evidence) out.push(indent(`${f.evidence.file}:${f.evidence.line}  "${f.evidence.quote}"`), indent(f.evidence.url))
    if (f.fix) out.push(indent(`fix: ${f.fix.value}`))
    out.push('')
  }
  const c = report.conventions
  if (c.sampleSize) {
    const parts = [`median diff ${c.medianDiffLines} lines`, `${Math.round((c.testRatio ?? 0) * 100)}% change tests`]
    if (c.titlePattern) parts.push(`titles \`${c.titlePattern}\` (${Math.round((c.titlePatternShare ?? 0) * 100)}%)`)
    out.push(`Merged outside PRs (last ${c.sampleSize}): ${parts.join(' · ')}`)
  }
  if (c.sampleSize < 5) out.push(`Only ${c.sampleSize} merged outside PR${c.sampleSize === 1 ? '' : 's'} found: too few to measure this repo's conventions.`)
  if (report.aiPassages.length) {
    out.push('', 'What the repo says about AI use (read these; the level below is a first reading):')
    for (const e of report.aiPassages) out.push(`  ${e.file}:${e.line}  ${e.quote}`)
    out.push('')
  }
  out.push(`AI policy: ${report.policy.aiLevel}${report.policy.cla ? ' · CLA required' : ''}${report.policy.dco ? ' · DCO sign-off' : ''}`)
  if (report.gates.length) out.push(`Run before pushing: ${report.gates.map((g) => g.command).join(' · ')}`)
  if (report.skipped.length) out.push(`Not checked (no input): ${report.skipped.join(', ')}`)
  const count = (severity: string) => report.findings.filter((f) => f.severity === severity).length
  out.push('', `${report.verdict.toUpperCase()}  ${count('block')} blocking · ${count('warn')} warning${count('warn') === 1 ? '' : 's'}`)
  return out.join('\n')
}
