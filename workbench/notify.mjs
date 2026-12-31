// 飞书私发常浩本人，和夜班报告走同一个机器人、同一个会话（DigitalTwin 目录里的 owner_chat_id、lark_cli）。
// 四种时候发：T3 Code 停了、约好的托管过了时间没开工、工作流停下等他定、白天的活做完出报告（夜班的报告由夜班自己发）。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export function createFeishu({ dir }) {
  return async (text, key) => {
    const [chat, lark] = await Promise.all(['owner_chat_id', 'lark_cli'].map(async f => (await fs.readFile(path.join(dir, f), 'utf8')).trim()));
    await new Promise((resolve, reject) => {
      execFile(lark, ['--profile', 'cli_a96f5f9ac63adcd4', 'im', '+messages-send', '--chat-id', chat, '--text', text, '--idempotency-key', key.slice(0, 50), '--as', 'bot', '--format', 'json'],
        { timeout: 60_000 }, (err, _out, stderr) => (err ? reject(new Error(`飞书没发出去：${String(stderr || err.message).slice(-200)}`)) : resolve()));
    });
  };
}

// 每分钟看一次。state 落盘：重启工作台不会把发过的再发一遍，也不会把以前的旧报告补发出来
export function createWatch({ look, send, file, now = () => new Date(), log = console.error }) {
  let state = null, misses = 0;
  const load = async () => {
    try { state = JSON.parse(await fs.readFile(file, 'utf8')); } catch { state = { online: null, since: now().toISOString(), sent: [] }; }
  };
  const save = async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify({ ...state, sent: state.sent.slice(-500) }));
    await fs.rename(`${file}.tmp`, file);
  };
  const once = async (key, text) => {
    if (state.sent.includes(key)) return;
    await send(text, key);
    state.sent.push(key);
    await save();
  };
  return async function tick() {
    if (!state) await load();
    try {
      const { online, questions, finished, missed = [] } = await look(state.since);
      misses = online ? 0 : misses + 1;
      if (online && state.online !== true) { state.online = true; await save(); }
      // 连着两次连不上才算停了；只在「本来开着、后来停了」时说一次，恢复前不重复
      if (misses >= 2 && state.online === true) {
        await send('T3 Code 停了：派出去的活都不会动，约好的托管也开不了工。打开 T3 Code 就恢复，不用做别的。', `paios-t3-off-${now().getTime()}`);
        state.online = false;
        await save();
      }
      for (const q of questions) await once(`paios-ask-${q.runId.slice(0, 12)}-${q.wait}`, `等你定：${q.title}${q.rec ? `\n推荐：${q.rec}` : ''}\n来自「${q.from}」。到工作台右上角「待处理」里回，12 小时没回这件活就先放一边。`);
      for (const m of missed) await once(`paios-missed-${m.id}`, m.text);
      for (const w of finished) await once(`paios-done-${w.id.slice(0, 24)}`, w.text);
    } catch (err) { log(`工作台通知：${err.message}`); }
  };
}
