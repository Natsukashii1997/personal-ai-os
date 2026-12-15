// 动态内容只放在文本节点，不能引入依赖浏览器的界面脚本。
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const trackName = { flow: '工作流', host: '托管' };
const workflow = { dev: '一次做完', task: '分步推进', thinking: '思维评审' };
const mode = { mixed: '中途交接', night: '夜班', host: '托管', on: '在场' };
const provider = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', unknown: '待核对' };
function scopeLabel(s) {
  const version = /^第 [1-9]\d* 版$/.test(s.version) ? '个人版本' + s.version : s.version;
  return [workflow[s.kind], version, '工作流版本 ' + s.engine, mode[s.host],
    s.childEngines?.length ? '子工作流版本 ' + s.childEngines.join('、') : '',
    s.preferred && '首选 ' + provider[s.preferred], s.project?.slice(0, 10)].filter(Boolean).join(' · ');
}
function actual(x) {
  if (!x.items) return '';
  const names = x.implementers.map(key => provider[key]).join('、');
  return names ? '，实际执行方 ' + names : '，未见执行方启动记录';
}
const refs = c => c.items?.filter(i => i.pr).map(i => '#' + i.pr).join('、') || c.goal.slice(0, 12);
function observation(c, x) {
  if (c.rule === 'stop') {
    const actions = x.changes.map(h => h.action).join('、') || '无中途交接';
    return actions + '，实际答复 ' + x.answers + ' 次。停点是否可避免待核对。';
  }
  if (c.rule === 'rework') {
    const clues = { original: '原验收遗漏', introduced: '返修新增', environment: '环境', unknown: '未分清' };
    const counts = Object.entries(clues).map(([key, name]) => name + ' ' + x.returns.filter(s => s.clue === key).length);
    const resumed = x.returns.filter(r => r.resumed).length;
    return '其中 ' + resumed + ' 次退回发生在续办。文字线索（未证实）为' + counts.join('、') + '。';
  }
  if (c.rule === 'checks') {
    const t = x.checks;
    const ms = v => v === null ? '未知' : v + ' 毫秒';
    return '未知 ' + t.unknown + ' 次，等待跨度 ' + ms(t.waitMs) + '，查询 ' + ms(t.queryMs) + '，设备休眠和实际检查时长未知。';
  }
  if (c.rule === 'blocked') return (x.blocks.some(b => b.clue === 'quota') ? '有额度提示' : '原因待查') + '，没有据此重派。';
  return '核对原评审及补证依据。';
}

export function describeCandidates(report) {
  const { coverage, total, affected, exceptions, gaps, cards, primary } = report;
  const lines = ['# 哪些工作方法值得验证', '',
    '核对 ' + coverage.goals + ' 件目标，' + coverage.eligible + ' 件可用于找线索，' + coverage.excluded + ' 件单列。',
    coverage.totalRuns + ' 次运行共 ' + total.agents + ' 个执行步骤。两类线索合计涉及 ' +
      coverage.affected + ' 件目标、' + affected.agents + ' 步，已去重。',
    '候选只供核对，未改变工作流。不同候选可引用同一件目标，投入不能相加，可避免的次数和净收益尚未知。', ''];
  const latest = report.daily?.[0];
  if (report.error) lines.push(report.error, '');
  if (latest) lines.push('最近日检 ' + latest.day + '，当天新增 ' + latest.added.length +
    ' 条。当前原件另有 ' + report.unseen.length + ' 条尚未登记。', '');
  else lines.push('尚无成功日检。手动查看只读原件，不登记新候选。', '');
  if (exceptions.length) {
    lines.push('## 优先核对的质量与权限线索', '');
    for (const e of exceptions) lines.push('- ' + [e.reason, e.run, e.step].filter(Boolean).join(' · '));
    lines.push('');
  }
  for (const [track, name] of Object.entries(trackName)) {
    const c = cards.find(c => c.key === primary[track]);
    if (!c) { lines.push('## ' + name + '暂缺可核对的触发证据', ''); continue; }
    const s = c.scope;
    lines.push('## ' + name + ' · ' + c.failure, '',
      scopeLabel(s),
      '受影响 ' + c.count + ' 件，同范围另有 ' + c.other.length + ' 件未触发。', '');
    for (const x of c.cases) {
      const text = x.items ? '交齐 ' + x.items.filter(i => i.done).length + '/' + x.items.length +
        ' 项，退回 ' + x.cost.returned + ' 次，返修 ' + x.cost.fixes + ' 步，续办投入 ' + x.resume.agents + ' 步'
        : '评审 ' + x.rounds + ' 轮，' + x.points + ' 条意见';
      lines.push('- ' + refs(x) + ' · ' + text + actual(x) + '。' + observation(c, x));
    }
    lines.push('', '**只改一项**　' + c.change, '', '**另一种解释**　' + c.alternative,
      '', '**预期收益**　' + c.benefit, '', '**怎样验证**　' + c.verify + c.until,
      '', '**停止条件**　' + c.counter, '', '**怎样恢复**　' + c.restore, '');
  }
  lines.push('## 全部线索', '');
  for (const c of cards) {
    lines.push('- ' + c.failure + ' · ' + c.cases.map(refs).join('、') + ' · ' + c.key.slice(0, 12));
    if (['blocked', 'checks'].includes(c.rule)) for (const x of c.cases)
      lines.push('  - ' + refs(x) + ' · ' + observation(c, x));
  }
  lines.push('', '## 单列和待分析的记录', '');
  for (const [reason, items] of Map.groupBy(gaps, g => g.reason)) lines.push('- ' + reason + '　' + items.length + ' 条');
  lines.push('', '原件位置、证据指纹和其余候选的完整核对办法见同一命令的 --json 输出。');
  return lines.join('\n');
}
// 独立的本机报告，和终端共用同一份证据。不加载脚本、外部字体或工作台交互。
function details(card, primary) {
  const s = card.scope;
  const cases = card.cases.map(x => {
    const location = x.items ? x.items.filter(i => i.done).length + '/' + x.items.length + ' 项交齐，' +
      x.cost.returned + ' 次退回，' + x.cost.fixes + ' 步返修，续办消耗 ' + x.resume.agents + ' 步'
      : x.rounds + ' 轮，' + x.points + ' 条意见';
    return '<li><b>' + esc(refs(x)) + '</b>　' + esc(location + actual(x)) + '。' + esc(observation(card,x)) + '</li>';
  }).join('');
  const fields = [['另一种解释', card.alternative], ['预期收益', card.benefit], ['怎样验证', card.verify + card.until],
    ['停止条件', card.counter], ['怎样恢复', card.restore]];
  const title = '<span>' + esc(trackName[card.track]) + '</span>　' + esc(card.failure) + ' · ' + card.count + ' 件';
  const evidence = card.cases.map(x => [refs(x), ...(x.runs ?? [x.goal])].map(esc).join(' · ')).join('<br>');
  const body = '<p class="muted">' + esc(scopeLabel(s)) + '　同范围另有 ' + card.other.length + ' 件未触发。</p>' +
    '<strong>' + esc(card.change) + '</strong><ul>' + cases + '</ul><dl>' +
    fields.map(([k,v]) => '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>').join('') + '</dl>' +
    '<details><summary>原件编号与证据指纹</summary><code>' + evidence + '<br>' + esc(card.evidence) + '</code></details>';
  return primary ? '<article><h2>' + title + '</h2>' + body + '</article>'
    : '<details><summary>' + title + '</summary>' + body + '</details>';
}

export function candidateHtml({ cards, primary, coverage, total, affected, gaps, exceptions, daily, unseen, error }) {
  const latest = daily[0];
  const lines = ['<!doctype html><html lang="zh-CN"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>工作方法复盘 · Personal AI OS</title>',
    '<style>body{background:#f7f7f9;color:#141418;margin:0;font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;overflow-wrap:anywhere}',
    'main{max-width:860px;margin:auto;padding:36px 5% 60px}h1{font-size:30px;line-height:1.25;margin:12px 0}h2{font-size:19px;margin:0}',
    'span{color:#5838d6;background:#f1eefe;font-size:14px;border-radius:6px;padding:4px 8px}article,section{background:white;border:1px solid #e7e7eb;border-radius:18px;padding:24px;margin:18px 0}',
    '.muted,code{color:#5b5b65;font-size:14px}strong{display:block;font-size:17px}dl{display:grid;grid-template-columns:max-content 1fr;gap:9px 18px}dd{margin:0;color:#46464f}dt{font-weight:600}',
    'li{margin:6px 0}ul{padding-left:20px}details{padding:12px 0;border-top:1px solid #efeff2}summary{cursor:pointer;font-weight:500}code{display:block;margin-top:10px}p{margin:10px 0}aside{color:#8a4f00;background:#fdf8ee;padding:14px}a{color:#5838d6}</style>',
    '<main><div class="muted">Personal AI OS　/　本机只读报告</div><h1>哪些工作方法值得验证</h1>',
    '<p>' + coverage.goals + ' 件目标中，' + coverage.eligible + ' 件符合条件，' + coverage.excluded +
      ' 件单列。' + coverage.totalRuns + ' 次运行共 ' + total.agents + ' 个执行步骤。</p>',
    '<p>两类线索去重后涉及 ' + coverage.affected + ' 件目标、' + affected.agents +
      ' 步。投入不能跨卡相加。尚未改变工作流，可避免的次数和净收益未知。</p>',
    '<p class="muted">' + (latest ? '最近日检 ' + esc(latest.day) + ' · 当天新增 ' + latest.added.length +
      ' 条 · 当前另有 ' + unseen.length + ' 条未登记' : '尚无成功日检') + '　刷新只读原件。</p>'];
  if (error) lines.push('<aside>' + esc(error) + '</aside>');
  if (exceptions.length) lines.push('<aside><details><summary>优先核对质量与权限线索 · ' + exceptions.length +
    ' 条历史记录，是否仍未解决需回看原件</summary><ul>' + exceptions.map(e =>
    '<li>' + [e.reason,e.run,e.step].filter(Boolean).map(esc).join(' · ') + '</li>').join('') + '</ul></details></aside>');
  for (const [track, name] of Object.entries(trackName)) {
    const card = cards.find(c => c.key === primary[track]);
    lines.push(card ? details(card, true) : '<article><h2>' + name + '暂缺可核对的触发证据</h2></article>');
  }
  const others = cards.filter(c => c.key !== primary[c.track]);
  if (others.length) lines.push('<section><h2>其余 ' + others.length + ' 条线索</h2>', ...others.map(c => details(c, false)), '</section>');
  lines.push('<section><h2>单列和待分析的记录</h2><ul>');
  for (const [reason, items] of Map.groupBy(gaps, g => g.reason)) lines.push('<li>' + esc(reason) + ' · ' + items.length + ' 条</li>');
  lines.push('</ul><a href="/api/candidates">查看原件索引和最近七份日检摘要</a></section></main></html>');
  return lines.join('\n');
}
