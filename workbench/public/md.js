// 报告全文用的最小 Markdown：标题、列表、表格、代码块、加粗、行内代码。先整段转义再加标记，原文里的标签只会当字显示。
// 链接不做成可点的：地址是执行方写的，照原样给人看，要开自己复制
import { esc } from './ui.js';

const line = t => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
const cellsOf = t => t.trim().replace(/^\||\|$/g, '').split('|').map(x => line(x.trim()));

export function md(text) {
  const rows = String(text ?? '').replace(/\r\n?/g, '\n').split('\n'), out = [];
  const take = test => { const got = []; while (rows.length && test(rows[0])) got.push(rows.shift()); return got; };
  while (rows.length) {
    const t = rows[0];
    if (!t.trim()) { rows.shift(); continue; }
    if (/^\s*```/.test(t)) { rows.shift(); out.push(`<pre>${esc(take(x => !/^\s*```/.test(x)).join('\n'))}</pre>`); rows.shift(); continue; }
    if (/^#{1,6}\s/.test(t)) { out.push(`<h3>${line(rows.shift().replace(/^#+\s*/, ''))}</h3>`); continue; }
    if (/^\s*\|.*\|\s*$/.test(t) && /^\s*\|[\s:|-]+\|\s*$/.test(rows[1] ?? '')) {
      const [head, , ...body] = take(x => /^\s*\|.*\|\s*$/.test(x));
      out.push(`<table><thead><tr>${cellsOf(head).map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${cellsOf(r).map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const mark = /^\s*(?:[-*+]|\d+[.、)])\s+/;
    if (mark.test(t)) {
      const tag = /^\s*\d/.test(t) ? 'ol' : 'ul', start = tag === 'ol' ? Number(t.match(/\d+/)[0]) : 1;
      out.push(`<${tag}${start > 1 ? ` start="${start}"` : ''}>${take(x => mark.test(x)).map(x => `<li>${line(x.replace(mark, ''))}</li>`).join('')}</${tag}>`);
      continue;
    }
    // 一段话：第一行无论如何都收下，不会原地打转
    out.push(`<p>${[rows.shift(), ...take(x => x.trim() && !mark.test(x) && !/^(#{1,6}\s|\s*```|\s*\|.*\|\s*$)/.test(x))].map(line).join('<br>')}</p>`);
  }
  return out.join('');
}
