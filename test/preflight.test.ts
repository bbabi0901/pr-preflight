import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyze, analyzeIssue, analyzeRepo, findIssueRef } from '../src/checks.ts'
import { readLocalChange, remoteRepo } from '../src/git.ts'
import { readGates, readRules, titleStyle } from '../src/rules.ts'
import type { Change, IssueData, RepoData } from '../src/types.ts'

const load = (repo: string): RepoData => JSON.parse(readFileSync(new URL(`../fixtures/${repo.replace('/', '__')}.json`, import.meta.url), 'utf8'))
const loadPR = (name: string): Change => JSON.parse(readFileSync(new URL(`../fixtures/prs/${name}.json`, import.meta.url), 'utf8'))

const change = (over: Partial<Change> = {}): Change => ({
  branch: 'fix/thing',
  base: 'main',
  commits: [{ sha: 'a1b2c3d4e5', subject: 'fix(core): handle empty input', body: '' }],
  files: [
    { path: 'packages/core/src/index.ts', additions: 4, deletions: 1 },
    { path: 'packages/core/src/__tests__/index.test.ts', additions: 12, deletions: 0 },
  ],
  author: 'agent',
  login: 'me',
  ...over,
})

const issue = (over: Partial<IssueData> = {}): IssueData => ({
  number: 123,
  title: 'Bug',
  state: 'OPEN',
  author: 'reporter',
  labels: [],
  assignees: [],
  comments: [],
  openPRs: [],
  ...over,
})

const ids = (report: { findings: { id: string; severity: string }[] }, severity: string) =>
  report.findings.filter((f) => f.severity === severity).map((f) => f.id)

// Expected values come from the per-repo notes of a real contribution agent (oss-contrib/repos/*.md), recorded 2026-12-08.
const EXPECTED: Record<string, { ai: string; branch: string; issueRequired?: true; trap?: string; label?: string; alt?: string; changesets?: true; cla?: true; trailer?: true }> = {
  '47ng/nuqs': { ai: 'allowed', branch: 'next' },
  'ChromeDevTools/chrome-devtools-mcp': { ai: 'allowed', branch: 'main', cla: true },
  'TanStack/form': { ai: 'allowed', branch: 'main', changesets: true },
  'TanStack/query': { ai: 'human-voice', branch: 'main', trap: '🤖🤖🤖', changesets: true },
  'amannn/next-intl': { ai: 'allowed', branch: 'main', changesets: true },
  'anomalyco/opencode': { ai: 'human-voice', branch: 'dev', issueRequired: true },
  'callstack/react-native-paper': { ai: 'allowed', branch: 'main' },
  'expo/expo': { ai: 'human-voice', branch: 'main', issueRequired: true, changesets: true, trailer: true },
  'google-gemini/gemini-cli': { ai: 'allowed', branch: 'main', issueRequired: true, label: 'help-wanted', cla: true },
  'langchain-ai/langchainjs': { ai: 'allowed', branch: 'main', changesets: true },
  'lobehub/lobehub': { ai: 'disclosure', branch: 'canary' },
  'modelcontextprotocol/typescript-sdk': { ai: 'allowed', branch: 'main', alt: 'v1.x', changesets: true },
  'nuxt/nuxt': { ai: 'human-voice', branch: 'main', trap: '🤖🤖🤖' },
  'nuxt/ui': { ai: 'allowed', branch: 'v4' },
  'paperclipai/paperclip': { ai: 'disclosure', branch: 'master' },
  'resend/react-email': { ai: 'allowed', branch: 'canary', issueRequired: true, changesets: true },
  'stablyai/orca': { ai: 'disclosure', branch: 'main', issueRequired: true },
  'storybookjs/storybook': { ai: 'human-voice', branch: 'next' },
  'unovue/reka-ui': { ai: 'unspecified', branch: 'v2' },
  'vercel/next.js': { ai: 'human-voice', branch: 'canary' },
  'vitejs/vite': { ai: 'human-voice', branch: 'main' },
  'vitest-dev/vitest': { ai: 'human-voice', branch: 'main', issueRequired: true, label: 'approved' },
  'vuejs/core': { ai: 'unspecified', branch: 'main', alt: 'minor' },
  'vuetifyjs/vuetify': { ai: 'allowed', branch: 'master', alt: 'dev' },
  'wshobson/agents': { ai: 'allowed', branch: 'main' },
}

describe('rules read from recorded repos', () => {
  for (const [repo, want] of Object.entries(EXPECTED)) {
    it(repo, () => {
      const data = load(repo)
      const rules = readRules(data)
      expect({
        ai: rules.aiLevel,
        branch: data.defaultBranch,
        issueRequired: rules.issueLink?.required || undefined,
        trap: rules.agentTrap?.marker,
        label: rules.labelGate?.label,
        alt: want.alt && rules.altBranches.some((b) => b.name === want.alt) ? want.alt : undefined,
        changesets: data.has.changesets || undefined,
        cla: rules.cla ? true : undefined,
        trailer: rules.trailerForbidden ? true : undefined,
      }).toEqual(want)
      // Every text-derived rule must point at a real line.
      for (const e of rules.aiEvidence) expect(data.docs.concat(data.prTemplates).find((d) => d.path === e.file)?.text.split('\n')[e.line - 1]).toContain(e.quote.slice(0, 40))
    })
  }
})

describe('merged PRs pass', () => {
  for (const name of ['stablyai__orca-48122', 'stablyai__orca-53529', 'stablyai__orca-53688']) {
    it(name, () => {
      const report = analyze({ data: load('stablyai/orca'), change: loadPR(name), openPRs: [] })
      expect(ids(report, 'block')).toEqual([])
      expect(report.findings.map((f) => f.id)).not.toContain('title.pattern')
    })
  }
})

describe('blocking cases', () => {
  it('AI trailer on a repo that forbids it', () => {
    const commits = [{ sha: 'a1b2c3d4e5', subject: '[router] Fix thing', body: 'Co-Authored-By: Claude <noreply@anthropic.com>' }]
    const report = analyze({ data: load('expo/expo'), change: change({ commits, author: 'human' }) })
    expect(ids(report, 'block')).toEqual(['commit.ai-trailer'])
    expect(report.findings[0].evidence?.file).toBe('CONTRIBUTING.md')
    // The same commit is fine where no rule forbids it.
    expect(ids(analyze({ data: load('stablyai/orca'), change: change({ commits }) }), 'block')).toEqual([])
  })

  it('agent on a repo that wants human-written PR text', () => {
    expect(ids(analyze({ data: load('vitejs/vite'), change: change() }), 'block')).toEqual(['policy.ai-level'])
    expect(ids(analyze({ data: load('vitejs/vite'), change: change({ author: 'human' }) }), 'block')).toEqual([])
  })

  it('wrong base branch', () => {
    const report = analyze({ data: load('vercel/next.js'), change: change({ base: 'main', author: 'human' }) })
    expect(ids(report, 'block')).toEqual(['branch.base'])
    expect(ids(analyze({ data: load('vercel/next.js'), change: change({ base: 'canary', author: 'human' }) }), 'block')).toEqual([])
    // A documented second branch is allowed.
    expect(ids(analyze({ data: load('vuetifyjs/vuetify'), change: change({ base: 'dev' }) }), 'block')).toEqual([])
    expect(ids(analyze({ data: load('vuetifyjs/vuetify'), change: change({ base: 'next' }) }), 'block')).toEqual([])
  })

  it('issue without the label the repo requires', () => {
    const data = load('vitest-dev/vitest')
    const me = change({ author: 'human', body: 'Fixes #123' })
    expect(ids(analyze({ data, change: me, issue: issue({ labels: ['pending triage'] }) }), 'block')).toEqual(['issue.label-gate'])
    expect(ids(analyze({ data, change: me, issue: issue({ labels: ['approved'] }) }), 'block')).toEqual([])
  })

  it('agent-trap marker in the title', () => {
    const report = analyze({ data: load('TanStack/query'), change: change({ author: 'human', title: 'fix(core): thing 🤖🤖🤖' }) })
    expect(ids(report, 'block')).toEqual(['policy.agent-trap'])
    expect(ids(analyze({ data: load('TanStack/query'), change: change({ author: 'human', title: 'fix(core): thing' }) }), 'block')).toEqual([])
  })

  it('required issue link missing', () => {
    const data = load('stablyai/orca')
    expect(ids(analyze({ data, change: change({ body: 'Small fix.' }) }), 'block')).toEqual(['body.issue-link'])
    expect(ids(analyze({ data, change: change({ body: 'Fixes #12' }) }), 'block')).toEqual([])
  })

  it('issue taken by someone else', () => {
    const data = load('stablyai/orca')
    const pr = { number: 9, title: 't', url: 'u', author: 'other', headRefName: 'x' }
    expect(ids(analyze({ data, change: change(), issue: issue({ assignees: ['other'] }) }), 'block')).toEqual(['issue.claimed'])
    expect(ids(analyze({ data, change: change(), issue: issue({ openPRs: [pr] }) }), 'block')).toEqual(['issue.open-prs'])
    // My own assignment and my own PR are not conflicts.
    expect(ids(analyze({ data, change: change(), issue: issue({ assignees: ['Me'], openPRs: [{ ...pr, author: 'me' }] }) }), 'block')).toEqual([])
  })

  it('DCO repo with an unsigned commit', () => {
    const data: RepoData = { ...load('unovue/reka-ui'), has: { changesets: false, commitlint: true, dcoConfig: true, clabot: false } }
    expect(ids(analyze({ data, change: change({ base: 'v2' }) }), 'block')).toEqual(['commit.signoff'])
    const signed = [{ sha: 'a1b2c3d4e5', subject: 'fix(core): x', body: 'Signed-off-by: Me <me@example.com>' }]
    expect(ids(analyze({ data, change: change({ base: 'v2', commits: signed }) }), 'block')).toEqual([])
  })
})

describe('warnings', () => {
  const data = load('unovue/reka-ui')
  const now = Date.parse('2026-12-08T00:00:00Z')

  it('claim comment, recent only', () => {
    const comment = { author: 'other', body: "I'd like to work on this!", createdAt: '2026-12-07T10:00:00Z', association: 'NONE' }
    expect(ids(analyze({ data, change: change({ base: 'v2' }), issue: issue({ comments: [comment] }) }, now), 'warn')).toContain('issue.claimed')
    const stale = { ...comment, createdAt: '2026-09-01T10:00:00Z' }
    expect(ids(analyze({ data, change: change({ base: 'v2' }), issue: issue({ comments: [stale] }) }, now), 'warn')).not.toContain('issue.claimed')
  })

  it('title form, missing tests, oversized diff, lockfile', () => {
    const files = [
      { path: 'packages/core/src/index.ts', additions: 4000, deletions: 0 },
      { path: 'pnpm-lock.yaml', additions: 10, deletions: 10 },
    ]
    const report = analyze({ data, change: change({ base: 'v2', title: 'Fix the dialog', files }) })
    expect(ids(report, 'warn')).toEqual(expect.arrayContaining(['title.pattern', 'files.tests', 'files.size', 'files.unusual-paths']))
    expect(ids(analyze({ data, change: change({ base: 'v2', title: 'fix(Dialog): close on escape' }) }), 'warn')).toEqual([])
  })

  it('template sections and changeset', () => {
    const report = analyze({ data: load('langchain-ai/langchainjs'), change: change({ body: 'Fixes #1' }) })
    expect(ids(report, 'warn')).toContain('files.changeset')
    const withChangeset = change({ files: [...change().files, { path: '.changeset/calm-cats.md', additions: 5, deletions: 0 }] })
    expect(ids(analyze({ data: load('langchain-ai/langchainjs'), change: withChangeset }), 'warn')).not.toContain('files.changeset')

    const orca = analyze({ data: load('stablyai/orca'), change: change({ body: '## ELI5\nx\n## What Changed\ny\n## Why\nz\nFixes #1' }) })
    expect(orca.findings.find((f) => f.id === 'body.template')?.message).toMatch(/missing template sections: Linked Issue, Visual Proof/)
  })

  it('overlapping open PR, ignoring shared ground', () => {
    const pr = (number: number, files: string[]) => ({ number, title: 't', url: 'u', author: `user${number}`, headRefName: 'b', files })
    const mine = change({ base: 'v2', files: [{ path: 'src/a.ts', additions: 1, deletions: 1 }, { path: 'src/locales/en.json', additions: 1, deletions: 0 }] })
    const hot = [1, 2, 3, 4].map((n) => pr(n, ['src/locales/en.json']))
    expect(ids(analyze({ data, change: mine, openPRs: hot }), 'warn')).not.toContain('overlap.files')
    const report = analyze({ data, change: mine, openPRs: [...hot, pr(5, ['src/a.ts'])] })
    expect(report.findings.find((f) => f.id === 'overlap.files')?.message).toMatch(/^1 open PR also changes.*#5/)
  })
})

describe('repo and issue reports', () => {
  it('conventions', () => {
    const report = analyzeRepo(load('expo/expo'))
    expect(report.policy.aiLevel).toBe('human-voice')
    expect(report.conventions.titlePattern).toBe('[scope] Summary')
    expect(report.findings.map((f) => f.id)).toEqual(expect.arrayContaining(['commit.ai-trailer', 'body.issue-link', 'files.changeset']))
  })

  it('gates', () => {
    expect(readGates(load('stablyai/orca')).map((g) => g.command)).toContain('pnpm check:changed')
    expect(readGates(load('google-gemini/gemini-cli'))[0].command).toBe('npm run preflight')
  })

  it('issue', () => {
    const report = analyzeIssue(load('google-gemini/gemini-cli'), issue({ labels: ['status/need-triage'] }), 'me')
    expect(report.verdict).toBe('block')
    expect(report.findings.map((f) => f.id)).toContain('issue.label-gate')
  })
})

describe('helpers', () => {
  it('titleStyle', () => {
    expect(titleStyle('fix(css): keep url() (fix #1)')).toBe('conventional')
    expect(titleStyle('[router] Fix thing')).toBe('bracket')
    expect(titleStyle('Core: Fix thing')).toBe('prefix')
    expect(titleStyle('Fix thing')).toBe('plain')
    expect(titleStyle('🐛 fix(model): keep names apart')).toBe('conventional')
  })

  it('findIssueRef', () => {
    expect(findIssueRef('Fixes #42')).toBe(42)
    expect(findIssueRef('closes https://github.com/a/b/issues/7')).toBe(7)
    expect(findIssueRef('Refs #42')).toBe(42)
    expect(findIssueRef('Fixes #42, refs #1')).toBe(42)
    expect(findIssueRef('See PR 42')).toBeUndefined()
  })

  it('reads a local branch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-preflight-'))
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' })
    git('init', '-q', '-b', 'main')
    git('remote', 'add', 'upstream', 'https://github.com/owner/name.git')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('checkout', '-q', '-b', 'fix/x')
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
    git('commit', '-q', '-am', 'fix: add two', '-m', 'Co-Authored-By: Claude <noreply@anthropic.com>')
    const local = readLocalChange(dir, 'main')
    expect(local.branch).toBe('fix/x')
    expect(local.commits).toMatchObject([{ subject: 'fix: add two', body: 'Co-Authored-By: Claude <noreply@anthropic.com>' }])
    expect(local.files).toEqual([{ path: 'a.txt', additions: 1, deletions: 0 }])
    expect(remoteRepo(dir)).toBe('owner/name')
    expect(() => readLocalChange(dir, 'nope')).toThrow(/not found locally/)
  })
})
