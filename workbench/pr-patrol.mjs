import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/pr_patrol.py', import.meta.url));

// 默认关闭：本机有这个文件才巡视。每分钟都看一次，放上或删掉都不用重启工作台。
export function patrolEnabled(home = os.homedir()) {
  const file = path.join(home, 'Library/Application Support/personal-ai-os/pr-patrol/enabled');
  try { return statSync(file).isFile(); } catch { return false; }
}

// 沿用工作台每分钟的检查。进程间互斥、巡视轮次和重试间隔由 Python 核对。
export function createPrPatrol({ enabled = patrolEnabled, start = spawn, log = console.error } = {}) {
  let busy = false;
  return function patrol() {
    if (busy || !enabled()) return;
    busy = true;
    // 启动失败可能先触发 error 再触发 close，迟到的 close 不能解除下一轮的占用。
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      busy = false;
      if (!ok) {
        try { log('PR 巡视后的核查未完成'); } catch { /* 日志故障不影响工作台 */ }
      }
    };
    try {
      const child = start('/usr/bin/python3', ['-B', script, '--tick'], { stdio: 'ignore' });
      child.once('error', () => finish(false));
      child.once('close', code => finish(code === 0));
    } catch {
      finish(false);
    }
  };
}
