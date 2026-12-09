export interface Doc {
  path: string
  text: string
  /** Set when the file lives in another repo (an org-wide `.github` repo, a linked policy repo). */
  repo?: string
}

/** A link to rules that could not be read: a docs site, a book, a wiki. */
export interface UnreadLink {
  url: string
  file: string
  line: number
  quote: string
}

export interface SamplePR {
  number: number
  title: string
  additions: number
  deletions: number
  files: string[]
}

/** Everything read from the upstream repo that does not depend on the change being checked. */
export interface RepoData {
  repo: string
  defaultBranch: string
  /** CONTRIBUTING, AI policy, AGENTS.md, commit convention docs. */
  docs: Doc[]
  prTemplates: Doc[]
  workflows: Doc[]
  packageJson?: string
  has: { changesets: boolean; commitlint: boolean; dcoConfig: boolean; clabot: boolean }
  /** Recently merged PRs from outside contributors. */
  sample: SamplePR[]
  /** Places the repo points to for its rules that this tool cannot read. Absent on data recorded before this existed. */
  unread?: UnreadLink[]
}

export interface LinkedPR {
  number: number
  title: string
  url: string
  author: string
  headRefName: string
  /** True when merging the PR closes the issue, false when it only mentions it. */
  closes?: boolean
}

export interface IssueData {
  number: number
  title: string
  state: string
  author: string
  labels: string[]
  assignees: string[]
  comments: { author: string; body: string; createdAt: string; association: string }[]
  openPRs: LinkedPR[]
}

export interface OpenPR extends LinkedPR {
  files: string[]
}

export interface Commit {
  sha: string
  subject: string
  body: string
}

/** The change being checked. */
export interface Change {
  branch: string
  base: string
  commits: Commit[]
  files: { path: string; additions: number; deletions: number; added?: boolean }[]
  title?: string
  body?: string
  author: 'agent' | 'human'
  /** GitHub login of the person submitting, used to ignore their own claims and PRs. */
  login?: string
}

export type Severity = 'block' | 'warn' | 'info'
export type Confidence = 'certain' | 'heuristic'

export interface Evidence {
  file: string
  line: number
  url: string
  quote: string
}

export interface Finding {
  id: string
  severity: Severity
  category: 'policy' | 'commit' | 'title' | 'body' | 'branch' | 'files' | 'issue' | 'overlap'
  message: string
  evidence?: Evidence
  fix?: { kind: 'command' | 'text'; value: string }
  confidence: Confidence
}

export type AiLevel = 'banned' | 'human-voice' | 'disclosure' | 'allowed' | 'unspecified'

export interface Conventions {
  sampleSize: number
  medianDiffLines: number | null
  testRatio: number | null
  titlePattern: string | null
  titlePatternShare: number | null
}

export interface Gate {
  command: string
  source: string
}

export interface Report {
  verdict: 'pass' | 'warn' | 'block'
  repo: string
  base: string
  policy: { aiLevel: AiLevel; cla: boolean; dco: boolean; evidence: Evidence[] }
  /** What the repo's documents say about AI use, verbatim. `policy.aiLevel` is a first reading of these; the caller should read them. */
  aiPassages: Evidence[]
  findings: Finding[]
  conventions: Conventions
  gates: Gate[]
  /** Checks that did not run because their input was missing. */
  skipped: string[]
}
