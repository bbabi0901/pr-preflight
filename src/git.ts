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

/** Reads the commits and diff between `base` and HEAD. `base` is a branch name on `repo`. */
export function readLocalChange(cwd: string, base: string, repo?: string): Pick<Change, 'branch' | 'commits' | 'files'> & { baseRef: string; baseIsUpstream: boolean } {
  assertRepo(cwd)
  // Prefer the remote that actually points at the target repo: a fork's own `origin/<base>` is usually stale.
  const remotes = (tryGit(cwd, 'remote', '-v') ?? '').split('\n').map((line) => line.split(/\s+/))
  const target = repo && remotes.find(([, url]) => new RegExp(`github\\.com[:/]${repo.replace(/[.]/g, '\\.')}(\\.git)?/?$`, 'i').test(url ?? ''))?.[0]
  const candidates = [...(target ? [`${target}/${base}`] : []), `upstream/${base}`, `origin/${base}`, base]
  const ref = candidates.find((r) => tryGit(cwd, 'rev-parse', '--verify', '--quiet', `${r}^{commit}`) !== undefined)
  if (!ref) throw new Error(`Base branch "${base}" not found locally. Run \`git fetch upstream ${base}\` (or origin) first.`)
  if (tryGit(cwd, 'merge-base', ref, 'HEAD') === undefined) {
    throw new Error(`No common history between ${ref} and HEAD. If this is a shallow clone, run \`git fetch --unshallow\`.`)
  }

  const log = git(cwd, 'log', '--format=%H%x1f%s%x1f%b%x1e', `${ref}..HEAD`)
  const commits = log
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, subject, body = ''] = entry.split('\x1f')
      return { sha, subject, body }
    })
  // Three dots: only what this branch added since it forked. -z and --no-renames keep paths literal.
  const files = git(cwd, 'diff', '--numstat', '-z', '--no-renames', `${ref}...HEAD`)
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [added, deleted, path] = line.split('\t')
      return { path, additions: Number(added) || 0, deletions: Number(deleted) || 0 }
    })
  return {
    branch: git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'),
    commits,
    files,
    baseRef: ref,
    baseIsUpstream: !repo || ref === `${target}/${base}` || ref === `upstream/${base}`,
  }
}

/**
 * A branch cut from `next` and compared against `main` shows hundreds of foreign commits.
 * Returns the remote branch HEAD is much closer to than `baseRef`, if there is one.
 */
export function nearerBase(cwd: string, baseRef: string): { branch: string; ahead: number; baseAhead: number } | undefined {
  const remote = baseRef.includes('/') ? baseRef.slice(0, baseRef.indexOf('/')) : undefined
  if (!remote) return undefined
  const count = (ref: string) => Number(tryGit(cwd, 'rev-list', '--count', `${ref}..HEAD`) ?? NaN)
  const baseAhead = count(baseRef)
  // ponytail: looks at 40 remote-tracking branches, plain names (next, dev, v1.x) before topic branches (feat/x).
  const refs = (tryGit(cwd, 'for-each-ref', '--format=%(refname:short)', `refs/remotes/${remote}`) ?? '')
    .split('\n')
    .filter((r) => r && r !== baseRef && !r.endsWith('/HEAD') && r !== remote)
    .sort((a, b) => a.split('/').length - b.split('/').length)
    .slice(0, 40)
  let best: { branch: string; ahead: number } | undefined
  for (const ref of refs) {
    const ahead = count(ref)
    if (ahead > 0 && (!best || ahead < best.ahead)) best = { branch: ref.slice(remote.length + 1), ahead }
  }
  return best && baseAhead - best.ahead >= 5 && best.ahead * 2 <= baseAhead ? { ...best, baseAhead } : undefined
}
