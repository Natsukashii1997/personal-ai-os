import {
  formatBeijingDateTime,
  formatBeijingMonthDayTime,
  formatBeijingTime,
  formatBeijingTimeSeconds,
  formatDuration,
  getBeijingParts,
  isoToBeijingDatetimeLocal,
} from './time.js';

export const IMPLEMENTER_LABELS = {
  claude: 'Claude',
  antigravity: 'Antigravity',
  codex: 'Codex',
  night: '夜班调度',
  system: '系统自动',
};

// 两条工作流的名字和大白话说明（docs/接口约定.md 第 5.1 节）
export const WORKFLOW_LABELS = { dev: '一次做完', task: '分步推进' };
export const WORKFLOW_HINTS = {
  dev: '一个 PR 能做完的事：实现、审查、合并一口气走完。',
  task: '大一点的事：先拆成几步，一步一个 PR，每做完一步再看下一步。',
};

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatPrLink(prUrl) {
  if (!prUrl) return '<span class="num">—</span>';
  const m = prUrl.match(/\/pull\/(\d+)/);
  const label = m ? `#${m[1]}` : '查看 PR';
  return `<a class="num" href="${escapeHtml(prUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${escapeHtml(label)}</a>`;
}

export function generateClientTaskId(now = new Date()) {
  const p = getBeijingParts(now);
  let suffix = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(3);
    crypto.getRandomValues(buf);
    suffix = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
  } else {
    suffix = Math.random().toString(16).slice(2, 8).padEnd(6, '0');
  }
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}-${suffix}`;
}

export function translateStatus(run) {
  if (run.isWaitingOwner) return { label: '等你拍板', cls: 'status-waiting' };
  const s = String(run.status || '').toLowerCase();
  if (s === 'running' || s === 'waiting' || s === 'starting' || s === 'queued') {
    return { label: '进行中', cls: 'status-running' };
  }
  if (s === 'completed') return { label: '已完成', cls: 'status-completed' };
  if (s === 'paused') return { label: '已暂停', cls: 'status-waiting' };
  if (s === 'stopped') return { label: '已放一边', cls: 'status-parked' };
  if (s === 'cancelled') return { label: '已取消', cls: 'status-parked' };
  if (s === 'failed') return { label: '出错', cls: 'status-error' };
  return { label: run.status || '未知', cls: 'status-parked' };
}

export function translateStepName(rawName) {
  if (!rawName) return '处理中';
  const name = String(rawName).trim();
  if (name.startsWith('@pool:')) return '排队等待名额';
  const bare = name.replace(/^(agent|step|pullRequest|wait)\s+/, '');

  // 第 3 版（workflows/paios.ts 的 tryAgents）：<棒>-avail-<n>、<棒>-quota-wait-<n>、<棒>-<i>、<棒>-<i>-quota
  if (/-avail-\d+$/.test(bare)) return '查哪家有额度';
  if (/-quota-wait-\d+$/.test(bare)) return '等额度恢复';
  if (/-\d+-quota$/.test(bare)) return '记下额度用完';
  const v3Impl = bare.match(/^impl-(\d+)$/);
  if (v3Impl) return v3Impl[1] === '0' ? '实现中' : '换家实现';
  if (/^review-\d+-ev-\d+$/.test(bare)) return '补核审查意见对不对得上改动';
  const v3Review = bare.match(/^review-(\d+)-(\d+)$/);
  if (v3Review) return `第 ${Number(v3Review[1]) + 1} 轮${v3Review[2] === '0' ? '' : '换家'}审查`;
  const v3Fix = bare.match(/^fix-(\d+)-(\d+)$/);
  if (v3Fix) return `第 ${Number(v3Fix[1]) + 1} 轮${v3Fix[2] === '0' ? '' : '换家'}返修`;
  if (bare === 'open-pr') return '补开 PR';
  // 分步推进（paios-task）与指派模式的步骤
  if (/^plan-2-\d+$/.test(bare)) return '重新拆解任务';
  if (/^plan-\d+$/.test(bare)) return '拆解任务';
  if (/^prog-\d+-\d+$/.test(bare)) return '看整体进度';
  const taskStep = bare.match(/^step-(\d+)$/);
  if (taskStep) return `做第 ${taskStep[1]} 步`;
  if (/^tgate-\d+$/.test(bare)) return '看能否开始下一步';
  if (/^pr-\d+$/.test(bare)) return '查这一步的 PR';
  if (bare === 'holds' || /^holds-.+$/.test(bare)) return '查挂起等你确认的待合 PR';
  if (/^harddiff-\d+$/.test(bare)) return '核对审查意见和改动对不对得上';
  if (/^fixgate-\d+$/.test(bare)) return '看要不要再加一轮返修';
  if (bare === 'started-at') return '记下开工时间';
  if (/^ask-(impl|plan)-\d+$/.test(bare)) return '等你回答';
  if (/^apick-\d+$/.test(bare)) return '取下一件指派任务';
  if (bare === 'mode') return '读开班模式';
  if (/^pc-\d+-\d+$/.test(bare)) return '预检中';
  // 夜班（paios-night）的步骤
  if (bare === 'plan') return '取活';
  const lanePick = bare.match(/^pick-(\d+)-\d+$/);
  if (lanePick) return `第 ${Number(lanePick[1]) + 1} 条流水线取活`;
  const laneWait = bare.match(/^wait-(\d+)-\d+$/);
  if (laneWait) return `第 ${Number(laneWait[1]) + 1} 条流水线等额度恢复`;
  if (/^main-(wait|check)-\d+$/.test(bare) || bare === 'main-sha') return '看合并后主干检查';
  if (bare === 'revert') return '主干变红，自动退回';
  if (bare === 'report') return '写报告';
  const nightItem = bare.match(/^(item|gate|after)-(.+?)(\/start)?$/);
  if (nightItem) return `${{ item: '正在做', gate: '看能否开工', after: '收尾' }[nightItem[1]]} ${nightItem[2]}`;

  if (name === 'impl' || name === 'agent impl') return '实现中';
  if (name === 'impl-fallback' || name === 'agent impl-fallback') return '换家实现';
  const reviewMatch = name.match(/review-(\d+)(-fallback)?$/);
  if (reviewMatch) {
    const round = Number(reviewMatch[1]) + 1;
    return reviewMatch[2] ? `第 ${round} 轮换家审查` : `第 ${round} 轮审查`;
  }
  const fixMatch = name.match(/fix-(\d+)$/);
  if (fixMatch) return `第 ${Number(fixMatch[1]) + 1} 轮返修`;
  if (name.includes('checks')) return '等自动检查';
  if (name.includes('merge-executor') || name === 'merge' || name === 'step merge') return '合并 PR';
  if (name === 'merged') return '等合并完成';
  return name.replace(/^(agent|step|pullRequest|wait)\s+/, '');
}

export function translateCurrentStep(run) {
  const s = String(run.status || '').toLowerCase();
  if (s === 'completed') {
    if (run.result && typeof run.result.merged === 'string') return run.result.merged;
    return '已结束';
  }
  if (s === 'cancelled') return '已取消';
  if (s === 'stopped') {
    if (run.detail && run.detail.startsWith('等常浩：')) return '等常浩确认';
    if (run.detail && run.detail.startsWith('放一边：')) return '已放一边';
    return '已停止';
  }
  if (run.activeStep) return translateStepName(run.activeStep);
  if (run.detail) return translateStepName(run.detail);
  return '处理中';
}

function translateStepStatus(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed') return { label: '完成', node: 'is-completed' };
  if (s === 'running' || s === 'waiting') return { label: '进行中', node: 'is-running' };
  if (s === 'failed' || s === 'error') return { label: '失败', node: 'is-failed' };
  if (s === 'paused') return { label: '暂停', node: 'is-waiting' };
  return { label: status || '—', node: '' };
}

function getSourceStatus(block) {
  if (!block || typeof block !== 'object') return { state: 'missing', reason: '' };
  const raw = block.status;
  if (!raw || raw === 'ok' || raw === 'ready') return { state: 'ok', reason: '' };
  const firstErr = Array.isArray(block.errors) && block.errors.length
    ? (typeof block.errors[0] === 'string' ? block.errors[0] : (block.errors[0]?.message || block.errors[0]?.error || ''))
    : '';
  const firstWarn = Array.isArray(block.warnings) && block.warnings.length ? String(block.warnings[0]) : '';
  const reason = String(block.error || block.reason || firstErr || firstWarn || '');
  // 核对脚本（verify/check.mjs）的部分覆盖：GitHub / 主干检查 / 退回写 partial，点击统计写「部分覆盖」。
  // 部分覆盖时已有的数据照样展示，并写明缺口，不能当成读取失败藏起来，也不能当成完整结果
  if (raw === 'partial' || raw === '部分覆盖') {
    return { state: 'partial', reason: reason || '部分结果（观察窗口未满）' };
  }
  return { state: 'error', reason: reason || String(raw) };
}

// 主干检查部分覆盖的缺口：哪些仓库的检查记录没读到
function mainChecksGap(mc) {
  const failed = Array.isArray(mc?.byRepo) ? mc.byRepo.filter(r => r && r.status === 'error') : [];
  const count = mc?.summary?.reposErrored ?? failed.length;
  if (!count) return '';
  const names = failed.slice(0, 3).map(r => String(r.repo || '').split('/').pop()).filter(Boolean);
  const more = failed.length > 3 ? ` 等` : '';
  return `${count} 个仓库的检查记录没读到${names.length ? `（${names.join('、')}${more}）` : ''}，通过率只算了读到的仓库`;
}

// 早报顶上那句话：夜班第 5 版起报告里自带 headline（有没有产出、是提前做完还是提前收工、按步骤的计数）。
// 旧报告只有 early（队列取空、时间没到就收工）：每件都做完才写「提前做完」，否则写「提前收工」——early 不等于做完了（docs/LESSONS.md L-07）
export function assignedHeadline(report) {
  if (typeof report?.headline === 'string') return report.headline;
  if (!report?.early) return '';
  const items = Array.isArray(report.items) ? report.items : [];
  return items.length > 0 && items.every(i => i?.status === 'merged')
    ? '提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。'
    : '提前收工：队列里没有能接着做的了，不是都做完了。';
}

// 指派模式的早报：按任务写拆了几步、做完几步、每步的 PR、代你定了什么、卡在哪、下一步建议（docs/接口约定.md 第 5.4 节）
export function buildAssignedReportHtml(report, projectNameFor) {
  const headline = assignedHeadline(report);
  const items = Array.isArray(report.items) ? report.items : [];
  const tag = {
    merged: { label: '做完', cls: 'status-completed' },
    'waiting-owner': { label: '等你', cls: 'status-waiting' },
    parked: { label: '放一边', cls: 'status-parked' },
    skipped: { label: '没开始', cls: 'status-parked' },
  };
  const stepTag = { done: '已合并', waiting: '等你', parked: '放一边', skipped: '跳过', pending: '没开始' };
  const count = st => items.filter(i => i.status === st).length;
  const done = count('merged');
  const waitingOrParked = count('waiting-owner') + count('parked');
  const skipped = count('skipped');

  const decisions = [];
  const blockers = [];
  const pending = []; // 挂起、等常浩确认的改动（待合小 PR，都没有执行）
  const tuned = [];   // 直接改了的已定内容（已合并，附改前改后截图和撤回办法）
  for (const d of Array.isArray(report.decisions) ? report.decisions : []) {
    decisions.push({ what: d?.what || String(d || ''), why: d?.why || '' });
  }
  const taskHtml = items.map(it => {
    const name = it.title || it.id || '未命名任务';
    const t = tag[it.status] || { label: it.status || '未知', cls: 'status-parked' };
    for (const d of Array.isArray(it.decisions) ? it.decisions : []) decisions.push({ what: `${name}：${typeof d === 'string' ? d : (d?.what || '')}`, why: typeof d === 'object' ? (d?.why || '') : '' });
    for (const b of Array.isArray(it.blockers) ? it.blockers : []) blockers.push(`${name}：${b}`);
    if (it.status === 'waiting-owner' && it.reason) blockers.push(`${name}：${it.reason}`);
    for (const x of Array.isArray(it.pending) ? it.pending : []) {
      if (!x || !x.what) continue;
      // 这一处所在的主 PR 合没合：分步任务看那一步，一次做完的看任务本身
      const mainDone = x.step ? (Array.isArray(it.steps) ? it.steps : []).some(s => s && s.n === x.step && s.status === 'done') : it.status === 'merged';
      const row = { head: `${name}${x.step ? ` 第 ${x.step} 步` : ''}：${x.what}`, ...x, mainDone };
      (x.kind === 'tuned' ? tuned : pending).push(row);
    }

    let stepsHtml = '';
    if (it.kind === 'task' && Array.isArray(it.steps)) {
      const live = it.steps.filter(x => x && x.status !== 'replaced');
      const finished = live.filter(x => x.status === 'done').length;
      stepsHtml = `
        <p class="list-item-sub">拆成 ${live.length} 步，做完 ${finished} 步</p>
        ${live.length ? `<ul class="assigned-steps">${live.map(x => `
          <li>
            <div class="list-item-row">
              <span>${escapeHtml(x.n)}. ${escapeHtml(x.title || '')}</span>
              <span class="assigned-step-state">${escapeHtml(stepTag[x.status] || x.status || '—')}${x.prUrl ? ` · ${formatPrLink(x.prUrl)}` : ''}</span>
            </div>
            ${x.reason ? `<p class="list-item-sub">${escapeHtml(x.reason)}</p>` : ''}
          </li>`).join('')}</ul>` : ''}`;
    }
    return `
      <li>
        <div class="list-item-row">
          <span class="assigned-task-title">${escapeHtml(name)}</span>
          <span class="status-badge ${t.cls}"><span class="status-dot"></span>${escapeHtml(t.label)}</span>
        </div>
        <p class="list-item-sub">${escapeHtml(projectNameFor(it.project))} · ${escapeHtml(WORKFLOW_LABELS[it.kind] || WORKFLOW_LABELS.dev)}${it.prUrl && it.kind !== 'task' ? ` · ${formatPrLink(it.prUrl)}` : ''}</p>
        ${it.reason && it.status !== 'merged' ? `<p class="list-item-sub">${escapeHtml(it.status === 'skipped' ? `原因：${it.reason}` : it.reason)}</p>` : ''}
        ${stepsHtml}
      </li>`;
  }).join('');

  const hasWaiting = items.some(i => i.status === 'waiting-owner');
  const hasParked = items.some(i => i.status === 'parked' || i.status === 'skipped');
  const advice = hasWaiting
    ? '先在上面「等你」里处理要你定的事。'
    : hasParked ? '看一下放一边的原因，决定重做还是改任务。'
      : pending.length ? '看一下「等你确认」，要执行的回对应那句话。'
        : tuned.length ? '看一眼「代你改的已定内容」的改前改后截图，不要的照撤回办法撤。' : '无需动作。';
  const prNo = url => `#${String(url).split('/').pop()}`;
  // 只有核实过的待合小 PR 才给合并口令（x.hold：ready 可以直接合 / stacked 建在这一步的主 PR 上 / 其余是没核实）；和早报文字版同一套说法
  const holdPhraseHtml = x => {
    if (!x.prUrl) return `还没有待合 PR，回「同意：${escapeHtml(x.what)}」再做`;
    const link = formatPrLink(x.prUrl);
    const say = `回「合并 ${escapeHtml(prNo(x.prUrl))}」`;
    if (x.hold === 'ready') return `待合 PR ${link}（没有合并），${say}就执行`;
    if (x.hold === 'stacked') {
      return x.mainDone
        ? `待合 PR ${link}（建在这一步的主 PR 上，主 PR 已合并），${say}就执行`
        : `待合 PR ${link} 建在这一步还没合并的主 PR 上，直接合会把主 PR 的改动一起带进去：先处理主 PR，再${say}`;
    }
    return `待合 PR ${link} 还没核实（没确认它是只含这一处、不会自动合并的草稿），先别直接合，看一眼再定`;
  };
  const tunedHtml = tuned.length ? `
    <h4 class="report-subhead">代你改的已定内容（${tuned.length}）</h4>
    <ul class="plain-list">${tuned.map(x => `
      <li>
        <div>${escapeHtml(x.head)}</div>
        <p class="list-item-sub">${x.before && x.after ? `改前 ${escapeHtml(x.before)} · 改后 ${escapeHtml(x.after)}` : '没附全改前改后截图'} · 撤回：${escapeHtml(x.undo || '没写撤回办法')}</p>
      </li>`).join('')}</ul>` : '';
  const pendingHtml = pending.length ? `
    <h4 class="report-subhead">等你确认（${pending.length}）</h4>
    <ul class="plain-list">${pending.map(x => `
      <li>
        <div>${escapeHtml(x.head)}</div>
        <p class="list-item-sub">推荐：${escapeHtml(x.recommend || '看 PR 说明')} · ${holdPhraseHtml(x)}</p>
      </li>`).join('')}</ul>` : '';

  return `
    <div class="kpi-strip">
      <div><span class="kpi-label">指派任务</span><span class="kpi-value num">${items.length}</span></div>
      <div><span class="kpi-label">做完</span><span class="kpi-value num is-success">${done}</span></div>
      <div><span class="kpi-label">放一边 / 等你</span><span class="kpi-value num ${waitingOrParked > 0 ? 'is-warning' : ''}">${waitingOrParked}</span></div>
      <div><span class="kpi-label">没开始</span><span class="kpi-value num ${skipped > 0 ? 'is-warning' : ''}">${skipped}</span></div>
    </div>
    ${headline ? `<p class="report-note">${escapeHtml(headline)}</p>` : ''}

    <h4 class="report-subhead">每件任务</h4>
    ${items.length ? `<ul class="plain-list">${taskHtml}</ul>` : '<p class="empty-note">今晚没有做任何指派任务。</p>'}

    <h4 class="report-subhead">代你定了哪些（${decisions.length}）</h4>
    ${decisions.length ? `<ul class="plain-list">${decisions.map(d => `
      <li>
        <div>${escapeHtml(d.what || '—')}</div>
        ${d.why ? `<p class="list-item-sub">理由：${escapeHtml(d.why)}</p>` : ''}
      </li>`).join('')}</ul>` : '<p class="empty-note">本次没有需要代你做出的决定。</p>'}

    <h4 class="report-subhead">卡在哪</h4>
    ${blockers.length ? `<ul class="plain-list">${blockers.map(b => `<li><p class="list-item-sub">${escapeHtml(b)}</p></li>`).join('')}</ul>` : '<p class="empty-note">没有卡住的地方。</p>'}

    ${tunedHtml}
    ${pendingHtml}

    <h4 class="report-subhead">下一步建议</h4>
    <p class="report-note">${escapeHtml(advice)}</p>
  `;
}

export function buildMorningReportHtml(report, projectNameFor) {
  if (report?.mode === 'assigned') return buildAssignedReportHtml(report, projectNameFor);
  const items = Array.isArray(report.items) ? report.items : [];
  const decisions = Array.isArray(report.decisions) ? report.decisions : [];
  const mergedItems = items.filter(i => i.status === 'merged');
  const parkedItems = items.filter(i => i.status === 'parked' || i.status === 'waiting-owner');
  const skippedItems = items.filter(i => i.status === 'skipped');

  const mergedCount = report.counts?.merged ?? mergedItems.length;
  const parkedCount = report.counts?.parked ?? items.filter(i => i.status === 'parked').length;
  const waitingCount = report.counts?.waitingOwner ?? items.filter(i => i.status === 'waiting-owner').length;
  const skippedCount = report.counts?.skipped ?? skippedItems.length;
  // 未开始（skipped）不计入已处理总数
  const processedTotal = mergedCount + parkedCount + waitingCount;

  const mergedHtml = mergedItems.length
    ? `<ul class="plain-list">${mergedItems.map(i => `
        <li>
          <div class="list-item-row">
            <span>${escapeHtml(projectNameFor(i.project))}${i.issue ? ` · ${escapeHtml(i.issue)}` : (i.id ? ` · ${escapeHtml(i.id)}` : '')}</span>
            ${formatPrLink(i.prUrl)}
          </div>
          <p class="list-item-sub">${escapeHtml(IMPLEMENTER_LABELS[i.implementer] || i.implementer || '—')} 实现 · ${escapeHtml(IMPLEMENTER_LABELS[i.reviewer] || i.reviewer || '—')} 审查</p>
        </li>`).join('')}</ul>`
    : '<p class="empty-note">本次没有合并新的 PR。</p>';

  const decisionsHtml = decisions.length
    ? `<ul class="plain-list">${decisions.map(d => `
        <li>
          <div>${escapeHtml(d.what || '—')}</div>
          ${d.why ? `<p class="list-item-sub">理由：${escapeHtml(d.why)}</p>` : ''}
        </li>`).join('')}</ul>`
    : '<p class="empty-note">本次没有需要代你做出的决定。</p>';

  const parkedHtml = parkedItems.length
    ? `<ul class="plain-list">${parkedItems.map(i => `
        <li>
          <div class="list-item-row">
            <span>${escapeHtml(projectNameFor(i.project))}${i.issue ? ` · ${escapeHtml(i.issue)}` : (i.id ? ` · ${escapeHtml(i.id)}` : '')}</span>
            ${formatPrLink(i.prUrl)}
          </div>
          <p class="list-item-sub">${escapeHtml(i.reason || (i.status === 'waiting-owner' ? '等待你本人确认' : '已放一边'))}</p>
        </li>`).join('')}</ul>`
    : '<p class="empty-note">没有被放一边的任务。</p>';

  const skippedHtml = skippedItems.length
    ? `<ul class="plain-list">${skippedItems.map(i => `
        <li>
          <div class="list-item-row">
            <span>${escapeHtml(projectNameFor(i.project))}${i.issue ? ` · ${escapeHtml(i.issue)}` : (i.id ? ` · ${escapeHtml(i.id)}` : '')}</span>
            <span class="section-meta">未开始</span>
          </div>
          <p class="list-item-sub">原因：${escapeHtml(i.reason || '未满足开跑条件')}</p>
        </li>`).join('')}</ul>`
    : '<p class="empty-note">没有未开始的任务。</p>';

  return `
    <div class="kpi-strip">
      <div>
        <span class="kpi-label">已处理</span>
        <span class="kpi-value num">${processedTotal}</span>
      </div>
      <div>
        <span class="kpi-label">已合并</span>
        <span class="kpi-value num is-success">${mergedCount}</span>
      </div>
      <div>
        <span class="kpi-label">放一边 / 等你</span>
        <span class="kpi-value num ${parkedCount + waitingCount > 0 ? 'is-warning' : ''}">${parkedCount + waitingCount}</span>
      </div>
      <div>
        <span class="kpi-label">未开始</span>
        <span class="kpi-value num ${skippedCount > 0 ? 'is-warning' : ''}">${skippedCount}</span>
      </div>
    </div>

    <h4 class="report-subhead">合了哪些</h4>
    ${mergedHtml}

    <h4 class="report-subhead">代你定了哪些（${decisions.length}）</h4>
    ${decisionsHtml}

    <h4 class="report-subhead">放一边和原因</h4>
    ${parkedHtml}

    <h4 class="report-subhead">未开始和原因</h4>
    ${skippedHtml}
  `;
}

export function buildVerifyHtml(v) {
  const ghState = getSourceStatus(v.github);
  const t3State = getSourceStatus(v.t3);
  const revState = getSourceStatus(v.reverts);
  const checksState = getSourceStatus(v.mainChecks);
  const clicksState = getSourceStatus(v.buttonClicks);

  const comparisons = Array.isArray(v.reportComparison?.checks)
    ? v.reportComparison.checks
    : Array.isArray(v.comparisons)
      ? v.comparisons
      : Array.isArray(v.reportComparison?.items)
        ? v.reportComparison.items
        : Array.isArray(v.diffs)
          ? v.diffs
          : [];

  const compError = v.reportComparison?.status === 'error' ? (v.reportComparison.error || '对照失败') : null;
  const hasMismatch = (v.reportComparison?.mismatchCount ?? 0) > 0
    || comparisons.some(c => c.match === false || c.ok === false || String(c.status || '').includes('不一致'));
  const sourceErrors = [];

  const isReadable = st => st.state === 'ok' || st.state === 'partial';
  const mergedGithub = isReadable(ghState)
    ? (v.github?.totals?.mergedPrs ?? v.github?.mergedCount ?? v.github?.merged ?? v.counts?.merged ?? null)
    : null;
  const commitsGithub = isReadable(ghState)
    ? (v.github?.totals?.commits ?? v.github?.commitCount ?? v.github?.commits ?? null)
    : null;
  const activeMinutes = isReadable(t3State)
    ? (v.t3?.totalActiveMinutes ?? v.t3?.activeMinutes ?? v.t3?.minutes ?? null)
    : null;
  const revertsCount = isReadable(revState)
    ? (v.reverts?.count ?? (Array.isArray(v.reverts) ? v.reverts.length : null))
    : null;

  const partialNotes = [];
  const metrics = [];
  if (ghState.state === 'error') {
    metrics.push({ label: 'GitHub 实合 PR', value: '读取失败', cls: 'is-error' });
    metrics.push({ label: '时段提交数', value: '读取失败', cls: 'is-error' });
    sourceErrors.push({ name: 'GitHub 产出', reason: ghState.reason });
  } else {
    if (mergedGithub !== null) metrics.push({ label: 'GitHub 实合 PR', value: mergedGithub, cls: '' });
    if (commitsGithub !== null) metrics.push({ label: '时段提交数', value: commitsGithub, cls: '' });
    if (ghState.state === 'partial') partialNotes.push({ name: 'GitHub 产出', reason: ghState.reason });
  }

  if (t3State.state === 'error') {
    metrics.push({ label: 'T3 活跃分钟', value: '读取失败', cls: 'is-error' });
    sourceErrors.push({ name: 'T3 数据库', reason: t3State.reason });
  } else if (activeMinutes !== null) {
    metrics.push({ label: 'T3 活跃分钟', value: `${activeMinutes} 分`, cls: '' });
    if (t3State.state === 'partial') partialNotes.push({ name: 'T3 数据库', reason: t3State.reason });
  }

  if (revState.state === 'error') {
    metrics.push({ label: '24h 内退回', value: '读取失败', cls: 'is-error' });
    sourceErrors.push({ name: '退回统计', reason: revState.reason });
  } else if (revertsCount !== null) {
    const revLabel = revState.state === 'partial' ? `${revertsCount}（未满 24h）` : revertsCount;
    metrics.push({ label: '24h 内退回', value: revLabel, cls: revertsCount > 0 ? 'is-warning' : '' });
    if (revState.state === 'partial') partialNotes.push({ name: '退回观察窗', reason: revState.reason });
  }

  const metricsHtml = metrics.length
    ? `<div class="kpi-strip">${metrics.map(m => `
        <div>
          <span class="kpi-label">${escapeHtml(m.label)}</span>
          <span class="kpi-value num ${m.cls}">${escapeHtml(m.value)}</span>
        </div>`).join('')}</div>`
    : '';

  const extraLines = [];
  if (checksState.state === 'error') {
    extraLines.push({ label: '主干自动检查通过率', value: `读取失败（${checksState.reason}）`, bad: true });
    sourceErrors.push({ name: '主干检查', reason: checksState.reason });
  } else if (checksState.state === 'ok' || checksState.state === 'partial') {
    const beforeRate = v.mainChecks?.summary?.before?.passRate;
    const afterRate = v.mainChecks?.summary?.after?.passRate;
    const isPartial = checksState.state === 'partial';
    if (typeof beforeRate === 'number' || typeof afterRate === 'number') {
      const fmtRate = r => (typeof r === 'number' ? `${(r * 100).toFixed(1)}%` : '—');
      const degraded = Boolean(v.mainChecks?.summary?.degraded);
      extraLines.push({
        label: '主干自动检查通过率',
        value: `${fmtRate(beforeRate)} → ${fmtRate(afterRate)}${isPartial ? '（部分覆盖）' : ''}`,
        bad: degraded,
      });
    } else if (isPartial) {
      extraLines.push({ label: '主干自动检查通过率', value: '部分覆盖，暂无可比数据', bad: false });
    }
    if (isPartial) {
      partialNotes.push({ name: '主干检查', reason: mainChecksGap(v.mainChecks) || checksState.reason });
    }
  }

  if (clicksState.state === 'error') {
    extraLines.push({ label: '推荐按钮点击次数', value: `未计算（${clicksState.reason}）`, bad: true });
    sourceErrors.push({ name: '会话记录点击统计', reason: clicksState.reason });
  } else if (clicksState.state === 'ok' || clicksState.state === 'partial') {
    const isPartial = clicksState.state === 'partial';
    if (typeof v.buttonClicks?.totalEqualButton === 'number') {
      extraLines.push({
        label: '推荐按钮点击次数',
        value: `${v.buttonClicks.totalEqualButton} 次${isPartial ? '（部分覆盖）' : ''}`,
        bad: false,
      });
    } else if (isPartial) {
      extraLines.push({ label: '推荐按钮点击次数', value: '部分覆盖，未汇总', bad: false });
    }
    if (isPartial) partialNotes.push({ name: '会话记录点击统计', reason: clicksState.reason });
  }

  const extraHtml = extraLines.length
    ? `<ul class="plain-list">${extraLines.map(line => `
        <li>
          <div class="diff-row">
            <span>${escapeHtml(line.label)}</span>
            <span class="num ${line.bad ? 'diff-mismatch' : ''}">${escapeHtml(line.value)}</span>
          </div>
        </li>`).join('')}</ul>`
    : '';

  const partialHtml = partialNotes.length
    ? `<h4 class="report-subhead">没覆盖全的部分</h4>
       <ul class="plain-list">${partialNotes.map(n => `
         <li>
           <p class="list-item-sub">${escapeHtml(n.name)}：${escapeHtml(n.reason)}</p>
         </li>`).join('')}</ul>`
    : '';

  const errorsHtml = sourceErrors.length
    ? `<h4 class="report-subhead">数据源异常</h4>
       <ul class="plain-list">${sourceErrors.map(e => `
         <li>
           <div class="diff-row">
             <span>${escapeHtml(e.name)}</span>
             <span class="diff-mismatch">读取失败</span>
           </div>
           <p class="list-item-sub">${escapeHtml(e.reason)}</p>
         </li>`).join('')}</ul>`
    : '';

  const compHtml = compError
    ? `<h4 class="report-subhead">与早报逐项对照</h4><p class="diff-mismatch">${escapeHtml(compError)}</p>`
    : comparisons.length
      ? `<h4 class="report-subhead">与早报逐项对照</h4>
         <ul class="plain-list">${comparisons.map(c => {
           const bad = c.match === false || c.ok === false || String(c.status || '').includes('不一致');
           const label = c.item || c.label || c.name || c.field || c.id || '核对项';
           const status = c.status || (bad ? '不一致' : '一致');
           const reason = c.detail || c.reason || c.diff || '';
           return `
             <li>
               <div class="diff-row">
                 <span>${escapeHtml(label)}</span>
                 <span class="${bad ? 'diff-mismatch' : 'diff-ok'}">${escapeHtml(status)}</span>
               </div>
               ${reason ? `<p class="list-item-sub">${escapeHtml(reason)}</p>` : ''}
             </li>`;
         }).join('')}</ul>`
      : '';

  const summaryText = typeof v.summary === 'string' ? v.summary : '';
  const compStatus = v.reportComparison?.status;
  const baseLabel = compStatus && compStatus !== 'ok' ? compStatus : '已核对';
  // 有数据源只覆盖了一部分时，不能只写「一致」「已核对」，要写明不完整
  const statusLabel = sourceErrors.length > 0 || compError
    ? '部分数据源失败'
    : hasMismatch
      ? '存在不一致'
      : partialNotes.length > 0
        ? `${baseLabel}（部分覆盖）`
        : baseLabel;

  const html = `
    ${summaryText ? `<p class="verify-summary-text">${escapeHtml(summaryText)}</p>` : ''}
    ${metricsHtml}
    ${extraHtml}
    ${partialHtml}
    ${errorsHtml}
    ${compHtml || (!summaryText && !metricsHtml && !extraHtml && !partialHtml && !errorsHtml ? '<p class="empty-note">核对文件已生成，暂无可展示明细。</p>' : '')}
  `;

  return { statusLabel, html };
}

export function initWorkbenchApp({ doc = document, fetchFn = fetch, pollMs = 15_000, precheckPollMs = 3_000, nowFn = () => new Date() } = {}) {
  const state = {
    projects: [],
    projectByPath: new Map(),
    autoloop: { on: false, until: null, by: null },
    defaultUntil: null,
    nightCurrent: null,
    nightActive: null,
    untilDirty: false,
    draftUntil: null,
    pendingTaskId: null,
    pendingTaskSig: '',
    queue: [],
    runs: [],
    waitingRuns: [],
    questions: [],
    reportData: null,
    selectedDate: null,
    expandedRuns: new Set(),
    // 「等你」里每个问题正在写的补充说明（按 运行编号 + 问题名），轮询重画时不丢
    answerDrafts: new Map(),
    answering: new Set(),
    waitingSig: '',
    // 开班面板。预检可选，phase 只管预检那一栏：idle 还没预检 / running 预检中 / done 预检完 / unavailable 预检还没上线 / failed 预检没跑完；都不影响开班
    assign: { open: false, phase: 'idle', runId: null, message: '', items: [], results: {}, replies: {}, busy: false },
    runDetails: new Map(),
    loadingDetails: new Set(),
    busy: {
      autoloop: false,
      dispatch: false,
      stopAll: false,
    },
  };

  const els = {
    syncTime: doc.getElementById('sync-time'),
    btnRefresh: doc.getElementById('btn-refresh'),
    autoloopSwitch: doc.getElementById('autoloop-switch'),
    autoloopStateText: doc.getElementById('autoloop-state-text'),
    autoloopUntil: doc.getElementById('autoloop-until'),
    autoloopUntilNote: doc.getElementById('autoloop-until-note'),
    btnStopAll: doc.getElementById('btn-stop-all'),

    globalBanner: doc.getElementById('global-banner'),
    globalBannerText: doc.getElementById('global-banner-text'),
    globalBannerClose: doc.getElementById('global-banner-close'),

    dispatchForm: doc.getElementById('dispatch-form'),
    taskInput: doc.getElementById('task-input'),
    projectSelect: doc.getElementById('project-select'),
    workflowSelect: doc.getElementById('workflow-select'),
    workflowHint: doc.getElementById('workflow-hint'),
    implementerSelect: doc.getElementById('implementer-select'),
    btnDispatchNow: doc.getElementById('btn-dispatch-now'),
    btnEnqueue: doc.getElementById('btn-enqueue'),
    dispatchFeedback: doc.getElementById('dispatch-feedback'),

    queueCount: doc.getElementById('queue-count'),
    queueContainer: doc.getElementById('queue-container'),

    waitingCount: doc.getElementById('waiting-count'),
    waitingPanel: doc.getElementById('waiting-panel'),

    runsCount: doc.getElementById('runs-count'),
    runsTbody: doc.getElementById('runs-tbody'),

    reportWindow: doc.getElementById('report-window'),
    reportDateSelect: doc.getElementById('report-date-select'),
    reportDateBadge: doc.getElementById('report-date-badge'),
    reportBody: doc.getElementById('report-body'),
    verifyStatusLabel: doc.getElementById('verify-status-label'),
    verifyBody: doc.getElementById('verify-body'),

    assignModal: doc.getElementById('assign-modal'),
    assignUntil: doc.getElementById('assign-until'),
    assignQueue: doc.getElementById('assign-queue'),
    btnPrecheck: doc.getElementById('btn-precheck'),
    assignPrecheckStatus: doc.getElementById('assign-precheck-status'),
    assignQuestions: doc.getElementById('assign-questions'),
    assignFeedback: doc.getElementById('assign-feedback'),
    btnAssignCancel: doc.getElementById('btn-assign-cancel'),
    btnAssignStart: doc.getElementById('btn-assign-start'),

    stopModal: doc.getElementById('stop-modal'),
    stopModalDesc: doc.getElementById('stop-modal-desc'),
    stopModalRuns: doc.getElementById('stop-modal-runs'),
    btnStopCancel: doc.getElementById('btn-stop-cancel'),
    btnStopConfirm: doc.getElementById('btn-stop-confirm'),
  };

  function showBanner(message, type = 'info') {
    els.globalBannerText.textContent = message;
    els.globalBanner.classList.remove('is-error', 'is-success');
    if (type === 'error') els.globalBanner.classList.add('is-error');
    if (type === 'success') els.globalBanner.classList.add('is-success');
    els.globalBanner.hidden = false;
  }

  function hideBanner() {
    els.globalBanner.hidden = true;
  }

  function showDispatchFeedback(message, type = 'success') {
    els.dispatchFeedback.textContent = message;
    els.dispatchFeedback.classList.remove('is-success', 'is-error');
    els.dispatchFeedback.classList.add(type === 'error' ? 'is-error' : 'is-success');
    els.dispatchFeedback.hidden = false;
  }

  function clearDispatchFeedback() {
    els.dispatchFeedback.hidden = true;
  }

  function clearPendingTaskId() {
    state.pendingTaskId = null;
    state.pendingTaskSig = '';
  }

  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetchFn(url, { ...options, headers });
    const data = await res.json().catch(() => ({ ok: false, error: { message: `请求失败（HTTP ${res.status}）` } }));
    if (!res.ok || !data.ok) {
      throw new Error(data?.error?.message || `请求失败（HTTP ${res.status}）`);
    }
    return data;
  }

  function projectNameFor(projectPath) {
    if (!projectPath) return '未指定项目';
    const hit = state.projectByPath.get(projectPath);
    if (hit) return hit.name;
    const parts = projectPath.split('/').filter(Boolean);
    return parts[parts.length - 1] || projectPath;
  }

  // 开关在页面上算不算开着：生效中（开着且没过结束时间，服务端给 active），或夜班还在跑（读不到运行列表、状态不明也按在跑算）、
  // 存的开关没关。上一班留下的 on:true 过期、又确定没有夜班在跑时算关，点开关直接进开班流程，不用先关一次
  function switchShownOn() {
    const active = state.autoloop.active === undefined ? Boolean(state.autoloop.on) : Boolean(state.autoloop.active);
    const nightMaybeRunning = Boolean(state.nightActive) || Boolean(state.nightCurrent?.unknown);
    return active || (nightMaybeRunning && Boolean(state.autoloop.on));
  }

  // 指派班开着时夜班每轮重读队列，班中新加的任务会被直接领走：沿用原来的做法，不让放进今晚队列
  const ENQUEUE_BLOCKED_TEXT = '今晚的指派班还没结束，明天白天再加，或用「现在做」。';
  let enqueueBlockShown = false;
  function updateEnqueueAvailability() {
    const blocked = state.autoloop.mode === 'assigned' && (switchShownOn() || Boolean(state.nightCurrent));
    els.btnEnqueue.disabled = blocked || Boolean(state.busy.dispatch);
    els.btnEnqueue.title = blocked ? ENQUEUE_BLOCKED_TEXT : '';
    if (blocked && !enqueueBlockShown) {
      showDispatchFeedback(ENQUEUE_BLOCKED_TEXT, 'error');
    } else if (!blocked && enqueueBlockShown && els.dispatchFeedback.textContent === ENQUEUE_BLOCKED_TEXT) {
      clearDispatchFeedback();
    }
    enqueueBlockShown = blocked;
  }

  function renderTopbar() {
    updateEnqueueAvailability();
    const isOn = switchShownOn();
    els.autoloopSwitch.setAttribute('aria-checked', String(isOn));
    els.autoloopSwitch.disabled = state.busy.autoloop;
    els.autoloopStateText.textContent = isOn
      ? (state.autoloop.mode === 'assigned' ? '已开启 · 做指派任务' : '已开启')
      : '未开启';
    els.autoloopStateText.classList.toggle('is-on', isOn);

    // 夜班进行中：这一班按开班时定的结束时间收工，中途改不了，锁住输入框并写明实际生效的时间
    const night = state.nightActive;
    const lockedIso = night ? (night.until || state.autoloop.until) : null;
    els.autoloopUntil.disabled = Boolean(night);
    if (night) {
      const val = lockedIso ? isoToBeijingDatetimeLocal(lockedIso) : '';
      if (val) els.autoloopUntil.value = val;
      state.untilDirty = false;
      state.draftUntil = null;
      els.autoloopUntilNote.hidden = false;
      els.autoloopUntilNote.textContent = lockedIso
        ? `夜班进行中，这一班到 ${formatBeijingMonthDayTime(lockedIso)} 收工，中途改不了`
        : '夜班进行中，这一班按开班时定的时间收工，中途改不了';
      return;
    }
    els.autoloopUntilNote.hidden = true;
    els.autoloopUntilNote.textContent = '';

    // 保留用户未保存的时间选择，不在读取前或轮询时覆盖输入框
    if (!state.untilDirty && doc.activeElement !== els.autoloopUntil) {
      const desiredIso = usableSavedUntil() || state.defaultUntil;
      if (desiredIso) {
        const val = isoToBeijingDatetimeLocal(desiredIso);
        if (val) els.autoloopUntil.value = val;
      }
    }
  }

  // 开关里存的结束时间已经过了（例如上一晚的 07:00），就不再拿来当默认值
  function usableSavedUntil() {
    const saved = state.autoloop.until;
    const t = saved ? Date.parse(saved) : NaN;
    return Number.isFinite(t) && t > nowFn().getTime() ? saved : null;
  }

  function renderProjects() {
    const prev = els.projectSelect.value;
    if (!state.projects.length) {
      els.projectSelect.innerHTML = '<option value="">未找到可选项目</option>';
      return;
    }
    const active = state.projects.filter(p => p.category === '活跃');
    const others = state.projects.filter(p => p.category !== '活跃');

    const optionHtml = p => {
      const dis = p.writeAllowed === false ? ' disabled' : '';
      const suffix = p.writeAllowed === false ? '（只读，禁止派单）' : '';
      return `<option value="${escapeHtml(p.path)}"${dis}>${escapeHtml(p.name)}${suffix}</option>`;
    };
    let html = '';
    if (active.length) {
      html += `<optgroup label="活跃项目">${active.map(optionHtml).join('')}</optgroup>`;
    }
    if (others.length) {
      html += `<optgroup label="其他项目">${others.map(optionHtml).join('')}</optgroup>`;
    }
    els.projectSelect.innerHTML = html;

    const prevProj = prev ? state.projectByPath.get(prev) : null;
    if (prevProj && prevProj.writeAllowed !== false) {
      els.projectSelect.value = prev;
    } else {
      const firstWritable = state.projects.find(p => p.writeAllowed !== false);
      if (firstWritable) els.projectSelect.value = firstWritable.path;
    }
  }

  function renderQueue() {
    const items = state.queue;
    els.queueCount.textContent = `${items.length} 件`;

    if (!items.length) {
      els.queueContainer.innerHTML = '<p class="empty-note">今晚队列还没有任务。写好任务后点「放进今晚队列」，夜班会按顺序处理。</p>';
      return;
    }

    // 夜班进行中会边做边删队列项，这时不让改顺序（服务端同样拦）
    const locked = Boolean(state.nightActive);
    const rows = items.map((item, idx) => {
      const projName = projectNameFor(item.project);
      const who = IMPLEMENTER_LABELS[item.implementer] || item.implementer || 'Claude';
      const added = formatBeijingMonthDayTime(item.addedAt);
      const wf = WORKFLOW_LABELS[item.workflow] || WORKFLOW_LABELS.dev;
      const qid = escapeHtml(item.id);
      return `
        <li class="queue-item" data-queue-id="${qid}">
          <span class="queue-order num">${idx + 1}</span>
          <div class="queue-item-body">
            <p class="queue-item-task" title="${escapeHtml(item.task)}">${escapeHtml(item.task)}</p>
            <div class="queue-item-meta is-single-line">
              <span class="workflow-tag">${escapeHtml(wf)}</span>
              <span class="queue-item-project" title="${escapeHtml(projName)}">${escapeHtml(projName)}</span>
            </div>
            <div class="queue-item-meta">
              <span>${escapeHtml(who)}</span>
              <span class="meta-sep">·</span>
              <span class="num">${escapeHtml(added)}</span>
              ${item.answers ? '<span class="meta-sep">·</span><span>已写睡前答复</span>' : ''}
            </div>
          </div>
          <div class="queue-item-actions">
            <button type="button" class="btn btn-ghost btn-icon btn-move-queue" data-queue-id="${qid}" data-direction="up" aria-label="上移" title="上移"${idx === 0 || locked ? ' disabled' : ''}><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4"></path></svg></button>
            <button type="button" class="btn btn-ghost btn-icon btn-move-queue" data-queue-id="${qid}" data-direction="down" aria-label="下移" title="下移"${idx === items.length - 1 || locked ? ' disabled' : ''}><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"></path></svg></button>
            <button type="button" class="btn btn-ghost btn-compact btn-remove-queue" data-queue-id="${qid}">移除</button>
          </div>
        </li>
      `;
    }).join('');

    els.queueContainer.innerHTML = `<ul class="queue-list">${rows}</ul>`;
  }

  function questionKey(q) {
    return `${q.runId}\n${q.wait}`;
  }

  function renderWaiting({ force = false } = {}) {
    const total = state.waitingRuns.length + state.questions.length;
    els.waitingCount.textContent = `${total} 件需要你处理`;
    els.waitingPanel.classList.toggle('has-items', total > 0);

    // 轮询时内容没变就不重画，免得正在写的补充说明被冲掉
    const sig = JSON.stringify([
      state.questions.map(q => [q.runId, q.wait, q.title, q.choices]),
      state.waitingRuns.map(r => [r.runId, r.detail, r.prUrl, r.updatedAt]),
      [...state.answering],
    ]);
    if (!force && sig === state.waitingSig) return;
    state.waitingSig = sig;

    if (total === 0) {
      els.waitingPanel.innerHTML = '<p class="waiting-empty">目前没有需要你亲自拍板的事。</p>';
      return;
    }

    const parts = [];

    // 工作流提问（白天「现在做」遇到要定的事）：在这里直接答，经 t3 workflow signal 交回工作流
    for (const q of state.questions) {
      const asked = q.askedAt ? formatBeijingMonthDayTime(q.askedAt) : '—';
      const key = questionKey(q);
      const busy = state.answering.has(key);
      const rec = q.data && typeof q.data === 'object' && typeof q.data.recommendation === 'string' ? q.data.recommendation : '';
      const choices = Array.isArray(q.choices) ? q.choices : [];
      const attrs = `data-run-id="${escapeHtml(q.runId)}" data-wait="${escapeHtml(q.wait)}"`;
      const buttons = choices.length
        ? choices.map((c, i) => `<button type="button" class="btn ${i === 0 ? 'btn-primary' : 'btn-secondary'} btn-compact btn-answer-question" ${attrs} data-choice="${escapeHtml(c.value)}"${busy ? ' disabled' : ''}>${escapeHtml(c.label || c.value)}</button>`).join('')
        : `<button type="button" class="btn btn-primary btn-compact btn-answer-question" ${attrs} data-choice=""${busy ? ' disabled' : ''}>发送答复</button>`;
      const placeholder = choices.length
        ? (choices.some(c => c.value === '换个做法') ? '选「换个做法」时写一句具体怎么做' : '可以补一句说明（可不填）')
        : '写下你的答复';

      parts.push(`
        <li class="waiting-item waiting-question">
          <div class="waiting-item-main">
            <p class="waiting-item-title">${escapeHtml(q.title)}</p>
            ${rec ? `<p class="waiting-item-reason">推荐：${escapeHtml(rec)}</p>` : ''}
            <textarea class="textarea textarea-compact answer-reason" ${attrs} rows="2" placeholder="${escapeHtml(placeholder)}"${busy ? ' disabled' : ''}>${escapeHtml(state.answerDrafts.get(key) || '')}</textarea>
            <div class="waiting-item-meta">
              <span>工作流提问</span>
              ${q.workflow ? `<span>${escapeHtml(q.workflow)}</span>` : ''}
              <span class="num">${escapeHtml(asked)}</span>
              ${q.data?.prUrl ? formatPrLink(q.data.prUrl) : ''}
            </div>
          </div>
          <div class="waiting-actions waiting-answer-actions">
            ${busy ? '<span class="section-meta">正在发送…</span>' : buttons}
          </div>
        </li>
      `);
    }

    for (const run of state.waitingRuns) {
      const when = formatBeijingMonthDayTime(run.updatedAt || run.startedAt);
      parts.push(`
        <li class="waiting-item">
          <div class="waiting-item-main">
            <p class="waiting-item-title">${escapeHtml(run.title)}</p>
            <p class="waiting-item-reason">${escapeHtml(run.detail)}</p>
            <div class="waiting-item-meta">
              <span class="num">${escapeHtml(when)}</span>
              ${run.prUrl ? formatPrLink(run.prUrl) : ''}
            </div>
          </div>
          <div class="waiting-actions">
            <button type="button" class="btn btn-secondary btn-compact btn-jump-run" data-run-id="${escapeHtml(run.runId)}">查看时间线</button>
          </div>
        </li>
      `);
    }

    els.waitingPanel.innerHTML = `<ul class="waiting-list">${parts.join('')}</ul>`;
  }

  function renderTimelineContent(runId) {
    if (state.loadingDetails.has(runId)) {
      return '<div class="timeline-box"><span class="section-meta">正在读取步骤时间线…</span></div>';
    }
    const detail = state.runDetails.get(runId);
    if (!detail) {
      return '<div class="timeline-box"><span class="section-meta">暂未获取到步骤信息。</span></div>';
    }
    if (detail.error) {
      return `<div class="timeline-box"><span class="diff-mismatch">读取时间线失败：${escapeHtml(detail.error)}</span></div>`;
    }

    const { run, steps } = detail;
    const started = formatBeijingDateTime(run.startedAt);
    const ended = run.endedAt ? formatBeijingDateTime(run.endedAt) : '进行中';

    const stepItems = (steps || []).map(step => {
      const st = translateStepStatus(step.status);
      const label = translateStepName(step.name);
      const dur = formatDuration(step.startedAt, step.endedAt, nowFn());
      const startStr = formatBeijingTime(step.startedAt);
      const endStr = step.endedAt ? formatBeijingTime(step.endedAt) : '进行中';
      const note = step.result?.summary || step.detail || (step.said ? String(step.said).split('\n')[0] : '');
      const attemptsTag = step.attempts > 1 ? ` · 第 ${step.attempts} 次尝试` : '';
      const threadNote = step.threadId ? `<div class="step-detail mono">线程：${escapeHtml(step.threadId)}</div>` : '';

      return `
        <li class="timeline-step">
          <div class="timeline-rail">
            <span class="timeline-node ${st.node}"></span>
            <span class="timeline-line"></span>
          </div>
          <div>
            <div class="step-head">
              <span class="step-name">${escapeHtml(label)}</span>
              <span class="step-raw mono">${escapeHtml(step.name)}</span>
              <span class="step-raw">${escapeHtml(st.label)}${escapeHtml(attemptsTag)}</span>
            </div>
            ${note ? `<p class="step-detail">${escapeHtml(note)}</p>` : ''}
            ${threadNote}
          </div>
          <div class="step-times num">
            <div>${escapeHtml(startStr)} – ${escapeHtml(endStr)}</div>
            <div>${escapeHtml(dur)}</div>
          </div>
        </li>
      `;
    }).join('');

    return `
      <div class="timeline-box">
        <div class="timeline-summary-bar">
          <div class="timeline-summary-meta">
            <span>开始：<strong class="num">${escapeHtml(started)}</strong></span>
            <span>结束：<strong class="num">${escapeHtml(ended)}</strong></span>
            <span class="mono">ID：${escapeHtml(run.runId.slice(0, 12))}</span>
            ${run.prUrl ? `<span>PR：${formatPrLink(run.prUrl)}</span>` : ''}
          </div>
          ${run.detail ? `<span>说明：${escapeHtml(run.detail)}</span>` : ''}
        </div>
        ${stepItems ? `<ol class="timeline-steps">${stepItems}</ol>` : '<p class="empty-note">暂无步骤记录。</p>'}
      </div>
    `;
  }

  function renderRuns() {
    const runs = state.runs;
    const activeCount = runs.filter(r => r.isActive).length;
    els.runsCount.textContent = activeCount > 0
      ? `${activeCount} 条进行中 · 共 ${runs.length} 条`
      : `共 ${runs.length} 条记录`;

    if (!runs.length) {
      els.runsTbody.innerHTML = '<tr><td colspan="6" class="table-empty-cell">还没有运行中的或最近完成的任务。在左侧写好任务点「现在做」即可启动。</td></tr>';
      return;
    }

    const rowsHtml = runs.map(run => {
      const st = translateStatus(run);
      const stepText = translateCurrentStep(run);
      const actorKey = run.currentActor || run.implementer;
      const who = IMPLEMENTER_LABELS[actorKey] || (run.workflow === 'paios-night' ? '夜班调度' : '—');
      const duration = formatDuration(run.startedAt, run.endedAt, nowFn());
      const kindLabel = run.workflow === 'paios-night' ? '夜班' : '';
      const isExpanded = state.expandedRuns.has(run.runId);

      const mainRow = `
        <tr class="run-row ${isExpanded ? 'is-expanded' : ''}" data-run-id="${escapeHtml(run.runId)}" tabindex="0" aria-expanded="${isExpanded}">
          <td>
            <div class="run-title-cell">
              <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path>
              </svg>
              <span class="run-title-text" title="${escapeHtml(run.title)}">${escapeHtml(run.title)}</span>
              ${kindLabel ? `<span class="run-kind-tag">${escapeHtml(kindLabel)}</span>` : ''}
            </div>
          </td>
          <td>
            <span class="status-badge ${st.cls}">
              <span class="status-dot"></span>
              ${escapeHtml(st.label)}
            </span>
          </td>
          <td class="cell-step" title="${escapeHtml(stepText)}">${escapeHtml(stepText)}</td>
          <td class="cell-who">${escapeHtml(who)}</td>
          <td class="cell-duration num">${escapeHtml(duration)}</td>
          <td class="cell-pr">${formatPrLink(run.prUrl)}</td>
        </tr>
      `;

      if (!isExpanded) return mainRow;
      return `${mainRow}<tr class="timeline-row"><td colspan="6">${renderTimelineContent(run.runId)}</td></tr>`;
    }).join('');

    els.runsTbody.innerHTML = rowsHtml;
  }

  function renderReportAndVerify() {
    const data = state.reportData;
    if (!data) return;

    if (data.dates && data.dates.length > 1) {
      els.reportDateSelect.hidden = false;
      els.reportDateSelect.innerHTML = data.dates
        .map(d => `<option value="${escapeHtml(d)}" ${d === data.date ? 'selected' : ''}>${escapeHtml(d)}</option>`)
        .join('');
    } else {
      els.reportDateSelect.hidden = true;
    }

    els.reportDateBadge.textContent = data.date || '';

    if (data.reportStatus === 'error') {
      els.reportWindow.textContent = '';
      els.reportBody.innerHTML = `<p class="diff-mismatch">${escapeHtml(data.reportError || '读取早报出错')}</p>`;
    } else if (data.reportStatus !== 'ready' || !data.report) {
      els.reportWindow.textContent = '';
      els.reportBody.innerHTML = '<p class="empty-note">还没有生成早报。打开夜班开关并完成一次夜班后，早上会在这里汇总做完几件、合了哪些、代你定了哪些以及放一边的原因。</p>';
    } else {
      const r = data.report;
      els.reportWindow.textContent = r.startedAt || r.endedAt
        ? `时段：${formatBeijingMonthDayTime(r.startedAt)} – ${formatBeijingMonthDayTime(r.endedAt)}`
        : '';
      els.reportBody.innerHTML = buildMorningReportHtml(r, projectNameFor);
    }

    if (data.verifyStatus === 'error') {
      els.verifyStatusLabel.textContent = '读取失败';
      els.verifyBody.innerHTML = `<p class="diff-mismatch">${escapeHtml(data.verifyError || '核对文件损坏')}</p>`;
      return;
    }

    if (data.verifyStatus !== 'ready' || !data.verify) {
      els.verifyStatusLabel.textContent = data.date ? `${data.date} 暂无` : '等待生成';
      els.verifyBody.innerHTML = `
        <div class="verify-missing">
          <p class="verify-missing-title">核对结果还没出</p>
          <p class="verify-missing-desc">独立核对脚本会只读查验 GitHub、T3 记录与会话记录，生成同日文件后将在这里与左侧早报逐项对照。</p>
        </div>
      `;
      return;
    }

    const rendered = buildVerifyHtml(data.verify);
    els.verifyStatusLabel.textContent = rendered.statusLabel;
    els.verifyBody.innerHTML = rendered.html;
  }

  async function fetchRunDetail(runId, { force = false } = {}) {
    if (!force && state.runDetails.has(runId) && !state.runDetails.get(runId)?.error) return;
    state.loadingDetails.add(runId);
    renderRuns();
    try {
      const data = await apiFetch(`/api/runs/${encodeURIComponent(runId)}`);
      state.runDetails.set(runId, { run: data.run, steps: data.steps });
    } catch (err) {
      state.runDetails.set(runId, { error: err.message });
    } finally {
      state.loadingDetails.delete(runId);
      renderRuns();
    }
  }

  async function refreshAll({ silent = false } = {}) {
    if (!silent) els.btnRefresh.disabled = true;
    try {
      const query = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : '';
      const data = await apiFetch(`/api/overview${query}`);

      state.projects = data.projects || [];
      state.projectByPath = new Map(state.projects.map(p => [p.path, p]));
      state.autoloop = data.autoloop || { on: false, until: null, by: null };
      state.defaultUntil = data.defaultUntil || null;
      state.nightCurrent = data.nightCurrent || null;
      state.nightActive = data.nightActive || null;
      state.queue = data.queue || [];
      state.runs = data.runs || [];
      state.waitingRuns = data.waitingRuns || [];
      state.questions = data.questions || [];
      state.reportData = data.reportData || null;

      els.syncTime.textContent = `更新于 ${formatBeijingTimeSeconds(data.serverTime || nowFn())}`;

      renderTopbar();
      renderProjects();
      renderQueue();
      renderWaiting();
      renderRuns();
      renderReportAndVerify();

      const errEntries = Object.entries(data.errors || {});
      if (errEntries.length) {
        showBanner(`部分数据读取失败：${errEntries.map(([, msg]) => msg).join('；')}`, 'error');
      } else if (!silent) {
        hideBanner();
      }

      for (const runId of state.expandedRuns) {
        fetchRunDetail(runId, { force: true });
      }
    } catch (err) {
      showBanner(`无法同步数据：${err.message}`, 'error');
      els.syncTime.textContent = '同步失败';
    } finally {
      if (!silent) els.btnRefresh.disabled = false;
    }
  }

  async function saveAutoloop(nextOn) {
    if (state.busy.autoloop) return;
    // 先读取用户当前选中的时间，再重绘顶栏，避免未保存的选择被默认值覆盖
    // 夜班进行中不发结束时间：这一班的结束时间开班时已定；关开关也不发（关不需要时间，带上推算的时间可能被夜班锁定拒绝）
    const chosenUntil = (state.nightActive || !nextOn)
      ? null
      : (state.untilDirty ? (els.autoloopUntil.value || state.draftUntil) : els.autoloopUntil.value)
        || usableSavedUntil()
        || state.defaultUntil;

    state.busy.autoloop = true;
    renderTopbar();
    try {
      const payload = { on: nextOn };
      if (chosenUntil) payload.until = chosenUntil;
      const data = await apiFetch('/api/autoloop', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.autoloop = data.autoloop;
      if (data.nightActive !== undefined) state.nightActive = data.nightActive;
      state.untilDirty = false;
      state.draftUntil = null;
      renderTopbar();
      const effectiveUntil = state.nightActive ? (state.nightActive.until || state.autoloop.until) : state.autoloop.until;
      const untilStr = effectiveUntil ? formatBeijingMonthDayTime(effectiveUntil) : '';
      const onText = state.nightActive
        ? `夜班已开启，正在进行的这一班按开班时定的北京时间 ${untilStr} 收工。`
        : `夜班已开启，预计运行至北京时间 ${untilStr}。`;
      showBanner(nextOn ? onText : '夜班开关已关闭。', 'success');
    } catch (err) {
      showBanner(`保存夜班开关失败：${err.message}`, 'error');
    } finally {
      state.busy.autoloop = false;
      renderTopbar();
    }
  }

  // ───── 打开夜班开关：选到几点 → 开班。睡前预检是可选的（想先定几件要你定的事就点「预检」），没跑、没答都不挡开班 ─────
  function pendingPrecheckQuestions() {
    const out = [];
    for (const it of state.assign.items) {
      const r = state.assign.results[it.id];
      if (!r || r.answeredAt || !Array.isArray(r.questions)) continue;
      r.questions.forEach((q, i) => out.push({ id: it.id, i, key: `${it.id}#${i}`, q }));
    }
    return out;
  }

  function isReplyComplete(reply) {
    return Boolean(reply) && (reply.choice === 'recommend' || (reply.choice === 'custom' && String(reply.text || '').trim() !== ''));
  }

  // 预检结果上面那句话。预检只是让你睡前先定几件事：答了的附进任务说明；没答的、没预检结果的都不挡开班，夜里碰到要你定的会挂起来等你
  function assignSummaryText() {
    const a = state.assign;
    const pending = pendingPrecheckQuestions();
    const left = pending.filter(x => !isReplyComplete(a.replies[x.key])).length;
    const missing = a.items.filter(it => !a.results[it.id]).length;
    const parts = [];
    if (a.phase === 'failed') parts.push(`预检没跑完${a.message ? `（${a.message}）` : ''}，不影响开班。`);
    if (pending.length === 0) parts.push(missing === a.items.length ? '没有预检结果，可以直接开班。' : '没有要你定的事，可以直接开班。');
    else parts.push(`共 ${pending.length} 个预计要你定的事${left ? `，还剩 ${left} 个没答` : '，都答完了'}。答了的会附进任务说明；没答的不挡开班，夜里碰到会挂起来等你。`);
    if (missing && missing < a.items.length) parts.push(`有 ${missing} 件任务没有预检结果，不影响开班。`);
    return parts.join('');
  }

  // 开班只看队列里有没有任务：预检没跑、没跑完、问题没答都能开（常浩 12-08：不需要开班前演练）
  function canStartAssigned() {
    const a = state.assign;
    return !a.busy && a.items.length > 0;
  }

  function showAssignFeedback(message, type = 'error') {
    els.assignFeedback.textContent = message;
    els.assignFeedback.classList.remove('is-success', 'is-error');
    els.assignFeedback.classList.add(type === 'error' ? 'is-error' : 'is-success');
    els.assignFeedback.hidden = false;
  }

  function updateAssignStartButton() {
    els.btnAssignStart.disabled = !canStartAssigned();
    els.btnAssignStart.textContent = state.assign.busy ? '正在开班…' : '开班';
  }

  function renderAssignPanel() {
    const a = state.assign;
    els.assignQueue.innerHTML = a.items.length
      ? a.items.map((it, idx) => `<li><span class="num">${idx + 1}.</span> ${escapeHtml(String(it.task).split('\n')[0])}<span class="assign-queue-meta"> · ${escapeHtml(WORKFLOW_LABELS[it.workflow] || WORKFLOW_LABELS.dev)} · ${escapeHtml(projectNameFor(it.project))}</span></li>`).join('')
      : '<li class="assign-queue-empty">今晚队列是空的：先在左边写好任务，点「放进今晚队列」，再来开班。</li>';

    const statusText = {
      idle: '可选：想睡前先定几件事就点预检，不点也能开班',
      running: '预检中：正在看每件任务有没有要你定的事…不用等，可以直接开班',
      done: '预检完成',
      unavailable: '预检还没上线：只能看已有的预检结果，不影响开班',
      failed: `预检没跑完${a.message ? `（${a.message}）` : ''}：不影响开班，想看可以重新预检`,
    }[a.phase] || '';
    els.assignPrecheckStatus.textContent = statusText;
    els.btnPrecheck.disabled = a.busy || a.phase === 'running' || !a.items.length;
    els.btnPrecheck.textContent = a.phase === 'idle' ? '预检' : '重新预检';

    if (a.phase === 'idle' || a.phase === 'running') {
      els.assignQuestions.innerHTML = '';
    } else {
      const groups = a.items.map((it, idx) => {
        const r = a.results[it.id];
        const head = `<p class="assign-q-task"><span class="num">${idx + 1}.</span> ${escapeHtml(String(it.task).split('\n')[0])}</p>`;
        if (r && r.answeredAt) return `<div class="assign-q-group">${head}<p class="assign-q-none">已答过，答复写在任务里。</p></div>`;
        if (!r || !Array.isArray(r.questions) || r.questions.length === 0) {
          return `<div class="assign-q-group">${head}<p class="assign-q-none">${r ? '没有要你定的事。' : '没有预检结果，不影响开班。'}</p></div>`;
        }
        const qs = r.questions.map((q, i) => {
          const key = `${it.id}#${i}`;
          const reply = a.replies[key];
          const isRec = reply?.choice === 'recommend';
          const isCustom = reply?.choice === 'custom';
          return `
            <li class="assign-q${isReplyComplete(reply) ? ' is-answered' : ''}">
              <p class="assign-q-text">${escapeHtml(q.q)}</p>
              ${q.recommendation ? `<p class="assign-q-rec">推荐：${escapeHtml(q.recommendation)}</p>` : ''}
              <div class="assign-q-actions">
                <button type="button" class="btn ${isRec ? 'btn-primary' : 'btn-secondary'} btn-compact btn-q-reply" data-key="${escapeHtml(key)}" data-choice="recommend" aria-pressed="${isRec}">按推荐</button>
                <button type="button" class="btn ${isCustom ? 'btn-primary' : 'btn-secondary'} btn-compact btn-q-reply" data-key="${escapeHtml(key)}" data-choice="custom" aria-pressed="${isCustom}">自己填一句</button>
              </div>
              ${isCustom ? `<textarea class="textarea textarea-compact q-custom-input" data-key="${escapeHtml(key)}" rows="2" placeholder="写一句你的决定">${escapeHtml(reply.text || '')}</textarea>` : ''}
            </li>`;
        }).join('');
        return `<div class="assign-q-group">${head}<ul class="assign-q-list">${qs}</ul></div>`;
      });
      els.assignQuestions.innerHTML = `<p class="assign-q-summary">${escapeHtml(assignSummaryText())}</p>${groups.join('')}`;
    }
    updateAssignStartButton();
  }

  function openAssignPanel() {
    const until = (state.untilDirty ? (els.autoloopUntil.value || state.draftUntil) : els.autoloopUntil.value)
      || isoToBeijingDatetimeLocal(usableSavedUntil() || state.defaultUntil || '');
    state.assign = { open: true, phase: 'idle', runId: null, message: '', items: [...state.queue], results: {}, versions: {}, replies: {}, busy: false };
    els.assignUntil.value = until || '';
    els.assignFeedback.hidden = true;
    renderAssignPanel();
    els.assignModal.hidden = false;
  }

  function closeAssignPanel() {
    state.assign.open = false;
    els.assignModal.hidden = true;
  }

  async function pollPrecheckOnce() {
    const a = state.assign;
    const data = await apiFetch(`/api/precheck?runId=${encodeURIComponent(a.runId)}`);
    if (!state.assign.open || state.assign !== a) return true;
    if (data.run && data.run.isActive) return false;
    a.results = data.results || {};
    a.versions = data.versions || {};
    if (data.run && String(data.run.status).toLowerCase() === 'completed') {
      a.phase = 'done';
    } else {
      a.phase = 'failed';
      a.message = data.run?.detail || '预检运行没有正常结束';
    }
    return true;
  }

  async function startPrecheck() {
    const a = state.assign;
    if (a.phase === 'running' || a.busy) return;
    a.phase = 'running';
    a.message = '';
    a.replies = {};
    a.results = {};
    a.versions = {};
    a.runId = null;
    els.assignFeedback.hidden = true;
    renderAssignPanel();
    try {
      const data = await apiFetch('/api/precheck', { method: 'POST', body: JSON.stringify({}) });
      if (state.assign !== a || !a.open) return;
      if (!data.available) {
        a.phase = 'unavailable';
        a.results = data.results || {};
        a.versions = data.versions || {};
        renderAssignPanel();
        return;
      }
      a.runId = data.runId;
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, precheckPollMs));
        if (state.assign !== a || !a.open) return;
        if (await pollPrecheckOnce()) break;
      }
    } catch (err) {
      if (state.assign !== a) return;
      a.phase = 'failed';
      a.message = err.message;
    }
    if (state.assign === a && a.open) renderAssignPanel();
  }

  async function confirmStartAssigned() {
    const a = state.assign;
    if (!canStartAssigned()) return;
    const answers = {};
    // 只交答了的那几条；没答的不交、不挡开班
    for (const x of pendingPrecheckQuestions()) {
      const reply = a.replies[x.key];
      if (!isReplyComplete(reply)) continue;
      (answers[x.id] ||= []).push({ q: x.q.q, choice: reply.choice, text: reply.choice === 'custom' ? reply.text.trim() : '' });
    }
    a.busy = true;
    updateAssignStartButton();
    try {
      // 带上页面展示的预检版本：服务端只在你交了答复时核对答复对应的是不是这一版的问题
      const payload = { answers, precheck: { runId: a.phase === 'done' ? a.runId : null, versions: a.versions || {} } };
      if (els.assignUntil.value) payload.until = els.assignUntil.value;
      const data = await apiFetch('/api/autoloop/start', { method: 'POST', body: JSON.stringify(payload) });
      state.autoloop = data.autoloop;
      state.untilDirty = false;
      state.draftUntil = null;
      closeAssignPanel();
      renderTopbar();
      showBanner(`已开班：今晚按队列顺序做 ${a.items.length} 件指派任务，做到北京时间 ${formatBeijingMonthDayTime(data.autoloop.until)}，做完就收工。`, 'success');
      await refreshAll({ silent: true });
    } catch (err) {
      showAssignFeedback(`开班失败：${err.message}`);
    } finally {
      a.busy = false;
      if (state.assign === a && a.open) renderAssignPanel();
    }
  }

  async function answerQuestion(runId, wait, choice) {
    const key = `${runId}\n${wait}`;
    if (state.answering.has(key)) return;
    const q = state.questions.find(x => x.runId === runId && x.wait === wait);
    const text = String(state.answerDrafts.get(key) || '').trim();
    const finalChoice = choice || text;
    if (!finalChoice) {
      showBanner('请先写下你的答复。', 'error');
      return;
    }
    if (choice === '换个做法' && !text) {
      showBanner('选「换个做法」要先在框里写一句具体怎么做。', 'error');
      return;
    }
    state.answering.add(key);
    renderWaiting();
    try {
      const body = { runId, wait, choice: finalChoice };
      if (choice && text) body.reason = text;
      const data = await apiFetch('/api/questions/answer', { method: 'POST', body: JSON.stringify(body) });
      state.answerDrafts.delete(key);
      showBanner(data.verified
        ? `已答复「${q?.title || '工作流提问'}」，工作流接着做。`
        : '答复已发出，T3 还没确认收到，稍后刷新看看是否还在「等你」里。', data.verified ? 'success' : 'info');
    } catch (err) {
      showBanner(`答复失败：${err.message}`, 'error');
    } finally {
      state.answering.delete(key);
      await refreshAll({ silent: true });
      renderWaiting({ force: true });
    }
  }

  function openStopModal() {
    const activeRuns = state.runs.filter(r => r.isActive);
    if (activeRuns.length) {
      els.stopModalDesc.textContent = `这会立刻关闭夜班开关，并取消下面 ${activeRuns.length} 条正在进行的任务。已经提交的分支和 PR 会保留。`;
      els.stopModalRuns.innerHTML = activeRuns
        .map(r => `<li>${escapeHtml(r.title)}</li>`)
        .join('');
      els.stopModalRuns.hidden = false;
    } else {
      els.stopModalDesc.textContent = '当前没有在跑的派单任务。确认后仍会关闭夜班开关，并取消后台任何在跑的 paios 工作流。';
      els.stopModalRuns.hidden = true;
    }
    els.stopModal.hidden = false;
    els.btnStopCancel.focus();
  }

  function closeStopModal() {
    els.stopModal.hidden = true;
  }

  async function executeStopAll() {
    if (state.busy.stopAll) return;
    state.busy.stopAll = true;
    els.btnStopConfirm.disabled = true;
    els.btnStopConfirm.textContent = '正在停止…';
    try {
      const data = await apiFetch('/api/stop-all', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      closeStopModal();
      const count = (data.cancelled || []).length;
      showBanner(`已关闭夜班开关并回读确认，已停止 ${count} 条任务。`, 'success');
      await refreshAll({ silent: true });
    } catch (err) {
      closeStopModal();
      showBanner(`全部停止失败：${err.message}`, 'error');
    } finally {
      state.busy.stopAll = false;
      els.btnStopConfirm.disabled = false;
      els.btnStopConfirm.textContent = '确认全部停止';
    }
  }

  async function handleDispatch(mode) {
    if (state.busy.dispatch) return;
    clearDispatchFeedback();
    const task = els.taskInput.value.trim();
    const project = els.projectSelect.value;
    const implementer = els.implementerSelect.value || 'claude';
    const workflow = els.workflowSelect.value || 'dev';

    if (!task) {
      showDispatchFeedback('请先写清任务说明。', 'error');
      els.taskInput.focus();
      return;
    }
    if (!project) {
      showDispatchFeedback('请先选择一个项目。', 'error');
      els.projectSelect.focus();
      return;
    }

    // 同一次用户操作（含超时重试）复用同一个任务编号，防止重复派单或入队
    const sig = JSON.stringify([mode, project, task, implementer, workflow]);
    if (!state.pendingTaskId || state.pendingTaskSig !== sig) {
      state.pendingTaskId = generateClientTaskId(nowFn());
      state.pendingTaskSig = sig;
    }
    const id = state.pendingTaskId;

    state.busy.dispatch = true;
    els.btnDispatchNow.disabled = true;
    els.btnEnqueue.disabled = true;
    try {
      if (mode === 'now') {
        const data = await apiFetch('/api/dispatch', {
          method: 'POST',
          body: JSON.stringify({ id, project, task, implementer, workflow }),
        });
        els.taskInput.value = '';
        clearPendingTaskId();
        const prefix = data.deduplicated ? '该任务已启动，未重复派单' : '已启动任务';
        showDispatchFeedback(`${prefix}（编号 ${data.id}，${WORKFLOW_LABELS[workflow]}），交给 ${IMPLEMENTER_LABELS[implementer] || implementer} 执行；遇到要你定的事会出现在右边「等你」里。`, 'success');
      } else {
        const data = await apiFetch('/api/queue', {
          method: 'POST',
          body: JSON.stringify({ id, project, task, implementer, workflow }),
        });
        els.taskInput.value = '';
        clearPendingTaskId();
        const prefix = data.deduplicated ? '该任务已在今晚队列中，未重复写入' : `已放进今晚队列（${WORKFLOW_LABELS[workflow]}，排在队尾）`;
        showDispatchFeedback(`${prefix}（编号 ${data.item.id}）。`, 'success');
      }
      await refreshAll({ silent: true });
    } catch (err) {
      showDispatchFeedback(err.message, 'error');
    } finally {
      state.busy.dispatch = false;
      els.btnDispatchNow.disabled = false;
      updateEnqueueAvailability();
    }
  }

  function toggleRunExpand(runId) {
    if (state.expandedRuns.has(runId)) {
      state.expandedRuns.delete(runId);
      renderRuns();
    } else {
      state.expandedRuns.add(runId);
      renderRuns();
      fetchRunDetail(runId);
    }
  }

  els.btnRefresh.addEventListener('click', () => refreshAll());
  els.globalBannerClose.addEventListener('click', hideBanner);

  els.autoloopSwitch.addEventListener('click', () => {
    // 打开：先弹出开班面板（选到几点；预检是可选的），开班时才写开关；
    // 关掉，或夜班正在进行时重新打开（这一班的结束时间已定），照旧直接写开关
    // 指派模式下打开一律走开班面板（夜班还在做时也不直接恢复开关）；测试模式照旧
    if (switchShownOn()) { saveAutoloop(false); return; }
    if (state.nightActive && state.autoloop.mode !== 'assigned') { saveAutoloop(true); return; }
    openAssignPanel();
  });

  els.btnPrecheck.addEventListener('click', () => { startPrecheck(); });
  els.btnAssignCancel.addEventListener('click', closeAssignPanel);
  els.btnAssignStart.addEventListener('click', () => { confirmStartAssigned(); });
  els.assignModal.addEventListener('click', e => {
    if (e.target === els.assignModal) { closeAssignPanel(); return; }
  });
  els.assignQuestions.addEventListener('click', e => {
    const btn = e.target.closest('.btn-q-reply');
    if (!btn) return;
    const { key, choice } = btn.dataset;
    const prev = state.assign.replies[key];
    state.assign.replies[key] = { choice, text: choice === 'custom' ? (prev?.text || '') : '' };
    renderAssignPanel();
  });
  els.assignQuestions.addEventListener('input', e => {
    const key = e.target?.dataset?.key;
    if (!key || !e.target.classList?.contains('q-custom-input')) return;
    state.assign.replies[key] = { choice: 'custom', text: e.target.value };
    // 正在输入不重画（会丢光标），只就地更新这张卡的状态和汇总行
    e.target.closest?.('.assign-q')?.classList.toggle('is-answered', isReplyComplete(state.assign.replies[key]));
    const summary = els.assignQuestions.querySelector?.('.assign-q-summary');
    if (summary) summary.textContent = assignSummaryText();
    updateAssignStartButton();
  });

  function renderWorkflowHint() {
    els.workflowHint.textContent = WORKFLOW_HINTS[els.workflowSelect.value] || WORKFLOW_HINTS.dev;
  }
  renderWorkflowHint();
  els.workflowSelect.addEventListener('change', () => {
    renderWorkflowHint();
    clearPendingTaskId();
  });

  els.autoloopUntil.addEventListener('input', () => {
    state.untilDirty = true;
    state.draftUntil = els.autoloopUntil.value;
  });

  els.autoloopUntil.addEventListener('change', () => {
    state.untilDirty = true;
    state.draftUntil = els.autoloopUntil.value;
    // 只有开关确实生效、确定没有夜班在跑时，改时间才顺手保存；过期或状态不明时不保存（否则会绕过开班预检把开关续上）
    if (state.autoloop.active !== false && state.autoloop.on && !state.nightActive && !state.nightCurrent?.unknown && els.autoloopUntil.value) {
      saveAutoloop(true);
    }
  });

  els.btnStopAll.addEventListener('click', openStopModal);
  els.btnStopCancel.addEventListener('click', closeStopModal);
  els.btnStopConfirm.addEventListener('click', executeStopAll);
  els.stopModal.addEventListener('click', e => {
    if (e.target === els.stopModal) closeStopModal();
  });
  doc.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !els.stopModal.hidden) closeStopModal();
    if (e.key === 'Escape' && !els.assignModal.hidden) closeAssignPanel();
  });

  els.dispatchForm.addEventListener('submit', e => {
    e.preventDefault();
    handleDispatch('now');
  });

  els.btnEnqueue.addEventListener('click', () => {
    handleDispatch('queue');
  });

  els.taskInput.addEventListener('input', clearPendingTaskId);
  els.projectSelect.addEventListener('change', clearPendingTaskId);
  els.implementerSelect.addEventListener('change', clearPendingTaskId);

  els.taskInput.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleDispatch('now');
    }
  });

  els.queueContainer.addEventListener('click', async e => {
    const moveBtn = e.target.closest('.btn-move-queue');
    if (moveBtn) {
      const id = moveBtn.dataset.queueId;
      if (!id) return;
      moveBtn.disabled = true;
      try {
        const data = await apiFetch(`/api/queue/${encodeURIComponent(id)}/move`, {
          method: 'POST',
          body: JSON.stringify({ direction: moveBtn.dataset.direction }),
        });
        state.queue = data.items || state.queue;
        renderQueue();
      } catch (err) {
        showBanner(`调整顺序失败：${err.message}`, 'error');
      }
      await refreshAll({ silent: true });
      return;
    }
    const btn = e.target.closest('.btn-remove-queue');
    if (!btn) return;
    const id = btn.dataset.queueId;
    if (!id) return;
    btn.disabled = true;
    btn.textContent = '移除中…';
    try {
      await apiFetch(`/api/queue/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await refreshAll({ silent: true });
    } catch (err) {
      showBanner(`移除队列任务失败：${err.message}`, 'error');
      btn.disabled = false;
      btn.textContent = '移除';
      // 失败时队列可能已变（例如删掉的同一刻夜班开工），按最新状态重画
      await refreshAll({ silent: true });
    }
  });

  els.runsTbody.addEventListener('click', e => {
    if (e.target.closest('a')) return;
    const row = e.target.closest('.run-row');
    if (!row) return;
    toggleRunExpand(row.dataset.runId);
  });

  els.runsTbody.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.run-row');
    if (!row) return;
    e.preventDefault();
    toggleRunExpand(row.dataset.runId);
  });

  els.waitingPanel.addEventListener('input', e => {
    if (!e.target?.classList?.contains('answer-reason')) return;
    state.answerDrafts.set(`${e.target.dataset.runId}\n${e.target.dataset.wait}`, e.target.value);
  });

  els.waitingPanel.addEventListener('click', e => {
    const answerBtn = e.target.closest('.btn-answer-question');
    if (answerBtn) {
      answerQuestion(answerBtn.dataset.runId, answerBtn.dataset.wait, answerBtn.dataset.choice || '');
      return;
    }
    const jumpBtn = e.target.closest('.btn-jump-run');
    if (!jumpBtn) return;
    const runId = jumpBtn.dataset.runId;
    if (!runId) return;
    if (!state.expandedRuns.has(runId)) {
      state.expandedRuns.add(runId);
      renderRuns();
      fetchRunDetail(runId);
    }
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      const targetRow = els.runsTbody.querySelector(`.run-row[data-run-id="${CSS.escape(runId)}"]`);
      targetRow?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  });

  els.reportDateSelect.addEventListener('change', async () => {
    state.selectedDate = els.reportDateSelect.value || null;
    try {
      const query = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : '';
      const data = await apiFetch(`/api/reports${query}`);
      state.reportData = data;
      renderReportAndVerify();
    } catch (err) {
      showBanner(`切换报告日期失败：${err.message}`, 'error');
    }
  });

  let timer = null;
  if (pollMs > 0) {
    timer = setInterval(() => {
      if (!doc.hidden && els.stopModal.hidden && els.assignModal.hidden) {
        refreshAll({ silent: true });
      }
    }, pollMs);
  }

  return {
    state,
    els,
    refreshAll,
    saveAutoloop,
    handleDispatch,
    openAssignPanel,
    startPrecheck,
    confirmStartAssigned,
    answerQuestion,
    destroy: () => { if (timer) clearInterval(timer); },
  };
}

if (typeof document !== 'undefined' && document.getElementById('dispatch-form')) {
  const app = initWorkbenchApp();
  app.refreshAll();
}
