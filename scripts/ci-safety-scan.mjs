// 密钥与规则扫描：只看这次新增或改动的内容，历史内容另行清理，不让旧问题挡住新 PR。
// CI：用 CI_SCOPE_BASE / CI_SCOPE_HEAD / CI_SCOPE_EVENT 比较 PR；本地：--local 比较工作区与 origin/main 的分叉点。
// 仓库是公开的，CI 日志也公开，所以报告里只打印打码后的片段。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { comparisonFromGit } from './ci-release-scope.mjs';

// 确认是误报时，在同一行加这个标记，并在 PR 里说明
const ALLOW = /secret-scan:\s*allow/;
const PLACEHOLDER = /example|placeholder|your[_-]|xxx|\*{3}|changeme|dummy|fake|mock|sample|redacted|请替换|<[^>]*>|\$\{|process\.env|\.\.\./i;

export const SECRET_RULES = [
  { name: '私钥', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, checkLine: true },
  // 支付宝等常给不带 PEM 头的 base64 私钥（PKCS#8 以 MII…IBADAN 开头，PKCS#1 以 MII…IBAAKC 开头；公钥不会命中）
  { name: '私钥（无 PEM 头）', re: /\bMII[A-Za-z0-9+/]{3}IBA(?:DAN|AKC)[A-Za-z0-9+/]{40,}/ },
  { name: 'AWS AccessKey', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: '阿里云 AccessKey ID', re: /\bLTAI[0-9A-Za-z]{12,24}\b/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'API key（sk-）', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'Stripe 密钥', re: /\b[rs]k_live_[A-Za-z0-9]{20,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b|_authToken\s*=\s*[^\s$]{8,}/ },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
];

// 不该进仓库的文件：环境变量、证书与签名文件、凭据 JSON、本地运维记录
export const FORBIDDEN_FILE = /(?:^|\/)(?:\.env(?!\.(?:example|sample|template)$)(?:\.[^/]+)?|[^/]+\.env|[^/]+\.(?:pem|key|p12|pfx|p8|jks|keystore|mobileprovision)|id_(?:rsa|ed25519|ecdsa)|[^/]*private[_-]?key[^/]*\.(?:txt|json|key|pem)|credentials\.json|service-account[^/]*\.json|密码本[^/]*|阿里云部署[^/]*)$/;

const LOCKFILE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
export const mask = (value) => (value.length <= 8 ? '****' : `${value.slice(0, 4)}…（${value.length} 位）`);

const KEYWORD = '(?:password|passwd|pwd|secret|api_?key|access_?key|private_?key|auth_?token|token)';
// 通用规则：取出“值”再判断像不像真密钥。test: false 表示测试文件里也查
const GENERIC_RULES = [
  // xxxPassword = '...'、"secret": "..."
  { re: new RegExp(`\\b[A-Za-z0-9_]*${KEYWORD}[A-Za-z0-9_]*['"]?\\s*[:=]\\s*['"\`]([^'"\`\\s]{8,})['"\`]`, 'i'), test: true },
  // .env / shell / YAML 不带引号：DB_PASSWORD=...、export TOKEN=...、password: ...
  { re: new RegExp(`^\\s*(?:export\\s+|-\\s+)?[A-Za-z0-9_]*${KEYWORD}[A-Za-z0-9_]*\\s*[=:]\\s*([^\\s'"\`#,;]{8,})\\s*(?:#.*)?$`, 'i'), test: true },
  // 文档里的“root 密码：...”
  { re: /(?:密码|口令|密钥|秘钥)\s*(?:是|为)?\s*[:：]\s*`?([\x21-\x7e]{6,}?)`?(?:\s|$|，|。|；)/ },
  // 带口令的连接串：postgresql://user:pass@host
  { re: /\b(?:postgres(?:ql)?|mysql|mariadb|rediss?|mongodb(?:\+srv)?|amqps?):\/\/[^\s:@/'"]*:([^\s@/'"]+)@/i, test: false },
  // 环境变量的写死默认值：process.env.JWT_SECRET || '...'
  { re: /process\.env\.[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|KEY)[A-Z0-9_]*\s*(?:\|\||\?\?)\s*['"`]([^'"`\s]{8,})['"`]/, test: false },
];

// 只对“像随机串”的值报警：URL、路径、代码表达式、连字符拼起来的单词、没有数字的值都放过；
// 长 base64 串（常见于私钥、AppSecret）即使含 / 也照报
function looksLikePlaceholder(value) {
  if (/^[A-Za-z0-9+/]{40,}={0,2}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) return PLACEHOLDER.test(value);
  if (PLACEHOLDER.test(value) || /[^\x21-\x7e]/.test(value) || /[/:()[\]{}]/.test(value)) return true;
  if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(value) || /^\$/.test(value)) return true;
  if (new Set(value).size < 6 || !/\d/.test(value) || !/[A-Za-z]/.test(value)) return true;
  // e2e-buyer-jwt-secret-1 这类由英文单词拼成的测试值
  const parts = value.split(/[-_.]/);
  if (parts.length >= 3 && parts.filter((w) => /^[A-Za-z]{3,}$/.test(w)).length >= 2) return true;
  if (/^[A-Za-z]+(?:[-_.][A-Za-z0-9]+)+$/.test(value)) return true;
  return /0123456789|12345678|abcdefgh/i.test(value);
}
// 测试文件里的假口令很多：赋值类通用规则不看测试文件；平台密钥格式、连接串、环境变量默认值照样查
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|e2e|fixtures?)\/|\.(?:spec|test)\.[cm]?[jt]sx?$/;

export function secretFindings(line, file = '') {
  if (ALLOW.test(line)) return [];
  const found = [];
  for (const rule of SECRET_RULES) {
    const m = line.match(rule.re);
    if (!m) continue;
    // 私钥看整行（FAKE、... 之类的示例），其余只看命中的那一段
    if (PLACEHOLDER.test(rule.checkLine ? line : m[0])) continue;
    found.push({ rule: rule.name, sample: mask(m[0]) });
  }
  if (found.length) return found;
  const isTest = TEST_FILE.test(file);
  for (const rule of GENERIC_RULES) {
    if (isTest && rule.test !== false) continue;
    const m = line.match(rule.re);
    if (m && !looksLikePlaceholder(m[1])) return [{ rule: '疑似写死的密码/密钥', sample: mask(m[1]) }];
  }
  return found;
}

// 两个 Web 后台必须用 App.useApp() 拿 message / notification / modal
export function antdStaticIssues(name, content) {
  if (!/^(?:admin|seller)\/src\/.+\.tsx?$/.test(name)) return [];
  const issues = [];
  // import 可能跨多行，所以对整份内容匹配
  for (const m of content.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]antd['"]/g)) {
    const line = content.slice(0, m.index).split('\n').length;
    const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]);
    for (const bad of names.filter((n) => n === 'message' || n === 'notification')) {
      issues.push({ line, rule: `静态导入 antd 的 ${bad}，应改用 App.useApp()` });
    }
  }
  content.split('\n').forEach((text, i) => {
    if (/\bModal\.(?:confirm|info|success|error|warning|warn)\s*\(/.test(text)) issues.push({ line: i + 1, rule: '静态调用 Modal.xxx()，应改用 App.useApp() 的 modal' });
  });
  return issues;
}

// 管理/卖家 Controller 用了 @Public() 就必须显式挂对应 Guard，否则等于对外完全公开
export function controllerGuardIssues(name, content) {
  if (!/^backend\/src\/.+\.controller\.ts$/.test(name) || !/@Public\(\)/.test(content)) return [];
  const base = path.basename(name);
  const kind = /\/modules\/admin\//.test(name) || /admin/i.test(base) ? 'admin' : /\/modules\/seller\//.test(name) || /seller/i.test(base) ? 'seller' : null;
  if (!kind) return [];
  const guard = kind === 'admin' ? 'AdminAuthGuard' : 'SellerAuthGuard';
  if (new RegExp(`@UseGuards\\([^)]*\\b${guard}\\b`).test(content)) return [];
  const line = content.split('\n').findIndex((l) => /@Public\(\)/.test(l)) + 1;
  return [{ line, rule: `用了 @Public() 但没有 @UseGuards(${guard}, ...)` }];
}

// 解析 git diff -U0 的输出，返回 {file, line, text} 形式的新增行
export function addedLines(patch) {
  const out = [];
  let file = null, lineNo = 0;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^b\//, ''); continue; }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (!file) continue;
    if (raw.startsWith('+')) { out.push({ file, line: lineNo, text: raw.slice(1) }); lineNo += 1; }
  }
  return out;
}

// 前端构建变量（VITE_、EXPO_PUBLIC_、TARO_APP_）本来就会打进公开产物，只含这些的 .env 文件可以提交
function publicEnvOnly(name, read) {
  try {
    const keys = read(name).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split('=')[0].replace(/^export\s+/, ''));
    return keys.length > 0 && keys.every((k) => /^(?:VITE_|EXPO_PUBLIC_|TARO_APP_)/.test(k));
  } catch { return false; }
}

export function scan({ files, patch, read }) {
  const findings = [];
  for (const name of files) {
    if (!FORBIDDEN_FILE.test(name)) continue;
    if (/(?:^|\/)\.env[^/]*$/.test(name) && publicEnvOnly(name, read)) continue;
    findings.push({ file: name, line: 0, rule: '这类文件不该提交（环境变量/证书/本地运维记录）' });
  }
  for (const { file, line, text } of addedLines(patch)) {
    if (LOCKFILE.test(file)) continue;
    for (const f of secretFindings(text, file)) findings.push({ file, line, rule: f.rule, sample: f.sample });
  }
  for (const name of files) {
    if (!/\.tsx?$/.test(name)) continue;
    let content;
    try { content = read(name); } catch { continue; }
    for (const i of [...antdStaticIssues(name, content), ...controllerGuardIssues(name, content)]) findings.push({ file: name, ...i });
  }
  return findings;
}

const runGit = (cwd, args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
const list = (s, sep = '\n') => s.split(sep).filter(Boolean);
const EXCLUDE_LOCKS = [':(exclude)**/package-lock.json', ':(exclude)**/pnpm-lock.yaml', ':(exclude)**/yarn.lock'];

export function localInput(cwd = process.cwd(), baseRef = 'origin/main') {
  const base = runGit(cwd, ['merge-base', baseRef, 'HEAD']).trim();
  const tracked = list(runGit(cwd, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', base]), '\0');
  const untracked = list(runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z']), '\0');
  let patch = runGit(cwd, ['diff', '--no-ext-diff', '--no-renames', '-U0', base, '--', '.', ...EXCLUDE_LOCKS]);
  // 未跟踪的新文件整份当作新增
  for (const name of untracked) {
    const full = path.join(cwd, name);
    if (LOCKFILE.test(name) || !existsSync(full)) continue;
    const buf = readFileSync(full);
    if (buf.includes(0)) continue;
    const lines = buf.toString('utf8').split('\n');
    patch += `\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}\n`;
  }
  return { files: [...tracked, ...untracked], patch, read: (name) => readFileSync(path.join(cwd, name), 'utf8') };
}

export function ciInput({ base, head, event, cwd = process.cwd() }) {
  const { start } = comparisonFromGit({ base, head, event, cwd });
  const files = list(runGit(cwd, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', start, head]), '\0');
  const patch = runGit(cwd, ['diff', '--no-ext-diff', '--no-renames', '-U0', start, head, '--', '.', ...EXCLUDE_LOCKS]);
  return { files, patch, read: (name) => runGit(cwd, ['show', `${head}:${name}`]) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input;
  if (process.argv.includes('--local')) {
    try { input = localInput(); } catch (e) { console.log(`无法确定本地改动范围（${e.message.split('\n')[0]}），跳过扫描`); process.exit(0); }
  } else {
    const event = process.env.CI_SCOPE_EVENT;
    try {
      input = ciInput({ base: process.env.CI_SCOPE_BASE, head: process.env.CI_SCOPE_HEAD, event });
    } catch (e) {
      if (event === 'pull_request') { console.error(`无法确定 PR 的改动范围，安全扫描不能跳过：${e.message}`); process.exit(1); }
      console.log('不是 PR 且无法确定比较范围，跳过安全扫描');
      process.exit(0);
    }
  }
  const findings = scan(input);
  if (!findings.length) { console.log(`密钥与规则扫描通过（${input.files.length} 个改动文件）`); process.exit(0); }
  console.error(`密钥与规则扫描发现 ${findings.length} 处问题：`);
  for (const f of findings) console.error(`- ${f.file}${f.line ? ':' + f.line : ''}  ${f.rule}${f.sample ? '  ' + f.sample : ''}`);
  console.error('真密钥：从改动里删掉，并到对应平台作废重发（推送过就当已泄露）。确认是误报：在该行加 “secret-scan: allow” 并在 PR 里说明。');
  process.exit(1);
}
