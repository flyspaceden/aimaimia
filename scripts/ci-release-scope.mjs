import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { presentationSyntaxOnly, miniappRouteConfig } from './ci-frontend-syntax.mjs';
import { webLiteralOnly, htmlTextOnly } from './ci-web-literal.mjs';

const riskPath = /(?:^|\/)(?:_layout|auth|account|login|privacy|legal|security|consent|permission|cart|checkout|payment|wallet|withdraw|member|after-sales?|orders?|refund|invoices?|vip|lottery|growth|coupon|bonus|queue|digital-assets|group-buy|delivery|quantity|amount|price|stock|inventory|reward|commission|profit|balance|asset)(?:[\/.\-]|$)/i;
const sensitivePath = (name) => {
  const normalized = name.replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase();
  return riskPath.test(normalized) || normalized.split(/[\/\.\-]/).some((part) => riskPath.test('/' + part + '.tsx'));
};
const companionDocs = new Set(['plan.md', 'docs/architecture/frontend.md', 'docs/architecture/wechat-mini-program.md', 'docs/architecture/responsive-design.md']);
export const frontendClient = (name) => /^miniapp\//.test(name) ? 'miniapp' : /^(?:app\/|src\/|assets\/)/.test(name) ? 'app' : null;
const displayCode = (name) => !sensitivePath(name) && /^(?:app\/.+|src\/components\/.+|miniapp\/src\/(?:pages|packages|components)\/.+)\.tsx$/.test(name);
const displayFile = (name) => displayCode(name) || (!sensitivePath(name) && /^miniapp\/src\/.+\.scss$/.test(name)) || /^(?:assets\/.+|miniapp\/src\/assets\/.+)\.(?:png|jpe?g|webp)$/.test(name);
const fastModes = new Set(['miniapp-ui', 'app-ui', 'frontend-ui', 'docs', 'web-ui']);
// L0（docs/operations/release-tiers.md）：纯文档，或网页只改文案/样式/图片
// 只认 Markdown 与图片；.claude/ 只认技能说明（hooks、settings 会改变 Agent 行为，不算文档）
export const docFile = (name) => /^(?:docs\/.+\.(?:md|png|jpe?g|webp|gif)|[^/]+\.md|\.claude\/skills\/.+\.md)$/.test(name);
// 网页里即使只改字也不按 L0 处理的目录/文件：接口、状态、路由、入口、配置、权限、资金等
const webRiskPath = /(?:^|\/)(?:api|store|stores|hooks?|router|routes|main|app|config|settings?|roles?|audit|reconciliation|captain|ledgers?|fund|shipping|shipment|tasks?|check-in|risk|virtual-call|merchant-applications?|upload|captcha|legal|digital-human|permissions?|constants)(?:[\/.\-]|$)/i;
export function webSite(name) {
  const m = name.match(/^(admin|seller|website)\/src\//);
  if (m) return m[1];
  if (/^huahai-market-site\/(?:src|public)\//.test(name)) return 'market';
  if (/^huahai-corporate-site\/(?:[^/]+\.html|assets\/.+)$/.test(name)) return 'corporate';
  return null;
}
export const webFile = (name) => Boolean(webSite(name)) && !sensitivePath(name) && !webRiskPath.test(name)
  && /\.(?:tsx|ts|css|scss|less|html|png|jpe?g|webp|gif)$/.test(name) && !/\.d\.ts$/.test(name);
const webCode = (name) => webFile(name) && /\.tsx?$/.test(name);
// L0 网页中可以合并后自动上线的站点（华海官网暂无快照，不自动上线）
export const AUTO_DEPLOY_SITES = ['website', 'admin', 'seller', 'market'];
export function affectedClients(files = []) {
  const shared = files.some((name) => /^(?:backend\/|assets\/seafood\/|src\/content\/legal\/|\.github\/workflows\/(?:e2e|miniapp-ci)\.yml$|scripts\/ci-(?:release-scope|ui-syntax|web-literal|frontend[^/]*)\.mjs$|scripts\/__tests__\/ci-(?:release-scope|web-tiers)\.test\.mjs$)/.test(name));
  return { app: shared || files.some((name) => /^(?:app\/|src\/|assets\/|package(?:-lock)?\.json$|tsconfig\.json$|app\.(?:config\.[cm]?[jt]s|json)$|eas\.json$|jest\.config\.js$)/.test(name)), miniapp: shared || files.some((name) => /^miniapp\//.test(name)) };
}
export function classifyReleaseScope({ files = [], patch = '', syntaxSafe = false, unsafeModes = false, hasDeletion = false, forceFull = false, webSafe = false, webPatch = '', hasAddition = false, docsReferenced = false } = {}) {
  const clients = affectedClients(files);
  const full = (reason) => ({ mode: 'full', uiOnly: false, ...clients, web: false, sites: [], reason });
  if (forceFull) return full('explicit full validation');
  if (files.length && !unsafeModes && !docsReferenced && files.every(docFile)) return { mode: 'docs', uiOnly: false, ...clients, web: false, sites: [], reason: 'documentation only' };
  if (!files.length || files.length > 12) return full('empty or broad change set');
  if (unsafeModes || hasDeletion) return full('symlink, submodule, deletion or rename');
  const webFiles = files.filter(webFile);
  if (webFiles.length && files.every((name) => webFile(name) || docFile(name))) {
    if (files.length > 10) return full('web change over 10 files');
    // L0 只改已有文件；新增页面、样式、图片都按普通改动走完整门禁
    if (hasAddition) return full('web change adds files');
    // .ts/.tsx 由语法树判定，.html 由标签序列判定（webSafe 覆盖两者）
    if (webFiles.some((name) => webCode(name) || name.endsWith('.html')) && !webSafe) return full('web change is not literal-only');
    // CSS 不允许引入外部资源或脚本表达式；只排除 diff 文件头，不能漏掉以 ++ 开头的内容行
    const webChanged = webPatch.split('\n').filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line));
    if (webChanged.some((line) => /\\|url\s*\(|image-set|@import|@use|@forward|@plugin|\bsrc\s*:|expression\s*\(|javascript:|behavior\s*:|-moz-binding|<\/?style|<script/i.test(line))) return full('web style change loads external resources or uses escapes');
    return { mode: 'web-ui', uiOnly: false, ...clients, web: true, sites: [...new Set(webFiles.map(webSite))].sort(), reason: 'web copy, style or image only' };
  }
  if (!files.some(displayFile) || !files.every((name) => displayFile(name) || companionDocs.has(name))) return full('outside simple frontend scope');
  const changed = patch.split('\n').filter((line) => /^[+-](?![+-])/.test(line));
  if (files.some(displayCode) && (!changed.length || changed.length > 120 || !syntaxSafe)) return full('broad patch, behavior change or parser unavailable');
  // AST 是主判定；明确的业务/网络写入信号额外回到完整门禁。
  const business = /\b(?:ApiClient|useQuery|useMutation|useAuthStore|setSession|clearSession|accessToken|refreshToken|requestPayment|setStorageSync|removeStorageSync|fetch|price|amount|stock|quantity|inventory|refund|payment|checkout|reward|commission|balance)\b|\b\w*Repo\s*\.|\.(?:get|post|put|patch|delete|mutate|request)\s*\(/;
  if (changed.some((line) => business.test(line))) return full('business, authentication or network change');
  const mode = clients.app && clients.miniapp ? 'frontend-ui' : clients.app ? 'app-ui' : 'miniapp-ui';
  return { mode, uiOnly: true, ...clients, web: false, sites: [], reason: 'small presentation or isolated local UI interaction' };
}
export function e2eGatePassed({ scopeResult, mode, fullResult } = {}) {
  return scopeResult === 'success' && ((fastModes.has(mode) && fullResult === 'skipped') || (mode === 'full' && fullResult === 'success'));
}
export function frontendGatePassed({ scopeResult, appRequired, miniappRequired, appResult, miniappResult, webRequired = 'false', webResult = 'skipped' } = {}) {
  const relevant = (required, result) => required === 'true' ? result === 'success' : required === 'false' && result === 'skipped';
  return scopeResult === 'success' && relevant(appRequired, appResult) && relevant(miniappRequired, miniappResult) && relevant(webRequired, webResult);
}
export function comparisonFromGit({ base, head, event, cwd = process.cwd() } = {}) {
  if (!/^[0-9a-f]{40}$/.test(base || '') || !/^[0-9a-f]{40}$/.test(head || '') || /^0+$/.test(base) || !['pull_request', 'push'].includes(event)) throw new Error('invalid comparison');
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('cat-file', '-e', `${base}^{commit}`); git('cat-file', '-e', `${head}^{commit}`);
  const start = event === 'pull_request' ? git('merge-base', base, head).trim() : base;
  const files = git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', start, head).split('\0').filter(Boolean);
  return { git, start, files };
}
export function scopeFromGit({ base, head, event, forceFull = false, cwd = process.cwd() } = {}) {
  try {
    const { git, start, files } = comparisonFromGit({ base, head, event, cwd });
    const raw = git('diff', '--no-ext-diff', '--no-renames', '--raw', start, head);
    const unsafeModes = /^:(?:120000|160000)\b|^:\d{6}\s+(?:120000|160000)\b/m.test(raw);
    const hasDeletion = Boolean(git('diff', '--no-ext-diff', '--no-renames', '--name-only', '--diff-filter=D', start, head).trim());
    const codeFiles = files.filter(displayCode);
    const patch = codeFiles.length ? git('diff', '--no-ext-diff', '--no-renames', '--unified=0', start, head, '--', ...codeFiles) : '';
    // 网页 L0：只在全部文件都落在网页/文档范围内时才解析，避免无关改动安装解析器
    const hasAddition = Boolean(git('diff', '--no-ext-diff', '--no-renames', '--name-only', '--diff-filter=A', start, head).trim());
    // 被代码或测试读取的文档（如测试里断言 runbook 内容）改动后可能让测试失败，不能跳过检查
    let docsReferenced = false;
    const docs = files.filter(docFile);
    if (docs.length && docs.length === files.length) {
      try {
        git('grep', '-l', '-F', ...docs.flatMap((name) => ['-e', name.replace(/^docs\//, '')]), head, '--', '.', ':!*.md');
        docsReferenced = true;
      } catch { docsReferenced = false; }
    }
    const webFiles = files.filter(webFile);
    let webSafe = false, webPatch = '';
    if (!forceFull && !hasAddition && webFiles.length && files.length <= 10 && files.every((name) => webFile(name) || docFile(name))) {
      const styleFiles = webFiles.filter((name) => /\.(?:css|scss|less)$/.test(name));
      webPatch = styleFiles.length ? git('diff', '--no-ext-diff', '--no-renames', '--unified=0', start, head, '--', ...styleFiles) : '';
      webSafe = webFiles.every((name) => {
        if (webCode(name)) return webLiteralOnly(git('show', `${start}:${name}`), git('show', `${head}:${name}`), { fileName: name });
        if (name.endsWith('.html')) return htmlTextOnly(git('show', `${start}:${name}`), git('show', `${head}:${name}`));
        return true;
      });
    }
    const webResult = classifyReleaseScope({ files, syntaxSafe: false, unsafeModes, hasDeletion, hasAddition, docsReferenced, forceFull, webSafe, webPatch });
    if (webResult.mode === 'web-ui' || webResult.mode === 'docs') return webResult;
    const preliminary = classifyReleaseScope({ files, patch, syntaxSafe: true, unsafeModes, hasDeletion, forceFull });
    if (!preliminary.uiOnly) return preliminary;
    const tree = git('ls-tree', '-r', '--name-only', head).split('\n');
    const appRoutes = tree.filter((name) => /^app\/.+\.tsx$/.test(name) && !name.includes('_layout')).flatMap((name) => {
      const parts = name.slice(4, -4).split('/');
      if (parts.at(-1) === 'index') parts.pop();
      return ['/' + parts.join('/'), '/' + parts.filter((part) => !/^\(.+\)$/.test(part)).join('/')];
    });
    const miniConfig = tree.includes('miniapp/src/app.config.ts') ? miniappRouteConfig(git('show', `${head}:miniapp/src/app.config.ts`)) : { routes: [], tabRoutes: [] };
    const miniRoutes = miniConfig.routes.filter((route) => tree.includes('miniapp/src' + route + '.tsx'));
    const syntaxSafe = codeFiles.every((name) => presentationSyntaxOnly(git('show', `${start}:${name}`), git('show', `${head}:${name}`), { platform: frontendClient(name), filePath: name, routes: frontendClient(name) === 'app' ? appRoutes : miniRoutes, tabRoutes: miniConfig.tabRoutes }));
    return classifyReleaseScope({ files, patch, syntaxSafe, unsafeModes, hasDeletion, forceFull });
  } catch {
    return { mode: 'full', uiOnly: false, app: true, miniapp: true, web: false, sites: [], reason: 'comparison or parser unavailable' };
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--assert-e2e-result') || process.argv.includes('--assert-frontend-result')) {
    const frontend = process.argv.includes('--assert-frontend-result');
    const passed = frontend ? frontendGatePassed({ scopeResult: process.env.CI_SCOPE_RESULT, appRequired: process.env.CI_APP_REQUIRED, miniappRequired: process.env.CI_MINIAPP_REQUIRED, appResult: process.env.CI_APP_RESULT, miniappResult: process.env.CI_MINIAPP_RESULT, webRequired: process.env.CI_WEB_REQUIRED, webResult: process.env.CI_WEB_RESULT }) : e2eGatePassed({ scopeResult: process.env.CI_SCOPE_RESULT, mode: process.env.CI_SCOPE_MODE, fullResult: process.env.CI_FULL_E2E_RESULT });
    if (!passed) { console.error('Required relevant validation failed, was cancelled, or is unknown'); process.exit(1); }
    console.log('Required relevant validation passed'); process.exit(0);
  }
  const result = scopeFromGit({ base: process.env.CI_SCOPE_BASE, head: process.env.CI_SCOPE_HEAD, event: process.env.CI_SCOPE_EVENT, forceFull: process.env.CI_FORCE_FULL === 'true' });
  const sites = result.sites || [];
  const autoDeploySites = result.mode === 'web-ui' ? sites.filter((site) => AUTO_DEPLOY_SITES.includes(site)) : [];
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=${result.mode}\nui_only=${result.uiOnly}\napp=${result.app}\nminiapp=${result.miniapp}\nweb=${result.web === true}\nweb_sites=${JSON.stringify(sites)}\nauto_deploy_sites=${JSON.stringify(autoDeploySites)}\n`);
  console.log(process.argv.includes('--mode-only') ? result.mode : JSON.stringify(result));
}
