// 每个型号写代码的成绩（#195）：只从 T3 的真实运行记录算，不估。
// 一件 = 一次「一次做完」，或者分步推进里的一步。算在第一次送审那一版是谁写的头上；中途换家、后面别人返修的，不算后来的人。
// 没送过审的、查不到用的是哪个型号的都不算，单独给出件数，不悄悄混进别人名下
const done = s => s.kind === 'agent' && s.status === 'completed';
// 补证据的那一步（review-N-ev-*）只核证据齐不齐，工作流不拿它当结论，这里也不算
const roundOf = s => Number(/^review-\d+-ev/.test(s.name) ? NaN : s.name.match(/^review-(\d+)/)?.[1] ?? NaN);

export function unitScore({ steps }) {
  const reviews = steps.filter(s => done(s) && !Number.isNaN(roundOf(s)) && typeof s.result?.verdict === 'string');
  if (!reviews.length) return null;
  // 同一轮审了不止一次的（等到额度后重审），以这一轮最后的结论为准
  const last = new Map(reviews.map(s => [roundOf(s), s.result.verdict]));
  const wrote = steps.filter(s => done(s) && /^impl/.test(s.name) && s.endedAt <= reviews[0].startedAt).at(-1);
  return { threadId: wrote?.threadId ?? null, who: wrote?.who ?? null, first: last.get(Math.min(...last.keys())) === 'pass', back: [...last.values()].filter(v => v !== 'pass').length };
}

// 返回 { models: { 型号编号: { who, n, first, back } }, unknown: 查不到型号的件数 }
export function scoresOf(trees, modelsOf) {
  const units = trees.flatMap(t => (t.run.workflow === 'paios-dev' ? [t] : t.children)).map(unitScore).filter(Boolean);
  const names = modelsOf(units.map(u => u.threadId)), models = {};
  let unknown = 0;
  for (const u of units) {
    const id = names[u.threadId];
    if (!id) { unknown += 1; continue; }
    const m = models[id] ??= { who: u.who, n: 0, first: 0, back: 0 };
    m.n += 1;
    m.first += Number(u.first);
    m.back += u.back;
  }
  return { models, unknown };
}
