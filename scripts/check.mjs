// 本地快速检查：只跑这次改动涉及的端（类型检查、相关测试、密钥与规则扫描）。
// 给 Stop 钩子自动调用，也可以手动跑：node scripts/check.mjs [--base <ref>] [--dry-run]
// 完整构建、页面截图和真机仍按 .claude/skills/verify/SKILL.md 做，这里只求快。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const STEP_TIMEOUT_MS = Number(process.env.CHECK_STEP_TIMEOUT_MS || 300_000);

export function changedFiles(root, baseRef = 'origin/main') {
  const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  let base;
  try { base = git('merge-base', baseRef, 'HEAD').trim(); } catch { base = 'HEAD'; }
  const list = (s) => s.split('\0').filter(Boolean);
  // 工作区对比分叉点：已提交、已暂存、未暂存都算；删掉的文件不用检查
  const files = new Set([...list(git('diff', '--name-only', '-z', '--diff-filter=ACMR', base)), ...list(git('ls-files', '--others', '--exclude-standard', '-z'))]);
  return { base, files: [...files] };
}

const tsFiles = (files, prefix = '') => files
  .filter((f) => f.startsWith(prefix) && /\.tsx?$/.test(f) && !/\.d\.ts$/.test(f))
  .map((f) => f.slice(prefix.length));

// 返回要跑的步骤；dir 是相对仓库根目录的运行目录，needsModules 表示要先装好依赖
// 不依赖 node_modules 的脚本测试，没装依赖的 worktree 里也能跑
const DEPENDENCY_FREE_TESTS = new Set(['ci-safety-scan.test.mjs', 'claude-hooks.test.mjs']);

// 找出读取了某个脚本的测试：测试文件本身；钩子目录对应 import 了 "../../.claude/hooks/" 的测试；
// scripts/ 下的脚本对应 import 了 "../<脚本名>" 的测试
export function testsForFactory(root) {
  const dir = path.join(root, 'scripts/__tests__');
  const tests = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.test.mjs')) : [];
  const text = new Map(tests.map((t) => [t, readFileSync(path.join(dir, t), 'utf8')]));
  const using = (needle) => tests.filter((t) => text.get(t).includes(needle)).map((t) => `scripts/__tests__/${t}`);
  return (file) => {
    if (file.startsWith('scripts/__tests__/')) return file.endsWith('.test.mjs') ? [file] : [];
    if (file.startsWith('.claude/hooks/')) return using('../../.claude/hooks/');
    return using(`../${path.basename(file)}`);
  };
}

// Prisma 客户端缺失或比 schema 旧时需要重新生成。node_modules 是链接（借用别的目录的依赖）时不生成，免得改到那个目录
export function prismaClientStale(backendDir) {
  const modules = path.join(backendDir, 'node_modules');
  if (!existsSync(modules) || lstatSync(modules).isSymbolicLink()) return false;
  const client = path.join(modules, '.prisma/client/index.d.ts');
  const schema = path.join(backendDir, 'prisma/schema.prisma');
  return !existsSync(client) || (existsSync(schema) && statSync(schema).mtimeMs > statSync(client).mtimeMs);
}

export function planChecks(files, { testsFor = () => [] } = {}) {
  const steps = [];
  const pick = (re) => files.filter((f) => re.test(f));
  const add = (area, dir, cmd, extra = {}) => steps.push({ area, dir, cmd, needsModules: true, ...extra });

  if (pick(/^backend\//).length) {
    // 后端没有 postinstall，新装的依赖里还没有 Prisma 客户端，类型检查会整片报错
    add('后端', 'backend', ['node_modules/.bin/prisma', 'generate'], { onlyIf: prismaClientStale });
    add('后端', 'backend', ['node_modules/.bin/tsc', '--noEmit', '-p', 'tsconfig.json']);
    const related = tsFiles(files, 'backend/').filter((f) => f.startsWith('src/'));
    if (related.length) add('后端', 'backend', ['node_modules/.bin/jest', '--findRelatedTests', ...related, '--passWithNoTests']);
    if (files.includes('backend/prisma/schema.prisma')) {
      add('后端', 'backend', ['node_modules/.bin/prisma', 'validate'], { env: { DATABASE_URL: process.env.DATABASE_URL || 'postgresql://check:check@localhost:5432/check' } });
    }
  }
  if (pick(/^(?:app|src)\/|^(?:tsconfig\.json|app\.json|package\.json)$/).length) {
    add('买家 App', '.', ['node_modules/.bin/tsc', '--noEmit', '--pretty', 'false']);
    const related = tsFiles(pick(/^(?:app|src)\//));
    if (related.length) add('买家 App', '.', ['node_modules/.bin/jest', '--findRelatedTests', ...related, '--runInBand', '--passWithNoTests']);
  }
  if (pick(/^miniapp\//).length) {
    add('小程序', 'miniapp', ['npm', 'run', 'typecheck']);
    const related = tsFiles(files, 'miniapp/').filter((f) => /^(?:src|tests)\//.test(f));
    if (related.length) {
      add('小程序', 'miniapp', ['node_modules/.bin/eslint', '--max-warnings=0', ...related]);
      add('小程序', 'miniapp', ['node_modules/.bin/vitest', 'related', '--run', ...related, '--passWithNoTests']);
    }
  }
  for (const [site, area] of [['admin', '管理后台'], ['seller', '卖家后台']]) {
    if (!pick(new RegExp(`^${site}/`)).length) continue;
    add(area, site, ['node_modules/.bin/tsc', '-b']);
    add(area, site, ['npm', 'test']);
  }
  if (pick(/^website\//).length) add('官网', 'website', ['node_modules/.bin/tsc', '-b']);
  if (pick(/^huahai-market-site\//).length) add('农贸市场', 'huahai-market-site', ['npm', 'test']);
  if (pick(/^huahai-corporate-site\//).length) add('华海官网', '.', ['node', 'scripts/prepare-huahai-release.mjs'], { needsModules: false });
  // 只跑和改动相关的脚本测试：全套里有测试会重写仓库里的法律页，不适合自动跑
  const scriptTests = [...new Set(pick(/^(?:scripts\/|\.claude\/hooks\/)/).flatMap(testsFor))].sort();
  const light = scriptTests.filter((t) => DEPENDENCY_FREE_TESTS.has(path.basename(t)));
  const heavy = scriptTests.filter((t) => !light.includes(t));
  if (light.length) add('脚本测试', '.', ['node', '--test', ...light], { needsModules: false });
  if (heavy.length) add('脚本测试', '.', ['node', '--test', ...heavy]);
  if (files.length) add('密钥与规则扫描', '.', ['node', 'scripts/ci-safety-scan.mjs', '--local'], { needsModules: false });
  return steps;
}

// 在独立进程组里跑一步，超时就结束整组（tsc、jest 等孙进程一起），不留后台进程
function runStep(cmd, opts, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd[0], cmd.slice(1), { ...opts, detached: true }); } catch (error) { resolve({ error }); return; }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已退出 */ } }, timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); resolve({ error }); });
    child.on('exit', (status, signal) => { clearTimeout(timer); resolve({ status, signal, timedOut }); });
  });
}

// 失败分两类：命令本身报错算“失败”；命令跑不起来、超时、没时间了算“跳过”（多半是环境问题，不拦）
export async function runChecks(root, steps, { log = console.log, deadline = Number(process.env.CHECK_DEADLINE) || Infinity } = {}) {
  const results = [];
  for (const step of steps) {
    const cwd = path.join(root, step.dir);
    const label = `${step.area}：${step.cmd.join(' ').slice(0, 160)}`;
    if (step.onlyIf && !step.onlyIf(cwd)) continue;
    const skip = (reason) => { results.push({ ...step, status: 'skipped', reason }); log(`- 跳过 ${label}（${reason}）`); };
    if (step.needsModules && !existsSync(path.join(cwd, 'node_modules'))) { skip(`${step.dir} 没有 node_modules（先在该目录 npm ci）`); continue; }
    const left = deadline - Date.now();
    if (left < 15_000) { skip('检查总时间用完'); continue; }
    log(`\n▶ ${label}`);
    const r = await runStep(step.cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...step.env, CI: '1' } }, Math.min(STEP_TIMEOUT_MS, left));
    if (r.error) skip(`命令没能启动：${r.error.code || r.error.message}`);
    else if (r.timedOut) skip(`超过 ${Math.round(Math.min(STEP_TIMEOUT_MS, left) / 1000)} 秒没跑完`);
    else if (r.status === 0) results.push({ ...step, status: 'passed' });
    else results.push({ ...step, status: 'failed', reason: r.signal ? `被中断（${r.signal}）` : `退出码 ${r.status}` });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const baseIdx = process.argv.indexOf('--base');
  const { base, files } = changedFiles(root, baseIdx > 0 ? process.argv[baseIdx + 1] : 'origin/main');
  const steps = planChecks(files, { testsFor: testsForFactory(root) });
  console.log(`对比 ${base.slice(0, 8)}：${files.length} 个改动文件，${steps.length} 项检查`);
  if (process.argv.includes('--dry-run')) {
    for (const s of steps) console.log(`- [${s.area}] (${s.dir}) ${s.cmd.join(' ')}`);
    process.exit(0);
  }
  const results = await runChecks(root, steps);
  const failed = results.filter((r) => r.status === 'failed');
  const skipped = results.filter((r) => r.status === 'skipped');
  console.log(`\n检查结果：通过 ${results.length - failed.length - skipped.length}，失败 ${failed.length}，跳过 ${skipped.length}`);
  for (const r of failed) console.log(`✖ ${r.area}：${r.cmd.slice(0, 3).join(' ')}…（${r.reason}）`);
  for (const r of skipped) console.log(`- 跳过 ${r.area}：${r.reason}`);
  process.exit(failed.length ? 1 : 0);
}
