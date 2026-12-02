#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scopeFromGit } from './ci-release-scope.mjs';

const SHA = /^[0-9a-f]{40}$/;

// 自动上线不能只看“这次合并改了什么”：main 上可能还有已合并、未发布的非 L0 改动。
// 这里读取线上站点的 release-sha.txt，要求“线上版本 → 本次提交”之间的全部改动都是 L0 网页改动且包含本站点。
export async function verifyL0DeployRange({ site, healthUrl, head, fetchImpl = fetch, cwd = process.cwd() }) {
  if (!SHA.test(head || '')) throw new Error('RELEASE_SHA must be a full commit SHA');
  const url = new URL(`/release-sha.txt?release=${head}`, healthUrl);
  if (url.protocol !== 'https:') throw new Error('health URL must use HTTPS');
  const response = await fetchImpl(url, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`cannot read live release marker (HTTP ${response.status})`);
  const deployed = (await response.text()).trim();
  if (!SHA.test(deployed)) throw new Error('live release marker is not a full commit SHA');
  if (deployed === head) return { status: 'up-to-date', deployed };
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', deployed, head], { cwd, stdio: 'ignore' });
  } catch {
    throw new Error(`live version ${deployed} is not an ancestor of ${head}; manual release required`);
  }
  const scope = scopeFromGit({ base: deployed, head, event: 'push', cwd });
  if (scope.mode !== 'web-ui' || !scope.sites?.includes(site)) {
    throw new Error(`changes since live version ${deployed.slice(0, 12)} are not all L0 web changes for ${site} (mode=${scope.mode}, reason=${scope.reason}); manual release required`);
  }
  return { status: 'deploy', deployed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyL0DeployRange({ site: process.env.SITE, healthUrl: process.env.STATIC_HEALTH_URL, head: process.env.RELEASE_SHA })
    .then((result) => {
      console.log(`l0_deploy_range=${result.status} live=${result.deployed}`);
      if (process.env.GITHUB_ENV && result.status === 'up-to-date') appendFileSync(process.env.GITHUB_ENV, 'SKIP_DEPLOY=true\n');
    })
    .catch((error) => {
      console.error(`l0_deploy_range=refused reason=${error instanceof Error ? error.message : 'unknown'}`);
      process.exit(1);
    });
}
