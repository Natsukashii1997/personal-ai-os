// 独立于两条开发模版，既不填首页草稿，也不接入任务轮询。
import { api, esc, fmt } from './ui.js';

const post = (action, body) => api('/api/thinking/' + action, body);
const button = (action, label, primary = false) => `<button data-do="${action}" class="${primary ? 'primary' : ''}">${label}</button>`;
const block = (label, text) => `<div class="std-block"><h4>${esc(label)}</h4><p>${esc(text)}</p></div>`;
const field = (name, label, max, value = '', hint = '') => `<label>${label}<input name="${name}" maxlength="${max}" value="${esc(value)}" placeholder="${esc(hint)}" autocomplete="off"></label>`;
const fold = (name, text) => `<details class="std-block"><summary>${esc(name)}</summary><p>${esc(text)}</p></details>`;
const refresh = button('read', '重新核对');
const agent = a => a === 'codex' ? 'Codex' : 'Claude';

function form() {
  return `<div class="std-caption">在场协作 · 第 1 版</div><h3>这件事，换个角度看</h3>
    <p>先留住原判断，再由原会话通过驿窗请 ChatGPT 独立质疑。只填写允许分享的内容，重大取舍仍由你决定。</p>
    ${field('question', '要判断什么', 44, '', '用一个问题说清楚')}
    ${field('facts', '已知事实和约束', 120)}
    ${field('judgment', '你目前的判断', 100)}
    ${field('condition', '什么证据会改变这个判断', 80)}
    <label>由哪个原会话推进<select name="actor"><option value="claude">Claude</option><option value="codex">Codex</option></select></label>
    ${field('session', '原会话编号 · 只在本机核对', 36, '', '请原会话给出自己的会话编号，连同连字符一起粘贴')}`;
}

function receipt(r) {
  return `<div class="std-caption">${r.handoff ? esc(r.handoff) : '待核对'}${r.exit ? ` · ${agent(r.actor)} → ChatGPT · ${r.rounds} 轮 · ${r.closed ? '接力已结束' : r.paused ? '接力暂停' : '接力中'}` : ''}</div>
    ${r.unsent?.length ? `<p class="std-small">此前因草稿未发出 · ${esc(r.unsent.join('、'))} · 不计轮</p>` : ''}
    ${r.message ? `<p class="std-warn">${esc(r.message)}</p>` : ''}
    ${r.exit ? block('评审出口', r.exit + (r.returned ? ' · 原会话已开始处理' : '')) : ''}`;
}

function historical({ id, question, note, exit, source }) {
  return `<div class="std-caption">历史只读 · ${esc(id)}</div><h3>${esc(question)}</h3>
    ${receipt(source)}${block('台账记载的出口', exit)}
    ${source.excerpt ? block('送审摘要 · 原判断未单列', source.excerpt) + block('回信摘要', source.summary) : ''}
    ${block('原协同记录摘要', note || '未记录')}<h4>历史记录不补记为本人决定</h4>`;
}

function decision(point, i, choice) {
  const options = ['采纳', '不采纳', '补证据', '交常浩决定', '执行建议'];
  return `<h4>第 ${point.round} 轮 · 意见 ${i + 1}</h4><p>${esc(point.argument)}</p>
    ${block('建议与验证', point.suggestion)}${block('待定项', point.pending)}
    <div class="std-agents" role="group" aria-label="意见 ${i + 1} 怎么处理" data-point="${i}">${options.map(a =>
      `<button data-choice="${a}" aria-pressed="${a === choice?.action}">${a}</button>`).join('')}</div>
    ${field('reason' + i, '依据或反证', 300, choice?.reason)}
    ${field('route' + i, '下一步交给谁、做什么', 200, choice?.route)}`;
}

function local({ item: d, source: r, last }) {
  // 接口经 JSON 传输，last 与 notes 中对应项不是同一对象。按最近匹配的证据定位。
  const selected = last ? d.notes.findLastIndex(n => n.fingerprint === last.fingerprint) : -1;
  const old = d.notes.filter((_, i) => i !== selected);
  // 每项最多 500 字，另计编号和选项。接近整份请求上限时提前提醒，提交前再核实际字节数。
  const nearLimit = (r.points?.length ?? 0) * (500 * 3 + 200) + 1024 >= 64 * 1024;
  const undecided = last?.decisions.filter(x => x.action === '交常浩决定' || x.action === '补证据' || x.pending !== '无') ?? [];
  const brief = last ? block('当前建议', last.recommendation)
    + block('本机取舍', last.decisions.map((x, i) => `${i + 1}. ${x.action} · ${x.route}`).join('\n'))
    + (undecided.length ? block('待核实或待决定', undecided.map(x => x.pending === '无' ? x.route : x.pending).join('\n')) : '') : '';
  return `<div class="std-caption">第 ${d.version} 版 · ${agent(d.actor)} 推进 · ${fmt(d.at)}</div><h3>${esc(d.question)}</h3>
    ${receipt(r)}${block('原判断', d.judgment)}${brief}${block('依据', d.facts)}${block('改变判断的条件', d.condition)}
    ${r.missing && !d.notes.length ? block('交接办法', '先在原会话核对是否已经发送。仅首次交接时，确认材料可外发，再请原会话用下方标题和原文通过驿窗发起思维评审。续审须沿用第一行，再另起一行补充证据。') : ''}
    ${fold('交接原文', d.brief)}
    ${(r.replies ?? []).map((x, i) => fold(`第 ${i + 1} 轮回信 · ${x.exit}`, x.text + (x.correction ? '\n补充格式\n' + x.correction : ''))).join('')}
    ${old.map(n => fold(`此前记录 · ${fmt(n.at)} · 不作本轮结论`, n.exit + ' · ' + n.recommendation + '\n' + n.decisions.map(x => [x.argument, x.suggestion, x.pending, x.action, x.reason, x.route].join('\n')).join('\n\n'))).join('')}
    ${nearLimit ? '<p class="std-small">所有取舍连同记录编号合计最多 64 KB，请简写依据和去向。超出时不会提交，已填内容保留在本页。</p>' : ''}
    ${(r.points ?? []).map((x, i) => decision(x, i, last?.decisions[i])).join('')}
    ${r.points?.length ? field('recommendation', '综合以上意见，你现在的建议是什么', 300, last?.recommendation) : ''}`;
}

export function thinkingPanel(root) {
  let catalog, current, request;
  const value = name => root.querySelector(`[name="${name}"]`).value;
  function render(data, message = '') {
    current = data;
    const id = data?.item?.id ?? data?.id;
    const link = (x, kind) => `<button data-case="${esc(x.id)}" aria-pressed="${x.id === id}"><span>${kind}</span><b>${esc(x.question)}</b></button>`;
    const content = !data ? form() : data.historical ? historical(data) : local(data);
    const actions = !data ? button('prepare', '准备交接', true) : refresh + (data.source.points?.length ? button('record', '保存取舍', true)
      : data.source.missing && !data.historical && !data.item.notes.length ? button('copy', '复制交接原文') : '');
    const hint = !data ? '只保存在本机，不会发送' : data.historical ? '按原接力编号核对' : '只记录取舍，不派单，也不代表本人批准';
    const el = document.createElement('div');
    el.className = 'std-body';
    el.innerHTML = `<aside><div class="std-history"><h4>评审记录</h4>${button('start', '＋ 新问题')}</div>
      <div class="std-list">${catalog.local.map(x => link(x, '本机 · ' + fmt(x.at))).join('')}
      ${catalog.past.map(x => link(x, '历史只读 · ' + esc(x.id))).join('')}
      <p class="std-small">${esc(catalog.warning ?? '')}</p></div></aside>
      <section><div class="std-main">${content}</div><footer><span>${hint}</span>${actions}</footer>
      <div class="std-message" role="status">${esc(message)}</div></section>`;
    root.querySelector('.std-body').replaceWith(el);
    const target = el.querySelector('[aria-pressed=true], input');
    target?.scrollIntoView({ block: 'nearest' });
    target?.focus({ preventScroll: true });
  }

  function open(list) {
    catalog = list;
    request = crypto.randomUUID();
    render();
  }
  async function inspect(id) {
    const data = await post('inspect', { id });
    if (data.warning) throw new Error(data.warning);
    render(data);
  }
  async function act(b) {
    if (b.dataset.choice) {
      b.parentElement.querySelectorAll('button').forEach(el => el.setAttribute('aria-pressed', el === b));
      return;
    }
    if (b.dataset.case) return inspect(b.dataset.case);
    switch (b.dataset.do) {
      case 'start': return open(await api('/api/thinking'));
      case 'prepare': {
        const data = Object.fromEntries(['actor', 'session', 'question', 'facts', 'judgment', 'condition'].map(k => [k, value(k)]));
        await post('prepare', { ...data, id: request });
        catalog = await api('/api/thinking');
        return inspect(request);
      }
      case 'read': return inspect(current.id ?? current.item.id);
      case 'copy':
        await navigator.clipboard.writeText(current.item.brief);
        root.querySelector('.std-message').textContent = '已复制，第一行是标题。未发送。';
        break;
      case 'record': {
        const { item, source, revision } = current;
        const choices = source.points.map(({ key }, i) => ({ key,
          action: root.querySelector(`[data-point="${i}"] [aria-pressed=true]`)?.dataset.choice,
          reason: value('reason' + i), route: value('route' + i) }));
        const record = { id: item.id, revision, fingerprint: source.fingerprint, choices, recommendation: value('recommendation') };
        const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
        if (bytes > 64 * 1024) throw new Error(`全部取舍合计超出 64 KB 限制 ${bytes - 64 * 1024} 字节。请精简依据或去向，已填内容仍在本页。`);
        const data = await post('record', record);
        render(data, data.last ? '本机取舍已保存，重开可以继续核对。' : '记录已保存，来源发生变化，请重新核对。');
        break;
      }
    }
  }
  return { open, act };
}
