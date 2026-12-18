// scripts/build-mac-app.sh：用假 swiftc 打包到临时目录，核对 Info.plist、定稿图标和窗口壳的关键约定，不碰 ~/Applications
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/build-mac-app.sh');
const ICON = path.join(ROOT, 'docs/design/app-icon/paios-icon-blueprint.icns');
const SWIFT = fs.readFileSync(path.join(ROOT, 'desktop/macos/NXTAIOS.swift'), 'utf8');
const isMac = process.platform === 'darwin';
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function build(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxt-app-'));
  made.push(dir);
  const fake = path.join(dir, 'swiftc');
  // 假 swiftc：只按 -o 写一个空的可执行文件
  fs.writeFileSync(fake, '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && { touch "$2"; chmod +x "$2"; }; shift; done\n');
  fs.chmodSync(fake, 0o755);
  const out = path.join(dir, 'out');
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, NXT_APP_DIR: out, NXT_SWIFTC: fake, NXT_NODE: '/usr/local/bin/node', ...env },
  });
  return { r, app: path.join(out, 'NXT AIOS.app') };
}

const plist = (app, key) => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();

test('打包出 NXT AIOS.app：默认连 127.0.0.1:4317、launchd 任务名、node 与服务路径写进 Info.plist', { skip: !isMac && '只在 macOS 上打包' }, () => {
  const { r, app } = build();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(plist(app, 'CFBundleName'), 'NXT AIOS');
  assert.equal(plist(app, 'CFBundleExecutable'), 'NXTAIOS');
  assert.equal(plist(app, 'NXTURL'), 'http://127.0.0.1:4317/');
  assert.equal(plist(app, 'NXTLabel'), 'cn.personal-ai-os.workbench');
  assert.equal(plist(app, 'NXTNode'), '/usr/local/bin/node');
  assert.equal(plist(app, 'NXTServer'), path.join(ROOT, 'workbench/server.mjs'));
  assert.equal(plist(app, 'NSAppTransportSecurity:NSAllowsLocalNetworking'), 'true');
});

test('应用图标是 docs/DECIDED.md 锁定的建筑蓝图原件，逐字节相同', { skip: !isMac && '只在 macOS 上打包' }, () => {
  const { r, app } = build();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.readFileSync(path.join(app, 'Contents/Resources/AppIcon.icns')).equals(fs.readFileSync(ICON)));
});

test('node 不是绝对路径就拒绝打包', { skip: !isMac && '只在 macOS 上打包' }, () => {
  const { r } = build({ NXT_NODE: 'node' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /绝对路径/);
});

test('窗口壳：先探 /api/health，launchd 装着就 kickstart、没装才自己拉起；自己的菜单项显式 target = self（G-17）', () => {
  assert.match(SWIFT, /api\/health/);
  assert.match(SWIFT, /launchdLoaded\(\) \{ self\.kickstart\(\) \} else \{ self\.startServer\(\) \}/);
  assert.match(SWIFT, /"kickstart", service/);
  assert.match(SWIFT, /if own \{ item\.target = self \}/);
  assert.match(SWIFT, /mi\("重新载入", #selector\(reloadPage\(_:\)\), "r", own: true\)/);
  // 不在退出时关服务：没有 terminate 子进程的代码
  assert.doesNotMatch(SWIFT, /\.terminate\(\)/);
});
