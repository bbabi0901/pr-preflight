import { cached, gql, tokenId, TTL } from './github.ts'
import type { Doc, IssueData, LinkedPR, OpenPR, RepoData, SamplePR } from './types.ts'

type Entry = { name: string; type: string }
type Tree = { entries?: Entry[] } | null

const RULE_DOC = /^(contributing(\.md|\.mdx|\.rst|\.txt)?|ai[_-]?policy\.md|agents\.md|commit-convention\.md)$/i
const PR_TEMPLATE = /^pull_request_template(\.md|\.txt)?$/i
const COMMITLINT = /^(commitlint\.config\.\w+|\.commitlintrc(\.\w+)?)$/

function split(repo: string): { o: string; n: string } {
  const [o, n] = repo.split('/')
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`Expected owner/name, got "${repo}"`)
  return { o, n }
}

async function readBlobs(repo: string, paths: string[]): Promise<Doc[]> {
  if (!paths.length) return []
  const fields = paths.map((_, i) => `f${i}: object(expression: $p${i}) { ... on Blob { text } }`).join('\n')
  const vars = paths.map((_, i) => `$p${i}: String!`).join(', ')
  const variables: Record<string, string> = { ...split(repo) }
  paths.forEach((p, i) => (variables[`p${i}`] = `HEAD:${p}`))
  const data = await gql<{ repository: Record<string, { text?: string | null } | null> }>(
    `query($o: String!, $n: String!, ${vars}) { repository(owner: $o, name: $n) { ${fields} } }`,
    variables,
  )
  return paths.flatMap((path, i) => {
    const text = data.repository[`f${i}`]?.text
    return text ? [{ path, text }] : []
  })
}

async function fetchSample(repo: string): Promise<SamplePR[]> {
  const sample: SamplePR[] = []
  let cursor: string | null = null
  // ponytail: looks at the 150 most recently updated merged PRs at most; repos where outsiders merge rarely get a smaller sample.
  for (let page = 0; page < 3 && sample.length < 30; page++) {
    const data: {
      repository: {
        pullRequests: {
          pageInfo: { endCursor: string | null; hasNextPage: boolean }
          nodes: {
            number: number
            title: string
            additions: number
            deletions: number
            authorAssociation: string
            author: { login: string; __typename: string } | null
            files: { nodes: { path: string }[] } | null
          }[]
        }
      }
    } = await gql(
      `query($o: String!, $n: String!, $c: String) { repository(owner: $o, name: $n) {
        pullRequests(states: MERGED, first: 50, after: $c, orderBy: { field: UPDATED_AT, direction: DESC }) {
          pageInfo { endCursor hasNextPage }
          nodes { number title additions deletions authorAssociation author { login __typename } files(first: 50) { nodes { path } } }
        } } }`,
      { ...split(repo), c: cursor },
    )
    const prs = data.repository.pullRequests
    for (const pr of prs.nodes) {
      const bot = !pr.author || pr.author.__typename === 'Bot' || pr.author.login.endsWith('[bot]')
      if (bot || ['MEMBER', 'OWNER', 'COLLABORATOR'].includes(pr.authorAssociation)) continue
      sample.push({
        number: pr.number,
        title: pr.title,
        additions: pr.additions,
        deletions: pr.deletions,
        files: pr.files?.nodes.map((f) => f.path) ?? [],
      })
    }
    if (!prs.pageInfo.hasNextPage) break
    cursor = prs.pageInfo.endCursor
  }
  return sample.slice(0, 30)
}

export function collectRepo(repo: string): Promise<RepoData> {
  return cached(`repo:${repo}`, TTL.rules, async () => {
    const tree = '... on Tree { entries { name type } }'
    const data = await gql<{
      repository: {
        defaultBranchRef: { name: string } | null
        root: Tree
        gh: Tree
        docs: Tree
        tpl: Tree
        wf: Tree
        changeset: { byteSize?: number } | null
      } | null
    }>(
      `query($o: String!, $n: String!) { repository(owner: $o, name: $n) {
        defaultBranchRef { name }
        root: object(expression: "HEAD:") { ${tree} }
        gh: object(expression: "HEAD:.github") { ${tree} }
        docs: object(expression: "HEAD:docs") { ${tree} }
        tpl: object(expression: "HEAD:.github/PULL_REQUEST_TEMPLATE") { ${tree} }
        wf: object(expression: "HEAD:.github/workflows") { ${tree} }
        changeset: object(expression: "HEAD:.changeset/config.json") { ... on Blob { byteSize } }
      } }`,
      split(repo),
    )
    const r = data.repository
    if (!r?.defaultBranchRef) throw new Error(`Repository ${repo} not found or empty.`)

    const names = (t: Tree) => (t?.entries ?? []).filter((e) => e.type === 'blob').map((e) => e.name)
    const dirs: [string, string[]][] = [
      ['', names(r.root)],
      ['.github/', names(r.gh)],
      ['docs/', names(r.docs)],
    ]
    const docPaths = dirs.flatMap(([dir, list]) => list.filter((n) => RULE_DOC.test(n)).map((n) => dir + n))
    const tplPaths = [
      ...dirs.flatMap(([dir, list]) => list.filter((n) => PR_TEMPLATE.test(n)).map((n) => dir + n)),
      ...names(r.tpl).filter((n) => /\.md$/i.test(n)).slice(0, 3).map((n) => `.github/PULL_REQUEST_TEMPLATE/${n}`),
    ]
    // ponytail: first 12 workflow files only; enough to find the PR gates in every repo tried so far.
    const wfPaths = names(r.wf).filter((n) => /\.ya?ml$/.test(n)).slice(0, 12).map((n) => `.github/workflows/${n}`)
    const hasPkg = names(r.root).includes('package.json')

    const [blobs, sample] = await Promise.all([
      readBlobs(repo, [...docPaths, ...tplPaths, ...wfPaths, ...(hasPkg ? ['package.json'] : [])]),
      fetchSample(repo),
    ])
    const pick = (paths: string[]) => blobs.filter((b) => paths.includes(b.path))

    return {
      repo,
      defaultBranch: r.defaultBranchRef.name,
      docs: pick(docPaths),
      prTemplates: pick(tplPaths),
      workflows: pick(wfPaths),
      packageJson: blobs.find((b) => b.path === 'package.json')?.text,
      has: {
        changesets: !!r.changeset,
        commitlint: names(r.root).some((n) => COMMITLINT.test(n)),
        dcoConfig: names(r.gh).some((n) => /^dco\.ya?ml$/i.test(n)),
        clabot: names(r.root).includes('.clabot'),
      },
      sample,
    }
  })
}

type PRNode = { number: number; title: string; url: string; state: string; author: { login: string } | null; headRefName: string; repository?: { nameWithOwner: string } }

function toLinked(pr: PRNode): LinkedPR {
  return { number: pr.number, title: pr.title, url: pr.url, author: pr.author?.login ?? 'ghost', headRefName: pr.headRefName }
}

/** Returns null when the number is not an issue (for example a PR number). */
export function collectIssue(repo: string, number: number): Promise<IssueData | null> {
  return cached(`issue:${repo}#${number}`, TTL.live, async () => {
    const pr = 'number title url state author { login } headRefName repository { nameWithOwner }'
    const data = await gql<{
      repository: {
        issue: {
          number: number
          title: string
          state: string
          author: { login: string } | null
          labels: { nodes: { name: string }[] }
          assignees: { nodes: { login: string }[] }
          comments: { nodes: { author: { login: string } | null; body: string; createdAt: string; authorAssociation: string }[] }
          timelineItems: { nodes: ({ willCloseTarget?: boolean; source?: Partial<PRNode>; subject?: Partial<PRNode> } | null)[] }
        } | null
      }
    }>(
      `query($o: String!, $n: String!, $i: Int!) { repository(owner: $o, name: $n) { issue(number: $i) {
        number title state author { login }
        labels(first: 30) { nodes { name } }
        assignees(first: 10) { nodes { login } }
        comments(last: 50) { nodes { author { login } body createdAt authorAssociation } }
        timelineItems(itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT], first: 100) { nodes {
          ... on CrossReferencedEvent { willCloseTarget source { ... on PullRequest { ${pr} } } }
          ... on ConnectedEvent { subject { ... on PullRequest { ${pr} } } }
        } }
      } } }`,
      { ...split(repo), i: number },
    )
    const issue = data.repository.issue
    if (!issue) return null
    const open = new Map<number, LinkedPR>()
    for (const item of issue.timelineItems.nodes) {
      const linked = item?.source ?? item?.subject
      if (!linked?.number || linked.state !== 'OPEN' || linked.repository?.nameWithOwner.toLowerCase() !== repo.toLowerCase()) continue
      const closes = !!item?.subject || !!item?.willCloseTarget || !!open.get(linked.number)?.closes
      open.set(linked.number, { ...toLinked(linked as PRNode), closes })
    }
    return {
      number: issue.number,
      title: issue.title,
      state: issue.state,
      author: issue.author?.login ?? 'ghost',
      labels: issue.labels.nodes.map((l) => l.name),
      assignees: issue.assignees.nodes.map((a) => a.login),
      comments: issue.comments.nodes.map((c) => ({
        author: c.author?.login ?? 'ghost',
        body: c.body,
        createdAt: c.createdAt,
        association: c.authorAssociation,
      })),
      openPRs: [...open.values()],
    }
  })
}

export function collectOpenPRs(repo: string): Promise<OpenPR[]> {
  return cached(`open:${repo}`, TTL.live, async () => {
    const out: OpenPR[] = []
    let cursor: string | null = null
    // ponytail: 100 most recently updated open PRs, first 100 files each. Older or larger PRs are not compared.
    for (let page = 0; page < 2; page++) {
      const data: {
        repository: {
          pullRequests: {
            pageInfo: { endCursor: string | null; hasNextPage: boolean }
            nodes: (PRNode & { files: { nodes: { path: string }[] } | null })[]
          }
        }
      } = await gql(
        `query($o: String!, $n: String!, $c: String) { repository(owner: $o, name: $n) {
          pullRequests(states: OPEN, first: 50, after: $c, orderBy: { field: UPDATED_AT, direction: DESC }) {
            pageInfo { endCursor hasNextPage }
            nodes { number title url state author { login } headRefName files(first: 100) { nodes { path } } }
          } } }`,
        { ...split(repo), c: cursor },
      )
      const prs = data.repository.pullRequests
      for (const node of prs.nodes) out.push({ ...toLinked(node), files: node.files?.nodes.map((f) => f.path) ?? [] })
      if (!prs.pageInfo.hasNextPage) break
      cursor = prs.pageInfo.endCursor
    }
    return out
  })
}

export function viewerLogin(): Promise<string> {
  // Keyed by token: the same machine may switch between GitHub accounts.
  return cached(`viewer:${tokenId()}`, TTL.rules, async () => (await gql<{ viewer: { login: string } }>('query { viewer { login } }')).viewer.login)
}

/** If `repo` is a fork, returns the repo it was forked from. */
export function resolveUpstream(repo: string): Promise<string> {
  return cached(`upstream:${repo}`, TTL.rules, async () => {
    const data = await gql<{ repository: { parent: { nameWithOwner: string } | null } | null }>(
      'query($o: String!, $n: String!) { repository(owner: $o, name: $n) { parent { nameWithOwner } } }',
      split(repo),
    )
    return data.repository?.parent?.nameWithOwner ?? repo
  })
}
