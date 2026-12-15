// 本机追加日志。各账独立校验。仅候选和对照日检可以完成有同源临时文件的中断写入。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function journal({ dir, now, initial, apply, invalid, stale, writeError, recoverable = false }) {
  // 目录外留最后一条的硬链接。不复制正文，单条、尾部甚至整个日志目录丢失都能发现。
  const head = dir + '.head';
  // 编号已独占、头尚未发布时，原临时名和编号应当仍是同一份文件。
  // 只消费原写入者留下的那个名字。即使另一实例先完成，也不能把旧头重新盖到下一笔上。
  async function finish(files, n, previous) {
    if (!n) invalid();
    if (n === 1) {
      try { await fs.lstat(head); invalid(); }
      catch (err) { if (err.code !== 'ENOENT') throw err; }
    } else if (await fs.readFile(head, 'utf8') !== previous) invalid();
    const tail = await fs.lstat(path.join(dir, n + '.json'));
    if (!tail.isFile() || tail.nlink !== 2) invalid();
    for (const name of files) {
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/.test(name)) continue;
      const temp = path.join(dir, name), other = await fs.lstat(temp);
      if (other.isFile() && tail.dev === other.dev && tail.ino === other.ino) {
        await fs.rename(temp, head);
        return;
      }
    }
    invalid();
  }
  async function read({ finishPending = false } = {}) {
    const c = { revision: 'initial', count: 0, ...initial() };
    let files;
    try { files = await fs.readdir(dir); }
    catch (err) { if (err.code === 'ENOENT') files = []; else invalid(); }
    const n = files.filter(f => !f.endsWith('.tmp') && f !== '.DS_Store').length;
    try {
      let previous, tail;
      for (let i = 1; i <= n; i++) {
        const raw = await fs.readFile(path.join(dir, `${i}.json`), 'utf8');
        apply(c, JSON.parse(raw));
        if (recoverable) { previous = tail; tail = raw; }
      }
      const raw = await fs.readFile(head, 'utf8').catch(err => {
        if (err.code === 'ENOENT' && recoverable && finishPending && n === 1) return null;
        throw err;
      });
      if (recoverable && raw !== tail) {
        if (!finishPending) invalid();
        await finish(files, n, previous);
        return read();
      }
      if (!n || JSON.parse(raw).checksum !== c.revision) invalid();
    } catch (err) {
      if (n || err.code !== 'ENOENT') invalid();
    }
    return c;
  }
  async function append(c, data) {
    const event = { ...data, at: now().toISOString() };
    const record = { event, checksum: hash([c.revision, event]) };
    apply(c, record);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, randomUUID() + '.tmp');
    let linked = false;
    try {
      await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
      await fs.link(temp, path.join(dir, `${c.count}.json`));
      linked = true;
      await fs.rename(temp, head);
    } catch (err) {
      if (err.code === 'EEXIST') stale();
      writeError();
    } finally { if (!recoverable || !linked) await fs.unlink(temp).catch(() => {}); }
    return c;
  }
  return { read, append };
}
