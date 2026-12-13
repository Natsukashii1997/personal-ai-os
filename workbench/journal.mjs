// 本机追加日志。只在主动操作时读取，版本和思维评审各用自己的目录、校验链和变更规则。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function journal({ dir, now, initial, apply, invalid, stale, writeError }) {
  // 目录外留最后一条的硬链接。不复制正文，单条、尾部甚至整个日志目录丢失都能发现。
  const head = dir + '.head';
  async function read() {
    const c = { revision: 'initial', count: 0, ...initial() };
    let files;
    try { files = await fs.readdir(dir); }
    catch (err) { if (err.code === 'ENOENT') files = []; else invalid(); }
    const n = files.filter(f => !f.endsWith('.tmp') && f !== '.DS_Store').length;
    try {
      for (let i = 1; i <= n; i++) apply(c, JSON.parse(await fs.readFile(path.join(dir, `${i}.json`), 'utf8')));
      const last = JSON.parse(await fs.readFile(head, 'utf8'));
      if (!n || last.checksum !== c.revision) invalid();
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
    try {
      await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
      await fs.link(temp, path.join(dir, `${c.count}.json`));
      await fs.rename(temp, head);
    } catch (err) {
      if (err.code === 'EEXIST') stale();
      writeError();
    } finally { await fs.unlink(temp).catch(() => {}); }
    return c;
  }
  return { read, append };
}
