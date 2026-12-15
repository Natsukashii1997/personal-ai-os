// 只读本机原件，结果仅写标准输出。无网络、派发、通知和日志写入。
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { readT3 } from '../workbench/t3-db.mjs';
import { createGoals } from '../workbench/goals.mjs';
import { createThinking } from '../workbench/thinking.mjs';
import { createMarks } from '../workbench/marks.mjs';
import { describeCandidates } from '../workbench/candidate-report.mjs';
export { describeCandidates };
import { createCandidates } from '../workbench/candidates.mjs';

class ReadError extends Error {
  constructor(status, code, message) { super(message); this.code = code; }
}
export async function readCandidates({ homeDir = homedir(), now = () => new Date(),
  dir = join(homeDir, 'Library/Application Support/personal-ai-os/workbench'),
  file = join(homeDir, '.t3/userdata/statev2.sqlite'), readDb = fn => readT3(file, fn),
} = {}) {
  const goals = createGoals({ dir: join(dir, 'goals'), now, readDb, HttpError: ReadError,
    marks: createMarks(join(dir, 'marks.json')),
    thinking: createThinking({ dir: join(dir, 'thinking'), homeDir, now, HttpError: ReadError }) });
  return createCandidates({ dir: join(dir, 'candidates'), now, HttpError: ReadError, goals }).list();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await readCandidates();
    console.log(process.argv.includes('--json') ? JSON.stringify(result) : describeCandidates(result));
  } catch (err) {
    console.error(err instanceof ReadError ? err.message : '未能完整读取本机记录，请核对原件');
    process.exitCode = 1;
  }
}
