import { analyze, analyzeIssue, analyzeRepo, findIssueRef } from './checks.ts'
import { collectIssue, collectOpenPRs, collectRepo, resolveUpstream, viewerLogin } from './collect.ts'
import { assertRepo, nearerBase, readLocalChange, remoteRepo } from './git.ts'
import type { Change, Report } from './types.ts'

export { analyze, analyzeIssue, analyzeRepo, findIssueRef } from './checks.ts'
export { formatReport } from './format.ts'
export type * from './types.ts'

export interface PreflightOptions {
  /** Upstream `owner/name`. Defaults to the clone's `upstream` remote, then `origin` (following forks to their parent). */
  repo?: string
  /** Local clone with the branch to check. */
  path: string
  /** Target branch on upstream. Defaults to the repo's default branch. */
  base?: string
  title?: string
  body?: string
  issue?: number
  author?: Change['author']
}

async function login(): Promise<string | undefined> {
  try {
    return await viewerLogin()
  } catch {
    return undefined
  }
}

export async function preflight(options: PreflightOptions): Promise<Report> {
  assertRepo(options.path)
  let repo = options.repo
  if (!repo) {
    const remote = remoteRepo(options.path)
    if (!remote) throw new Error('No GitHub remote found. Pass the upstream repo as owner/name.')
    repo = await resolveUpstream(remote)
  }
  const data = await collectRepo(repo)
  const base = options.base ?? data.defaultBranch
  if (!/^[\w.][\w./-]*$/.test(base)) throw new Error(`Invalid base branch "${base}".`)
  if (options.issue !== undefined && !(Number.isInteger(options.issue) && options.issue > 0)) throw new Error('Issue must be a positive number.')
  const { baseRef, baseIsUpstream, ...local } = readLocalChange(options.path, base, repo)
  const issueNumber = options.issue ?? findIssueRef(options.body, repo) ?? findIssueRef(options.title, repo)
  const [issue, openPRs, me] = await Promise.all([
    issueNumber ? collectIssue(repo, issueNumber) : undefined,
    local.files.length ? collectOpenPRs(repo) : undefined,
    login(),
  ])
  const report = analyze({
    data,
    change: { ...local, base, title: options.title, body: options.body, author: options.author ?? 'agent', login: me },
    issue,
    openPRs,
  })
  const nearer = options.base ? undefined : nearerBase(options.path, baseRef)
  if (nearer) {
    report.findings.unshift({
      id: 'branch.base',
      severity: 'warn',
      category: 'branch',
      confidence: 'certain',
      message: `This branch is ${nearer.baseAhead} commits ahead of \`${base}\` but only ${nearer.ahead} ahead of \`${nearer.branch}\`, so it was probably cut from \`${nearer.branch}\`. The commit, size and overlap findings below are measured against the wrong base.`,
      fix: { kind: 'command', value: `pr-preflight --base ${nearer.branch}` },
    })
    if (report.verdict === 'pass') report.verdict = 'warn'
  }
  if (!local.commits.length) report.skipped.push('commit (no commits ahead of base)')
  if (!baseIsUpstream) report.skipped.push(`an up-to-date base (no remote for ${repo}; compared against local ${baseRef}, which may be stale)`)
  return report
}

export async function getRepoConventions(repo: string, author?: Change['author']): Promise<Report> {
  return analyzeRepo(await collectRepo(repo), author)
}

export async function checkIssue(repo: string, issue: number, author?: Change['author']): Promise<Report> {
  const [data, issueData, me] = await Promise.all([collectRepo(repo), collectIssue(repo, issue), login()])
  if (!issueData) throw new Error(`${repo}#${issue} is not an issue.`)
  return analyzeIssue(data, issueData, me, author)
}
