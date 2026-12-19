// PreToolUse 钩子：遇到项目规则要求先经用户同意的动作，弹出确认框（ask），不直接拒绝。
// 只管能从命令里准确认出来的几类：在 main/staging 上改文件、推 main/staging、合并 L2 PR、
// 触发部署工作流、App 打包/OTA、小程序上传。其余照常走权限设置和自动模式。
// 钩子自身出错时不拦（退出 0），避免一个坏钩子卡住所有操作。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROTECTED_BRANCH = /^(?:main|staging|staging-next)$/;

// 改动这些路径的 PR 一律按 L2 处理，即使 PR 描述勾了 L0/L1（release-tiers.md 高风险清单里机器能准确认出的部分）
const L2_PATHS = /^(?:backend\/prisma\/|\.github\/|\.claude\/(?:settings\.json|hooks\/)|scripts\/(?:deploy-|ci-|sync-|prepare-)|src\/content\/legal\/|(?:AGENTS|CLAUDE|REVIEW)\.md$|docs\/operations\/(?:release-tiers|branch-strategy)\.md$|app\.json$|eas\.json$|(?:[^/]+\/)?package(?:-lock)?\.json$)/;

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

// 把一条命令拆成几段（&&、||、;、|、换行），逐段判断
const segments = (command) => command.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
const words = (seg) => seg.split(/\s+/).filter(Boolean);

export function pushTargetsProtected(seg, currentBranch) {
  const w = words(seg);
  const g = w.indexOf('git');
  const i = g < 0 ? -1 : w.indexOf('push', g + 1);
  if (i < 0) return false;
  const args = w.slice(i + 1).filter((x) => !x.startsWith('-'));
  const refspecs = args.slice(1); // 第一个非选项参数是远端名
  if (!refspecs.length) return PROTECTED_BRANCH.test(currentBranch ?? '');
  return refspecs.some((spec) => {
    const dst = spec.includes(':') ? spec.split(':').pop() : spec.replace(/^\+/, '');
    return PROTECTED_BRANCH.test(dst.replace(/^refs\/heads\//, '')) || (dst === 'HEAD' && PROTECTED_BRANCH.test(currentBranch ?? ''));
  });
}

export function prNeedsApproval(pr) {
  if (!pr) return '没能读到这个 PR 的档位和改动文件';
  const body = pr.body || '';
  const ticked = (tier) => new RegExp(`- \\[[xX]\\]\\s*${tier}\\b`).test(body);
  const risky = (pr.files || []).map((f) => f.path).filter((p) => L2_PATHS.test(p));
  if (ticked('L2')) return 'PR 勾选了 L2';
  if (risky.length) return `PR 改了高风险路径（${risky.slice(0, 3).join('、')}${risky.length > 3 ? ' 等' : ''}），按 L2 处理`;
  if (!ticked('L0') && !ticked('L1')) return 'PR 描述里没勾选档位';
  return null;
}

function readPr(seg, cwd) {
  const w = words(seg);
  const i = w.indexOf('merge');
  const arg = w.slice(i + 1).find((x) => !x.startsWith('-'));
  const args = ['pr', 'view', ...(arg ? [arg] : []), '--json', 'body,files'];
  try { return JSON.parse(execFileSync('gh', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })); } catch { return null; }
}

export function bashDecision({ command, cwd, branchOf = (d) => repoInfo(d)?.branch, prOf = readPr }) {
  if (!command || !/eas|workflow|push|merge|upload|release|publish/.test(command)) return null;
  for (const seg of segments(command)) {
    if (/\beas(?:-cli)?(?:@\S+)?\s+(?:build|update|submit)\b/.test(seg)) return 'App 打包 / OTA / 提交商店需要你明确授权（发布前还要核对版本号和全部 EXPO_PUBLIC_* 变量）。确定执行吗？';
    // 小程序目前用微信开发者工具（或它的 cli）上传；miniprogram-ci 留作以后
    if (/(?:miniprogram-ci|\bcli)\s+upload\b|\bnpm\s+run\s+(?:upload|release|publish)\b/.test(seg)) return '小程序上传 / 提审 / 发布需要你明确授权。确定执行吗？';
    if (/\bgh\s+workflow\s+run\b/.test(seg) && /deploy|release/i.test(seg)) return '这会触发部署工作流，生产发布需要你明确授权。确定执行吗？';
    if (/\bgit\b.*\bpush\b/.test(seg) && pushTargetsProtected(seg, branchOf(cwd))) return '这会直接推送 main / staging 类分支；项目规则要求改动走 PR。确定执行吗？';
    if (/\bgh\s+pr\s+merge\b/.test(seg)) {
      const reason = prNeedsApproval(prOf(seg, cwd));
      if (reason) return `${reason}。L2 改动要你在对话里明确批准才能合并。确定合并吗？`;
    }
  }
  return null;
}

export function decide(input) {
  const { tool_name: tool, tool_input: ti = {}, cwd = process.cwd() } = input;
  if (tool === 'Bash') return bashDecision({ command: ti.command, cwd });
  if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') return editDecision({ file: ti.file_path || ti.notebook_path, cwd });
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
