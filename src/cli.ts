#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { formatReport } from './format.ts'
import { settings } from './github.ts'
import { checkIssue, getRepoConventions, preflight } from './index.ts'
import type { Report } from './types.ts'

const HELP = `pr-preflight: check a PR against the repo's rules before you open it.

Usage
  pr-preflight [path] [--repo owner/name] [--base branch] [--title text]
               [--body-file file] [--issue n] [--author agent|human]
  pr-preflight conventions <owner/name>     rules, merged-PR conventions and gates of a repo
  pr-preflight issue <owner/name> <n>       is this issue free to work on?
  pr-preflight mcp                          start the MCP server (stdio)

Options
  --json       print the report as JSON
  --no-cache   ignore cached GitHub data

Exit codes: 0 pass, 2 warnings, 3 blocking, 1 error.
Auth: GITHUB_TOKEN, GH_TOKEN, or a logged-in gh CLI.`

const EXIT = { pass: 0, warn: 2, block: 3 }

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      base: { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
      'body-file': { type: 'string' },
      issue: { type: 'string' },
      author: { type: 'string' },
      json: { type: 'boolean' },
      'no-cache': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(HELP)
    return 0
  }
  if (positionals[0] === 'mcp') {
    await (await import('./mcp.ts')).serve()
    return -1
  }
  settings.noCache = !!values['no-cache']
  if (values.author && values.author !== 'agent' && values.author !== 'human') throw new Error('--author must be "agent" or "human".')
  const author = values.author as 'agent' | 'human' | undefined

  let report: Report
  let heading: string | undefined
  if (positionals[0] === 'conventions') {
    if (!positionals[1]) throw new Error('Usage: pr-preflight conventions <owner/name>')
    report = await getRepoConventions(positionals[1], author)
  } else if (positionals[0] === 'issue') {
    const number = Number(positionals[2])
    if (!positionals[1] || !Number.isInteger(number)) throw new Error('Usage: pr-preflight issue <owner/name> <n>')
    report = await checkIssue(positionals[1], number, author)
    heading = `${report.repo}#${number}`
  } else {
    const body = values['body-file'] ? readFileSync(values['body-file'], 'utf8') : values.body
    report = await preflight({
      path: resolve(positionals[0] ?? '.'),
      repo: values.repo,
      base: values.base,
      title: values.title,
      body,
      issue: values.issue ? Number(values.issue) : undefined,
      author,
    })
  }
  console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report, heading))
  return EXIT[report.verdict]
}

main().then(
  (code) => {
    if (code >= 0) process.exitCode = code
  },
  (error: Error) => {
    console.error(`pr-preflight: ${error.message}`)
    process.exitCode = 1
  },
)
