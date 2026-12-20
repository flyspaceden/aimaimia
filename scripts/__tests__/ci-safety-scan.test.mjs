import test from 'node:test';
import assert from 'node:assert/strict';
import { secretFindings, antdStaticIssues, controllerGuardIssues, addedLines, scan, FORBIDDEN_FILE, mask } from '../ci-safety-scan.mjs';

// 假密钥用拼接生成，避免本文件自己被扫描命中
const fakeAws = 'AKIA' + 'Q7RT2MZK4WX9PLNB';
const fakeAliyun = 'LTAI' + '5tQ9xRk2Lm8NvB3w';
const fakeGh = 'ghp_' + 'Zq8RtW3mKx9Lp2Vn7Bc4Hd6Jf1Gs5Ay0Ue3Ti';
const fakeJwt = 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.eyJ' + 'zdWIiOiJ1c2VyLTEyMyJ9' + '.' + 'Qm8vX2pLr5TzW9yN3kD7';

test('能认出常见的真密钥格式', () => {
  for (const line of [`key: '${fakeAws}'`, `ALIYUN_ID=${fakeAliyun}`, `token ${fakeGh}`, `Authorization: Bearer ${fakeJwt}`, '-----BEGIN RSA PRIVATE KEY-----']) {
    assert.equal(secretFindings(line).length, 1, line);
  }
  assert.equal(secretFindings(`const dbPassword = "Kp9#mW2qZ7vRt4xL"`).length, 1);
});

test('不带引号、连接串、环境变量默认值、无 PEM 头私钥也能认出', () => {
  const pw = 'Kp9' + 'mW2qZ7vRt';
  const pkcs8 = 'MIIEvQ' + 'IBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7/x+kL9mQ2zR4tW8vN3pXy';
  for (const [line, file] of [
    [`DB_PASSWORD=${pw}`, '.env.example'], [`  POSTGRES_PASSWORD: ${pw}`, 'docker-compose.yml'], [`服务器 root 密码：\`${pw}\``, 'docs/ops.md'],
    [`privateKey: '${pkcs8}'`, 'backend/src/x.ts'], [`url: "postgresql://app:${pw}@db:5432/x"`, 'backend/src/x.ts'],
    [`secret: process.env.JWT_SECRET || '${pw}'`, 'backend/src/x.ts'], [`APP_SECRET2 = "${pw}"`, 'tools/x.py'],
    [`const u = "postgresql://app:${pw}@db/x"`, 'backend/test/helpers/db.ts'], ['k = "AIza' + 'SyB4kQ9mZ2xR7tW3vN8pL5yH1cJ6fD0gS2a"', 'a.ts'],
    ['//registry.npmjs.org/:_authToken=' + 'npm_' + 'Ab3dE5gH7jK9mN1pQ3sT5vX7zB9dF1hJ3lN5', '.npmrc'],
  ]) assert.equal(secretFindings(line, file).length, 1, line);
  for (const [line, file] of [
    ['token: generateToken(user1)', 'a.ts'], ['password: dto.password', 'a.ts'], ['secret: this.config.jwtSecret2', 'a.ts'],
    ['DATABASE_URL: postgresql://postgres:postgres@localhost:5432/aimaimai_test', '.github/workflows/e2e.yml'],
    ['  JWT_SECRET: e2e-buyer-jwt-secret-2026', '.github/workflows/e2e.yml'], ['密码：见密码本', 'docs/a.md'],
    ['ALIPAY_PUBLIC_KEY=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAx1y2z3w4v5u6', '.env.example'],
    [`password: '${pw}'`, 'backend/src/x.spec.ts'], ['  token: ${{ secrets.GITHUB_TOKEN }}', '.github/workflows/a.yml'],
    ['export JWT_SECRET=$(openssl rand -hex 32)', 'docs/x.md'],
  ]) assert.deepEqual(secretFindings(line, file), [], line);
});

test('示例、占位符和允许标记不算', () => {
  for (const line of [
    "WECHAT_PAY_MERCHANT_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nFAKE\\n-----END PRIVATE KEY-----'",
    'AWS_KEY=AKIAIOSFODNN7EXAMPLE',
    'JWT_SECRET="请替换为安全的随机字符串"',
    "SF_PUSH_SECRET='0123456789abcdef0123456789abcdef'",
    'apiKey: "your_api_key_here_please"',
    'password: "${process.env.DB_PASSWORD}"',
    `ALIYUN_ID=${fakeAliyun} // secret-scan: allow`,
  ]) {
    assert.deepEqual(secretFindings(line), [], line);
  }
});

test('报告只给打码片段', () => {
  assert.equal(mask(fakeAws), 'AKIA…（20 位）');
  assert.ok(!JSON.stringify(secretFindings(`x=${fakeAws}`)).includes(fakeAws.slice(4)));
});

test('不该提交的文件', () => {
  for (const name of ['.env', 'backend/.env.production', 'docs/operations/.env.prod', 'certs/apiclient_key.pem', 'app/release.keystore', 'docs/operations/密码本.md', 'docs/operations/密码本-备份.md', 'alipay_private_key.txt', 'credentials.json', 'production.env', 'AuthKey_ABC.p8']) assert.ok(FORBIDDEN_FILE.test(name), name);
  for (const name of ['.env.example', 'backend/.env.example', 'src/env.ts', 'docs/key.md']) assert.ok(!FORBIDDEN_FILE.test(name), name);
  const read = () => 'VITE_API_BASE_URL=https://api.example.com\n';
  assert.deepEqual(scan({ files: ['website/.env.production'], patch: '', read }), []);
  assert.equal(scan({ files: ['website/.env.production'], patch: '', read: () => 'VITE_A=1\nDB_PASSWORD=x\n' }).length, 1);
});

test('后台静态 message / Modal 调用', () => {
  const bad = "import { Button,\n  message as msg } from 'antd';\nModal.confirm({ title: 'x' });\n";
  const issues = antdStaticIssues('admin/src/pages/x.tsx', bad);
  assert.deepEqual(issues.map((i) => i.line), [1, 3]);
  const good = "import { App, Modal } from 'antd';\nconst { message, modal } = App.useApp();\nmessage.success('ok');\n<Modal open />;\n";
  assert.deepEqual(antdStaticIssues('seller/src/pages/x.tsx', good), []);
  assert.deepEqual(antdStaticIssues('app/x.tsx', bad), []);
});

test('后台 Controller 用 @Public() 必须挂对应 Guard', () => {
  const ok = "@Public()\n@UseGuards(AdminAuthGuard, PermissionGuard)\n@Controller('admin/x')\nexport class X {}";
  assert.deepEqual(controllerGuardIssues('backend/src/modules/admin/x/x.controller.ts', ok), []);
  const bad = "@Public()\n@Controller('seller/x')\nexport class X {}";
  assert.equal(controllerGuardIssues('backend/src/modules/seller/x/x.controller.ts', bad)[0].line, 1);
  // 卖家文件挂了管理端 Guard 也不行
  assert.equal(controllerGuardIssues('backend/src/modules/seller/x/x.controller.ts', ok).length, 1);
  assert.deepEqual(controllerGuardIssues('backend/src/modules/order/order.controller.ts', bad), []);
  // 不在 admin/seller 目录、但文件名表明是后台接口的也查
  assert.equal(controllerGuardIssues('backend/src/modules/pickup/pickup-seller.controller.ts', bad).length, 1);
  assert.equal(controllerGuardIssues('backend/src/modules/customer-service/cs-admin.controller.ts', bad).length, 1);
});

test('只扫新增行，并给出正确行号', () => {
  const patch = [
    'diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts',
    '@@ -10,0 +11,2 @@', '+const a = 1;', `+const k = '${fakeAws}';`,
    'diff --git a/package-lock.json b/package-lock.json', '--- a/package-lock.json', '+++ b/package-lock.json',
    '@@ -1,0 +1 @@', `+"${fakeGh}"`,
  ].join('\n');
  assert.deepEqual(addedLines(patch).map((l) => [l.file, l.line]), [['a.ts', 11], ['a.ts', 12], ['package-lock.json', 1]]);
  const findings = scan({ files: ['a.ts', 'package-lock.json'], patch, read: () => '' });
  assert.deepEqual(findings.map((f) => `${f.file}:${f.line}`), ['a.ts:12']);
});
