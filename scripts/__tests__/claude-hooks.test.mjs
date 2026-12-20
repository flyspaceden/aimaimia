// .claude/hooks/guard.mjs、.claude/hooks/stop-check.mjs 和 scripts/check.mjs 的回归测试；只依赖 node 和 git。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashDecision, decide, editDecision, prNeedsApproval, isL2Path } from '../../.claude/hooks/guard.mjs';
import { before, after, ownBranch, MAX_BLOCKS } from '../../.claude/hooks/stop-check.mjs';
import { planChecks } from '../check.mjs';
import { sync } from '../sync-agent-config.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const hook = (name) => path.join(repoRoot, '.claude/hooks', name);

// 当前目录在 claude/x 分支；/main-dir 在 main 分支
const branchOf = (d) => (d.startsWith('/main-dir') ? 'main' : 'claude/x');
const ask = (command, extra = {}) => bashDecision({ command, cwd: '/x', branchOf, prOf: () => null, runOf: () => null, ...extra });

test('guard：发布类命令要确认，包括换写法、套 shell、续行', () => {
  for (const cmd of [
    'eas build -p android --profile preview', 'npx eas-cli@latest update --branch preview', 'EXPO_PUBLIC_ENV=production eas update',
    'eas update:republish --group abc', 'npx eas-cli@latest deploy', 'npm run deploy', 'npm run upload:production',
    'gh workflow run deploy-release.yml -f deploy_target=backend', 'gh workflow run digital-asset-backfill.yml -f environment=production -f mode=execute',
    'gh run rerun 123', 'gh api repos/o/r/actions/workflows/x.yml/dispatches -f ref=main',
    '/Applications/wechatwebdevtools.app/Contents/MacOS/cli upload --project miniapp',
    '"/Applications/wechat web devtools.app/Contents/MacOS/cli" upload --project miniapp',
    '/Applications/wechatwebdevtools.app/Contents/MacOS/cli \\\n  upload --project miniapp',
    'sh -c "eas build -p ios"', "bash -lc 'cd app && eas update --branch production'",
  ]) assert.ok(ask(cmd), cmd);
});

test('guard：只提到发布字样、查看类命令不弹', () => {
  for (const cmd of [
    'eas whoami', 'eas build:list', 'eas update:list --branch preview', 'eas build --help', 'gh workflow list', 'gh run view 123',
    'git status', 'npm run build', 'npm run build:production', 'git push -u origin claude/x', 'gh pr view 70',
    'grep -rn "eas update" docs/', 'rg "eas build" app', 'grep "gh workflow run deploy-release" -r .github',
    'git commit -m "docs: 说明 eas update 前要核对变量"', 'gh pr create --title x --body "发布前不要 eas update，也不要 gh workflow run deploy-release.yml"',
    'echo "git push origin main"',
  ]) assert.equal(ask(cmd), null, cmd);
  // 重跑普通 CI 不弹，读不到名字时弹
  assert.equal(ask('gh run rerun 9 --failed', { runOf: () => ({ workflowName: 'Buyer Frontend CI', name: 'checks' }) }), null);
});

test('guard：推送或提交到 main/staging 要确认', () => {
  for (const cmd of [
    'git push origin main', 'git push origin HEAD:main', 'git push --force origin claude/x:refs/heads/staging', 'git push origin :staging-next',
    'git push origin --delete main', 'git push origin "HEAD:main"', "git push origin 'staging'", '/usr/bin/git push origin main',
    '(git push origin main)', 'sh -c "git push origin main"', "bash -lc 'git push origin staging'", 'git push --all origin',
    'git push origin \\\n  HEAD:staging-next', 'cd /main-dir && git push', 'git -C /main-dir push', 'git -C /main-dir push -o ci.skip origin',
    'git -C /main-dir commit -am x', 'cd /main-dir; git merge claude/x',
  ]) assert.ok(ask(cmd), cmd);
  for (const cmd of ['git push -u origin HEAD', 'git push', 'git commit -am x', 'git -C /main-dir stash push -u -m tag', 'git -C /main-dir status']) {
    assert.equal(ask(cmd), null, cmd);
  }
});

test('guard：终端工具同样检查，开启自动合并要确认', () => {
  assert.ok(decide({ tool_name: 'mcp__terminal__run_in_terminal', tool_input: { command: 'eas update --branch production' }, cwd: '/x' }));
  assert.ok(decide({ tool_name: 'mcp__ccd_pr__set_auto_merge', tool_input: { enabled: true }, cwd: '/x' }));
  assert.equal(decide({ tool_name: 'mcp__ccd_pr__set_auto_merge', tool_input: { enabled: false }, cwd: '/x' }), null);
});

test('guard：高风险路径表覆盖钱、库存订单、认证、规则与原生配置', () => {
  for (const p of [
    'backend/src/modules/payment/payment.service.ts', 'backend/src/modules/order/order.service.ts', 'backend/src/modules/after-sale/x.ts',
    'backend/src/modules/bonus/engine/vip-upstream.service.ts', 'backend/src/modules/coupon/coupon.service.ts', 'backend/src/modules/auth/auth.service.ts',
    'backend/src/modules/admin/config/admin-config.service.ts', 'backend/src/modules/pickup/pickup-seller.controller.ts', 'backend/src/modules/product/pricing.util.ts',
    'backend/src/common/security/encryption.ts', 'backend/prisma/schema.prisma', 'plugins/withWeChat.js', 'miniapp/project.config.json',
    'scripts/check.mjs', '.claude/skills/release/SKILL.md', 'src/content/legal/privacy.ts', 'app.json', 'miniapp/package.json',
  ]) assert.ok(isL2Path(p), p);
  for (const p of ['app/(tabs)/home.tsx', 'admin/src/pages/dashboard/index.tsx', 'docs/features/x.md', 'backend/src/modules/product/product.controller.ts', 'scripts/__tests__/x.test.mjs']) {
    assert.equal(isL2Path(p), false, p);
  }
});

test('guard：合并 PR 时按档位决定要不要确认', () => {
  const body = (tier) => `## 档位\n- [${tier === 'L0' ? 'x' : ' '}] L0 极简\n- [${tier === 'L1' ? 'x' : ' '}] L1 普通\n- [${tier === 'L2' ? 'x' : ' '}] L2 高风险`;
  assert.equal(prNeedsApproval({ body: body('L1'), files: [{ path: 'admin/src/pages/x.tsx' }] }), null);
  assert.equal(prNeedsApproval({ body: body('L0'), files: [{ path: 'docs/a.md' }] }), null);
  assert.match(prNeedsApproval({ body: body('L2'), files: [] }), /L2/);
  assert.match(prNeedsApproval({ body: body('L1'), files: [{ path: 'backend/prisma/schema.prisma' }] }), /高风险路径/);
  assert.match(prNeedsApproval({ body: body('L0'), files: [{ path: 'AGENTS.md' }] }), /高风险路径/);
  assert.match(prNeedsApproval({ body: 'no template', files: [] }), /没勾选档位/);
  assert.match(prNeedsApproval(null), /没能读到/);
  assert.match(prNeedsApproval({ body: body('L1'), files: [{ path: 'backend/src/modules/payment/alipay.service.ts' }] }), /高风险路径/);
  const merge = ask('gh pr merge 70 --squash', { prOf: (ref) => (ref === '70' ? { body: body('L2'), files: [] } : null) });
  assert.match(merge, /明确批准/);
  assert.equal(ask('gh pr merge 71 --squash --subject "x"', { prOf: () => ({ body: body('L1'), files: [{ path: 'app/cart.tsx' }] }) }), null);
});

test('guard：在 main/staging 上改已跟踪文件要确认，gitignore 的本地文件和别的仓库不管', () => {
  const info = (dir) => dir.startsWith('/repo-staging') ? { top: '/repo-staging', common: '/repo/.git', branch: 'staging' }
    : dir.startsWith('/repo') ? { top: '/repo', common: '/repo/.git', branch: 'claude/x' }
    : dir.startsWith('/other') ? { top: '/other', common: '/other/.git', branch: 'main' } : null;
  const decide = (file, ignored = false) => editDecision({ file, cwd: '/repo', info, ignored: () => ignored, dirOf: path.dirname });
  assert.match(decide('/repo-staging/app/x.tsx'), /staging 分支/);
  assert.equal(decide('/repo-staging/docs/operations/密码本.md', true), null);
  assert.equal(decide('/repo/app/x.tsx'), null);
  assert.equal(decide('/other/src/a.ts'), null);
  assert.equal(decide('/Users/me/.claude/memory/x.md'), null);
});

test('stop-check：只在自己的工作分支上跑', () => {
  assert.equal(ownBranch('claude/x', ''), true);
  assert.equal(ownBranch('codex/x', 'origin'), true);
  assert.equal(ownBranch('claude/x', 'fork-user'), false);
  for (const b of ['main', 'staging', 'HEAD', 'pr-12', 'someone/feature', 'delivery/x']) assert.equal(ownBranch(b, ''), false, b);
});

test('stop-check：同一份代码不重跑，最多连续拦 3 次', () => {
  assert.deepEqual(before({}, 'a', false), { run: true });
  assert.deepEqual(before({ fp: 'a', ok: true }, 'a', false), { run: false });
  assert.equal(before({ fp: 'a', ok: false }, 'a', false).message, null);
  assert.match(before({ fp: 'a', ok: false }, 'a', true).message, /不再拦截/);
  let state = {};
  for (let i = 1; i <= MAX_BLOCKS; i += 1) {
    const r = after(state, `fp${i}`, false, i > 1);
    assert.equal(r.block, true); assert.equal(r.state.blocks, i);
    state = r.state;
  }
  const last = after(state, 'fp-last', false, true);
  assert.equal(last.block, false); assert.match(last.message, /连续 3 次/);
  // 用户发了新消息（stop_hook_active=false）重新计数；通过就清零
  assert.equal(after(last.state, 'fp-new', false, false).state.blocks, 1);
  assert.equal(after(last.state, 'fp-ok', true, true).state.blocks, 0);
});

test('check：按改动的端安排检查', () => {
  const plan = (files, testsFor) => planChecks(files, { testsFor }).map((s) => `${s.dir}:${s.cmd.slice(0, 3).join(' ')}`);
  assert.deepEqual(plan([]), []);
  assert.deepEqual(plan(['docs/a.md']), ['.:node scripts/ci-safety-scan.mjs --local']);
  const backend = plan(['backend/src/modules/order/order.service.ts', 'backend/prisma/schema.prisma']);
  assert.ok(backend.includes('backend:node_modules/.bin/tsc --noEmit -p'));
  assert.ok(backend.includes('backend:node_modules/.bin/jest --findRelatedTests src/modules/order/order.service.ts'));
  assert.ok(backend.includes('backend:node_modules/.bin/prisma validate'));
  assert.ok(plan(['admin/src/pages/a.tsx']).includes('admin:node_modules/.bin/tsc -b'));
  assert.ok(plan(['miniapp/src/pages/index/index.tsx']).includes('miniapp:npm run typecheck'));
  const scripts = planChecks(['.claude/hooks/guard.mjs'], { testsFor: () => ['scripts/__tests__/claude-hooks.test.mjs'] });
  assert.equal(scripts[0].needsModules, false);
});

function tempRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'claude-hooks-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  mkdirSync(path.join(dir, 'scripts'));
  writeFileSync(path.join(dir, 'README.md'), 'x\n');
  g('add', '.'); g('commit', '-qm', 'init');
  g('checkout', '-qb', 'claude/test');
  return { dir, g };
}
const runStop = (dir, active = false) => spawnSync(process.execPath, [hook('stop-check.mjs')], { input: JSON.stringify({ cwd: dir, stop_hook_active: active }), encoding: 'utf8' });

test('stop-check 端到端：没通过退出 2 并带上输出，修好后放行，main 上不跑', () => {
  const { dir, g } = tempRepo();
  try {
    writeFileSync(path.join(dir, 'scripts/check.mjs'), "import {existsSync} from 'node:fs'; if (existsSync('BROKEN')) { console.log('类型检查失败: a.ts:1'); process.exit(1) }");
    writeFileSync(path.join(dir, 'BROKEN'), '1');
    let r = runStop(dir);
    assert.equal(r.status, 2); assert.match(r.stderr, /第 1\/3 次/); assert.match(r.stderr, /a\.ts:1/);
    // 代码没变：不重复拦
    r = runStop(dir, true);
    assert.equal(r.status, 0); assert.match(r.stdout, /不再拦截/);
    rmSync(path.join(dir, 'BROKEN'));
    r = runStop(dir, true);
    assert.equal(r.status, 0); assert.equal(r.stderr, '');
    // 上游不是 origin（比如 gh pr checkout 的 fork 分支）不执行分支里的代码
    writeFileSync(path.join(dir, 'BROKEN'), '2');
    g('config', 'branch.claude/test.remote', 'fork-user');
    assert.equal(runStop(dir).status, 0);
    g('config', '--unset', 'branch.claude/test.remote');
    g('stash', '-u', '-q'); g('checkout', '-q', 'main');
    writeFileSync(path.join(dir, 'BROKEN'), '1');
    assert.equal(runStop(dir).status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('guard 端到端：输出 ask 决定，其余不输出', () => {
  const run = (input) => spawnSync(process.execPath, [hook('guard.mjs')], { input: JSON.stringify(input), encoding: 'utf8' });
  const r = run({ tool_name: 'Bash', tool_input: { command: 'eas build -p android' }, cwd: repoRoot });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: repoRoot }).stdout, '');
  assert.equal(run({ tool_name: 'Read', tool_input: { file_path: '/etc/hosts' }, cwd: repoRoot }).stdout, '');
  // 坏输入不拦
  const bad = spawnSync(process.execPath, [hook('guard.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0); assert.equal(bad.stdout, '');
});

test('sync-agent-config：补缺、更新旧版本，有本地改动的默认不动，--force 时先备份', () => {
  const { dir, g } = tempRepo();
  const target = mkdtempSync(path.join(tmpdir(), 'claude-sync-'));
  try {
    g('checkout', '-q', 'main');
    writeFileSync(path.join(dir, 'AGENTS.md'), 'v1\n'); g('add', '.'); g('commit', '-qm', 'v1');
    mkdirSync(path.join(dir, '.claude/hooks'), { recursive: true });
    writeFileSync(path.join(dir, 'AGENTS.md'), 'v2\n');
    writeFileSync(path.join(dir, 'CLAUDE.md'), 'main\n');
    writeFileSync(path.join(dir, '.claude/settings.json'), '{"hooks":{"Stop":[]}}\n');
    writeFileSync(path.join(dir, '.claude/hooks/run.sh'), 'echo\n');
    g('add', '-f', '.'); g('commit', '-qm', 'v2');
    mkdirSync(path.join(target, '.claude'));
    writeFileSync(path.join(target, 'AGENTS.md'), 'v1\n');
    writeFileSync(path.join(target, 'CLAUDE.md'), 'main\n本地加的一行\n');
    writeFileSync(path.join(target, '.claude/settings.json'), '{"model":"x"}\n');
    const quiet = { repo: dir, ref: 'main', target, log: () => {}, today: '20990101' };
    const checked = sync({ ...quiet, check: true });
    assert.deepEqual(checked.skipped, ['CLAUDE.md']);
    assert.ok(!existsSync(path.join(target, '.claude/hooks/run.sh')));
    const r = sync(quiet);
    assert.deepEqual(r.written.sort(), ['.claude/hooks/run.sh', '.claude/settings.json', 'AGENTS.md']);
    assert.equal(readFileSync(path.join(target, 'AGENTS.md'), 'utf8'), 'v2\n');
    assert.equal(readFileSync(path.join(target, '.claude/rules-backup-20990101/AGENTS.md'), 'utf8'), 'v1\n');
    assert.deepEqual(JSON.parse(readFileSync(path.join(target, '.claude/settings.json'), 'utf8')), { model: 'x', hooks: { Stop: [] } });
    assert.match(readFileSync(path.join(target, 'CLAUDE.md'), 'utf8'), /本地加的一行/);
    sync({ ...quiet, force: true });
    assert.equal(readFileSync(path.join(target, 'CLAUDE.md'), 'utf8'), 'main\n');
    assert.match(readFileSync(path.join(target, '.claude/rules-backup-20990101/CLAUDE.md'), 'utf8'), /本地加的一行/);
    assert.equal(sync({ ...quiet, check: true }).written.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(target, { recursive: true, force: true }); }
});

test('run.sh：脚本不存在时放行', () => {
  const r = spawnSync('sh', [hook('run.sh'), 'missing.mjs'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const settings = JSON.parse(readFileSync(path.join(repoRoot, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(Object.keys(settings), ['hooks']);
});
