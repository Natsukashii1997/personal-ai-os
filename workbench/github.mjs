// 从 GitHub 现查 PR：改了多少、检查过没过、合没合、合进去的提交在主干上的检查。查不到就是 null，页面写「没查到」，不拿别处的数顶。
import { execFile } from 'node:child_process';
import { parsePrUrl } from '../scripts/paios-lib.mjs';

const TTL_OPEN = 60_000;
const TTL_FAIL = 60_000;

const runGh = args => new Promise((resolve, reject) => {
  execFile('gh', args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

const FRAGMENT = `state title mergedAt headRefName additions deletions changedFiles
  mergeCommit { statusCheckRollup { state } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes { ... on CheckRun { conclusion } ... on StatusContext { state } } } } } } }`;
const passing = s => (s === 'SUCCESS' ? 'passing' : s === 'PENDING' || s === 'EXPECTED' ? 'pending' : s ? 'failing' : null);

export function parsePr(node) {
  if (!node) return null;
  const roll = node.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const all = roll?.contexts?.nodes ?? [];
  return {
    state: node.state, title: node.title, mergedAt: node.mergedAt ?? null, head: node.headRefName ?? null, additions: node.additions, deletions: node.deletions, files: node.changedFiles,
    checks: all.length ? { pass: all.filter(c => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? c.state)).length, total: all.length, state: passing(roll.state) } : null,
    main: passing(node.mergeCommit?.statusCheckRollup?.state),
  };
}

export function createGithub({ gh = runGh, now = Date.now } = {}) {
  const cache = new Map();
  const done = p => p?.state === 'CLOSED' || (p?.state === 'MERGED' && p.main && p.main !== 'pending');
  return {
    // 一次问完一批 PR；已经合并且主干检查有结果的不再问
    async prs(urls) {
      const want = [...new Set(urls.map(u => String(u).toLowerCase()))];
      const ask = want.filter(u => { const c = cache.get(u); return parsePrUrl(u) && !(c && (done(c.pr) || now() < c.until)); });
      if (ask.length) {
        const body = ask.map((u, i) => { const m = parsePrUrl(u), [owner, name] = m.full.split('/'); return `p${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { pullRequest(number: ${m.num}) { ${FRAGMENT} } }`; });
        let data = null;
        try { data = JSON.parse(await gh(['api', 'graphql', '-f', `query={ ${body.join(' ')} }`])).data; } catch { data = null; }
        ask.forEach((u, i) => {
          const pr = parsePr(data?.[`p${i}`]?.pullRequest);
          // 这次没查到：有旧的先用旧的，一分钟后再问
          cache.set(u, { pr: pr ?? cache.get(u)?.pr ?? null, until: now() + (pr ? TTL_OPEN : TTL_FAIL) });
        });
      }
      return Object.fromEntries(want.map(u => [u, cache.get(u)?.pr]).filter(([, p]) => p));
    },
    // 「可以交给 AI」的待办：各项目 ready-for-agent 的
    async issues(repos) {
      if (!repos.length) return [];
      const q = `${repos.map(r => `repo:${r}`).join(' ')} is:issue is:open label:ready-for-agent sort:updated-desc`;
      const data = JSON.parse(await gh(['api', 'graphql', '-f', `q=${q}`, '-f', 'query=query($q: String!) { search(query: $q, type: ISSUE, first: 20) { nodes { ... on Issue { number title url repository { nameWithOwner } } } } }'])).data;
      return data.search.nodes.filter(n => n?.number).map(n => ({ number: n.number, title: n.title, url: n.url, repo: n.repository.nameWithOwner }));
    },
  };
}
