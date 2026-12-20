// 把 main 上审过的 Agent 配置（规则文件、项目技能、钩子）装进原始目录根。
// 为什么需要：桌面应用的 worktree 会话从原始目录根读 CLAUDE.md、技能和 .claude/settings.json，
// 而原始目录停在旧 staging，合并到 main 的规则和钩子不会自动出现在那里。
// 只装 git 里某个 ref（默认 origin/main）的版本，不装当前分支的代码。
//
// 用法：node scripts/sync-agent-config.mjs [--check] [--force] [--ref origin/main] [--target <目录>]
//   --check  只报告差异，有差异时退出 1
//   --force  目标文件有本地改动（不等于 main 的任何历史版本）时也覆盖；覆盖前备份到 .claude/rules-backup-<日期>/
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MANAGED = ['AGENTS.md', 'CLAUDE.md', 'REVIEW.md', '.claude/settings.json', '.claude/hooks', '.claude/skills'];

const git = (cwd, args, opts = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20, ...opts });

export function managedFiles(repo, ref) {
  return git(repo, ['ls-tree', '-r', '--name-only', ref, '--', ...MANAGED]).split('\n').filter(Boolean);
}

// 目标文件的状态：missing / same / old-sync（等于 ref 历史上的某个版本，可安全更新）/ local（有本地改动）
export function fileState(repo, ref, file, targetPath) {
  if (!existsSync(targetPath)) return 'missing';
  const want = git(repo, ['rev-parse', `${ref}:${file}`]).trim();
  const have = git(repo, ['hash-object', targetPath]).trim();
  if (have === want) return 'same';
  const history = git(repo, ['log', '--format=%H', ref, '--', file]).split('\n').filter(Boolean);
  for (const c of history) {
    try { if (git(repo, ['rev-parse', `${c}:${file}`]).trim() === have) return 'old-sync'; } catch { /* 该提交里没有这个文件 */ }
  }
  return 'local';
}

// settings.json 只替换 hooks，保留目标里别的设置
function mergedSettings(targetPath, source) {
  const next = JSON.parse(source);
  if (!existsSync(targetPath)) return source;
  try {
    const cur = JSON.parse(readFileSync(targetPath, 'utf8'));
    return `${JSON.stringify({ ...cur, hooks: next.hooks }, null, 2)}\n`;
  } catch { return source; }
}

export function sync({ repo, ref, target, check = false, force = false, log = console.log, today = new Date().toISOString().slice(0, 10).replace(/-/g, '') }) {
  const files = managedFiles(repo, ref);
  const backupDir = path.join(target, '.claude', `rules-backup-${today}`);
  const result = { written: [], skipped: [], same: [] };
  for (const file of files) {
    const dest = path.join(target, file);
    let state = fileState(repo, ref, file, dest);
    const source = git(repo, ['show', `${ref}:${file}`]);
    if (state === 'local' && file === '.claude/settings.json' && mergedSettings(dest, source) === readFileSync(dest, 'utf8')) state = 'same';
    if (state === 'same') { result.same.push(file); continue; }
    // settings.json 只换 hooks、别的设置保留，所以不算覆盖本地改动
    if (state === 'local' && !force && file !== '.claude/settings.json') { result.skipped.push(file); log(`! ${file}：有本地改动，没动（看差异：git diff --no-index "${dest}" <(git show ${ref}:${file})；确认后加 --force）`); continue; }
    if (check) { result.written.push(file); log(`~ ${file}：${state === 'missing' ? '缺失' : state === 'old-sync' ? '是旧版本' : '有本地改动'}`); continue; }
    if (state !== 'missing') {
      mkdirSync(path.dirname(path.join(backupDir, file)), { recursive: true });
      copyFileSync(dest, path.join(backupDir, file));
    }
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, file === '.claude/settings.json' ? mergedSettings(dest, source) : source);
    result.written.push(file);
    log(`✓ ${file}${state === 'missing' ? '（新装）' : `（已更新，旧文件备份在 ${path.relative(target, backupDir)}/）`}`);
  }
  log(`${check ? '检查' : '同步'}完成：${check ? '需要更新' : '更新'} ${result.written.length}，相同 ${result.same.length}，有本地改动未动 ${result.skipped.length}`);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
  const repo = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const ref = arg('--ref', 'origin/main');
  if (ref.startsWith('origin/')) { try { git(repo, ['fetch', '-q', 'origin', ref.slice(7)]); } catch { console.log('（fetch 失败，用本地已有的 ' + ref + '）'); } }
  // 默认目标：主 checkout 的根（git common dir 的上一级）
  const target = path.resolve(arg('--target', path.dirname(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim())));
  console.log(`从 ${ref} 同步到 ${target}`);
  const r = sync({ repo, ref, target, check: process.argv.includes('--check'), force: process.argv.includes('--force') });
  process.exit(process.argv.includes('--check') && (r.written.length || r.skipped.length) ? 1 : 0);
}
