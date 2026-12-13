import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

function timeout(f) {
  f.asked = false;
  const db = new DatabaseSync(f.dir + '/t3.sqlite');
  const ago = ms => new Date(Date.now() - ms).toISOString();
  const result = {
    outcome: 'waiting-owner', ended: '等常浩确认拆法', blockers: ['拆成了 3 步，等常浩看过拆法（没人答复）'],
    steps: ['改甲页', '改乙页', '改丙页'].map((title, i) => ({ n: i + 1, title, status: 'pending' })),
  };
  try {
    db.prepare("update workflow_runs set status='completed',started_at=?,ended_at=?,result_json=? where run_id='job'").run(ago(43_300_000), ago(0), JSON.stringify(result));
    db.prepare("update workflow_steps set status='completed',started_at=?,ended_at=? where run_id='job' and kind='ask'").run(ago(43_200_000), ago(0));
    db.prepare("update workflow_steps set started_at=?,ended_at=? where run_id='job' and kind='agent'").run(ago(43_300_000), ago(43_200_000));
  } finally { db.close(); }
}

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
test('在场超时仍能从待处理找回原计划，回到模版不会自行派单', { skip }, async t => {
  const f = await fakeWorkbench(t);
  timeout(f);
  const p = await openPage(t, { width: 1280, height: 800 });
  const pending = (await f.state()).waits.filter(w => w.workId === 'job');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].planOnly, true);
  await p.go(f.url + '#/job/report');
  await p.until('超时报告', () => p.has('[data-plan-setup]'));
  assert.match(await p.text('.rp-st'), /等你定/);
  assert.match((await p.text('.rp-fig')).replaceAll('\u00a0', ' '), /确认 0 次/);
  assert.doesNotMatch(await p.text('.rp-fig'), /720/);
  await p.click('#waitBtn');
  assert.equal(await p.run("document.querySelector('#waitAllRec').hidden"), true);
  await p.click('#waitBtn');
  await p.click('[data-plan-setup]');
  await p.until('回到分步推进', () => p.has('#s2.show .wfr[data-wf="task"][aria-checked=true]'));
  assert.equal(await p.text('#s2Task'), '三个页面都改一遍');
  assert.equal(await p.has('.mode-opt[data-m="on"][aria-checked=true]'), true);
  assert.equal(f.sent('start').length, 0);
  assert.equal(f.sent('signal').length, 0);
  assert.deepEqual(p.errors, []);
});
