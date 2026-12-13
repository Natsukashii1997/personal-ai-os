// 名册刷新后草稿原来的项目失效（被移出名册、改成禁写）：草稿留着，不替他改投别的项目，在场和托管都拦住；
// 他在项目弹层里明确选一个能写的项目才继续。真的 Chrome、真的工作台服务、临时名册、编的 T3，不碰真实名册和托管（#98）。
// 页面和工作台之间隔一层临时 HTTP 服务，记下页面真正发出的每个写请求：被后端 400/403 拒掉的也算发过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A、B 两个都能写的项目；B 和替身里的 personal-ai-os 同路径（服务端总会把它留在名册里）
const A = { id: 'alpha', name: 'Alpha', path: '/repo/alpha', github: 'o/alpha' };
const B = { id: 'beta', name: 'Beta', path: '/repo/paios', github: 'o/beta' };
const ISSUE = { repo: 'o/alpha', number: 123, title: '修好导出按钮', url: 'https://github.com/o/alpha/issues/123' };
const OLD_WORK = 'alpha-old';
const LOST = '原来的项目无法派单，请先核对项目名册';
const MODES = [['on', '在场'], ['host', '托管']];
const SCENES = [['被移出名册', [B]], ['改成禁写', [{ ...A, write_allowed: false }, B]]];
const roster = (w, list) => fs.writeFileSync(path.join(w.dir, 'projects.json'), JSON.stringify({ projects: list }));
const stored = (p, k) => p.run(`JSON.parse(localStorage.getItem('paios.${k}'))`);
// 换了名册以后等页面真的读到新名册（A 从弹层里没了）再往下点
const reload = async (w, p, list) => { roster(w, list); await p.refresh(); await p.until('读到新名册', async () => !await p.has(`#projList [data-path="${A.path}"]`)); };
// 编的 T3 里落下的写入：派单、排队、托管开关
const writes = w => w.log.filter(([k, key]) => k === 'start' || (k === 'set' && /^paios\/(queue|autoloop)/.test(key)));

// 转发到工作台的临时 HTTP 服务：每个非 GET 请求记下路径、项目、正文和工作台回的状态、错误
async function recorder(t, target) {
  const up = new URL(target), posts = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const fwd = http.request({ host: up.hostname, port: up.port, method: req.method, path: req.url, headers: req.headers }, r => {
        const out = [];
        r.on('data', c => out.push(c));
        r.on('end', () => {
          const reply = Buffer.concat(out);
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const json = b => { try { return JSON.parse(b.toString('utf8')); } catch { return null; } };
            const sent = json(body), got = json(reply);
            posts.push({ path: req.url, project: sent?.project ?? null, task: sent?.task ?? null, status: r.statusCode, error: got?.error?.message ?? null });
          }
          res.writeHead(r.statusCode, r.headers);
          res.end(reply);
        });
      });
      fwd.on('error', err => { res.writeHead(502); res.end(String(err)); });
      fwd.end(body);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  return { url: `http://127.0.0.1:${server.address().port}/`, posts };
}

async function open(t, list) {
  const w = await fakeWorkbench(t, { issues: [ISSUE], done: [{ id: OLD_WORK, project: A.path }] });
  const r = await recorder(t, w.url), p = await openPage(t);
  roster(w, list);
  await p.go(r.url);
  return { w, r, p };
}

// 从 TODO 推荐里选 A 的 #123，进设置页
async function pickTodo(p) {
  await p.click('.chip[data-k="0"]');
  await p.until('推荐里有 A 的待办', async () => (await p.text('#recs')).includes(ISSUE.title));
  await p.click('#recs .rec[data-j="0"]');
  assert.equal(await p.value('#ta'), ISSUE.title);
  assert.equal(await stored(p, 'project'), A.path);
  await p.click('#send');
  await p.until('设置页', () => p.has('#s2.show'));
}

const mode = async (p, m) => { await p.click(`.mode-opt[data-m="${m}"]`); await p.until(`切到${m}`, () => p.has(`.mode-opt[data-m="${m}"][aria-checked="true"]`)); };

// 点开始：页面一个写请求都不发（派单、托管排队、预检、托管开关），编的 T3 也没有写入，页面说原来的项目派不了
async function blocked(w, r, p, where) {
  const before = r.posts.length, t3 = writes(w).length;
  await p.run(`document.querySelector('#toast').textContent = ''`);
  await p.click('#start');
  await p.until(`${where}：点开始有回应`, async () => (await p.text('#toast')) === LOST || r.posts.length > before);
  await sleep(800);
  assert.deepEqual(r.posts.slice(before), [], `${where}：派单、托管排队、预检、托管开关都不能发请求`);
  assert.equal(await p.text('#toast'), LOST, `${where}：提示原来的项目派不了`);
  assert.equal(writes(w).length, t3, `${where}：编的 T3 里没有写入`);
  assert.ok(await p.has('#s2.show'), `${where}：停在设置页`);
}

for (const [scene, after] of SCENES) {
  for (const [m, M] of MODES) {
    test(`名册刷新后原项目${scene}，${M}：推荐草稿不改投 B，一个写请求都不发；刷新、重进照样拦`, { skip }, async t => {
      const { w, r, p } = await open(t, [A, B]);
      await pickTodo(p);
      const idea = await stored(p, 'idea');
      assert.match(idea.task, /#123/);

      await reload(w, p, after);
      await mode(p, m);
      await blocked(w, r, p, M);
      assert.equal(await p.text('#s2Task'), ISSUE.title, '设置页上的任务原样');
      assert.equal(await stored(p, 'project'), A.path, '存着的项目还是 A');
      assert.deepEqual(await stored(p, 'idea'), idea, '待办的完整说明原样留着');
      assert.equal(await stored(p, 'draft'), ISSUE.title);

      // 刷新页面直接回设置页
      await p.go(`${r.url}#/setup`);
      await p.until('刷新后回到设置页', () => p.has('#s2.show'));
      await mode(p, m);
      await blocked(w, r, p, `刷新后${M}`);

      // 回到首页再从顶上「模版」进来
      await p.go(r.url);
      assert.equal(await p.value('#ta'), ISSUE.title, '首页输入框里草稿还在');
      assert.equal(await p.text('#projName'), scene === '改成禁写' ? 'Alpha' : 'alpha', '项目按钮上还是原来的 A，没换成 B');
      await p.click('.steps [data-step="2"]');
      await p.until('重进设置页', () => p.has('#s2.show'));
      await mode(p, m);
      await blocked(w, r, p, `重进后${M}`);
      assert.equal(await stored(p, 'project'), A.path);
      assert.deepEqual(await stored(p, 'idea'), idea);
      assert.deepEqual(r.posts, [], '整个过程没有写请求');
      assert.deepEqual(p.errors, []);
    });

    // 之前选的是 B；A 失效后看着 A 的一件旧工程点顶上「模版」，草稿是 A 的正文，存下的项目也得是 A，刷新后不能带着 A 的正文发给 B
    test(`原项目${scene}后，从 A 的旧工程点「模版」，${M}：草稿存的项目是 A，刷新后也不发给之前选的 B`, { skip }, async t => {
      const { w, r, p } = await open(t, [A, B]);
      await p.click('#projBtn');
      await p.until('项目弹层', () => p.has('#projPop.show'));
      await p.click(`#projList [data-path="${B.path}"]`);
      assert.equal(await stored(p, 'project'), B.path);

      await reload(w, p, after);
      await p.go(`${r.url}#/${OLD_WORK}`);
      await p.until('打开 A 的旧工程', () => p.run(`!!document.querySelector('#s3.show, #s4.show')`));
      await p.click('.steps [data-step="2"]');
      await p.until('拿它当底稿进设置页', () => p.has('#s2.show'));
      const text = await stored(p, 'draft');
      assert.match(text, /给导出按钮加上进度/, '草稿是 A 那件工程的正文');
      assert.equal(await stored(p, 'project'), A.path, '存下的是草稿实际绑的 A，不是之前选的 B');
      await mode(p, m);
      await blocked(w, r, p, `模版里${M}`);

      await p.go(`${r.url}#/setup`);
      await p.until('刷新后回到设置页', () => p.has('#s2.show'));
      await mode(p, m);
      await blocked(w, r, p, `刷新后${M}`);
      assert.equal(await stored(p, 'project'), A.path);
      assert.equal(await stored(p, 'draft'), text);
      assert.deepEqual(r.posts, [], '整个过程没有写请求');
      assert.deepEqual(p.errors, []);
    });

    // 每个模式一份新的工作台：同一份保留下来的推荐草稿，明确选 B 以后发给 B，正文就是草稿的完整说明
    test(`原项目${scene}后在弹层明确选 B，${M}：同一份保留草稿发给 B，正文完整一致`, { skip }, async t => {
      const { w, r, p } = await open(t, [A, B]);
      await pickTodo(p);
      const idea = await stored(p, 'idea');
      await reload(w, p, after);

      await p.go(r.url);
      await p.click('#projBtn');
      await p.until('项目弹层', () => p.has('#projPop.show'));
      assert.ok(!await p.has(`#projList [data-path="${A.path}"]`), '弹层里没有派不了的 A');
      await p.click(`#projList [data-path="${B.path}"]`);
      assert.equal(await stored(p, 'project'), B.path);
      assert.equal(await p.value('#ta'), ISSUE.title, '换项目不动草稿');
      assert.deepEqual(await stored(p, 'idea'), idea);
      await p.click('#send');
      await p.until('设置页', () => p.has('#s2.show'));
      await mode(p, m);
      await p.click('#start');
      const api = m === 'host' ? '/api/host' : '/api/dispatch';
      await p.until(`${M}请求发出并有回答`, async () => r.posts.some(x => x.path === api));
      const sent = r.posts.filter(x => x.project !== null);
      assert.deepEqual(sent, [{ path: api, project: B.path, task: idea.task, status: 201, error: null }], '只发了一件，项目是 B，正文是草稿的完整说明');
      if (m === 'host') {
        await p.until('排进托管', () => p.has('.exec-pill.queue'));
        const queued = w.sent('set').filter(([, k]) => k.startsWith('paios/queue/')).map(x => x[2]);
        assert.deepEqual(queued.map(q => [q.project, q.task]), [[B.path, idea.task]]);
      } else {
        await p.until('在场派出', () => w.sent('start').some(([, wf]) => wf === 'paios-dev'));
        const dev = w.sent('start').filter(([, wf]) => wf === 'paios-dev').map(x => x[2]);
        assert.deepEqual(dev.map(x => [x.project, x.task]), [[B.path, idea.task]]);
      }
      assert.deepEqual(p.errors, []);
    });
  }
}

test('名册刷新后原项目被移出：自己写的普通草稿同样不改投，在场托管都拦住；点新建丢掉草稿后换成第一个能写的', { skip }, async t => {
  const { w, r, p } = await open(t, [B, A]);
  await p.click('#projBtn');
  await p.click(`#projList [data-path="${A.path}"]`);
  await p.click('#ta');
  await p.type('普通草稿：整理 Alpha 的导出');
  await p.click('#send');
  await p.until('设置页', () => p.has('#s2.show'));
  await reload(w, p, [B]);
  await mode(p, 'on');
  await blocked(w, r, p, '在场');
  await mode(p, 'host');
  await blocked(w, r, p, '托管');
  assert.equal(await stored(p, 'project'), A.path);
  assert.equal(await stored(p, 'draft'), '普通草稿：整理 Alpha 的导出');
  // 他自己点「新建」丢掉草稿：和刷新页面一样换成第一个能写的
  await p.click('#navNew');
  await p.until('新建以后换成第一个能写的', async () => (await p.text('#projName')) === 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  assert.deepEqual(r.posts, []);
  assert.deepEqual(p.errors, []);
});

test('没有草稿：头一次进来默认第一个能写的项目；存着的项目失效也照旧换成第一个能写的', { skip }, async t => {
  const { w, p } = await open(t, [{ ...A, write_allowed: false }, B, { id: 'gamma', name: 'Gamma', path: '/repo/gamma' }]);
  assert.equal(await p.text('#projName'), 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  await p.click('#projBtn');
  await p.click('#projList [data-path="/repo/gamma"]');
  await reload(w, p, [B]);
  await p.until('换成第一个能写的', async () => (await p.text('#projName')) === 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  assert.deepEqual(p.errors, []);
});

// 同一项目同一件任务后台会去重，在场和托管各用一份新的工作台
for (const [m, M] of MODES) {
  test(`原项目一直能写：推荐草稿${M}照常派给 A，正文是待办的完整说明`, { skip }, async t => {
    const { w, r, p } = await open(t, [A, B]);
    await pickTodo(p);
    const task = (await stored(p, 'idea')).task;
    await mode(p, m);
    await p.click('#start');
    const api = m === 'host' ? '/api/host' : '/api/dispatch';
    await p.until(`${M}请求发出并有回答`, async () => r.posts.some(x => x.path === api));
    assert.deepEqual(r.posts.filter(x => x.project !== null), [{ path: api, project: A.path, task, status: 201, error: null }]);
    if (m === 'host') {
      await p.until('排进托管', () => p.has('.exec-pill.queue'));
      const [queued] = w.sent('set').filter(([, k]) => k.startsWith('paios/queue/')).map(x => x[2]);
      assert.deepEqual([queued.project, queued.task], [A.path, task]);
      assert.equal(w.store.get('paios/autoloop').on, true, '托管开关照常打开');
    } else {
      await p.until('在场派出', () => w.sent('start').some(([, wf]) => wf === 'paios-dev'));
      const [, , input] = w.sent('start').find(([, wf]) => wf === 'paios-dev');
      assert.deepEqual([input.project, input.task], [A.path, task]);
    }
    assert.deepEqual(p.errors, []);
  });
}
