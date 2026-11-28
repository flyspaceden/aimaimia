import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIndex, parsePondFile } from '../dist/assets/live.js';
import { homeLivePanel, liveBasePage, livePondPage, liveTitle } from '../dist/assets/pages/live.js';
import { basesGrid, basesPage } from '../dist/assets/pages/bases.js';
import { homePage, demoHeroPanel } from '../dist/assets/pages/home.js';
import { SAMPLE_NOW as now, sampleIndex, samplePond } from '../scripts/live-sample.mjs';
const feed = { status: 'ok', index: parseIndex(sampleIndex(now)) };
const curves = { status: 'ok', file: parsePondFile(samplePond(now), 'yx-00') };

test('塘口页：读数、更新时间、空读数、曲线张数、无内联样式', () => {
  const html = livePondPage('yx-00', feed, curves, '24h', now);
  assert.match(html, /^<div data-live-slot="page">/);
  assert.match(html, /<h1 tabindex="-1" data-heading>永兴 0 号塘<\/h1>/);
  assert.match(html, /tag-ok">实时数据/); assert.match(html, /更新于 14:35/);
  assert.match(html, /data-reading="r1"[^>]*>[\s\S]*?6\.82[\s\S]*?mg\/L/);
  assert.match(html, /data-reading="r5"[^>]*>[\s\S]*?暂无读数/);
  assert.equal((html.match(/<svg class="chart chart-time/g) || []).length, 4); // r1–r4 四条带曲线的真实读数
  assert.equal((html.match(/曲线准备中/g) || []).length, 1);
  assert.match(html, /data-range="24h" aria-pressed="true"/); assert.match(html, /data-range="7d" aria-pressed="false"/);
  assert.match(html, /href="#live\/yx"/); assert.match(html, /约每 5 分钟更新一次/);
  assert.equal(/style=|live-banner|rd-stale/.test(html), false);
  assert.match(livePondPage('yx-00', feed, curves, '30d', now), /data-range="30d" aria-pressed="true"/);
});
test('塘口页：整份过期与单项过期不再显示“实时数据”', () => {
  const late = livePondPage('yx-00', feed, curves, '24h', now + 2 * 3_600_000 + 60_000);
  assert.match(late, /live-banner[^>]*>[\s\S]*?实时数据暂时中断，以下为 14:35 的数据/);
  assert.match(late, /rd-stale[\s\S]*?2 小时前的读数/); assert.match(late, /tag-warn">数据中断/);
  assert.equal(late.includes('tag-ok">实时数据'), false);
  assert.match(livePondPage('yx-00', feed, curves, '24h', now + 86_400_000 + 1), /以下为 11-26 14:35 的数据/);
});
test('塘口页：文字转义、载入中、取不到、塘不存在、曲线缺失', () => {
  const raw = sampleIndex(now); raw.bases[0].ponds[0].readings[0].label = '<img src=x onerror=1>'; raw.bases[0].ponds[0].name = '"><b>塘';
  const evil = livePondPage('yx-00', { status: 'ok', index: parseIndex(raw) }, curves, '24h', now);
  assert.equal(/<img src=x|"><b>塘/.test(evil), false); assert.match(evil, /&lt;img src=x/);
  assert.match(livePondPage('yx-00', { status: 'loading' }, { status: 'loading' }, '24h', now), /正在载入实时数据…/);
  assert.match(livePondPage('yx-00', { status: 'unavailable' }, { status: 'missing' }, '24h', now), /实时数据暂时取不到/);
  for (const code of ['yx-99', '<script>', '']) assert.match(livePondPage(code, feed, { status: 'missing' }, '24h', now), /没有找到这口塘/);
  const noCurve = livePondPage('yx-00', feed, { status: 'missing' }, '7d', now);
  assert.equal((noCurve.match(/曲线准备中/g) || []).length, 5); assert.match(noCurve, /6\.82/);
  assert.match(livePondPage('yx-00', feed, { status: 'loading' }, '24h', now), /正在载入曲线…/);
});
test('基地页、基地列表、首页面板、标题', () => {
  const page = liveBasePage('yx', feed, now);
  assert.match(page, /阳江永兴基地/); assert.match(page, /href="#pond\/yx-00"/); assert.match(page, /北纬 [\d.]+°，东经 [\d.]+°/);
  assert.match(liveBasePage('zz', feed, now), /没有找到这个基地/);
  const grid = basesGrid(feed, now);
  assert.match(grid, /^<div class="base-grid base-grid-lg" data-live-slot="bases">/);
  assert.ok(grid.indexOf('阳江永兴基地') < grid.indexOf('阳江海陵岛示范基地'));
  assert.equal((grid.match(/tag-demo/g) || []).length, 3); assert.match(grid, /href="#live\/yx"/);
  assert.equal((basesGrid({ status: 'unavailable' }, now).match(/class="base-card/g) || []).length, 3);
  assert.match(basesPage(grid), /华海农科养殖基地/);
  assert.equal(homeLivePanel({ status: 'unavailable' }, now), null);
  assert.equal(homeLivePanel({ status: 'loading' }, now), null);
  assert.equal(homeLivePanel({ status: 'ok', index: { ...feed.index, bases: [] } }, now), null);
  const panel = homeLivePanel(feed, now);
  assert.match(panel, /data-live-slot="home"/); assert.match(panel, /永兴 0 号塘 · 实时水质/); assert.match(panel, /href="#pond\/yx-00"/);
  assert.equal(panel.includes('暂无读数'), false);
  assert.doesNotMatch(panel, /data-live-ai/); assert.doesNotMatch(page, /data-live-ai/); assert.doesNotMatch(grid, /data-live-ai/);
  assert.match(demoHeroPanel(), /data-live-slot="home"[\s\S]*tag-demo/);
  assert.match(homePage(demoHeroPanel()), /data-counter="samples"/);
  assert.deepEqual([liveTitle('pond', 'yx-00', feed), liveTitle('live', 'yx', feed), liveTitle('pond', 'yx-00', { status: 'loading' })], ['永兴 0 号塘', '阳江永兴基地', undefined]);
});

test('索引是新的但这口塘的读数全都过期：标“数据中断”，首页面板去掉跳动圆点', () => {
  const raw = sampleIndex(now);
  for (const r of raw.bases[0].ponds[0].readings) if (r.value !== null) r.observed_at = '2026-11-26T03:00:00Z';
  const stale = { status: 'ok', index: parseIndex(raw) };
  assert.match(livePondPage('yx-00', stale, curves, '24h', now), /tag-warn">数据中断/);
  assert.equal(livePondPage('yx-00', stale, curves, '24h', now).includes('tag-ok">实时数据'), false);
  const panel = homeLivePanel(stale, now);
  assert.match(panel, /数据中断/); assert.equal(panel.includes('live-dot'), false);
  assert.match(basesGrid(stale, now), /live-base[\s\S]*?数据中断/);
  assert.match(liveBasePage('yx', stale, now), /tag-warn">数据中断/);
});
test('曲线文件比索引旧 15 分钟以上时说明曲线截至何时', () => {
  const old = { status: 'ok', file: parsePondFile(samplePond(now - 3_600_000), 'yx-00') };
  assert.match(livePondPage('yx-00', feed, old, '24h', now), /探头曲线截至 13:35/);
  assert.equal(livePondPage('yx-00', feed, curves, '24h', now).includes('探头曲线截至'), false);
});

test('塘口页：AI 分析区块', () => {
  const html = livePondPage('yx-00', feed, curves, '24h', now);
  assert.match(html, /data-live-ai[\s\S]*AI 水质分析[\s\S]*tag-info">AI 分析[\s\S]*data-ai-level="LOW"[\s\S]*风险 低/);
  assert.match(html, /data-ai="tan"[\s\S]*?氨氮[\s\S]*?0\.2<small> mg\/L[\s\S]*?范围 0\.1–0\.4/);
  assert.match(html, /data-ai="no2"[\s\S]*?亚硝酸盐/);
  assert.match(html, /不是探头实测/);
  assert.doesNotMatch(html, /估算|演示数据|data-demo-reading|有毒氨|警戒线|建议/);
  assert.ok(html.indexOf('data-live-ai') < html.indexOf('live-curves-sec'));
  assert.equal((html.match(/<svg class="chart chart-time/g) || []).length, 4);
});

test('塘口页：AI 分析暂无、过期、缺省、转义', () => {
  const page = change => { const raw = sampleIndex(now); change(raw.bases[0].ponds[0]); return livePondPage('yx-00', { status: 'ok', index: parseIndex(raw) }, curves, '24h', now); };
  const noData = page(p => { p.analysis = { status: 'NO_DATA', items: p.analysis.items.map(({ key, label, unit }) => ({ key, label, unit })) }; });
  assert.match(noData, /data-ai="tan"[\s\S]*?—[\s\S]*?暂无分析/); assert.doesNotMatch(noData, /data-ai-level/);
  const stale = livePondPage('yx-00', feed, curves, '24h', now + 3_600_000);
  assert.match(stale, /暂无分析/); assert.doesNotMatch(stale, /data-ai-level/);
  assert.doesNotMatch(page(p => { delete p.analysis; }), /data-live-ai/);
  assert.match(page(p => { p.analysis.items[0].label = '<b>氨氮</b>'; }), /&lt;b&gt;氨氮/);
  assert.match(noData, /不是探头实测。数据恢复后自动更新。/);
  const down = page(p => { for (const r of p.readings) if (r.value !== null) r.observed_at = '2026-11-26T03:00:00Z'; });
  assert.match(down, /tag-warn">数据中断/); assert.match(down, /data-ai="tan"[\s\S]*?暂无分析/); assert.doesNotMatch(down, /data-ai-level/);
  const mid = page(p => { p.analysis.level = 'MEDIUM'; }), high = page(p => { p.analysis.level = 'HIGH'; });
  assert.match(mid, /tag tag-mid" data-ai-level="MEDIUM">风险 中/); assert.doesNotMatch(mid, /tag-demo/);
  assert.match(high, /tag tag-warn" data-ai-level="HIGH">风险 高/);
});
