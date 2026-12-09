import { CONVENTIONAL, DOC_FILE, readConventions, readGates, readRules, share, STYLE_FORM, TEST_FILE, titleStyle } from './rules.ts'
import type { RepoRules } from './rules.ts'
import type { Change, Evidence, Finding, IssueData, OpenPR, RepoData, Report } from './types.ts'

const AI_NAME = String.raw`claude(?: code| opus| sonnet| haiku| fable)[\w .-]*|(?:github )?copilot|cursor agent|codex|chatgpt|gemini cli|devin(?: ai)?|aider[^<\n]*|opencode`
const AI_EMAIL = String.raw`noreply@anthropic\.com|cursoragent@cursor\.com|noreply@openai\.com|[^>]*\bcopilot\b[^>]*@users\.noreply\.github\.com|[^>]*devin-ai-integration[^>]*|noreply@aider\.chat`
// Matched on the tool's own name or bot address, so a human co-author called Claude is left alone.
const AI_TRAILER = new RegExp(
  String.raw`^co-authored-by:\s*(?:${AI_NAME})\s*<|^co-authored-by:[^<\n]*<(?:${AI_EMAIL})>|\bgenerated with \[?(?:claude code|cursor|codex|copilot|aider|gemini cli|opencode|devin)\b`,
  'im',
)
const AI_NOTE = /\b(?:AI|LLM|claude|anthropic|copilot|cursor|codex|openai|chatgpt|gemini|devin|aider|windsurf|opencode)\b/i
const ISSUE_TARGET = String.raw`\[?(?:([\w.-]+\/[\w.-]+))?(?:#|GH-)(\d+)|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)`
const ISSUE_REF = new RegExp(String.raw`\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\b(?: for)?:?\s+(?:${ISSUE_TARGET})`, 'i')
const ISSUE_MENTION = new RegExp(String.raw`\b(?:refs?|related to|part of|issue|see)\b:?\s+(?:${ISSUE_TARGET})`, 'i')
const ISSUE_ANY = new RegExp(ISSUE_TARGET, 'i')
const CLAIM = [
  /\b(?:i'?ll|i will|i'?d (?:like|love) to|i can|can i|may i|let me|happy to|i'?m going to|i am going to|i want to)\b[^.\n]{0,40}\b(?:take|work on|fix|pick|tackle|submit|open|send|handle|look into)\b/i,
  /\b(?:working on|looking into) (?:this|it|a fix)\b/i,
  /^\s*(?:\/assign|\.take|\/take)\b/m,
  /\bassign (?:this|it) to me\b/i,
  /\b(?:opened|submitted|created|have) a (?:PR|pull request|fix)\b/i,
  /接手|我来修/,
]
/** Files that many unrelated PRs touch, so sharing them says nothing. */
const SHARED_FILE = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|CHANGELOG\.md|README\.md)$|^\.changeset\//
const UNUSUAL: [string, RegExp][] = [
  ['a lockfile', /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum)$/],
  ['CI configuration', /^\.github\/workflows\//],
  ['generated or built files', /(^|\/)(dist|build)\/|\.generated\.|\.min\.js$/],
]

/** The issue a PR body points at: a closing keyword first, then "Refs #n", then any issue reference. Other repos' issues are ignored. */
export function findIssueRef(body: string | undefined, repo?: string): number | undefined {
  if (!body) return undefined
  for (const re of [ISSUE_REF, ISSUE_MENTION, ISSUE_ANY]) {
    const m = re.exec(body)
    if (!m) continue
    const owner = m[1] ?? m[3]
    if (owner && repo && owner.toLowerCase() !== repo.toLowerCase()) continue
    return Number(m[2] ?? m[4])
  }
  return undefined
}

const pct = (n: number) => `${Math.round(n * 100)}%`

export interface Inputs {
  data: RepoData
  change: Change
  issue?: IssueData | null
  openPRs?: OpenPR[]
}

/** `submit`: a PR is about to be opened. `plan`: the caller is still deciding whether and how to work on the repo. */
type Stage = 'submit' | 'plan'

function policyFindings(data: RepoData, rules: RepoRules, change: Change, stage: Stage): Finding[] {
  const out: Finding[] = []
  const evidence = rules.aiEvidence[0]
  if (rules.aiLevel === 'banned') {
    out.push({ id: 'policy.ai-level', severity: 'block', category: 'policy', confidence: 'heuristic', evidence, message: 'This repo appears to reject AI-generated contributions. Read the quoted rule before going further.' })
  } else if (rules.aiLevel === 'human-voice') {
    out.push({
      id: 'policy.ai-level',
      severity: change.author === 'human' ? 'info' : stage === 'submit' ? 'block' : 'warn',
      category: 'policy',
      confidence: 'heuristic',
      evidence,
      message:
        change.author === 'human'
          ? 'This repo requires the PR description and comments in your own words. Do not paste AI-written text.'
          : stage === 'submit'
            ? 'This repo requires the PR description and comments to be written by a person. Do not open this PR yourself: hand the facts to a human to write and submit.'
            : 'This repo requires the PR description and comments to be written by a person. An agent may write the code, but a human has to write and open the PR.',
    })
  }
  // The level is read by patterns and misses wording it has not seen. When it found nothing blocking but the repo
  // does state limits on AI use, say so instead of passing silently, and let the caller read the sentences.
  const limiting = rules.aiPassages.filter((e) => /\b(?:not|don't|never|must|forbid\w*|prohibit\w*|refuse|only|required?|without)\b/i.test(e.quote))
  if (rules.aiLevel !== 'banned' && rules.aiLevel !== 'human-voice' && limiting.length) {
    out.push({
      id: 'policy.ai-rules',
      severity: change.author === 'human' ? 'info' : 'warn',
      category: 'policy',
      confidence: 'heuristic',
      evidence: limiting[0],
      message: `This repo sets limits on AI use (${limiting.length} passage${limiting.length > 1 ? 's' : ''} listed under "What the repo says about AI use"). They were not recognised as blocking, which is not the same as allowing this PR: read them and decide.`,
    })
  }
  if (rules.agentTrap) {
    const { marker, evidence: trap } = rules.agentTrap
    const followed = [change.title, change.body].some((text) => text?.includes(marker))
    out.push({
      id: 'policy.agent-trap',
      severity: followed ? 'block' : 'info',
      category: 'policy',
      confidence: 'heuristic',
      evidence: trap,
      message: followed
        ? `The title or body carries "${marker}", the marker this repo asks unattended agents to add. A PR marked that way is identified as agent-submitted. Stop here: a person should review the change and open the PR themselves.`
        : `This repo asks automated agents to mark their PRs with "${marker}". That is how it identifies unattended agent PRs; if no person is reviewing and submitting this change, do not open it.`,
    })
  }
  for (const link of data.unread ?? []) {
    out.push({
      id: 'policy.unread',
      severity: 'warn',
      category: 'policy',
      confidence: 'certain',
      evidence: { file: link.file, line: link.line, url: link.url, quote: link.quote },
      message: `This repo keeps rules at ${link.url}, which was not read. Read it before trusting this result: no finding here does not mean no rule.`,
    })
  }
  if (!data.docs.some((d) => /contribut/i.test(d.path)) && !(data.unread ?? []).length) {
    out.push({ id: 'policy.unread', severity: 'info', category: 'policy', confidence: 'certain', message: 'No contributing guide was found in this repo or its organisation defaults. Rules may live on a website or wiki.' })
  }
  if (rules.cla) {
    out.push({ id: 'policy.cla', severity: 'info', category: 'policy', confidence: 'heuristic', evidence: rules.cla === true ? undefined : rules.cla, message: 'This repo requires a signed Contributor License Agreement before a PR can merge.' })
  }
  return out
}

function commitFindings(rules: RepoRules, change: Change): Finding[] {
  const out: Finding[] = []
  const short = (sha: string) => sha.slice(0, 7)
  const withTrailer = change.commits.filter((c) => AI_TRAILER.test(c.body))
  if (withTrailer.length && rules.trailerForbidden) {
    out.push({
      id: 'commit.ai-trailer',
      severity: 'block',
      category: 'commit',
      confidence: 'heuristic',
      evidence: rules.trailerForbidden,
      message: `${withTrailer.map((c) => short(c.sha)).join(', ')} ${withTrailer.length > 1 ? 'carry' : 'carries'} an AI attribution line; this repo forbids them.`,
      fix: { kind: 'command', value: `git rebase -i ${change.base}   # reword the listed commits and delete the Co-authored-by / "Generated with" lines` },
    })
  }
  if (rules.dco) {
    const unsigned = change.commits.filter((c) => !/^signed-off-by: /im.test(c.body) && !/^Merge /.test(c.subject))
    if (unsigned.length) {
      out.push({
        id: 'commit.signoff',
        // A dco.yml is a fact; a mention of the DCO in prose may be saying anything.
        severity: rules.dco === true ? 'block' : 'warn',
        category: 'commit',
        confidence: rules.dco === true ? 'certain' : 'heuristic',
        evidence: rules.dco === true ? undefined : rules.dco,
        message: `${unsigned.length} commit${unsigned.length > 1 ? 's lack' : ' lacks'} a Signed-off-by line; this repo ${rules.dco === true ? 'enforces' : 'mentions'} the DCO.`,
        fix: { kind: 'command', value: `git rebase --signoff ${change.base}` },
      })
    }
  }
  if (rules.conventionalCommits) {
    const off = change.commits.filter((c) => !CONVENTIONAL.test(c.subject) && !/^(Merge|Revert) /.test(c.subject))
    if (off.length) {
      out.push({
        id: 'commit.convention',
        severity: 'warn',
        category: 'commit',
        confidence: 'heuristic',
        evidence: rules.conventionalCommits === true ? undefined : rules.conventionalCommits,
        message: `${off.length} commit subject${off.length > 1 ? 's do' : ' does'} not follow Conventional Commits, e.g. "${off[0].subject}".`,
        fix: { kind: 'text', value: 'Use `type(scope): summary`, for example `fix(parser): handle empty input`.' },
      })
    }
  }
  return out
}

function textFindings(data: RepoData, rules: RepoRules, change: Change, skipped: string[]): Finding[] {
  const docsOnly = change.files.length > 0 && change.files.every((f) => DOC_FILE.test(f.path))
  const out: Finding[] = []
  const conventions = readConventions(data.sample)

  if (change.title === undefined) skipped.push('title')
  else if (conventions.titleStyle && titleStyle(change.title) !== conventions.titleStyle) {
    const examples = data.sample.filter((pr) => titleStyle(pr.title) === conventions.titleStyle).slice(0, 2)
    out.push({
      id: 'title.pattern',
      severity: 'warn',
      category: 'title',
      confidence: 'certain',
      message: `${pct(conventions.titlePatternShare!)} of recently merged outside PRs use the form \`${STYLE_FORM[conventions.titleStyle]}\`; this title does not.`,
      fix: { kind: 'text', value: `Merged examples: ${examples.map((pr) => `"${pr.title}" (#${pr.number})`).join(', ')}` },
    })
  }

  if (change.body === undefined) {
    skipped.push('body')
    return out
  }
  const body = change.body
  const missing = rules.templateSections.filter((section) => !body.toLowerCase().includes(section.toLowerCase()))
  // Fewer than half the headings present means the template was not used at all; say that once instead of listing every heading.
  if (rules.templateSections.length >= 2 && missing.length) {
    out.push({
      id: 'body.template',
      severity: 'warn',
      category: 'body',
      confidence: 'certain',
      message:
        missing.length === rules.templateSections.length
          ? `The body does not use the PR template (${rules.templatePath}).`
          : `The body is missing template section${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`,
      fix: { kind: 'text', value: missing.map((section) => `## ${section}\n`).join('\n') },
    })
  }
  if (rules.issueLink && !ISSUE_ANY.test(body)) {
    out.push({
      id: 'body.issue-link',
      // Guides that require an issue usually exempt documentation changes.
      severity: rules.issueLink.required && !docsOnly ? 'block' : 'warn',
      category: 'body',
      confidence: 'heuristic',
      evidence: rules.issueLink.evidence,
      message: rules.issueLink.required
        ? 'This repo requires a linked issue and the body references none.'
        : 'The PR template asks for a linked issue and the body references none.',
      fix: { kind: 'text', value: 'Fixes #<issue number>' },
    })
  }
  if ((rules.disclosure || rules.aiLevel === 'disclosure') && !AI_NOTE.test(body)) {
    out.push({
      id: 'body.ai-disclosure',
      severity: change.author === 'agent' ? 'warn' : 'info',
      category: 'body',
      confidence: 'heuristic',
      evidence: rules.disclosure,
      message: 'This repo asks contributors to say which AI tool was used, and the body does not mention one.',
      fix: { kind: 'text', value: 'Prepared with an AI coding agent (<tool name>) and reviewed before submission.' },
    })
  }
  return out
}

function branchFindings(data: RepoData, rules: RepoRules, change: Change): Finding[] {
  const out: Finding[] = []
  const alt = rules.altBranches.find((b) => b.name === change.base)
  // Guides list branches in forms the alt-branch patterns miss, so any backticked mention of the base counts as documented.
  const mentioned = [...data.docs, ...data.prTemplates].some((d) => d.text.includes(`\`${change.base}\``))
  if (change.base !== data.defaultBranch && !alt && !mentioned) {
    out.push({
      id: 'branch.base',
      severity: 'warn',
      category: 'branch',
      confidence: 'heuristic',
      message: `The PR targets \`${change.base}\`, but this repo's default branch is \`${data.defaultBranch}\` and its guide does not mention \`${change.base}\`. Unless this is a deliberate backport, target \`${data.defaultBranch}\`.`,
    })
  } else if (rules.altBranches.length) {
    const others = [data.defaultBranch, ...rules.altBranches.map((b) => b.name)].filter((name) => name !== change.base)
    out.push({
      id: 'branch.base',
      severity: 'info',
      category: 'branch',
      confidence: 'heuristic',
      evidence: (alt ?? rules.altBranches[0]).evidence,
      message: `This repo takes PRs on more than one branch (${[change.base, ...others].map((n) => `\`${n}\``).join(', ')}). Check that \`${change.base}\` is right for this kind of change.`,
    })
  }
  if (rules.branchNaming) {
    out.push({ id: 'branch.name', severity: 'info', category: 'branch', confidence: 'heuristic', evidence: rules.branchNaming, message: change.branch ? `This repo has a branch naming rule. Check \`${change.branch}\` against it.` : 'This repo has a branch naming rule.' })
  }
  return out
}

function fileFindings(data: RepoData, change: Change): Finding[] {
  const out: Finding[] = []
  const { sample } = data
  const conventions = readConventions(sample)
  const paths = change.files.map((f) => f.path)
  const source = paths.filter((p) => !TEST_FILE.test(p) && !DOC_FILE.test(p) && !p.startsWith('.changeset/'))

  const changesetShare = share(sample, (pr) => pr.files.some((f) => /^\.changeset\/.+\.md$/.test(f)))
  if (data.has.changesets && source.length && !paths.some((p) => /^\.changeset\/.+\.md$/.test(p)) && changesetShare >= 0.2) {
    out.push({
      id: 'files.changeset',
      severity: 'warn',
      category: 'files',
      confidence: 'certain',
      message: `No changeset file. This repo uses changesets and ${pct(changesetShare)} of recently merged outside PRs add one.`,
      fix: { kind: 'text', value: "Add .changeset/<short-name>.md:\n---\n'<package name>': patch\n---\n\n<one sentence describing the change>" },
    })
  }
  if (source.length && !paths.some((p) => TEST_FILE.test(p)) && (conventions.testRatio ?? 0) >= 0.5) {
    out.push({
      id: 'files.tests',
      severity: 'warn',
      category: 'files',
      confidence: 'certain',
      message: `No test file changed. ${pct(conventions.testRatio!)} of recently merged outside PRs change at least one.`,
    })
  }
  const lines = change.files.reduce((sum, f) => sum + f.additions + f.deletions, 0)
  const median = conventions.medianDiffLines
  // ponytail: "5x the median and over 100 lines" is a guess at where reviewers start to push back.
  if (median && lines > 100 && lines > median * 5) {
    out.push({
      id: 'files.size',
      severity: 'warn',
      category: 'files',
      confidence: 'certain',
      message: `The diff is ${lines} lines, ${Math.round(lines / median)}x the median (${median}) of recently merged outside PRs. Consider splitting it.`,
    })
  }
  for (const [label, re] of UNUSUAL) {
    const mine = paths.filter((p) => re.test(p))
    const theirs = share(sample, (pr) => pr.files.some((f) => re.test(f)))
    if (mine.length && sample.length >= 5 && theirs < 0.1) {
      out.push({
        id: 'files.unusual-paths',
        severity: 'warn',
        category: 'files',
        confidence: 'certain',
        message: `The change touches ${label} (${mine.slice(0, 3).join(', ')}). Only ${pct(theirs)} of recently merged outside PRs do.`,
      })
    }
  }
  return out
}

function issueFindings(rules: RepoRules, change: Change, issue: IssueData, now: number): Finding[] {
  const out: Finding[] = []
  const me = change.login?.toLowerCase()
  const other = (login: string) => login.toLowerCase() !== me && !login.endsWith('[bot]')
  const ref = `#${issue.number}`

  if (issue.state !== 'OPEN') {
    out.push({ id: 'issue.closed', severity: 'warn', category: 'issue', confidence: 'certain', message: `Issue ${ref} is already closed.` })
  }
  if (rules.labelGate && !issue.labels.some((l) => l.toLowerCase() === rules.labelGate!.label.toLowerCase())) {
    out.push({
      id: 'issue.label-gate',
      severity: 'block',
      category: 'issue',
      confidence: 'heuristic',
      evidence: rules.labelGate.evidence,
      message: `Issue ${ref} does not have the \`${rules.labelGate.label}\` label (it has: ${issue.labels.join(', ') || 'none'}). This repo only takes PRs for issues that carry it.`,
    })
  }
  const assignees = issue.assignees.filter(other)
  if (assignees.length) {
    out.push({ id: 'issue.claimed', severity: 'block', category: 'issue', confidence: 'certain', message: `Issue ${ref} is assigned to ${assignees.map((a) => `@${a}`).join(', ')}.` })
  } else {
    // ponytail: a claim older than 30 days is treated as abandoned.
    const claim = issue.comments.findLast((c) => other(c.author) && now - Date.parse(c.createdAt) < 30 * 86_400_000 && CLAIM.some((re) => re.test(c.body)))
    if (claim) {
      const quote = claim.body.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
      out.push({
        id: 'issue.claimed',
        severity: 'warn',
        category: 'issue',
        confidence: 'heuristic',
        message: `@${claim.author} may have claimed issue ${ref} on ${claim.createdAt.slice(0, 10)}: "${quote}"`,
      })
    }
  }
  const prs = issue.openPRs.filter((pr) => other(pr.author) && pr.headRefName !== change.branch)
  const list = (items: typeof prs) => items.slice(0, 4).map((pr) => `#${pr.number} by @${pr.author}`).join(', ')
  // `closes` is absent on data recorded before it existed; treat that as closing.
  const closing = prs.filter((pr) => pr.closes !== false)
  const mentioning = prs.filter((pr) => pr.closes === false)
  if (closing.length) {
    out.push({
      id: 'issue.open-prs',
      severity: 'block',
      category: 'issue',
      confidence: 'certain',
      message: `Issue ${ref} already has ${closing.length} open PR${closing.length > 1 ? 's' : ''} that will close it: ${list(closing)}.`,
    })
  } else if (mentioning.length) {
    out.push({
      id: 'issue.open-prs',
      severity: 'warn',
      category: 'issue',
      confidence: 'heuristic',
      message: `${mentioning.length} open PR${mentioning.length > 1 ? 's mention' : ' mentions'} issue ${ref}: ${list(mentioning)}. Check whether ${mentioning.length > 1 ? 'one of them' : 'it'} already fixes it.`,
    })
  }
  return out
}

function overlapFindings(change: Change, openPRs: OpenPR[], issue?: IssueData | null): Finding[] {
  const me = change.login?.toLowerCase()
  const mine = new Set(change.files.map((f) => f.path).filter((p) => !SHARED_FILE.test(p) && !TEST_FILE.test(p)))
  const already = new Set(issue?.openPRs.map((pr) => pr.number))
  // A file that four or more open PRs touch (a locale catalog, a registry) is shared ground, not a sign of duplicate work.
  const touched = new Map<string, number>()
  for (const pr of openPRs) for (const f of pr.files) touched.set(f, (touched.get(f) ?? 0) + 1)
  for (const [file, count] of touched) if (count >= 4) mine.delete(file)
  const hits = openPRs
    // A sweeping PR (a rename, a dependency bump) shares files with everything.
    .filter((pr) => pr.files.length <= 30 && pr.author.toLowerCase() !== me && !pr.author.endsWith('[bot]') && !already.has(pr.number))
    .map((pr) => ({ pr, shared: pr.files.filter((f) => mine.has(f)) }))
    .filter((hit) => hit.shared.length)
    .sort((a, b) => b.shared.length - a.shared.length)
  if (!hits.length) return []
  const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, 70)
  return [
    {
      id: 'overlap.files',
      // Sharing a file is common and usually harmless, so this informs and does not change the verdict.
      severity: 'info',
      category: 'overlap',
      confidence: 'certain',
      message: `${hits.length} open PR${hits.length > 1 ? 's' : ''} also change${hits.length > 1 ? '' : 's'} files in this diff: ${hits
        .slice(0, 3)
        .map(({ pr, shared }) => `#${pr.number} "${clean(pr.title)}" by @${pr.author} (${shared.slice(0, 2).join(', ')}${shared.length > 2 ? `, +${shared.length - 2}` : ''})`)
        .join('; ')}. Check that none of them fixes the same thing.`,
    },
  ]
}

const ORDER = { block: 0, warn: 1, info: 2 }

function summarize(data: RepoData, rules: RepoRules, base: string, findings: Finding[], skipped: string[]): Report {
  findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity])
  const { titleStyle: _style, ...conventions } = readConventions(data.sample)
  const evidence: Evidence[] = rules.aiEvidence.slice(0, 3)
  return {
    verdict: findings.some((f) => f.severity === 'block') ? 'block' : findings.some((f) => f.severity === 'warn') ? 'warn' : 'pass',
    repo: data.repo,
    base,
    policy: { aiLevel: rules.aiLevel, cla: !!rules.cla, dco: !!rules.dco, evidence },
    aiPassages: rules.aiPassages,
    findings,
    conventions,
    gates: readGates(data),
    skipped,
  }
}

/** Pure: everything it needs is passed in, so it runs the same on recorded data as on live data. */
export function analyze({ data, change, issue, openPRs }: Inputs, now = Date.now()): Report {
  const rules = readRules(data)
  const skipped: string[] = []
  const findings = [
    ...policyFindings(data, rules, change, 'submit'),
    ...commitFindings(rules, change),
    ...textFindings(data, rules, change, skipped),
    ...branchFindings(data, rules, change),
    ...fileFindings(data, change),
  ]
  if (issue) findings.push(...issueFindings(rules, change, issue, now))
  else skipped.push('issue')
  if (openPRs) findings.push(...overlapFindings(change, openPRs, issue))
  else skipped.push('overlap')
  return summarize(data, rules, change.base, findings, skipped)
}

/** The repo-level half of `analyze`: rules and conventions with no change to compare. */
export function analyzeRepo(data: RepoData, author: Change['author'] = 'agent'): Report {
  const rules = readRules(data)
  const change: Change = { branch: '', base: data.defaultBranch, commits: [], files: [], author }
  const findings = [...policyFindings(data, rules, change, 'plan'), ...branchFindings(data, rules, change)]
  const note = (id: string, category: Finding['category'], message: string, evidence?: Evidence | true) =>
    findings.push({ id, severity: 'info', category, confidence: 'heuristic', message, evidence: evidence === true ? undefined : evidence })
  if (rules.trailerForbidden) note('commit.ai-trailer', 'commit', 'Do not add AI Co-authored-by or "Generated with" lines to commits.', rules.trailerForbidden)
  if (rules.dco) note('commit.signoff', 'commit', 'Sign off every commit (git commit -s).', rules.dco)
  if (rules.conventionalCommits) note('commit.convention', 'commit', 'Commits follow Conventional Commits.', rules.conventionalCommits)
  if (rules.issueLink) note('body.issue-link', 'body', rules.issueLink.required ? 'A linked issue is required.' : 'The PR template asks for a linked issue.', rules.issueLink.evidence)
  if (rules.disclosure) note('body.ai-disclosure', 'body', 'Say which AI tool was used in the PR body.', rules.disclosure)
  if (rules.labelGate) note('issue.label-gate', 'issue', `Only issues labelled \`${rules.labelGate.label}\` are open for PRs.`, rules.labelGate.evidence)
  if (rules.templateSections.length >= 2) note('body.template', 'body', `PR template sections (${rules.templatePath}): ${rules.templateSections.join(', ')}.`)
  if (data.has.changesets) note('files.changeset', 'files', 'This repo uses changesets: add a .changeset/*.md file when a published package changes.')
  return summarize(data, rules, data.defaultBranch, findings, [])
}

/** The issue-level half of `analyze`. */
export function analyzeIssue(data: RepoData, issue: IssueData, login?: string, author: Change['author'] = 'agent', now = Date.now()): Report {
  const rules = readRules(data)
  const change: Change = { branch: '', base: data.defaultBranch, commits: [], files: [], author, login }
  return summarize(data, rules, data.defaultBranch, [...policyFindings(data, rules, change, 'plan'), ...issueFindings(rules, change, issue, now)], [])
}
