# 华海 AI 农贸市场 · 氨氮、亚硝酸盐“AI 分析”（网站与官网服务器侧）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 塘口页在实测读数下方显示物联网平台推算的氨氮、亚硝酸盐“AI 分析”（数值、范围、风险等级），并删掉 PR #59 加的公式演示数。

**Architecture:** 数据契约 v1 的 `ponds[]` 增加一个可选键 `analysis`。官网服务器的取回脚本先放行并严格校验它；网页解析它并渲染一个独立区块；演示读数的代码、测试、样式整体删除。物联网侧的导出改动在物联网仓库另一份计划里做。

**Tech Stack:** 无框架静态站（TypeScript 5.9，`tsc` + `scripts/build.mjs`），`node --test`；取回脚本为 Python 3 标准库 + `unittest`。

**Spec:** 物联网仓库 `/Users/jamesheden/Desktop/华海农业物联网/huahai-iot-platform-ai-water-analysis-20261128/docs/AI_WATER_ANALYSIS_DESIGN_20261128.md` 第 6.7、7、8 节。配套计划：同仓库 `docs/plans/AI_WATER_ANALYSIS_PLAN_20261128.md`（物联网后端与大屏）。

**工作目录与基线：** 本仓库 worktree `.claude/worktrees/market-ai-analysis`，分支 `claude/market-ai-analysis`，基于 `origin/main` `207e70a4`（含 PR #59）。网站代码在 `huahai-market-site/`，下文路径都相对它，命令都在它里面跑。

**执行方式（用户已固定）：** 子代理逐任务做；写代码 `opus` + `medium`；每任务审查 `opus` + `high`；终审 `opus` + `xhigh`。三个任务改的文件有重叠（样例、`live.ts`），按顺序做，不并行。

## Global Constraints

- 界面文字用“AI 分析”，**不出现“估算”二字**。
- `analysis` 是**可选键**，`schema` 仍为 1。取回脚本对“有它”和“没有它”的文件都必须接受；除它之外，现有的严格等键校验一律不放松。
- 农贸市场只显示氨氮、亚硝酸盐的数值、范围和风险等级。**不显示**有毒氨、警戒线、结论、建议、依据（操作建议不对外）。
- AI 分析不参与“实时数据/数据中断”判断，不画曲线，不出现在首页面板和基地页。
- `value`、`low`、`high` 是物联网后端格式化好的文字，网页原样显示，不经过 `valueText`。
- 页面函数只拼 HTML 字符串，文字一律过 `esc()`，不得出现内联 `style=`（现有测试会查）。
- 不推送、不部署。服务器动作和生产发布写在“上线步骤”里，执行前要用户放行；production 审批由用户点，不代点。
- 提交：一个任务一次提交，`feat(market): …` 风格，只 `git add` 具体文件，结尾带 `Co-Authored-By` 行。PR 目标分支 `main`。

## 数据契约变更（v1 增补）

`ponds[]` 每项可多一个键 `analysis`，两种形态之一：

```
{"status": "OK", "analyzed_at": "2026-11-27T07:00:00Z", "level": "LOW",
 "items": [{"key": "tan", "label": "氨氮", "unit": "mg/L", "value": "0.2", "low": "0.1", "high": "0.4"},
           {"key": "no2", "label": "亚硝酸盐", "unit": "mg/L", "value": "0.05", "low": "0.01", "high": "0.10"}]}

{"status": "NO_DATA", "items": [{"key": "tan", "label": "氨氮", "unit": "mg/L"},
                                {"key": "no2", "label": "亚硝酸盐", "unit": "mg/L"}]}
```

| 字段 | 约束 |
|---|---|
| `status` | `OK` 或 `NO_DATA` |
| `analyzed_at` | 仅 `OK`；UTC `YYYY-MM-DDTHH:MM:SSZ` |
| `level` | 仅 `OK`；`LOW` / `MEDIUM` / `HIGH` |
| `items[]` | 1–2 项，`key` 不重复 |
| `items[].key` | `tan` 或 `no2` |
| `items[].label` | 1–20 字 |
| `items[].unit` | 0–12 字 |
| `items[].value` / `low` / `high` | 仅 `OK`；文字，匹配 `^[0-9]{1,3}(\.[0-9]{1,3})?$` |

各层的键必须恰好是上面列的那些（`OK` 的 item 六个键，`NO_DATA` 的 item 三个键）。

## Review Focus

1. 物联网先于取回脚本带上 `analysis` → 旧脚本整份拒收、网页“数据中断”。靠上线顺序保证；本计划保证新脚本两种文件都收。测试在 Task 1。
2. `analysis` 结构不合契约（多键、缺键、数值不是文字、等级写错）→ 取回脚本整份拒收并保留旧文件，不把坏数据放到网页上。测试在 Task 1。
3. 分析结果过期（`analyzed_at` 距现在超过 30 分钟，例如分析进程停了但读数还在更新）→ 网页按“暂无分析”显示，不显示旧数。测试在 Task 2。
4. 文件里没有 `analysis`（塘不适用，或物联网还没上线）→ 页面不出现 AI 分析区块，其他一切照旧。测试在 Task 3。
5. `label`、`value` 里带 HTML 字符 → 转义后显示。测试在 Task 3。

---

### Task 1: 契约文档与取回脚本

**Files:**
- Modify: `../docs/superpowers/plans/2026-11-26-huahai-market-live-site.md`（“数据契约 v1”小节，27–66 行）
- Modify: `deploy/live-fetch/fetch_live.py`（`clean_index`，约 99–120 行）
- Test: `deploy/live-fetch/test_fetch_live.py`

**Interfaces:**
- Produces：`fetch_live._analysis(value) -> None`（不合契约抛 `ValueError`）；`clean_index` 对塘这一层接受“原五个键”或“原五个键 + `analysis`”。

- [ ] **Step 1: 写失败的测试**（加在 `test_fetch_live.py`；`OK`、`NO_DATA` 两个常量按上面契约样例写）

```python
def with_analysis(value):
    data = copy.deepcopy(INDEX)
    data["bases"][0]["ponds"][0]["analysis"] = value
    return data

class AnalysisTest(unittest.TestCase):
    def test_accepts_with_and_without_analysis(self):
        self.assertIs(fetch_live.clean_index(copy.deepcopy(INDEX))["schema"], 1)
        for value in (OK, NO_DATA):
            cleaned = fetch_live.clean_index(with_analysis(value))
            self.assertEqual(cleaned["bases"][0]["ponds"][0]["analysis"], value)

    def test_rejects_bad_analysis(self):
        def mutate(change, base=OK):
            value = copy.deepcopy(base); change(value); return value
        bad = [
            mutate(lambda a: a.update(advice="换水")),
            mutate(lambda a: a.pop("level")),
            mutate(lambda a: a.update(level="低")),
            mutate(lambda a: a.update(status="FINE")),
            mutate(lambda a: a.update(analyzed_at="2026-11-27 07:00")),
            mutate(lambda a: a["items"][0].update(value=0.2)),
            mutate(lambda a: a["items"][0].update(value="0.2 mg/L")),
            mutate(lambda a: a["items"][0].update(key="nh3")),
            mutate(lambda a: a["items"][0].update(conclusion="x")),
            mutate(lambda a: a["items"].append(dict(a["items"][0]))),
            mutate(lambda a: a.update(items=[])),
            mutate(lambda a: a["items"][0].update(value="1"), base=NO_DATA),
            mutate(lambda a: a.update(level="LOW"), base=NO_DATA),
            "OK", None,
        ]
        for value in bad:
            with self.assertRaises(ValueError, msg=repr(value)):
                fetch_live.clean_index(with_analysis(value))

    def test_other_extra_pond_key_still_rejected(self):
        data = copy.deepcopy(INDEX)
        data["bases"][0]["ponds"][0]["manager"] = "张三"
        with self.assertRaises(ValueError):
            fetch_live.clean_index(data)
```

- [ ] **Step 2:** `python3 -m unittest discover -s deploy/live-fetch -p 'test_*.py'`，预期新用例失败。
- [ ] **Step 3:** 实现 `_analysis`（用现有 `_keys`、`_text`、`_time`、`_list`、`_need`），并把塘那一行的 `_keys` 改成按有无 `analysis` 选键集。
- [ ] **Step 4:** 同一条命令，预期全部通过（含原有用例）。
- [ ] **Step 5:** 改契约文档：表里 `ponds[].readings[]` 之后补上本计划“数据契约变更”一节的字段表；第 66 行“除上表外不得出现其他键”保留。
- [ ] **Step 6:** 提交 `feat(market): 数据契约增加可选的 AI 分析，取回脚本放行并校验`。

### Task 2: 网页解析、过期判断与样例

**Files:**
- Modify: `src/live.ts`
- Modify: `scripts/live-sample.mjs`、`tests/fixtures/live-v1/index.json`、`tests/fixtures/live-v1/pond-yx-00.json`
- Test: `tests/live.test.mjs`

**Interfaces:**
- Produces（`src/live.ts` 导出）：
  ```ts
  export interface LiveAnalysisItem { key: 'tan' | 'no2'; label: string; unit: string; value?: string; low?: string; high?: string }
  export type LiveAnalysis =
    | { status: 'NO_DATA'; items: LiveAnalysisItem[] }
    | { status: 'OK'; analyzed_at: string; level: 'LOW' | 'MEDIUM' | 'HIGH'; items: LiveAnalysisItem[] }
  // LivePond 增加可选字段 analysis?: LiveAnalysis
  export function analysisFresh(a: LiveAnalysis, now: number): boolean
  ```
  `analysisFresh`：`status` 为 `OK` 且 `now − analyzed_at ≤ READING_STALE_MS`（差值为负按新鲜算，同 `readingState` 的做法）。
- 解析规则同现有风格：`analysis` 键不存在 → `LivePond` 里不带这个字段；存在但已知字段违反契约 → 整份返回 null；`analysis` 内多出的未知键丢弃。
- 样例：`scripts/live-sample.mjs` 的 `READINGS` 里 `r4` 从“氨氮”改成 `{ key: 'r4', label: '电导率 · 2 号探头', metric_name: '电导率', unit: 'μS/cm', base: 8025, amp: 60 }`（样例塘和真实塘一样没有氨氮探头）；`sampleIndex` 给样例塘加 `analysis`，`OK` 形态，`analyzed_at` 为 `generated − 120 秒`，两项的值同本计划契约样例。

- [ ] **Step 1: 写失败的测试**（加在 `tests/live.test.mjs`）

```js
test('AI 分析：解析、缺省、坏数据、过期', () => {
  const sample = sampleIndex(now);
  const pond = parseIndex(sample).bases[0].ponds[0];
  assert.equal(pond.analysis.status, 'OK');
  assert.deepEqual(pond.analysis.items.map(i => i.key), ['tan', 'no2']);
  assert.equal(pond.analysis.items[0].value, '0.2');

  const none = sampleIndex(now); delete none.bases[0].ponds[0].analysis;
  assert.equal('analysis' in parseIndex(none).bases[0].ponds[0], false);

  const noData = sampleIndex(now);
  noData.bases[0].ponds[0].analysis = { status: 'NO_DATA', items: [{ key: 'tan', label: '氨氮', unit: 'mg/L' }] };
  assert.equal(parseIndex(noData).bases[0].ponds[0].analysis.status, 'NO_DATA');

  for (const breakIt of [a => { a.level = '低'; }, a => { a.items[0].value = 0.2; }, a => { a.items = []; }, a => { a.items[0].key = 'nh3'; }]) {
    const bad = sampleIndex(now); breakIt(bad.bases[0].ponds[0].analysis);
    assert.equal(parseIndex(bad), null);
  }

  const extra = sampleIndex(now); extra.bases[0].ponds[0].analysis.advice = '换水';
  assert.equal('advice' in parseIndex(extra).bases[0].ponds[0].analysis, false);

  assert.equal(analysisFresh(pond.analysis, now), true);
  assert.equal(analysisFresh(pond.analysis, now + 1_800_000 + 1), false);
  assert.equal(analysisFresh({ status: 'NO_DATA', items: [] }, now), false);
});
```

- [ ] **Step 2:** `npm test`，预期新用例失败（以及“提交的样例文件与样例生成函数一致”因样例改动而失败）。
- [ ] **Step 3:** 实现 `src/live.ts` 的类型、解析和 `analysisFresh`；改 `scripts/live-sample.mjs`；用 `sampleIndex(SAMPLE_NOW)`、`samplePond(SAMPLE_NOW)` 重新导出两个 fixture 文件（一条 `node -e` 命令，输出格式与现有文件一致）。
- [ ] **Step 4:** `npm test`，本任务新增用例和样例一致性用例通过。此时 `tests/live-pages.test.mjs`、`tests/live-demo.test.mjs` 里与演示氨氮有关的用例会因为样例里没有真实氨氮而失败，留给 Task 3 删改；确认失败的只有这些。
- [ ] **Step 5:** `python3 -m unittest discover -s deploy/live-fetch -p 'test_*.py'`，预期全部通过（新 fixture 带 `analysis`，Task 1 的脚本应接受）。
- [ ] **Step 6:** 提交 `feat(market): 解析 AI 分析并更新样例`。

### Task 3: 塘口页显示 AI 分析，删除演示读数

**Files:**
- Modify: `src/pages/live.ts`
- Delete: `src/liveDemo.ts`、`tests/live-demo.test.mjs`
- Modify: `public/assets/style.css`（删 373–376 行的 `.rd-demo`、`.rd-demo-off`、`.live-demo-note`、`.live-curve-demo`，加 AI 分析样式）
- Modify: `public/index.html`（第 20 行提示条、第 45 行页脚）
- Modify: `tests/live-pages.test.mjs`、`tests/browser-check.mjs`
- Modify: `../docs/features/huahai-market-portal.md`（塘口页说明补一段 AI 分析；删掉演示氨氮的描述）、`../docs/README.md`（登记本计划）

**Interfaces:**
- Consumes：Task 2 的 `LiveAnalysis`、`analysisFresh`。
- Produces：`src/pages/live.ts` 内部函数 `analysisBlock(pond: LivePond, now: number): string`——塘没有 `analysis` 时返回空串。

页面结构（放在读数格之后、“水质走势”之前）：

```html
<section class="section live-ai" data-live-ai>
  <div class="row"><h2>AI 水质分析</h2><span class="tag tag-info">AI 分析</span><span class="tag tag-ok" data-ai-level="LOW">风险 低</span></div>
  <div class="live-tiles">
    <div class="rd live-rd rd-ai" data-ai="tan"><span>氨氮</span><b>0.2<small> mg/L</small></b><span class="xs rd-time">范围 0.1–0.4</span></div>
    …
  </div>
  <p class="xs muted live-ai-note">由水温、pH、溶氧等实时读数分析得出，不是探头实测。11-27 15:00 分析</p>
</section>
```

- 等级标签：`LOW` → `tag-ok`“风险 低”；`MEDIUM` → `tag-demo`（琥珀色）“风险 中”；`HIGH` → `tag-warn`“风险 高”。
- “暂无分析”（`status` 为 `NO_DATA`，或 `analysisFresh` 为假）：不出等级标签；每格数值位显示 `—`，下面一行写“暂无分析”，格子加类 `rd-stale`；说明行写“由水温、pH、溶氧等实时读数分析得出，不是探头实测。探头恢复上报后自动更新。”
- 分析时间用该文件里现成的时间格式函数（与读数格的时间同一写法）。
- 页脚来源：塘有 `analysis` 时在 `SOURCE` 后追加“；标“AI 分析”的项目由平台根据实时读数分析得出”。
- `public/index.html` 第 20 行改为：`标有“实时数据”的是真实监测数据，标“AI 分析”的是平台根据实时读数分析的结果，其余为演示 · 不产生真实交易`；第 45 行页脚同样补上“标“AI 分析”的为平台分析结果”这层意思。

- [ ] **Step 1: 改测试**（`tests/live-pages.test.mjs`）
  - 删除 81–106 行“塘口页：氨氮、亚硝酸盐演示读数与曲线…”整个用例。
  - 第 18 行 `chart-time` 的数量从 5 改成 4，并改掉注释。
  - 新增：

```js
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
});
```

  `feed`、`curves`、`now` 用该文件里现成的。再确认首页面板、基地页的现有用例里没有 `data-live-ai`（加一行 `doesNotMatch` 即可）。

- [ ] **Step 2:** `npm test`，预期新用例失败。
- [ ] **Step 3:** 实现：`pages/live.ts` 去掉全部 `liveDemo`/`demoTag` 引用（第 6、8、11、33–35、90–97、118、123、124、129、131 行相关内容；`tiles` 的 `extra` 参数一并去掉）并加入 `analysisBlock`；删除 `src/liveDemo.ts`、`tests/live-demo.test.mjs`；改 CSS 与 `index.html`。
- [ ] **Step 4:** `npm test` 全部通过；`grep -rn "liveDemo\|rd-demo\|live-demo-note\|live-curve-demo\|data-demo-reading" src tests public scripts` 没有结果。
- [ ] **Step 5:** `tests/browser-check.mjs` 第 188 行 `svg.chart-time` 数量 5 改 4，并加一条检查：塘口页存在 `[data-live-ai]` 且其中有两个 `[data-ai]`。起预览 `LIVE_SAMPLE=1 npm run preview`，按 `../docs/features/huahai-market-portal.md` 第 100 行的方式跑浏览器检查，全部通过。截一张塘口页的图（桌面宽和手机宽各一），存到 worktree 根的 `.local/market-ai-analysis/`，**交给用户确认公开文字和样子**。
- [ ] **Step 6:** 更新两处文档；提交 `feat(market): 塘口页显示 AI 分析，删除演示氨氮与亚硝酸盐`。

---

## 上线步骤（不是子代理任务；每一步执行前要用户放行）

1. **开 PR 到 `main`**，等 `Huahai Market Portal CI` 通过；合并。
2. **先更新官网服务器的取回脚本**（必须早于物联网导出带 `analysis`）：经双跳 SSH 把合并后的 `deploy/live-fetch/fetch_live.py` 放到官网服务器 `/opt/huahai-market-live/fetch_live.py`（0755，root 所有，先备份旧文件）；`systemctl start huahai-market-live-fetch.service`，`journalctl -u huahai-market-live-fetch -n 20` 确认成功；确认 `https://market.huahainongke.com/live/v1/index.json` 仍在更新。回退：放回备份文件。
3. **发布网页**：`Deploy Release Train`，`deploy_target=huahai-market`，`confirm_production=DEPLOY_PRODUCTION`，只能从 `main`；production 审批由用户点。发布后线上不再有“演示”氨氮/亚硝酸盐；物联网导出上线前，塘口页暂时没有这两项。
4. 物联网导出带上 `analysis` 之后（另一份计划），打开塘口页确认 AI 分析区块出现。测试1塘的盒子目前没电，恢复供电前会显示“暂无分析”。
5. 把第 2、3 步追加记录到 `docs/operations/阿里云部署.md`（本机文件，不入库）。

第 3 步可以在物联网上线之前或之后做：老网页会丢掉不认识的 `analysis`，新网页在没有 `analysis` 时不显示区块。如果不希望中间出现“两项都不显示”的空档，就等物联网导出上线后再做第 3 步。
