import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const settings = { noCache: false }

let token: string | undefined

function getToken(): string {
  if (token !== undefined) return token
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
  if (!token) {
    try {
      token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      token = ''
    }
  }
  if (!token) throw new Error('No GitHub token. Set GITHUB_TOKEN or GH_TOKEN, or run `gh auth login`.')
  return token
}

/** Short, non-reversible id of the current token, for cache keys that depend on who is asking. */
export function tokenId(): string {
  return createHash('sha1').update(getToken()).digest('hex').slice(0, 8)
}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${getToken()}`, 'content-type': 'application/json', 'user-agent': 'pr-preflight' },
    body: JSON.stringify({ query, variables }),
  })
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const json = (await res.json()) as { data?: T; errors?: { message: string; type?: string }[] }
  // Partial data with NOT_FOUND on optional objects is fine; anything else is a real failure.
  const fatal = json.errors?.filter((e) => e.type !== 'NOT_FOUND')
  if (fatal?.length || !json.data) throw new Error(`GitHub API: ${(fatal?.length ? fatal : json.errors)?.[0]?.message ?? 'no data'}`)
  return json.data
}

export async function rest<T>(path: string): Promise<T> {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${getToken()}`, accept: 'application/vnd.github+json', 'user-agent': 'pr-preflight' },
  })
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return (await res.json()) as T
}

const HOUR = 3_600_000
export const TTL = { rules: 6 * HOUR, live: 5 * 60_000 }

function cacheDir(): string {
  return process.env.PR_PREFLIGHT_CACHE_DIR || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'pr-preflight')
}

export async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const file = join(cacheDir(), createHash('sha1').update(key).digest('hex') + '.json')
  if (!settings.noCache) {
    try {
      const hit = JSON.parse(readFileSync(file, 'utf8')) as { at: number; value: T }
      if (Date.now() - hit.at < ttl) return hit.value
    } catch {
      // miss
    }
  }
  const value = await load()
  try {
    mkdirSync(cacheDir(), { recursive: true })
    writeFileSync(file, JSON.stringify({ at: Date.now(), value }))
  } catch {
    // an unwritable cache dir must not fail the check
  }
  return value
}
