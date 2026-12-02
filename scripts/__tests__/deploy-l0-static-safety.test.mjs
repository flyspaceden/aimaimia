import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// L0 自动上线只能写四个静态站点，永远不能碰后端、数据库或 PM2，也不能部署华海官网（无快照）。
test('automatic L0 deployment is static-only and main-only', () => {
  const wf = read('.github/workflows/deploy-l0-static.yml').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  assert.match(wf, /push:\n\s+branches: \[main\]/);
  assert.doesNotMatch(wf, /workflow_dispatch|pull_request|staging/);
  assert.match(wf, /if: needs\.scope\.outputs\.mode == 'web-ui'/);
  assert.match(wf, /name: production-auto/);
  // 独立锁，避免与人工发布互相取消排队；改为部署前检查人工发布是否在运行
  assert.match(wf, /group: deploy-l0-static-production\n\s+cancel-in-progress: false/);
  assert.equal((wf.match(/--workflow deploy-release\.yml --branch main/g) || []).length, 2, 'check before build and again right before upload');
  assert.ok(wf.lastIndexOf('--workflow deploy-release.yml') < wf.indexOf('scripts/deploy-static-with-rollback.sh'));
  // 线上版本到本次提交之间必须全是 L0，且发生在构建/部署之前
  const range = wf.indexOf('node scripts/verify-l0-deploy-range.mjs');
  assert.ok(range > 0 && range < wf.indexOf('npm ci'), 'live-range check must run before build');
  assert.ok(range < wf.indexOf('scripts/deploy-static-with-rollback.sh'));
  assert.doesNotMatch(wf, /\$\{\{ matrix\.site \}\}"? in|case "\$\{\{/);
  assert.match(wf, /scripts\/deploy-static-with-rollback\.sh/);
  for (const forbidden of [/deploy-backend/, /prisma/i, /pm2/i, /migrat/i, /huahainongke\.com\/(?!\s)/, /aimaimai-prod-src/, /ssh-deploy/, /rsync/, /\bssh\s+\$/]) {
    assert.doesNotMatch(wf.replace('market.huahainongke.com/', ''), forbidden, String(forbidden));
  }
  const targets = [...wf.matchAll(/target=(\S+);/g)].map((m) => m[1]).sort();
  assert.deepEqual(targets, ['/www/wwwroot/admin/', '/www/wwwroot/market.huahainongke.com/', '/www/wwwroot/seller/', '/www/wwwroot/website/']);
  assert.match(wf, /ALLOW_BACKEND_TREE_EQUIVALENT: 'true'/);
});

test('manual production release workflow keeps main dispatch-only', () => {
  const wf = read('.github/workflows/deploy-release.yml');
  assert.match(wf, /--workflow deploy-l0-static\.yml --branch main/);
  assert.match(wf, /branches: \[staging-next\]/);
  assert.doesNotMatch(wf, /branches: \[main/);
});

test('digital asset backfill cannot write without its environment gate', () => {
  const wf = read('.github/workflows/digital-asset-backfill.yml');
  assert.match(wf, /environment:\n\s+name: \$\{\{ github\.event\.inputs\.environment \}\}/);
});
