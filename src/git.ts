import { execFileSync } from 'node:child_process'
import type { Change } from './types.ts'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trimEnd()
}

function tryGit(cwd: string, ...args: string[]): string | undefined {
  try {
    return git(cwd, ...args)
  } catch {
    return undefined
  }
}

export function assertRepo(cwd: string): void {
  if (tryGit(cwd, 'rev-parse', '--is-inside-work-tree') !== 'true') throw new Error(`${cwd} is not a git repository.`)
}

/** `owner/name` of the `upstream` remote, or `origin` when there is none. */
export function remoteRepo(cwd: string): string | undefined {
  const url = tryGit(cwd, 'remote', 'get-url', 'upstream') ?? tryGit(cwd, 'remote', 'get-url', 'origin')
  return url && /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1]
}

/** Reads the commits and diff between `base` and HEAD. `base` is a branch name on the upstream repo. */
export function readLocalChange(cwd: string, base: string): Pick<Change, 'branch' | 'commits' | 'files'> {
  assertRepo(cwd)
  const ref = [`upstream/${base}`, `origin/${base}`, base].find((r) => tryGit(cwd, 'rev-parse', '--verify', '--quiet', `${r}^{commit}`) !== undefined)
  if (!ref) throw new Error(`Base branch "${base}" not found locally. Run \`git fetch upstream ${base}\` (or origin) first.`)

  const log = git(cwd, 'log', '--format=%H%x1f%s%x1f%b%x1e', `${ref}..HEAD`)
  const commits = log
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, subject, body = ''] = entry.split('\x1f')
      return { sha, subject, body }
    })
  // Three dots: only what this branch added since it forked, not what the base gained meanwhile.
  const files = git(cwd, 'diff', '--numstat', `${ref}...HEAD`)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, deleted, path] = line.split('\t')
      return { path, additions: Number(added) || 0, deletions: Number(deleted) || 0 }
    })
  return { branch: git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), commits, files }
}
