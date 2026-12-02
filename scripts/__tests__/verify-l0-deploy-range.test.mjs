import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyL0DeployRange } from '../verify-l0-deploy-range.mjs';

const fakeFetch = (body, status = 200) => async () => ({ ok: status === 200, status, text: async () => body });

test('auto deploy requires every change since the live version to be L0 for the site', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'aimai-l0-range-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init'); git('config', 'user.name', 'Range Test'); git('config', 'user.email', 'range@example.invalid');
  const page = 'admin/src/pages/products/index.tsx';
  mkdirSync(path.join(root, 'admin/src/pages/products'), { recursive: true });
  const source = 'export default function P(){return <b>保存商品</b>}';
  writeFileSync(path.join(root, page), source);
  git('add', '.'); git('commit', '-m', 'live'); const live = git('rev-parse', 'HEAD');
  writeFileSync(path.join(root, page), source.replace('保存商品', '保存并返回'));
  git('commit', '-am', 'copy'); const copy = git('rev-parse', 'HEAD');
  const opts = { site: 'admin', healthUrl: 'https://admin.ai-maimai.com', cwd: root };

  assert.equal((await verifyL0DeployRange({ ...opts, head: copy, fetchImpl: fakeFetch(live + '\n') })).status, 'deploy');
  assert.equal((await verifyL0DeployRange({ ...opts, head: copy, fetchImpl: fakeFetch(copy) })).status, 'up-to-date');
  // 线上版本之后夹带了未发布的逻辑改动：拒绝
  writeFileSync(path.join(root, page), source.replace('保存商品', '保存并返回').replace('<b>', '<b onClick={go}>'));
  git('commit', '-am', 'logic'); 
  writeFileSync(path.join(root, page), source.replace('保存商品', '保存后返回').replace('<b>', '<b onClick={go}>'));
  git('commit', '-am', 'copy again'); const later = git('rev-parse', 'HEAD');
  await assert.rejects(verifyL0DeployRange({ ...opts, head: later, fetchImpl: fakeFetch(live) }), /not all L0/);
  // 其它站点的范围、读不到标记、标记格式错误、非祖先版本：拒绝
  await assert.rejects(verifyL0DeployRange({ ...opts, site: 'seller', head: copy, fetchImpl: fakeFetch(live) }), /not all L0/);
  await assert.rejects(verifyL0DeployRange({ ...opts, head: copy, fetchImpl: fakeFetch('', 404) }), /HTTP 404/);
  await assert.rejects(verifyL0DeployRange({ ...opts, head: copy, fetchImpl: fakeFetch('local-preview') }), /not a full commit SHA/);
  await assert.rejects(verifyL0DeployRange({ ...opts, head: copy, fetchImpl: fakeFetch('f'.repeat(40)) }), /manual release required/);
  await assert.rejects(verifyL0DeployRange({ ...opts, healthUrl: 'http://admin.ai-maimai.com', head: copy, fetchImpl: fakeFetch(live) }), /HTTPS/);
});
