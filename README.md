# pr-preflight

[![pr-preflight MCP server](https://glama.ai/mcp/servers/bbabi0901/pr-preflight/badges/score.svg)](https://glama.ai/mcp/servers/bbabi0901/pr-preflight)

**Check your PR against the repo's rules before you open it.** An MCP server and CLI for AI coding agents, and for people, who contribute to open source.

Your code can be right and the PR still gets closed: an AI `Co-authored-by` trailer the repo forbids, the wrong base branch, a missing changeset, a PR description the maintainers require a human to write, an issue someone else claimed an hour ago.

pr-preflight reads the upstream repo's contributing rules, its recently merged PRs and the current state of the issue, and compares them with **your actual branch**. It answers `pass`, `warn` or `block`, quotes the rule with file and line, and suggests the fix. It is read-only: it never commits, pushes or opens anything.

```console
$ pr-preflight --title "[router] Fix TabTrigger href after pushing a route outside tabs" --body "Fixes #54342"

pr-preflight  expo/expo  (base: main)

✗ BLOCK  policy.ai-level  (heuristic: read the quoted rule)
         This repo requires the PR description and comments to be written by a person.
         Do not open this PR yourself: hand the facts to a human to write and submit.
         CONTRIBUTING.md:66  "- Do not let an agent open issues or pull requests on its own. ..."
         https://github.com/expo/expo/blob/main/CONTRIBUTING.md#L66

✗ BLOCK  issue.open-prs
         Issue #54342 already has 1 open PR that will close it: #54969 by @imssurya.

! WARN   body.template
         The body does not use the PR template (.github/PULL_REQUEST_TEMPLATE).

! WARN   body.ai-disclosure  (heuristic: read the quoted rule)
         This repo asks contributors to say which AI tool was used, and the body does not mention one.
         CONTRIBUTING.md:64  "- Say which tool you used and what it did, in one line in `How`. ..."
         fix: Prepared with an AI coding agent (<tool name>) and reviewed before submission.

Merged outside PRs (last 30): median diff 162 lines · 80% change tests · titles `[scope] Summary` (100%)
AI policy: human-voice
Run before pushing: et check-packages · pnpm lint · pnpm format · pnpm typecheck · pnpm test

BLOCK  2 blocking · 2 warnings
```

That is real output, from a real branch, on 2026-12-08.

## Why

I run an agent that finds issues in open-source repos and fixes them. Where the repo's rules allow it, the agent opens the PR; where they require a person, it hands me the facts and I write and open it. Its log over three weeks and 26 repos:

| | |
|---|---|
| Repos whose rules require a person to write or open the PR | 11 of 26 |
| Finished fixes thrown away because someone else claimed the issue or had an open PR on the same code | 5 |
| Issues skipped for the same reason before any work started | 26 |
| PRs merged upstream | 3 |

None of the lost work was wrong code. Every one was a rule or a fact that sat in a `CONTRIBUTING.md`, a PR template or the issue timeline, and that nobody checked at the moment it mattered: right before submitting. The 25 GitHub repos from that log are this project's test fixtures.

## Install

Runs straight from this repo with `npx` (an npm release will follow). Requires Node 20+ and a GitHub token: `GITHUB_TOKEN`, `GH_TOKEN`, or a logged-in [`gh`](https://cli.github.com) CLI.

**Claude Code**

```sh
claude mcp add pr-preflight -- npx -y github:bbabi0901/pr-preflight mcp
```

**Cursor, Windsurf, Claude Desktop and other MCP clients**

```json
{
  "mcpServers": {
    "pr-preflight": {
      "command": "npx",
      "args": ["-y", "github:bbabi0901/pr-preflight", "mcp"],
      "env": { "GITHUB_TOKEN": "ghp_..." }
    }
  }
}
```

**CLI**

```sh
cd your-clone                     # branch checked out, upstream remote fetched
npx -y github:bbabi0901/pr-preflight --title "fix(css): keep url() in imports" --body-file pr.md
```

You can also browse the tools and try the server without installing it on its [Glama listing](https://glama.ai/mcp/servers/bbabi0901/pr-preflight).

## What it checks

| Check | Blocks or warns when | Source |
|---|---|---|
| `policy.ai-level` | the repo bans AI contributions, or requires human-written PR text and an agent is submitting | CONTRIBUTING, AI_POLICY, PR template |
| `policy.ai-rules` | the repo states limits on AI use that were not recognised as blocking: read the quoted passages | CONTRIBUTING, AI_POLICY, AGENTS.md |
| `policy.unread` | the repo keeps its rules somewhere this tool cannot read (a docs site, a book, a wiki) | CONTRIBUTING |
| `policy.agent-trap` | the title carries the marker the repo asks unattended agents to add ("add 🤖🤖🤖 to the title") | CONTRIBUTING |
| `commit.ai-trailer` | a commit has an AI `Co-authored-by` / "Generated with" line and the repo forbids it | commits, CONTRIBUTING |
| `commit.signoff` | the repo enforces the DCO and a commit has no `Signed-off-by` | commits, DCO config |
| `commit.convention` | the repo uses Conventional Commits and a subject does not | commits, commitlint |
| `title.pattern` | your title differs from the form most merged outside PRs use | merged PRs |
| `body.template` | sections of the PR template are missing | PR template |
| `body.issue-link` | a linked issue is required and the body references none | CONTRIBUTING, PR template |
| `body.ai-disclosure` | the repo asks which AI tool was used and the body does not say | CONTRIBUTING, PR template |
| `branch.base` | the PR targets a branch that is neither the default nor one the guide names, or the branch was cut from a different base | repo, CONTRIBUTING, local git |
| `files.changeset` | the repo uses changesets, outside PRs add one, yours does not | repo, merged PRs |
| `files.tests` | most merged outside PRs change a test file, yours does not | merged PRs |
| `files.size` | the diff is over 5x the median of merged outside PRs | merged PRs |
| `files.unusual-paths` | you touch a lockfile, CI config or generated file and outside PRs almost never do | merged PRs |
| `issue.label-gate` | the repo only takes PRs for issues with a certain label and yours lacks it | CONTRIBUTING, issue |
| `issue.claimed` | the issue is assigned to, or was recently claimed by, someone else | issue |
| `issue.open-prs` | the issue already has an open PR that closes it (block) or mentions it (warn) | issue timeline |
| `overlap.files` | (info only) another open PR changes the same files | open PRs |

It also lists the commands the repo's CI runs on pull requests (`pnpm lint`, `npm run preflight`, ...) so you can run them first. It does not run them.

**How rules are read.** Facts are computed: commits, diff, labels, assignees, merged-PR statistics. Rules written in prose are searched for in the repo's CONTRIBUTING, AI policy, PR template and AGENTS.md, in the organisation's `.github` defaults, and in files those documents link to. Patterns give a first reading (`policy.aiLevel`), every finding from them is marked `heuristic` with the quoted line and URL, and the report also returns the repo's own sentences about AI use (`aiPassages`) so that the agent, or you, reads the actual text and decides.

## Accuracy

Measured on 32 repos the patterns were never tuned on: the 4 most-starred active repos in each of Python, TypeScript, Rust, Go, C++ and Java, plus the 8 most-starred repos that have an `AI_POLICY.md`. Labels were made by reading each repo's documents without the tool. Everything is in [`eval/`](eval); `npm run eval` reproduces the table.

In 14 of the 32, an agent opening a PR with an agent-written description breaks the repo's rules.

| | v0.1.0 patterns alone | with `policy.ai-rules` and `aiPassages` |
|---|---|---|
| Blocked | 4 of 14 | 4 of 14 |
| Not blocked, but told to read the quoted rules | 0 | 8 |
| Passed silently | **10** | **2** |
| Warned on the 18 repos with no such rule | 1 | 6 |

The first column is the result that mattered: the patterns never blocked wrongly (4 of 4), and they missed most policies written in wording they had not seen (recall 29%). The fix was not more patterns. The tool had already found the right sentences in 8 of the 10 misses, so it now warns whenever a repo states limits on AI use that it could not classify, and hands over the sentences. That column was measured on the same 32 repos after the change, so treat it as a check of the mechanism, not as a second held-out result. The two that still pass silently keep the rule on a website (freeCodeCamp) or word it without mentioning AI (spring-boot: "descriptions ... written by and for humans").

Other rules on the same 32 repos:

| Rule | Precision | Recall |
|---|---|---|
| DCO sign-off required | 3/3 | 3/3 |
| AI disclosure required | 6/7 | 6/9 |
| CLA required | 5/6 | 5/8 |
| AI `Co-authored-by` forbidden | 3/4 | 3/5 |
| Linked issue required | no false alarms | 0/12 as "required"; 7/12 reported as "the template asks for one" |

So: **a block is reliable, a warning means read the quoted lines, and a pass means nothing was found, not that nothing is there.**

## MCP tools

| Tool | When | Input |
|---|---|---|
| `preflight` | right before opening a PR | `path`, optional `repo`, `base`, `title`, `body`, `issue`, `author` |
| `get_repo_conventions` | before starting work on a repo | `repo` |
| `check_issue` | before picking an issue, and again before submitting | `repo`, `issue` |

All three return the same structured report (`verdict`, `findings[]` with `evidence` and `fix`, `conventions`, `gates`) plus a text rendering. `author` is `"agent"` (default) or `"human"`: on repos that require human-written PR text, an agent is blocked and a human is only reminded.

## CLI

```
pr-preflight [path] [--repo owner/name] [--base branch] [--title text]
             [--body-file file] [--issue n] [--author agent|human] [--json] [--no-cache]
pr-preflight conventions <owner/name>
pr-preflight issue <owner/name> <n>
pr-preflight mcp
```

Exit codes: `0` pass, `2` warnings, `3` blocking, `1` error. That makes it usable as a gate, for example in a hook that runs before `gh pr create`.

`--repo` defaults to the clone's `upstream` remote, or to the parent of `origin` when `origin` is a fork. `--base` defaults to the upstream default branch; the diff is taken against `upstream/<base>`, so fetch it first.

GitHub responses are cached in `~/.cache/pr-preflight` (rules and merged-PR statistics for 6 hours, issue and open-PR state for 5 minutes).

## Limits

- GitHub only.
- Prose rules are matched in English, and the patterns miss wording they have not seen (see Accuracy).
- Rules on a website or wiki are not read; the report says so (`policy.unread`).
- Merged-PR conventions come from the 30 most recent merged PRs by outside contributors; overlap is checked against the 100 most recently updated open PRs.
- It does not judge whether your PR description "sounds like AI". Where a repo requires a human-written description, it tells you so and stops there.

## Related

[before-you-pr](https://github.com/b84330808/before-you-pr) answers "should I start on this issue?" in depth, including CLA terms and how merge-friendly a repo is. pr-preflight is about the other end: the branch you already have.

## Development

```sh
npm install
npm test          # runs against recorded repo data in fixtures/, no network
npm run record -- owner/name   # record a new fixture
```

## License

MIT
