// PreToolUse 钩子：遇到项目规则要求先经用户同意的动作，弹出确认框（ask），不直接拒绝。
// 覆盖：用 Edit/Write 在 main/staging 上改已跟踪文件、在 main/staging 上 git commit/merge、推 main/staging、
// 合并 L2 或改了高风险路径的 PR、开启 PR 自动合并、触发或重跑部署类工作流、eas 打包/OTA/提交/托管发布、
// 小程序 cli 上传、npm run deploy/upload/release/publish。
// 命令按“程序名 + 子命令”判断，引号里的文字（提交说明、grep 关键字）不算命令；sh -c 里的脚本会展开再判断。
// 不覆盖用 shell 重定向、sed -i 等方式直接写文件。钩子自身出错时放行（退出 0）。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROTECTED_BRANCH = /^(?:main|staging|staging-next)$/;

// 改动这些路径的 PR 一律按 L2 处理，即使 PR 描述勾了 L0/L1（release-tiers.md 高风险清单里能按路径认出的部分）
const L2_PATHS = new RegExp([
  '^backend/prisma/', '^\\.github/', '^\\.claude/(?:settings\\.json$|hooks/|skills/release/)',
  '^scripts/(?:deploy-|ci-|sync-|prepare-|check\\.mjs$)', '^src/content/legal/', '^(?:AGENTS|CLAUDE|REVIEW)\\.md$',
  '^docs/operations/(?:release-tiers|branch-strategy)\\.md$', '^(?:app|eas)\\.json$', '^(?:[^/]+/)?package(?:-lock)?\\.json$',
  '^plugins/', '^miniapp/project\\.config\\.json$', '^miniapp/src/app\\.config\\.ts$', '^src/constants/payment\\.ts$',
  '^backend/src/common/security/', '^(?:website|huahai-[^/]+)/.*(?:legal|privacy|terms)',
].join('|'));
// 后端里涉及钱与权益、库存订单、认证权限、回调与定时任务的模块（宁可多问）
const L2_BACKEND = /^backend\/src\/.*?(?:^|[/.-])(?:payments?|refunds?|after-sales?|withdraw\w*|bonus\w*|rewards?|profit\w*|queue-reward\w*|captain\w*|coupons?|red-?pockets?|digital-assets?|fund\w*|ledgers?|reconciliation|shipping|shipments?|invoices?|pric\w*|markup\w*|vip\w*|growth\w*|tasks?|check-in|app-config|config|cart|checkout\w*|orders?|inventory|stock\w*|group-buy\w*|pickup\w*|lottery|prizes?|auth\w*|roles?|permissions?|audit\w*|accounts?|referrals?|buyer-alias|virtual-call|risk-control|merchant-applications?|captcha|upload\w*|customer-service|wechat\w*|webhooks?|cron\w*|schedul\w*|jwt|guards?)(?:[/.-]|$)/;
export const isL2Path = (p) => L2_PATHS.test(p) || L2_BACKEND.test(p);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();

function nearestDir(file) {
  let dir = path.dirname(file);
  while (!existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  return dir;
}

function repoInfo(dir) {
  try {
    return {
      top: git(dir, 'rev-parse', '--show-toplevel'),
      common: path.resolve(dir, git(dir, 'rev-parse', '--git-common-dir')),
      branch: git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
    };
  } catch { return null; }
}

// 改文件：只在本仓库（任一 worktree）里、且当前分支是 main/staging/staging-next 或游离 HEAD 时问
export function editDecision({ file, cwd, info = repoInfo, ignored, dirOf = nearestDir }) {
  if (!file) return null;
  const abs = path.resolve(cwd, file);
  const target = info(dirOf(abs));
  const self = info(cwd);
  if (!target || !self || target.common !== self.common) return null;
  if (!PROTECTED_BRANCH.test(target.branch) && target.branch !== 'HEAD') return null;
  // 被 gitignore 的本地文件（密码本、阿里云部署记录等）不受“不在 main/staging 写代码”约束
  const isIgnored = ignored ?? ((t, f) => { try { git(t, 'check-ignore', '-q', f); return true; } catch { return false; } });
  if (isIgnored(target.top, abs)) return null;
  const where = target.branch === 'HEAD' ? '游离 HEAD' : `${target.branch} 分支`;
  return `这个文件在 ${where} 的 ${target.top}。项目规则要求代码改在从最新 main 建的 worktree 里；确定要在这里改吗？`;
}

// 粗略的 shell 解析：按引号切词，按 && || ; | & 换行 括号 $( 反引号 分段；反斜杠换行当续行
export function parseCommand(command) {
  const segments = [];
  let seg = [], tok = '', has = false;
  const push = () => { if (has) seg.push(tok); tok = ''; has = false; };
  const end = () => { push(); if (seg.length) segments.push(seg); seg = []; };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i];
    if (c === '\\') {
      if (command[i + 1] === '\n') { i += 1; continue; }
      if (i + 1 < command.length) { tok += command[i + 1]; has = true; i += 1; continue; }
    }
    if (c === "'") {
      const j = command.indexOf("'", i + 1);
      const e = j < 0 ? command.length : j;
      tok += command.slice(i + 1, e); has = true; i = e; continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== '"') {
        if (command[j] === '\\' && j + 1 < command.length) { tok += command[j + 1]; j += 2; continue; }
        tok += command[j]; j += 1;
      }
      has = true; i = j; continue;
    }
    if (c === ' ' || c === '\t') { push(); continue; }
    if ('\n;()`'.includes(c)) { end(); continue; }
    if (c === '&' || c === '|') { end(); if (command[i + 1] === c) i += 1; continue; }
    if (c === '$' && command[i + 1] === '(') { end(); i += 1; continue; }
    tok += c; has = true;
  }
  end();
  return segments;
}

const WRAPPERS = new Set(['sudo', 'env', 'time', 'nohup', 'exec', 'command', 'npx', 'pnpx', 'bunx', 'xargs']);
const SHELLS = new Set(['sh', 'bash', 'zsh']);

// 跳过环境变量赋值和 npx/env 之类的前缀，返回真正的程序名和参数
export function program(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { i += 1; continue; }
    const base = path.basename(t).replace(/@[^/@]*$/, '');
    if (WRAPPERS.has(base)) { i += 1; while (i < tokens.length && tokens[i].startsWith('-')) i += 1; continue; }
    return { name: base, args: tokens.slice(i + 1) };
  }
  return null;
}

// 去掉选项（带值的选项连值一起跳过），只留位置参数
function positionals(args, valueOpts = new Set()) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('-')) { if (valueOpts.has(a)) i += 1; continue; }
    out.push(a);
  }
  return out;
}

const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
export function pushTargetsProtected(args, currentBranch) {
  if (args.includes('--all') || args.includes('--mirror')) return true;
  const [, ...refspecs] = positionals(args, PUSH_VALUE_OPTS);
  if (!refspecs.length) return PROTECTED_BRANCH.test(currentBranch ?? '');
  return refspecs.some((spec) => {
    const dst = (spec.includes(':') ? spec.split(':').pop() : spec).replace(/^\+/, '').replace(/^refs\/heads\//, '');
    return PROTECTED_BRANCH.test(dst) || (dst === 'HEAD' && PROTECTED_BRANCH.test(currentBranch ?? ''));
  });
}

export function prNeedsApproval(pr) {
  if (!pr) return '没能读到这个 PR 的档位和改动文件';
  const body = pr.body || '';
  const ticked = (tier) => new RegExp(`- \\[[xX]\\]\\s*${tier}\\b`).test(body);
  const risky = (pr.files || []).map((f) => f.path).filter(isL2Path);
  if (ticked('L2')) return 'PR 勾选了 L2';
  if (risky.length) return `PR 改了高风险路径（${risky.slice(0, 3).join('、')}${risky.length > 3 ? ' 等' : ''}），按 L2 处理`;
  if (!ticked('L0') && !ticked('L1')) return 'PR 描述里没勾选档位';
  return null;
}

const ghJson = (args, cwd) => {
  try { return JSON.parse(execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })); } catch { return null; }
};
const readPr = (ref, cwd) => ghJson(['pr', 'view', ...(ref ? [ref] : []), '--json', 'body,files'], cwd);
const readRun = (id, cwd) => (id ? ghJson(['run', 'view', id, '--json', 'workflowName,name'], cwd) : null);

const RELEASE_WORKFLOW = /deploy|release|backfill|migrat|production|prod\b/i;
const EAS_RELEASE = /^(?:build|update|submit|deploy|update:republish|update:rollback)$/;
const GH_PR_MERGE_OPTS = new Set(['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit']);

function segmentDecision(name, args, ctx) {
  const pos = positionals(args);
  if ((name === 'eas' || name === 'eas-cli') && !args.includes('--help') && !args.includes('-h') && EAS_RELEASE.test(pos[0] ?? '')) {
    return 'App 打包 / OTA / 提交商店 / 托管发布需要你明确授权（发布前还要核对版本号和全部 EXPO_PUBLIC_* 变量）。确定执行吗？';
  }
  if ((name === 'cli' || name === 'miniprogram-ci') && pos[0] === 'upload') return '小程序上传需要你明确授权，正式版只能用 exact-main 的 production 构建。确定执行吗？';
  if (['npm', 'pnpm', 'yarn'].includes(name)) {
    const script = pos[0] === 'run' || pos[0] === 'run-script' ? pos[1] : pos[0];
    if (pos[0] === 'publish' || /^(?:deploy|upload|release|publish)(?::|$)/.test(script ?? '')) return `npm 脚本“${script}”会发布到外部，需要你明确授权。确定执行吗？`;
  }
  if (name === 'git') {
    let dir = ctx.dir, i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      if (args[i] === '-C' && args[i + 1]) { dir = path.resolve(dir, args[i + 1]); i += 2; continue; }
      i += args[i] === '-c' ? 2 : 1;
    }
    const sub = args[i], rest = args.slice(i + 1);
    if (sub === 'push' && pushTargetsProtected(rest, ctx.branchOf(dir))) return '这会直接推送 main / staging 类分支；项目规则要求改动走 PR。确定执行吗？';
    if (['commit', 'merge', 'cherry-pick', 'revert', 'am'].includes(sub)) {
      const branch = ctx.branchOf(dir);
      if (PROTECTED_BRANCH.test(branch ?? '')) return `这会在 ${branch} 分支上直接提交；项目规则要求在从 main 建的 worktree 分支上改。确定执行吗？`;
    }
  }
  if (name === 'gh') {
    const [group, action] = pos;
    if (group === 'pr' && action === 'merge') {
      const ref = positionals(args.slice(args.indexOf('merge') + 1), GH_PR_MERGE_OPTS)[0];
      const reason = prNeedsApproval(ctx.prOf(ref, ctx.dir));
      if (reason) return `${reason}。L2 改动要你在对话里明确批准才能合并。确定合并吗？`;
    }
    if (group === 'workflow' && action === 'run' && RELEASE_WORKFLOW.test(args.join(' '))) return '这会触发部署、回填或生产相关的工作流，需要你明确授权。确定执行吗？';
    if (group === 'run' && action === 'rerun') {
      const run = ctx.runOf(pos[2], ctx.dir);
      if (!run || RELEASE_WORKFLOW.test(`${run.workflowName} ${run.name}`)) return `这会重跑${run ? `“${run.workflowName}”` : '一个读不到名字的'}工作流，可能触发部署。确定执行吗？`;
    }
    if (group === 'api' && args.some((a) => /\/dispatches\b|\/merge\b/.test(a))) return '这会通过 GitHub API 触发工作流或合并 PR，需要你明确授权。确定执行吗？';
  }
  return null;
}

export function bashDecision({ command, cwd, branchOf = (d) => repoInfo(d)?.branch, prOf = readPr, runOf = readRun, depth = 0 }) {
  if (!command || depth > 2) return null;
  const ctx = { dir: cwd, branchOf, prOf, runOf };
  for (const tokens of parseCommand(command)) {
    const prog = program(tokens);
    if (!prog) continue;
    if (prog.name === 'cd') { ctx.dir = path.resolve(ctx.dir, prog.args[0] ?? process.env.HOME ?? '/'); continue; }
    // sh -c "..."：展开脚本再判断
    if (SHELLS.has(prog.name)) {
      const k = prog.args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
      if (k >= 0 && prog.args[k + 1]) {
        const inner = bashDecision({ command: prog.args[k + 1], cwd: ctx.dir, branchOf, prOf, runOf, depth: depth + 1 });
        if (inner) return inner;
      }
      continue;
    }
    const reason = segmentDecision(prog.name, prog.args, ctx);
    if (reason) return reason;
  }
  return null;
}

export function decide(input) {
  const { tool_name: tool, tool_input: ti = {}, cwd = process.cwd() } = input;
  if (tool === 'Bash' || tool === 'mcp__terminal__run_in_terminal') return bashDecision({ command: ti.command ?? ti.cmd, cwd });
  if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') return editDecision({ file: ti.file_path || ti.notebook_path, cwd });
  if (tool === 'mcp__ccd_pr__set_auto_merge' && ti.enabled !== false && ti.enable !== false) return '开启自动合并等于提前同意合并；L2 改动要你在对话里明确批准。确定开启吗？';
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const reason = decide(JSON.parse(readFileSync(0, 'utf8') || '{}'));
    if (reason) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } }));
    }
  } catch { /* 钩子出错不拦 */ }
  process.exit(0);
}
