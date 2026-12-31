// 执行方交回的说明里提到的本机文件：确认卡上点开就能看（#184）。
// 说明是执行方写的，不能它写什么就开什么：只认文档和图片，跟着软链走到底以后还得在允许的目录里。
import fs from 'node:fs/promises';
import path from 'node:path';

const EXT = '\\.(?:html?|md|pdf|png|jpe?g|webp|csv|txt)';
const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inside = (root, file) => { const r = path.relative(root, file); return r !== '' && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r); };

// 返回 [{ raw: 原文里的写法, name: 卡上显示的名字，各不相同, path: 真实路径 }]，不存在的、不让开的不列
export async function namedFiles(text, { homeDir, roots }) {
  // 路径里可以有空格和中文标点，所以碰到下一个路径的开头就停，不把两个路径吞成一个
  const start = `(?:${literal(homeDir)}|~)/`;
  const found = String(text ?? '').match(new RegExp(`${start}(?:(?!${start})[^\\n"'<>|*?\`]){1,400}?${EXT}(?![\\w.-]*\\w)`, 'gi')) ?? [];
  const allowed = (await Promise.all(roots.filter(Boolean).map(r => fs.realpath(r).catch(() => null)))).filter(Boolean);
  const out = [];
  for (const raw of new Set(found)) {
    const real = await fs.realpath(raw.startsWith('~/') ? path.join(homeDir, raw.slice(2)) : raw).catch(() => null);
    // 软链可能指到别的类型，扩展名按真实文件再认一次
    if (!real || !new RegExp(`${EXT}$`, 'i').test(real) || !allowed.some(r => inside(r, real))) continue;
    if (!(await fs.stat(real)).isFile() || out.some(x => x.path === real)) continue;
    out.push({ raw, path: real });
  }
  // 同名的往上带目录，带到分得清为止：打开时按这个名字找，不能点第二份却开第一份
  const tail = (file, n) => file.split(path.sep).slice(-n).join('/');
  return out.map(f => { let n = 1; while (out.some(x => x !== f && tail(x.path, n) === tail(f.path, n))) n += 1; return { ...f, name: tail(f.path, n) }; });
}
