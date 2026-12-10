// 常浩在报告里点过的：签收、回过的「等你定」、留到下次的事。T3 里没有这些，工作台自己存一个文件；写入先写临时文件再改名，不会留半份。
import fs from 'node:fs/promises';
import path from 'node:path';

export function createMarks(file) {
  let chain = Promise.resolve();
  const read = async () => {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (err) {
      if (err.code === 'ENOENT') return { works: {} };
      throw new Error(`读不了报告的签收记录（${file}）：${err.message}`);
    }
  };
  return {
    read,
    // fn 直接改这件工程名下的 { sign, answers, aside }
    update(workId, fn) {
      const run = chain.then(async () => {
        const all = await read();
        const own = all.works[workId] ??= {};
        fn(own);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(`${file}.tmp`, JSON.stringify(all, null, 1));
        await fs.rename(`${file}.tmp`, file);
        return own;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}
