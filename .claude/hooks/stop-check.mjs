// Stop 钩子：Claude 准备结束时，对改过的代码跑 scripts/check.mjs。
// 没通过就退出码 2，把错误交回 Claude 继续修；同一轮最多拦 3 次，代码没变化不重复拦。
// 只在功能分支上跑；main/staging 等分支、没有改动、或检查过的同一份代码都直接放行。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_BLOCKS = 3;
const SKIP_BRANCH = /^(?:HEAD|main|staging|staging-next|delivery\/.+|archive\/.+)$/;
const RUN_TIMEOUT_MS = 540_000; // 留在钩子 600 秒超时之内
const TAIL_LINES = 60;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });

// 代码状态指纹：HEAD + 未提交改动 + 未跟踪文件内容。指纹不变就不用重跑
export function fingerprint(root) {
  const h = createHash('sha256');
  h.update(git(root, 'rev-parse', 'HEAD'));
  h.update(git(root, 'diff', '--no-ext-diff', '--binary', 'HEAD'));
  for (const name of git(root, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    h.update(name);
    try { h.update(readFileSync(path.join(root, name))); } catch { /* 读不到的文件只计名字 */ }
  }
  return h.digest('hex');
}

// 决定这次要不要跑检查。state 记录上一次检查的指纹、结果和本轮已拦截次数
export function before(state, fp, stopHookActive) {
  if (state.fp !== fp) return { run: true };
  if (state.ok) return { run: false };
  // 代码没变、上次没通过：Claude 已经决定不修（比如缺依赖等环境问题），不再重复拦
  return { run: false, message: stopHookActive ? '自动检查上次没通过，之后代码没有变化，这次不再拦截。' : null };
}

export function after(state, fp, ok, stopHookActive) {
  const blocks = ok ? 0 : (stopHookActive ? state.blocks || 0 : 0) + 1;
  const next = { fp, ok, blocks };
  if (ok) return { state: next, block: false };
  if (blocks > MAX_BLOCKS) return { state: next, block: false, message: `自动检查已连续 ${MAX_BLOCKS} 次没通过，不再拦截；请看最近一次的检查输出。` };
  return { state: next, block: true };
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

function main() {
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const cwd = input.cwd || process.cwd();
  let root, branch, gitDir;
  try {
    root = git(cwd, 'rev-parse', '--show-toplevel').trim();
    branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
    gitDir = path.resolve(root, git(root, 'rev-parse', '--git-dir').trim());
  } catch { return 0; }
  const checkScript = path.join(root, 'scripts/check.mjs');
  if (SKIP_BRANCH.test(branch) || !existsSync(checkScript)) return 0;

  const stateFile = path.join(gitDir, 'claude-stop-check.json');
  const state = readState(stateFile);
  const fp = fingerprint(root);
  const pre = before(state, fp, Boolean(input.stop_hook_active));
  if (!pre.run) {
    if (pre.message) process.stdout.write(JSON.stringify({ systemMessage: pre.message }));
    return 0;
  }

  const r = spawnSync(process.execPath, [checkScript], { cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 64 << 20 });
  if (r.error || r.signal) {
    writeFileSync(stateFile, JSON.stringify({ fp, ok: false, blocks: 0 }));
    process.stdout.write(JSON.stringify({ systemMessage: `自动检查没有跑完（${r.error ? r.error.message : '超时'}），这次不拦截。` }));
    return 0;
  }
  const res = after(state, fp, r.status === 0, Boolean(input.stop_hook_active));
  writeFileSync(stateFile, JSON.stringify(res.state));
  // 通过但有端因为没装依赖被跳过时告诉用户，免得把“跳过”当成“通过”
  const summary = (r.stdout || '').split('\n检查结果：')[1] || '';
  const skipped = r.status === 0 ? summary.split('\n').filter((l) => l.startsWith('- 跳过 ')).map((l) => l.slice(5)) : [];
  const message = res.message || (skipped.length ? `自动检查通过，但跳过了：${skipped.join('；')}` : null);
  if (message) process.stdout.write(JSON.stringify({ systemMessage: message }));
  if (!res.block) return 0;

  const tail = `${r.stdout || ''}${r.stderr || ''}`.trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
  process.stderr.write([
    `自动检查（node scripts/check.mjs）没通过，第 ${res.state.blocks}/${MAX_BLOCKS} 次。`,
    '请修好后再结束。如果是环境问题（缺依赖、缺数据库等）修不了，说明原因后直接结束；不要为了通过检查去改测试或放宽规则。',
    '',
    tail,
  ].join('\n'));
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code = 0;
  try { code = main(); } catch { code = 0; /* 钩子自身出错不拦 */ }
  process.exit(code);
}
