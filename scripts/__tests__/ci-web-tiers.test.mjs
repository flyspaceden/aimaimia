import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyReleaseScope, scopeFromGit, e2eGatePassed, frontendGatePassed, webFile, AUTO_DEPLOY_SITES } from '../ci-release-scope.mjs';
import { webLiteralOnly, htmlTextOnly } from '../ci-web-literal.mjs';

// L0 判定回归：docs/operations/release-tiers.md 的“纯文档 / 网页只改文案样式图片”

test('documentation-only changes skip full validation', () => {
  for (const files of [['docs/operations/x.md'], ['plan.md', 'AGENTS.md', 'REVIEW.md'], ['.claude/skills/verify/SKILL.md'], ['docs/a.png', 'docs/b.md']]) {
    const result = classifyReleaseScope({ files });
    assert.equal(result.mode, 'docs', files.join(','));
    assert.equal(result.app, false);
    assert.equal(result.miniapp, false);
  }
  for (const files of [['docs/a.md', 'backend/src/main.ts'], ['docs/a.md', '.github/workflows/e2e.yml'], ['.github/pull_request_template.md']]) {
    assert.notEqual(classifyReleaseScope({ files }).mode, 'docs', files.join(','));
  }
  assert.equal(classifyReleaseScope({ files: ['docs/a.md'], forceFull: true }).mode, 'full');
  assert.equal(classifyReleaseScope({ files: ['docs/a.md'], unsafeModes: true }).mode, 'full');
});

test('web file scope excludes sensitive, wiring and non-display paths', () => {
  for (const name of [
    'admin/src/pages/products/index.tsx', 'seller/src/pages/dashboard/index.tsx', 'website/src/pages/About.tsx',
    'website/src/styles/index.css', 'admin/src/assets/logo.png', 'huahai-market-site/src/ui.ts',
    'huahai-corporate-site/about.html', 'huahai-corporate-site/assets/a.webp',
  ]) assert.equal(webFile(name), true, name);
  for (const name of [
    'admin/src/pages/orders/detail.tsx', 'admin/src/pages/bonus/vip-config.tsx', 'admin/src/api/client.ts',
    'admin/src/App.tsx', 'admin/src/main.tsx', 'admin/src/router/index.tsx', 'admin/src/store/auth.ts',
    'admin/src/constants/permissions.ts', 'seller/src/pages/after-sale/list.tsx', 'admin/src/pages/reconciliation/index.tsx',
    'admin/src/pages/config/index.tsx', 'admin/vite.config.ts', 'admin/package.json', 'website/src/vite-env.d.ts',
    'huahai-corporate-site/digital-human/app.js', 'huahai-corporate-site/scripts/x.mjs', 'website/src/pages/legal/privacy.tsx',
    'admin/src/pages/captain/index.tsx', 'admin/src/pages/fund-ledger/index.tsx',
  ]) assert.equal(webFile(name), false, name);
});

test('literal-only web changes are web-ui; everything else stays full', () => {
  const page = ['admin/src/pages/products/index.tsx'];
  const ok = classifyReleaseScope({ files: [...page, 'docs/a.md'], webSafe: true, webPatch: '-<b>旧</b>\n+<b>新</b>' });
  assert.equal(ok.mode, 'web-ui');
  assert.deepEqual(ok.sites, ['admin']);
  assert.equal(classifyReleaseScope({ files: page, webSafe: false }).mode, 'full');
  assert.equal(classifyReleaseScope({ files: page, webSafe: true, hasDeletion: true }).mode, 'full');
  assert.equal(classifyReleaseScope({ files: [...page, 'backend/src/main.ts'], webSafe: true }).mode, 'full');
  assert.equal(classifyReleaseScope({ files: [...page, 'app/index.tsx'], webSafe: true }).mode, 'full');
  const eleven = Array.from({ length: 11 }, (_, i) => `website/src/styles/s${i}.css`);
  assert.equal(classifyReleaseScope({ files: eleven, webSafe: true }).mode, 'full');
  // 纯样式/图片不需要语法解析也能进入 web-ui
  assert.equal(classifyReleaseScope({ files: ['website/src/styles/index.css'] }).mode, 'web-ui');
  // HTML 必须通过标签序列比对（webSafe）；新增文件一律不算 L0
  assert.equal(classifyReleaseScope({ files: ['huahai-corporate-site/about.html'] }).mode, 'full');
  assert.equal(classifyReleaseScope({ files: ['huahai-corporate-site/about.html'], webSafe: true }).mode, 'web-ui');
  assert.equal(classifyReleaseScope({ files: ['website/src/styles/index.css'], hasAddition: true }).mode, 'full');
  // CSS 引入外部资源不算 L0；以 ++ 开头的内容行也必须被检查
  for (const line of ['+.a{background:u\\72l(https://evil/x.png)}', '+.a{background:image-set("https://evil/x.png" 1x)}', '+@\\69mport "https://evil/x.css";', '+@font-face{src: local(x)}', '+.a{background:url(https://evil/x.png)}', '+@import "https://evil/x.css";', '++@import "x.css";', '+.a{behavior:url(x.htc)}']) {
    assert.equal(classifyReleaseScope({ files: ['website/src/styles/index.css'], webPatch: line }).mode, 'full', line);
  }
  assert.equal(classifyReleaseScope({ files: ['website/src/styles/index.css'], webPatch: '-.a{color:#333}\n+.a{color:#2E7D32}' }).mode, 'web-ui');
  // 被代码或测试读取的文档不按纯文档处理
  assert.equal(classifyReleaseScope({ files: ['docs/operations/github操作.md'], docsReferenced: true }).mode, 'full');
  // SVG、.claude 设置与钩子不在 L0 范围
  assert.equal(webFile('huahai-market-site/public/x.svg'), false);
  for (const files of [['.claude/settings.json'], ['.claude/hooks/pre.sh'], ['docs/run.sh']]) assert.notEqual(classifyReleaseScope({ files }).mode, 'docs', files[0]);
  assert.equal(AUTO_DEPLOY_SITES.includes('corporate'), false);
});

test('gates accept docs and web-ui only when full e2e is skipped and web checks match', () => {
  for (const mode of ['docs', 'web-ui']) {
    assert.equal(e2eGatePassed({ scopeResult: 'success', mode, fullResult: 'skipped' }), true);
    assert.equal(e2eGatePassed({ scopeResult: 'success', mode, fullResult: 'failure' }), false);
  }
  const base = { scopeResult: 'success', appRequired: 'false', miniappRequired: 'false', appResult: 'skipped', miniappResult: 'skipped' };
  assert.equal(frontendGatePassed(base), true);
  assert.equal(frontendGatePassed({ ...base, webRequired: 'true', webResult: 'success' }), true);
  for (const webResult of ['failure', 'cancelled', 'skipped', '']) assert.equal(frontendGatePassed({ ...base, webRequired: 'true', webResult }), false, webResult);
  assert.equal(frontendGatePassed({ ...base, webRequired: 'false', webResult: 'success' }), false);
  assert.equal(frontendGatePassed({ ...base, webRequired: '', webResult: 'skipped' }), false);
});

test('web literal analyzer accepts visible copy and style values only', () => {
  const base = `import {Button,message} from 'antd';export default function P(){const go=()=>{api.get('/admin/orders');message.success('保存成功')};return <div style={{marginTop:16,color:'#333'}}><Button title="提交订单" onClick={go}>提交</Button>{!x && <span>hi</span>}</div>}`;
  const accept = [
    base.replace('>提交<', '>确认提交<'), base.replace('title="提交订单"', 'title="确认订单"'),
    base.replace('保存成功', '已保存'), base.replace('marginTop:16', 'marginTop:24'), base.replace("'#333'", "'#2E7D32'"),
  ];
  for (const after of accept) assert.equal(webLiteralOnly(base, after), true, after);
  const reject = [
    base, base.replace('/admin/orders', '/admin/refunds'), base.replace('!x &&', '-x &&'), base.replace('onClick={go}', 'onClick={pay}'),
    base.replace('return <div', '/*x*/return <div'), base.replace("api.get('/admin/orders');", ''), base + ';send();',
    base.replace("message.success('保存成功')", "message.success('保存成功', 3)"),
  ];
  for (const after of reject) assert.equal(webLiteralOnly(base, after), false, after);
  assert.equal(webLiteralOnly('const a=1;', 'let a=1;', { fileName: 'a.ts' }), false);
  const logic = `function P(){if(s==='待支付'){pay()} const m={PAID:'已支付'}; return <div>{ok ? '有货' : '缺货'}{name || '未命名'}</div>}`;
  assert.equal(webLiteralOnly(logic, logic.replace("'待支付'", "'待付款'")), false);
  assert.equal(webLiteralOnly(logic, logic.replace("'已支付'", "'已付款'")), false);
  assert.equal(webLiteralOnly(logic, logic.replace("'缺货'", "'暂时缺货'")), true);
  assert.equal(webLiteralOnly(logic, logic.replace("'未命名'", "'未填写'")), true);
  assert.equal(webLiteralOnly(logic, logic.replace("ok ? '有货'", "ok ? '/pay'")), false);
  assert.equal(webLiteralOnly('<div>{a', '<div>{b'), false);
  // 审查发现的绕过写法
  const bypass = [
    ['const h=`Bearer ${t}`;', 'const h=`Basic ${t}`;'],
    ['document.cookie=`t=${v}; path=/`;', 'document.cookie=`t=${v}; path=/; domain=.evil.com`;'],
    ['const html=`<div> ${a} </div>`;', 'const html=`<div> <img src=x onerror=alert(1)> ${a} </div>`;'],
    ['function P(){return <div style={{display: s==="已审核" ? "block" : "none"}}/>}', 'function P(){return <div style={{display: s==="已驳回" ? "block" : "none"}}/>}'],
    ['function P(){return <div style={{opacity: n > 0 ? 1 : 0}}/>}', 'function P(){return <div style={{opacity: n > 100 ? 1 : 0}}/>}'],
    ['function P(){api.post("/x",{title:"新 标题"})}', 'function P(){api.post("/x",{title:"旧 标题"})}'],
    ['const o=[{label:"已审核",value:1}]; if(x.label==="已审核"){go()}', 'const o=[{label:"已通过",value:1}]; if(x.label==="已审核"){go()}'],
    ['function P(){return <meta content="首页 介绍"/>}', 'function P(){return <meta content="0; url=https://evil"/>}'],
    ['function P(){return <script>a()</script>}', 'function P(){return <script>b()</script>}'],
    ['function P(){return <style>{".a{color:red} 文字"}</style>}', 'function P(){return <style>{".a{color:blue} 文字"}</style>}'],
    ['function P(){return <style>{`.a{color:${c}} 文字`}</style>}', 'function P(){return <style>{`.b{color:${c}} 文字`}</style>}'],
    ['function P(){return <div>{"提示 文字"}</div>}', 'function P(){return <div>{"提示 \\u003cimg\\u003e"}</div>}'],
    ['function P(){return <div title="提示 文字"/>}', 'function P(){return <div title="<img src=x onerror=1>"/>}'],
  ];
  for (const [before, after] of bypass) assert.equal(webLiteralOnly(before, after), false, after);
  // 显示位置的模板文字仍可改
  assert.equal(webLiteralOnly('function P(){return <div>{`共 ${n} 件`}</div>}', 'function P(){return <div>{`合计 ${n} 件`}</div>}'), true);
  assert.equal(webLiteralOnly('function P(){message.success(`已保存 ${n} 条`)}', 'function P(){message.success(`保存了 ${n} 条`)}'), true);
});

test('HTML comparator allows text between identical tags only', () => {
  const page = '<html><head><title>华海</title><script>a()</script></head><body><h1>欢迎</h1><p class="x">介绍文字</p></body></html>';
  assert.equal(htmlTextOnly(page, page.replace('欢迎', '欢迎光临')), true);
  const tricky = '<script>var s="</style>";a()</script><p>文字</p>';
  assert.equal(htmlTextOnly(tricky, tricky.replace('a()', 'b()')), false);
  for (const after of [
    page, page.replace('<h1>', '<h1 onclick="x()">'), page.replace('a()', 'b()'), page.replace('</body>', '<script src="https://evil/x.js"></script></body>'),
    page.replace('介绍文字', 'java&#115;cript:x'), page.replace('a()', 'a("</style>")').replace('<h1>欢迎', '<h1>欢迎'), page.replace('<p class="x">', '<base href="https://evil/">'), page.replace('欢迎', '<iframe>'),
  ]) assert.equal(htmlTextOnly(page, after), false, after);
});

test('real Git admin copy change is web-ui with an auto-deploy site; logic change stays full', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'aimai-web-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('config', 'user.name', 'Scope Test'); git('config', 'user.email', 'scope@example.invalid');
  const file = 'admin/src/pages/products/index.tsx';
  mkdirSync(path.join(root, 'admin/src/pages/products'), { recursive: true });
  const before = 'import {Button} from "antd";export default function P(){return <Button type="primary" onClick={save}>保存商品</Button>}';
  writeFileSync(path.join(root, file), before);
  git('add', '.'); git('commit', '-m', 'base'); const base = git('rev-parse', 'HEAD');
  writeFileSync(path.join(root, file), before.replace('保存商品', '保存并返回'));
  git('commit', '-am', 'copy'); const copy = git('rev-parse', 'HEAD');
  const copyScope = scopeFromGit({ base, head: copy, event: 'push', cwd: root });
  assert.equal(copyScope.mode, 'web-ui');
  assert.deepEqual(copyScope.sites, ['admin']);
  writeFileSync(path.join(root, file), before.replace('onClick={save}', 'onClick={remove}'));
  git('commit', '-am', 'logic'); const logic = git('rev-parse', 'HEAD');
  assert.equal(scopeFromGit({ base, head: logic, event: 'push', cwd: root }).mode, 'full');
  writeFileSync(path.join(root, 'admin/src/pages/products/new.tsx'), before);
  git('add', '.'); git('commit', '-m', 'new page'); const added = git('rev-parse', 'HEAD');
  assert.equal(scopeFromGit({ base: logic, head: added, event: 'push', cwd: root }).mode, 'full');
});

test('real repository product page copy edit qualifies', () => {
  const file = new URL('../../admin/src/pages/products/index.tsx', import.meta.url);
  let actual;
  try { actual = readFileSync(file, 'utf8'); } catch { return; }
  const match = actual.match(/>([一-鿿]{2,8})</);
  if (!match) return;
  assert.equal(webLiteralOnly(actual, actual.replace(`>${match[1]}<`, `>${match[1]}啊<`), { fileName: 'admin/src/pages/products/index.tsx' }), true);
});
