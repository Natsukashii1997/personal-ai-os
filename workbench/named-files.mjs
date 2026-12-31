// 执行方交回的说明里提到的本机文件：确认卡上点开就能看（#184）。
// 说明是执行方写的，不能它写什么就开什么：只认文档和图片，跟着软链走到底以后还得在允许的目录里。
import fs from 'node:fs/promises';
import path from 'node:path';

const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inside = (root, file) => { const r = path.relative(root, file); return r !== '' && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r); };

// 返回 [{ raw: 原文里的写法, name: 文件名, path: 真实路径 }]，不存在的、不让开的不列
export async function namedFiles(text, { homeDir, roots }) {
  const found = String(text ?? '').match(new RegExp(`(?:${literal(homeDir)}|~)/[^\\n"'<>|*?\`]+?\\.(?:html?|md|pdf|png|jpe?g|webp|csv|txt)(?![\\w.-]*\\w)`, 'gi')) ?? [];
  const allowed = (await Promise.all(roots.filter(Boolean).map(r => fs.realpath(r).catch(() => null)))).filter(Boolean);
  const out = [];
  for (const raw of new Set(found)) {
    const real = await fs.realpath(raw.startsWith('~/') ? path.join(homeDir, raw.slice(2)) : raw).catch(() => null);
    // 软链可能指到别的类型，扩展名按真实文件再认一次
    if (!real || !/\.(?:html?|md|pdf|png|jpe?g|webp|csv|txt)$/i.test(real) || !allowed.some(r => inside(r, real))) continue;
    if (!(await fs.stat(real)).isFile() || out.some(x => x.path === real)) continue;
    out.push({ raw, name: path.basename(real), path: real });
  }
  return out;
}
