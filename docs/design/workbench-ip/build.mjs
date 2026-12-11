/**
 * 生成煤球怪值班的试玩页：node docs/design/workbench-ip/build.mjs <输出目录>，再把输出目录整个发布成 Artifact。
 * 里面的工作台就是定稿页 docs/design/workbench-home-b/index.html，煤球怪就是真页面用的 workbench/public/meiqiu.js。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), src = path.join(here, '../workbench-home-b'), out = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('要给一个输出目录');
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
const swap = (from, to) => { if (html.split(from).length !== 2) throw new Error(`定稿页里应该正好有一处：${from}`); html = html.replace(from, () => to); };
swap('../../../workbench/public/meiqiu.js', 'meiqiu.js');
swap('</body>', '<script src="play.js"></script>\n</body>');
// 侧栏里指向别的设计稿的链接，发布后打不开，留在原地
html = html.replace(/href="\.\.\/workbench-(data|settings)\/index\.html"/g, 'href="#" onclick="return false"');
fs.mkdirSync(path.join(out, 'icons'), { recursive: true });
fs.writeFileSync(path.join(out, 'app.html'), html);
const copy = (from, to) => fs.copyFileSync(from, path.join(out, to));
for (const f of ['index.html', 'play.js']) copy(path.join(here, f), f);
copy(path.join(here, '../../../workbench/public/meiqiu.js'), 'meiqiu.js');
copy(path.join(src, 'bg-field.js'), 'bg-field.js');
for (const f of fs.readdirSync(path.join(src, 'icons'))) copy(path.join(src, 'icons', f), `icons/${f}`);
console.log(out);
