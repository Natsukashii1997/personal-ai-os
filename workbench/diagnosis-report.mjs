// 整页服务端生成。仅使用结构化事实和固定说明，原任务、路径、问答和执行方原话留在原工作台。
import { formatBeijingDateTime } from './public/time.js';
import { OUTCOME_TEXT, WHO_NAME } from './works.mjs';

const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const when = n => Number.isFinite(n) ? formatBeijingDateTime(new Date(n)) : '时间待核对';
const person = who => WHO_NAME[who] ?? '身份待核对';
const labels = {
  reviewFix: '最后一轮审查要求返修', failed: '调用失败', blocked: '执行方交回受阻', unknown: '停因待核对', finished: '已有交付记录',
  waiting: '有未结束的提问', active: '仍在运行', cooldown: '在等额度恢复',
  halt: '停班拦下', deadline: '已到截止时间', quotaStop: '额度等待到限', noPick: '选的负责人都用不了', owner: '当时留给本人处理',
};
const guidance = {
  waiting: '回到原过程核对问题。已经提出的问题仍由本人答复，夜班接回后，后面的任务也要等。',
  active: '先在原过程核对在途动作，等待回执，不要重复发起。',
  cooldown: '由原工作流按原上限等待。不要另起任务。',
  halt: '保留原进度，核对班次和停班记录。不要绕过停班继续。',
  deadline: '原时限已到，不能沿用本次时限继续。',
  quotaStop: '原等待已结束。先核对班次截止和累计等待，不能重置预算。',
  noPick: '首选和备用都没做成，按设置不找第三家。看停止说明里各自的原因，换人或等额度恢复后再派。',
  finished: '按原报告核对交付范围。此前失败的调用仍计入投入。',
  owner: '这次运行已结束。请在原报告核对当时的本人事项和后续处理。',
};
function check(r) {
  if (guidance[r.state]) return guidance[r.state];
  if (r.later.length) return '此后已有续办。先核对后续运行，保留这次的原始结果。';
  if (r.doubtful || r.progress.kind === 'conflict') return '归属或凭据待核对。先对照原运行、队列和派出回执。';
  if (r.progress.kind === 'plan') return '按原计划核对必交项、子运行与依赖，不能重做整件。';
  if (r.progress.kind !== 'branch') return '先查本地改动、远端分支和执行回执。没有 PR 也可能已经做过工作。';
  if (r.reviewer === 'none') return '已派出的改动方覆盖全部候选，缺少独立审查方。保持暂停。';
  return '保留原分支。先核对最新提交、在途动作和独立审查方。续办资格以原报告当下核对为准。';
}
function progress(p) {
  if (p.kind === 'branch') return '已回读 PR #' + p.number + ' · 当时提交 ' + p.sha.slice(0, 10);
  if (p.kind === 'clue') return '有 PR #' + p.number + ' 线索，归属或分支待核对';
  if (p.kind === 'conflict') return 'PR 地址冲突或无效';
  if (p.kind === 'plan') return p.total ? '按当前目标记录交齐 ' + p.done + ' / ' + p.total + ' 项' : '必交项待核对';
  return '未见可核对的 PR，已做范围未知';
}
function trace(i) {
  const label = i.kind === 'unknown' ? '调用凭据待核对' : labels[i.kind];
  const quota = i.quota === true ? '工作流判为额度或限流' : i.quota === false ? '工作流未判为额度或限流'
    : i.hint ? '仅有额度或限流文字线索' : '无可核对的额度判定';
  return [i.step ?? '未知步骤', person(i.who), label, quota, i.ms === null ? '时长未知' : i.ms / 1000 + ' 秒'].join(' · ');
}
function card(r, requests) {
  const mode = r.initialHost == null ? '初始模式待核对' : r.initialHost ? '起初托管' : '起初在场';
  const phase = r.kind === 'task' ? '分步推进' : '一次做完';
  const source = r.source === 'resume' ? '续办' : r.source === 'trial' ? '试跑' : r.night ? '夜班' : '';
  const path = [phase, source, mode, ...r.changes, when(r.started)].filter(Boolean).join(' · ');
  const live = r.inProgress;
  const link = r.origin ? '<a href="/#/' + encodeURIComponent(r.origin) + (live ? '' : '/report') + '">' +
    (live ? '查看原过程' : '查看原报告') + ' ↗</a>' : '';
  const lines = [
    '本次运行 ' + r.id + ' · 工作流版本 ' + (r.version ?? '未知') + ' · 原状态 ' + (OUTCOME_TEXT[r.outcome] ?? '待核对'),
    r.goal ? '目标 ' + r.goal.slice(0,12) + ' · 目标累计归属 ' + r.goalAgents + ' 步（含已核实的续办）' + (r.doubtful ? ' · 暂停核对' : '') : '目标归属待核对',
    r.editors.length && '派过实现或返修的执行方（含已知前序） ' + r.editors.map(person).join('、'),
    ...r.incidents.map(trace),
    ...requests.map(q => (q.action ?? '交接') + ' · ' + q.state + ' · ' + q.id),
    r.from && '续自 ' + r.from, r.later.length && '后续运行 ' + r.later.join('、'),
    '本次执行 ' + r.cost.agents + ' 步，含返修 ' + r.cost.fixes + ' 步，已知 ' + r.cost.knownMs / 1000 +
      ' 秒' + (r.cost.unknownTime ? '，另有 ' + r.cost.unknownTime + ' 步时长未知' : ''),
    r.fixes != null && '原输入返修上限 ' + r.fixes + ' 次', r.deadline && '原截止 ' + when(r.deadline),
  ];
  const hint = r.incidents.find(i => i.hint && i.quota == null);
  return '<article><div class="meta">' + esc(path) + '</div><h2>' + labels[r.state] +
    (hint ? ' <span>额度仅是文字线索</span>' : '') + '</h2><b>' + esc(progress(r.progress)) +
    '</b><p>' + esc(check(r)) + '</p><details><summary>核对原始步骤和投入</summary><ul>' +
    lines.filter(Boolean).map(l => '<li>' + esc(l) + '</li>').join('') + '</ul></details>' + link + '</article>';
}

export function diagnosisHtml(d) {
  const requests = Map.groupBy(d.requests, q => q.root);
  const groups = Map.groupBy(d.runs.toSorted((a,b) => b.started - a.started), r =>
    r.inProgress ? 'live' : r.state === 'finished' ? 'done' : 'stopped');
  const section = (key, title, fold = false) => {
    const runs = groups.get(key) ?? [];
    if (!runs.length) return '';
    const body = runs.map(r => card(r, requests.get(r.id) ?? [])).join('');
    const name = title + ' · ' + runs.length;
    return fold ? '<details class="more"><summary>' + name + '</summary>' + body + '</details>' :
      '<h2 class="section">' + name + '</h2>' + body;
  };
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>托管诊断 · NXT AIOS</title><style>
body{margin:0;background:#f7f7f9;color:#191922;font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;overflow-wrap:anywhere}
main{max-width:880px;margin:auto;padding:36px 5% 60px}h1{font-size:30px;margin:6px 0}h2{font-size:20px;margin:6px 0 10px}
.meta,footer{color:#60606c;font-size:14px}aside,article{background:white;border:1px solid #e6e6ec;border-radius:18px;padding:20px 24px;margin:14px 0}
aside{display:flex;flex-wrap:wrap;gap:10px 34px}aside b{font-size:23px;display:block}p{margin:6px 0 12px}
span{font-size:13px;background:#f1eefe;color:#5838bb;padding:5px 9px;border-radius:6px;margin-left:6px}
summary,a{color:#5838c2;cursor:pointer}article a{display:inline-block;margin-top:8px}li{margin:4px 0}
.section,.more,footer{margin-top:28px}summary:focus-visible,a:focus-visible{outline:2px solid currentColor}
</style><main><div class="meta">NXT AIOS　/　本机只读报告　·　${when(d.at)} 北京时间</div>
<h1>托管诊断</h1><p>按每次运行核对，含在场与托管。仅查看，不重派、不恢复、不重置原预算。</p>
<aside><div><b>${d.runs.length}</b>工程运行（含子任务）</div><div><b>${d.total.agents}</b>执行步骤</div>
<div><b>${d.failed}</b>调用失败</div><div><b>${d.quota}</b>其中判为额度或限流</div><div><b>${d.blocked}</b>交回受阻</div></aside>
<div class="meta">含在场、托管和试跑。调用失败中，${d.failed-d.quota-d.noQuotaCheck} 步未判为额度问题，${d.noQuotaCheck} 步缺少判定。另有 ${d.uncertain} 步调用证据待核对。</div>
${d.runs.length ? '' : '<p>未找到工程运行。</p>'}
${section('live','在途与等待')}${section('stopped','已结束 · 按当时记录核对')}${section('done','已有交付记录',true)}
<footer>交接请求 ${d.requests.length} 条，其中 ${d.requests.filter(q=>q.state==='已生效').length} 条有生效凭据，${requests.get(null)?.length ?? 0} 条未找到原运行。
剩余预算、候补可用性、当前分支状态和授权仍须另行核实。历史停点不代表现在仍需处理。</footer></main></html>`;
}
