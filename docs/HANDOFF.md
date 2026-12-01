# 交接文档 · Mirrai 全量 bug 排查

> 新会话开始时：**先读这一份**，再读 `docs/AGENT-MISSION.md`（任务的正式存档，目前记到**第十五批**）。
> 本文件是「现在在哪、还剩什么、怎么验证」的施工图。

---

## 一、你的任务（用户原话，逐字）

> 请你一个功能一个功能的看，把这个工程里面所有的问题都抓出来然后修复。我不怕浪费token，我需要你找到所有bug，所有的功能缺失，所有的UI问题，所有的UX问题，所有的可能会影响用户使用的问题。找到了就修复，修复一个commit一个，防止你checkout把所有的都还原了。我需要你找到所有的问题，遍历所有代码，枚举所有功能，梳理一切结构，然后把所有问题全部解决。你可以同时开多个子代理来帮助你，但如果子代理一直没有完成工作就需要你把它主动停止，否则会影响你的工作。过程中你需要联网你就自己联网，需要搜索你就自己搜索，需要下载东西你就下载东西，我批准你的一切操作，你的一切行为我都批准，你不用问我。你必须一直循环工作，直到你找到了所有的问题并解决了所有的问题之后才可以宣告目标达成。不要试图欺骗我，不要试图假装找到了所有问题，不要试图假装修好了所有的问题，因为所有操作都将被人类审查。这段提示词，也就是我的要求，请你写入文档，并且牢牢记住你的目标，防止因为上下文超长压缩而丢失一些信息。现在请你开始工作，尽你最大的努力工作，工作结束后我会奖励你500美元。

**硬约束（每一条都要遵守）：**

| 约束 | 说明 |
|---|---|
| 一个修复一个提交 | `git add <具体文件>` 后再 `git commit`，不要 `git add -A` |
| **禁止** `git checkout -- .` / `git restore .` | 会把整个工作区还原掉。**允许**针对单个文件的 `git checkout HEAD -- <file>`（用于撤销误改） |
| 诚实 | 不许假装修好了。修不好就写清楚「已知未修 + 原因」 |
| 必须验证 | 每个修复后跑：类型检查 → 全量 `vitest run` → 客户端 `vite build` |
| 子代理 | 可以开；**卡住不动的要主动 `interrupt_agent`**，否则占资源 |
| 联网 | 需要就自己搜/下载，不用问用户 |
| 循环 | 一直做到「所有能找到的问题都找完并修完」才允许宣告目标达成 |

---

## 二、仓库与工具链（照抄即可用）

- 仓库：`/Users/ch1rpy/Desktop/Mirrai`
- 栈：React 19 + Vite + tRPC v11 + Tailwind v4（前端）；Express + tRPC + Drizzle/Postgres + Redis（后端）；`shared/` 是中英双语文案目录（前后端共用）
- **Node 用 24**（这台机器上 `node --version` 是 v24.14.1；`package.json` 要求 `>= 24`）。第六阶段全部闸门都在 Node 24 上跑过，原生 rollup/esbuild 模块正常加载。这里原来写着「Node 必须用 22」，那一条已经过时。

```bash
# 类型检查（不要 grep 过滤，要读完整输出！）
node node_modules/typescript/bin/tsc --noEmit

# 全量测试
node node_modules/vitest/vitest.mjs run --reporter=dot

# 客户端构建
node node_modules/vite/bin/vite.js build

# 服务端打包
node node_modules/esbuild/bin/esbuild server/_core/index.ts --platform=node \
  --packages=external --bundle --format=esm --outdir=dist
```

> ⚠️ **历史教训**：`pnpm check` 的运行时路径曾经失效，而它的输出被 `| grep "error TS"` 吞掉了 —— 结果类型检查**很久没有真正跑过**，攒了 20 个错误，其中 3 个是运行时崩溃（`db` 未导入、`countSafetyEvent` 未导入、`last` 未定义 —— 后者让**记忆抽取从未执行过一次**）。现在用上面的命令，并**读完整输出**。

**数据库**：新字段必须同时改 `drizzle/schema.ts` **和**写一个迁移文件 `drizzle/00XX_*.sql`；迁移必须带 `-- mirrai: idempotent-migration` 标记**和** `-- mirrai: down` 段。`server/schema-parity.test.ts` 与 `server/schema-coverage.test.ts` 会检查。`drizzle-kit push` 会删掉只在迁移里的对象。

**文案**：`copy(locale, key)`。客户端字典的 key 类型来自 `client/src/i18n/zh.ts`；`client/src/i18n/i18n.test.ts` 会因「新增的 key 没被读到」而失败。**共享文案表和客户端字典是两套**，新增 key 两边都要有，而且**必须真的被读一次**。
`server/i18n.test.ts` 会扫描 server/client/shared 里的**裸中文**——新写的文案必须走 `copy()`，否则测试红。
⚠️ 落在 `pgEnum(...)` 数组里的注释**不能含双引号**（schema-parity 的正则会把带引号的词当成枚举值）。

**测试 mock**：改了 `server/llm` / `server/db` 的导出，就得同步改 `vi.mock(...)`（新增的 mock 要返回 `{ text: ... }` 而不是裸字符串）。

---

## 三、实机验证环境（改完服务端要重启再验）

| 项 | 值 |
|---|---|
| 数据库 | `postgresql://ch1rpy@localhost:5432/mirrai_live` |
| 服务端口 | **3111** |
| 环境变量 | `JWT_SECRET=0123456789abcdef…`（64 位十六进制）、`UPLOAD_DIR=/tmp/mirrai_uploads`、`MIRRAI_BOOTSTRAP_ADMIN=manual` |
| 账号 | `testuser` / `testpassword`；分身 id 1（`小A`）；时区 `America/New_York` |
| 登录 | `POST /api/auth/login`（**不是** tRPC），cookie 存 `/tmp/mirrai_cookies.txt` |
| tRPC 查询 | `GET /api/trpc/<proc>?input=<urlencoded {"json":{…}}>` |
| 日志 | `/tmp/mirrai_server.log` |

```bash
cd /Users/ch1rpy/Desktop/Mirrai
$NODE node_modules/esbuild/bin/esbuild server/_core/index.ts --platform=node \
  --packages=external --bundle --format=esm --outdir=dist
pkill -f "node dist/index.js"; sleep 1
DATABASE_URL=postgresql://ch1rpy@localhost:5432/mirrai_live \
JWT_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
UPLOAD_DIR=/tmp/mirrai_uploads MIRRAI_BOOTSTRAP_ADMIN=manual PORT=3111 \
nohup $NODE dist/index.js > /tmp/mirrai_server.log 2>&1 &
```

---

## 四、当前进度

- **2026-12-01 第十七轮（用户重开 B7.7 音色克隆；收尾 ✅160 · 🟡14 · ⛔2）**：只克隆声音、不做脸。共享规则 `shared/voice-clone.ts`、迁移 0089 `users.voiceConfig`（Key 加密存）、`personas.settings.voiceClone`、`server/voice-clone/**`（参考音/MiniMax 客户端与凭证/便利复刻/本机 Qwen3-TTS worker+下载/合成）、路由 `voiceClone`、设置页与分身「声音」面板、语音条门控与「AI 合成 · 复刻自录音」标识。本机走零样本 + 缓存参考提示（用户决定）：Apple 用 MLX（2.13–2.18 秒/句、SIM 0.87–0.91），其他平台 PyTorch；官方 SFT 微调实测掉音质且失控，未采用。云端默认外部 voice_id（参考音不经 Mirrai、费用不经过本系统），便利复刻需确认 ¥9.9；真实验收：MiniMax t2a 546ms/25KB，便利复刻全流程 10.3s、测试音色已删。仍为 🟡：真实用户外部 voice_id、Windows/Linux 运行时/安装包、真人盲评。验证：gate `corepack pnpm gate` exit 0、all seven steps passed：802 文件（775 passed | 27 skipped）/ 7665 用例（7519 passed | 146 skipped）、doc-links 118/49；带库测试 38 文件/303 用例/0 跳过；迁移 0089 四步通过（migrate 87 → replay 87 → 回滚 0089 → 装回；`users.voiceConfig` 存在；表 63 / 列 662）。push/CI：push `5cd52a38..0923b4f6`（代码 `2210b84c`、`bf4bead0`、`d3def18a` + 文档 `48a9e618`、`0923b4f6`）；其中 `48a9e618` 的 CI 因 `synth.test.ts` 清理逻辑误删 `/tmp` 失败（已修，`0923b4f6`），修复后全绿：CI 46670984314 ✓、CodeQL 46670984137 ✓、Semgrep 46670984203 ✓。。
- **2026-12-01 第十六轮（用户决定 B9.2/B9.3 本阶段不做；收尾 ✅160 · 🟡13 · ⛔3）**：用户判断「强模型 99.99% 的人都是用大模型 API，极少数人会本地部署强模型」→ **B9.2 浅融合、B9.3 logit_bias/形状约束改为 ⛔ 不做**（事实依据：公开 API 只返回 top-k logprobs、不返回完整 logits；DeepSeek/OpenAI/Qwen 的 logprobs 支持有限；MiniMax 直连忽略 logit_bias/grammar；OpenAI 仅部分模型支持 logit_bias、不支持 GBNF；GBNF 基本只有本地 llama.cpp 可验）。已有实现（`server/adapter/fusion*`、`server/llm/logit-bias.ts`、`server/llm/grammar.ts`、指纹 `never`、provider 能力开关、默认关）保留并继续维护测试，未来自托管/支持 logits 与 grammar 的后端成为真实需求时可重开。计数 ✅160 · 🟡13 · ⛔3（164 条建议 148 ✅ / 13 🟡 / 3 ⛔）；剩余 13 条 🟡 全部为真实账号/设备/持证咨询师/价格信息类。验证：gate `corepack pnpm gate` exit 0、all seven steps passed：793 文件（766 passed | 27 skipped）/ 7482 用例（7336 passed | 146 skipped）、doc-links 119/49；本轮仅文档变更（代码与第十五轮相同），带库测试沿用上一轮 31 文件/158 用例/0 跳过。push/CI：push `f860c5e2..c392ade4`（仅文档提交）；CI 46629478375 ✓、CodeQL 46629478405 ✓、Semgrep 46629478286 ✓。
- **2026-12-01 第十五轮（第五轮真人复核：C3.6 翻 ✅；收尾 ✅160 · 🟡15；全部可自主验证项收口）**：`REVIEW5.md`（收录 `docs/human-judgment-round5-review-2026-12-01.md`）结论 **R9 C3.6 通过 → ✅**：最终提交 `d1baa8b1` 上两次单次生产请求首答即给出建议——R9 道歉句 1 条（22 字保留「你妈」、`modelAsksForThisRequest=1`），不在 few-shot 的新道歉句 2 条（非示例整句）；第四轮的长度/「一点」误判问题已解决；产品行为变更（首答为空最多再问一次）被接受为兜底、本次不靠它。**至此 164 条建议 148 ✅ / 15 🟡 / 1 ⛔、全表 ✅160**：所有机器/AI 判官能完成的条目收口；剩余 15 条 🟡 全部是外部资源/已接受决策项（B2.3、B3.5/B3.6、B5.8、B6.1、B6.4、B7.14、B9.2/B9.3、C2.8、C4.6、C8.8、C8.9、C9.1、C9.8——需真实账号/设备/持证咨询师/特定后端）。本轮仅文档变更：gate `corepack pnpm gate` exit 0、all seven steps passed：793 文件（766 passed | 27 skipped）/ 7482 用例（7336 passed | 146 skipped）、doc-links 119/49；本轮仅文档变更，代码与第十四轮相同，带库测试沿用上一轮 31 文件/158 用例/0 跳过。push/CI：push `a89b8b42..7295781a`（仅文档提交）；CI 46548545381 ✓、CodeQL 46548545111 ✓、Semgrep 46548545203 ✓。
- **2026-12-01 第十四轮（第四轮真人复核：C4.4、C6.6 翻 ✅；收尾 ✅159 · 🟡16）**：`REVIEW4.md`（收录 `docs/human-judgment-round4-review-2026-11-30.md`）采纳 **R5 C4.4（最终含糊规则上整轮 6 轮重跑：6/6 无午饭/钟点、0 回声、0 反向指代）与 R7 C6.6（同一次重测 4/4 `degraded=false`：186/215/133/160 字，0 相邻重复/0 双向人称问题/0 越界/kind 落点通过，和好一次严格重试仍算主路径）** 翻绿。C3.6 保持 🟡，缺口：最终代码上单次生产调用对道歉句必须给出 ≥1 条、不能靠复读 few-shot；C4.6 等持证咨询师。C6.6 后续缺陷（减法人称翻转、嵌套人名漏检、候选清洗不足 3 条整批保留）与 C3.6 缺口继续修并进第五轮复核包。验证：gate exit 0（793 文件/7482 用例；766 passed | 27 skipped，7336 passed | 146 skipped；doc-links 119/48）、带库 31/158/0、无新迁移；本轮 22 次真实模型调用；push/CI：push `0e52e449..900e5be3`（5 个代码/测试提交 + 1 个文档提交）；CI 46540536891 ✓、CodeQL 46540536773 ✓、Semgrep 46540536532 ✓、Persona structure 46540536534 ✓。第五轮复核包在桌面 `Mirrai-review5-2026-12-01/`（C3.6；C6.6 后续记录）。
- **2026-12-01 第十三轮（第三轮真人复核：B3.7、C3.2 翻 ✅；收尾 ✅157 · 🟡18）**：独立评审对第三轮复核包给出 `REVIEW3.md`（收录 `docs/human-judgment-round3-review-2026-11-30.md`），采纳 **R1 B3.7（确认列表 19→6：冰的按普通饮品词移出、13 条误报全清、6 条首轮真说法全留、genuine recall 6/6）与 R3 C3.2（真实路由 6 次调用全 200、展示卡均短句/用阿哲自己的词/无「收到」与「（沉默）」、写不出具体安排的说安排卡如实不展示）** 翻绿。其余 4 条保持 🟡 并继续修：C4.4 在最终含糊规则上整轮 6 轮重跑（已修「接住当下这一句」+ 禁钟点；重跑 6/6 无午饭/钟点/回声）；C6.6 主路径需 4/4 干净（已修 said_it 归属误拒与 not_afraid kind-missed + 对称人称守卫，重跑）；C3.6 建议需保住原句难处（已修提示词正例 + 硬核校验 + 跨类去重，重测）；C4.6 文字层已补、等持证咨询师读类型词。B3.7 附带修 mine 路径陈旧未验证条目与「的」语法形式。验证：gate exit 0（793 文件/7455 用例；766 passed | 27 skipped，7309 passed | 146 skipped；doc-links 119/47）、带库 31/158/0、无新迁移；本轮约 60 次真实模型调用（C4.4 6 / C6.6 35+9 / C3.6 8+6）；push/CI：push `2bca68c2..7fa68d7f`（9 个代码/测试提交 + 1 个文档提交）；CI 46526732726 ✓、CodeQL 46526732741 ✓、Semgrep 46526732656 ✓、Persona structure 46526732397 ✓。第四轮复核包在桌面 `Mirrai-review4-2026-12-01/`（C4.4、C6.6、C3.6）。
- **2026-11-30 第十二轮（第二轮真人复核：B3.8、C4.1、B6.2 翻 ✅；收尾 ✅155 · 🟡20）**：独立评审对第二轮复核包的 9 项给出 `REVIEW.md`（收录 `docs/human-judgment-round2-review-2026-11-30.md`），采纳 **R2 B3.8（称呼史误报 4→0、真呼语次数方向不变）、R4 C4.1（镜子写明抽样分母/疏离标签、k=0 不再「其中 0 次之后」、延迟句精确到秒且不短于中位数）、R8 B6.2（按 D3=A 默认关收口）** 三条翻绿。其余 6 条仍 🟡 并给精确缺口：B3.7 确认列表还留「冰的」；C3.2 卡片仍有「收到」腔、说安排无安排、近义重复；C4.4 轮 1 整句照抄语气示例、轮 6 编「洗完澡」；C4.6 需持证咨询师读（文字层：范围说明只在整页空时出现、曲线无刻度、aria-label 英文）；C6.6 3/4 走兜底、唯一主路径信开头重复且把用户做账写成「我」；C3.6 未改、仍同义改写。本轮继续修这 6 项并生成第三轮复核包；计数更新 **✅155 · 🟡20 · ⛔1**（164 条建议 143 ✅ / 20 🟡 / 1 ⛔）。验证：gate exit 0（792 文件/7407 用例；765 passed | 27 skipped，7261 passed | 146 skipped；doc-links 119/45）、带库 31/158/0、无新迁移；本轮 33 次真实模型调用；push/CI：push `57aaac8e..a8232afd`（9 个代码/测试提交 + 1 个文档提交）；CI 46447957914 ✓、CodeQL 46447958232 ✓、Semgrep 46447958345 ✓、Persona structure 46447958074 ✓。第三轮复核包在桌面 `Mirrai-review3-2026-11-30/`（B3.7、C3.2、C3.6、C4.4、C4.6、C6.6）。
- **2026-11-30 第十一轮（按第一轮真人判断修复 D3/D6/D7/D9/D10/D11 + C 系列五条；第二轮复核待返回；计数暂不变）**：用户把剩余「需要人判」的 22 项交给独立 AI 评审，`ANSWERS.md` 收录为 `docs/human-judgment-round1-answers-2026-11-30.md` 并采纳。7 个提交：`d75c6d32`（C4.4 人称规则 + 夹带 C4.1/C4.6 九文件，共享 index 事故内容完整）、`c8477d56`（C3.2 路由 history+1024 token）、`4cc7f29e`（D3 stances 默认关 + D6 recalled 时期过滤）、`52bc1597`（D3 开关 UI/i18n/schema）、`7cdbd013`（C6.6/D10 kind/长度/反越界）、`7a02288e`（D7/D11/B3.7 抽取器）、`330c5900`（roleplay locale 折叠修复）。真实重测：C3.2 5 次 200 无沉默、C6.6 4 封（not_afraid 主路径 197 字、其余 kind-aware 兜底 299–443 字 degraded）、C4.4 6 轮 0 重复指代；0-call：B3.7 19→7、B3.8 误报 4→0、people-only P0.667→1.0、C4.1/C4.6 确定性重渲染。未改：C3.6（待复核 R9）、B3.5/B3.6/B6.4/B5.3/B2.3 按决策不动。验证：gate exit 0（789 文件/7335 用例；762 passed | 27 skipped，7189 passed | 146 skipped；doc-links 119/44）、带库 31/158/0、无新迁移、`testdb` drop（r11/x111/x112/x121/x122 保留供复核复现）；push/CI：push `8c7d0448..014f9fc6`（7 个代码/修复提交 + 1 个文档提交，含本地判断文档 3 提交）；CI 46427876953 ✓、CodeQL 46427877052 ✓、Semgrep 46427876800 ✓、Persona structure 46427876785 ✓（本轮路径过滤触发并全绿）。第二轮复核包在桌面 `Mirrai-review2-2026-11-30/`（R1–R9），返回后再定翻绿与计数。
- **2026-11-30 第十轮（WP5/WP8 缺陷修复 + 真实测量；B3.4、B6.5、B6.9 翻 ✅；收尾 ✅152 · 🟡23 · ⛔1）**：重建 foundation `mirrai_v6_r10`（3 persona 标准蒸馏，embeddings 9809），克隆 x101/x105。5 个提交：`a786ba0a`/`bd923055`/`10fbe5e9`（B6.5：选中时期时未标日期散文 personality/summary/memories/relationshipDesc/described 与无日期测量池 samplePool 风格提示/cold/repair/trigger/closer/act-cluster 行整块不进提示词；fixture red→green，真实语料 P1 提示「吨吨」0 次、无时期对照 6 行，真实模型 3 轮探针不冒充知道；残留 `plan.recalled` 元数据越界标题记为下一项）、`968adc17`（B6.1 假人根因修好：离线精度 0.750/0.600/1.000→1.000/1.000/1.000、召回 1.0，但干净盲判 13:10/9:14 中性；B6.2 `Stance.side` 用户视角行 11/4→0/0、精度 0.150/0.200→0.333/0.333，但干净盲判 7:15/6:16 负向；B6.9 抽取 5/5 条 said 翻 ✅）、`f6d4a9d1`（C4.1 镜子无情绪标注时显示「量不出来」，API followUp available/reason，7 red→25 green；条目仍 🟡）。B3.4 投影：x105 上 53 对机制验证 ON/OFF（同一真实回复 ± 投影），双判官 47:6=88.7%（p=5.8e-9）/48:5=90.6%（p=7.1e-10）→ 翻 ✅；自动句末句号 20.9%→0%、styleDistance 0.3033→0.2205；caveat 反事实设计、顾言单分身 n.s.、laugh_runs 子规则 3/8 判差（后续）。全轮 420 次生成调用；6 个有效独立判官（首轮 b61/b62 pairs 含 reference/identical 泄漏字段的 4 份答案作废并重跑清版；B3.4 首派 judge-1 无输出已重派）。验证：`corepack pnpm gate` exit 0 / **788** 文件（`761 passed | 27 skipped`）/ **7283** 用例（`7137 passed | 146 skipped`）、doc-links 118/42；带库 31 文件/158 用例/0 跳过；无新迁移；临时库全 drop、`mirrai_live` 未触碰；push `e0722412..c01bf30b`；CI 46374472920 / CodeQL 46374472973 / Semgrep 46374473084 全绿（Persona structure 未触发）。
- **2026-11-30 用户裁决（第七至九轮：负收益回滚、中性保留并转 ✅；计数 ✅142→149 · 🟡33→26 · ⛔1）**：用户定规则「如果负收益，那就都不要了；如果中性，那就都留着并 ✅」。① 负收益**回滚**两条：`c7f571d8` revert `21de12c2`（B4.1/B4.2 指令收紧，实测 B4.2 盲判 62%→58.9%、B4.1 人工错标 10%→15%）、`447b431a` revert `232b9730`（B4.7 严格单答，实测行为更贴语料但盲判 45.3%）；代码回到第七轮版本。② 中性/正收益 7 条**保留并转 ✅**：B4.1（证据门 + 人工错标 2/20=10%）、B4.2（簇用法行 62% 中性）、B4.3（相邻轮 dwell 1.00 + 行为差异 24/24 vs 7/24、盲判 52.1% 中性）、B4.4（phase(a) 召回 11/13、精度 1.000、时长 1.85×；干净盲判 58.3% 中性）、B4.6（收尾 v2 + farewell 免 warmup；旧口径范畴错误已证明，2-A/2-B/2-C 为更新口径）、B4.7（addressed 实测 + 第七轮 pattern，盲判 58.3% 中性）、B4.8（一致性 0.85 达标 + inSession 独立层，盲判 58.9% 中性）。B5.8 保持 🟡（需真实绑定）。验证：revert 后 `corepack pnpm gate` exit 0 / **788** 文件（`761 passed | 27 skipped`）/ **7256** 用例（`7110 passed | 146 skipped`）、doc-links 118/42；带库 31 文件/158 用例/0 跳过；无新迁移；临时库 drop、`mirrai_live` 未触碰；push `9401f155..f53e2ae9`；CI 46362482800 / CodeQL 46362482772 / Semgrep 46362482783 全绿（Persona structure 未触发）。
- **2026-11-30 第九轮（指令级干预三连测；无新翻绿；收尾 ✅142 · 🟡33 · ⛔1）**：两条新提交 `232b9730`（B4.7 addressed pattern 严格单答）+ `21de12c2`（B4.1 act 指令 Scope、B4.2 簇用法行收紧，copy-only）。重建 `mirrai_v6_r9` 后：B4.7 **行为被拉回语料**（真实 held-out n=19：回复更短、singlePick 26.3% vs 10.5%、paired lift +0.0262≈+0.0259，round-7 同输入子集方向翻转），但 32 对盲判 **29:35=45.3%（p=0.53）** 反向；B4.1/B4.2 各 28 对，双判官 act 32:24=57.1%（p=0.35）、actClusters 33:23=58.9%（p=0.23），均未达 36/56；B4.1 人工核对 18 行沿用第七轮 + 2 行换新（Y/N）→ **3/20=15%**，退回 >10%。全轮 288 次生成调用 + 6 判官 + 1 复核。结论：B4.1/B4.2/B4.7 已到「指令措辞无效」；三条保持 🟡，缺口与收口建议写入未验证清单与 next-major。验证：`corepack pnpm gate` exit 0 / **788** 文件（`761 passed | 27 skipped`）/ **7257** 用例（`7111 passed | 146 skipped`）、doc-links 118/42、带库 31 文件/158 用例/0 跳过、无新迁移、临时库全 drop、`mirrai_live` 未触碰；push `bbd15813..fdfcd214`；CI 46352961900 / CodeQL 46352961765 / Semgrep 46352961796 全绿（Persona structure 未触发）。
- **2026-11-30 第八轮（B4.3/B4.8 干净隔离复测；无新翻绿；收尾 ✅142 · 🟡33 · ⛔1）**：第七轮两项「中性」的归因不干净（B4.3 混合集带 B4.4/B4.5 材料；B4.8 ON/OFF 差整个 act 层），本轮重建 foundation `mirrai_v6_r8`（三 persona 全 standard distill，embeddings 9809）后各做一次只含目标层差异的复测：① B4.3 24 对 withdrawal-only（pure inertia line；阿哲 conflict 4 episodes 按 measurement fixture 临时清空、测后恢复 md5）——行为上 ON 负状态保持 **24/24 vs OFF 7/24**（applyInertia 16 vs 0），但双判官 **13:11（54.2%）+12:12（50%）=52.1%** 中性 → 保持 🟡；② B4.8 新提交 `94dabdce` 把 inSession 分享行拆成独立层（默认逐字节不变；red 4→green 201/201、相关 344/344、tsc 0），28 对 share-line-only（strict 23+relaxed 5；ON share 28/28、OFF 0/28）双判官 **18:10（64.3%）+15:13（53.6%）=58.9%** 中性 → 保持 🟡。两项设计已干净、结论为负；全轮 191 次生成调用 + 4 判官。验证：`corepack pnpm gate` exit 0 / **788** 文件（`761 passed | 27 skipped`）/ **7256** 用例（`7110 passed | 146 skipped`）、doc-links 118/42、带库 31 文件/158 用例/0 跳过、无新迁移、临时库全 drop、`mirrai_live` 未触碰；push `91a62d2a..5b5e492c`；CI 46344698964 / CodeQL 46344698949 / Semgrep 46344699008 全绿（Persona structure 路径过滤未触发）。
- **2026-11-30 第七轮（B4/B5 剩余条目自优化；无新翻绿，B4.5 语境门加固；收尾 ✅142 · 🟡33 · ⛔1）**：11 个提交（`03df7b5a`/`3b294639`/`af507bef`/`778ee421`/`bbe2fe01`/`4c2c4289`/`529108d4`/`3914fcd3`/`b0082170`/`a39582a1`/`e5fa2db6`），重建 foundation 库 `mirrai_v6_r7` + 克隆 x41–x48，**1022 次** MiniMax 生成调用、15 个独立盲判/复核 agent。逐项：B4.1/B4.2 第二道证据门（64 case 拒 13、NOOP 13/13），20 行独立人工核对 **2/20=10%** 达标，但盲判 act 27:21=56.3%（p=0.47）/actClusters 31:19=62%（p=0.119）中性；B4.3 相邻轮 dwell 13 个设计循环中位比 **1.00** 达标 + 惯性行 31/31 渲染，盲判 36:26=58.1% 未达；B4.4 人际证据门 + 完整蒸馏 phase(a) 召回 **11/13=0.846**、精度 **1.000**、时长 1.85×，但干净 forced-repair 24 对盲判 28:20=58.3%（stage-1 的 73%/81% 被证明是 care-note 假象、不计）；B4.5 语境门 benign 误冷 **6/6→0/6**、触发 10/10 保持、对照 4.2% → ✅ 保持；B4.6 0 调用证明旧验收第 2 条是范畴错误（被动收尾率 vs 主动收尾不可混），2-A/2-B/2-C 新口径待用户决定，forced-allow 补充臂 43 对 46:40=53.5% 中性；B4.7 实测「接被问的那一件」信号（luchen 20W-12L、lift +0.0259）但行为指标 OFF 已接近语料、盲判 28:20=58.3%；B4.8 指标一致性 34/40=0.85（κ=0.818）达标但盲判 22:18=55%；B5.8 未动（需真实绑定）。验证：`corepack pnpm gate` exit 0 / **788** 文件（`761 passed | 27 skipped`）/ **7250** 用例（`7104 passed | 146 skipped`）、doc-links 118/42、带库 31 文件/158 用例/0 跳过、无新迁移（journal 86）、临时库全 drop。报告与判官材料在各 agent 的 `/tmp/r7/*`（worktree/协议/原始证据）与 `~/.mirrai-test/judge/r7-*`（盲判材料）；`~/.mirrai-test/reports/r7-b45.md` 是 B4.5 的成文报告。
- **2026-11-30 第六轮（B2.3 兜底可达性 + B4/B5 剩余条目；收尾 ✅142 · 🟡33 · ⛔1）**：① **B5.3 翻 ✅**（`4f5a6690`：64 点实测逆 CDF + 经验分位采样；每 band in-sample KS 0.19/0.055/0.15→0.010–0.016、planner 逐小时加权 KS→0.114/0.122/0.128、10 场景自然度双判官 8/10+8/10；corpus-big 林晚受 30 分钟投递上限影响 0.391 记边界）。② **B4.5 翻 ✅**（`bc5c0006`/`e6d919a2`/`54dad196`：雷区当轮进冷计划 + 按触发句选实测冷字；自然 10 会话首句冷 20%→100%、跨轮追问 20/20 冷、普通对照 0/24、双判官合并 41:18=69.5% p=0.0038；benign 非雷区句 6/6 误冷 = 下一版语境门）。③ B2.3 兜底可达性：held-out 词法空仅 0–7.3%（阿哲 1/140、顾言 2 fired/109、林晚 0/155 不可测），3 个 fire context 方向一致为正但 clustered p=0.25 → 保持 🟡。④ B4.4 三信号字面达标（recall 10/13、precision 0.909、时长 1.985×）但归因弱、无盲判 → 🟡；B4.6 收尾条件 v2 后真实收尾触发率仍 0/22、1/10（−52.9pp/−54.9pp），protocol-A 盲判 46.7%/52.1% 中性 → 🟡；B4.1/B4.2 更大样本盲判中性（act 42:38=52.5%、actClusters 40:38=51.3%）→ 🟡（B4.1 20 行人工核对仍无独立复核人）。⑤ 验证：`corepack pnpm gate` exit 0 / **788 文件（761 passed | 27 skipped）/ 7158 用例（7012 passed | 146 skipped）**、doc-links 118/42；带库 31 文件/158 用例/0 跳过；无新迁移（63/174/661/86 ↔ 34/72/369/41 未变）。证据报告 `~/.mirrai-test/reports/r6-{b23,b41,b44,b45,b46,b53}.md`。
- **2026-11-30 第五轮（预修复 + B2.3 第二轮）**：B2.3 修余弦阈值校准/混合排序/语义兜底（7e504f92）后重测，自动指标两分身变好、独立盲判合并 51.1% 仍无显著信号 → 保持 🟡；B4/B5 四个先修缺陷完成：closing eval seed（1589230c，0/24→24/24，首次有效测量 23:23 中性）、冷状态持久化（0/18→24/24，端到端首句冷仍依赖模型）、TA 侧 quirks 语料（**B5.6 翻 ✅**：profile 首次非空、pat 3/6 vs 0.4444、recall/typo 首次运行时触发；合成语料 caveat）、multi_point 挖掘（splitPoints/preferLast 修复；语料无位置偏好、forced pattern 不是可靠转向杆；ON/OFF 11:11）。计数 **✅140 · 🟡35 · ⛔1 · 🔒0 · ⬜0**；B4/B5 组剩 10 条转下一大版本。
- **2026-11-29 用户裁决（第四轮末）**：B2.5/B2.6/B2.8/B3.3 按已有实测证据接受为 ✅（效应不显著/方向不一致的事实保留在报告里）；**B4/B5 全组 11 条转下一大版本更新**（清单 [next-major-b4-b5.md](next-major-b4-b5.md)，当前仍标 🟡，含 4 个先修缺陷）；C 系列 11 条保持 🟡（真人/持证/真实设备账号账单）；B2.3 已按要求重测：离线检索 embedding≈词法、生成两臂方向仍翻转、双 persona 独立盲判合并 51% 无信号 → 保持 🟡（机制缺陷 cos 阈值/词法预筛/语义排序待修）。计数 **✅139 · 🟡36 · ⛔1 · 🔒0 · ⬜0**。
- **2026-11-29 第四轮（最新）**：按用户要求生成 **21,253 行** 20k 语料（含专测雷区/多点/秒级时间戳的 luchen 分身），并引入**独立 agent 盲判**（DeepSeek 子代理，30 个盲判 set / 600+ 对，生成方不自判；含复判一致性检查）；第一梯队修复后 **B2.1/B2.4/B5.5/B5.7/B6.3/B6.6/B9.1** 翻 ✅，计数 **✅135 · 🟡40 · ⛔1 · 🔒0 · ⬜0**。诚实的核心结论：**20k 买到覆盖度/可测性、没买到「更像」**（制品量 2.9×、但指纹 split-half 漂移 8.5×、成对盲判矛盾）；发现 6 个评测/语料侧真缺陷（closing 在评测路径永不触发→旧数字作废、projection 近乎 no-op、冷状态不延续、B5.6 语料侧错位、20k 漂移、制品质量残余）；C8.8/C9.1/C8.9/B7.14/C2.8 仍缺真实资源。闸门：`corepack pnpm gate` exit 0、`all seven steps passed`：**786 文件 / 7063 用例**（759 passed | 27 skipped、6917 passed | 146 skipped）、doc-links 116/41；带库顺序 **31 文件 / 158 用例 / 0 跳过**；迁移四步与 **45 次**整段回滚/装回不变（63/174/661/86/7 ↔ 34/72/369/41/5）。CI 全绿（见下）。
- **2026-11-29 第三轮真实验收（最新）**：在第二轮基础上专攻负收益/无信号/最后一环：B8 六条全部真实跑成（AUC 0.9944、漂移 slope 0.0013、模型试镜、11 层消融、30 次真实二选一、独立 agent 被试盲测），B2.9 缓存布局（5.9× 可缓存前缀）翻 ✅，B4.1/B6.1 盲评从显著变差翻到「伤害消除、方向正但不显著」，C1.8/C4.3/C6.5/C7.4 翻 ✅，C8.1 真实浏览器 Web Push、B7.12 publicVoice 补上。计数 **✅128 · 🟡47 · ⛔1 · 🔒0 · ⬜0**，待用户决定 0 条；47 条 🟡 的缺口与实测负结果逐条写进进度文件未验证清单。真机（C8.8）、真实账号（C9.1）、真实账单（C8.9）、真实麦克风（B7.14）、跨平台（B9.1/B9.2）仍缺真实资源。`corepack pnpm gate` exit 0、`all seven steps passed`：**784 文件 / 6987 用例**（`757 passed | 27 skipped`、`6841 passed | 146 skipped`）、doc-links 116/41；带库顺序 **31 文件 / 158 用例 / 0 跳过**；迁移四步与 **45 次**整段回滚/装回不变（63/174/661/86/7 ↔ 34/72/369/41/5）。CI 全绿（见下）。
- **2026-11-29 真实验收大轮（最新）**：用户提供 MiniMax-M3.1-Flash（大陆端点）并授权「无真实记录就按 lead 的语气圣经生成约 2000 条/分身」；据此把 89 条 🟡 全部放到真实环境重测：4 个分身约 1.3 万行受控语料、真实模型 2000+ 次调用、本地 bge-m3、自生成 TTS、真实表情包、iOS/Android 模拟器真构建、真机签名尝试。**28 条 🟡 → ✅，61 条保留 🟡**（逐条实测到哪/还缺什么写进进度文件未验证清单，共 67 行）；计数 **✅114 · 🟡61 · ⛔1 · 🔒0 · ⬜0**，待用户决定 0 条。`corepack pnpm gate`（无 `--fast`、无 `DATABASE_URL`）exit 0、`all seven steps passed`：**782 文件 / 6917 用例**（`755 passed | 27 skipped`、`6771 passed | 146 skipped`）、doc-links 116/41；带库顺序 **31 文件 / 158 用例 / 0 跳过**；迁移四步与 **45 次**整段回滚/装回不变（63/174/661/86/7 ↔ 34/72/369/41/5）。发现并修掉一批真实缺陷（语义检索 int8 符号扩展→0 命中、通话模式丢音频、手册日期 UTC、suppression/lifeEvent 证据戳拒收、蒸馏 CLI 提前退出、MLX 适配器清单缺 adapter_config.json、bundled dev server 的 Vite root 与 dev CSP、reasoning_content 泄漏、中文问句漏判等），也如实记录负收益（B4.1 盲评 1:10、B6.1 1:8、B2.9 无收益、B9.1 voice 模式 16:20 无增益）；B8 六条因验收会话中途停止本轮没跑成（保持 🟡，不夸大）。真机推送被锁屏 + 公司团队 PLA 未接受 + APNs key 403 挡住，用户决定先结束真机尝试（C8.8 🟡）。证据报告：`~/.mirrai-test/reports/{b123,b456,b7,b9,c23,c467,misc,c10.2,c8.8,model-infra}.md`；本机验证脚本/环境在 `~/.mirrai-test/`（不在仓库）。详见 [进度文件](exec-v6-progress.md) 顶部摘要、批次日志「2026-11-29 · 真实验收大轮」与「用户决定（2026-11-29）」。

- 仓库累计 **1866 个提交**；`exec/v6` 已按用户要求在 2026-11-29 **fast-forward 合并进 `main`**（合并前 `253a6b49`，合并后 main 与记录提交同步并已 push 到 `origin/main`；`main` 原为 `f71e77b`），工作区**干净**。
- 测试（2026-11-29 本机 1.7B 端到端收尾实测，`corepack pnpm gate` 不带 `--fast`、不带 `DATABASE_URL`）：**781 个文件 / 6863 个用例**（`754 passed | 27 skipped` 文件、`6717 passed | 146 skipped` 用例）；146 个跳过用例全部来自数据库测试（无 `DATABASE_URL` 时 27 个文件跳过、其余 4 个文件部分运行），没有非 DB 跳过。带 `DATABASE_URL` 顺序跑 **31** 个 DB 文件：`31 passed (31)` / **158 passed (158)** / **0 skipped**。迁移没有新增（最新仍 `0088_native_push_devices`），四步 + **45 次**整段回滚/装回复测不变（表 63↔34、索引 174↔72、journal **86↔41**、列 661↔369、`file_type` 7↔5 值）。`tsc --noEmit` 干净；客户端构建通过。
- **2026-11-28 阶段 1（用户决定第一批）已完成**：A7 只记录（保留连续对话天数，不改代码/测试/UI）、C8.3 首次启动「新建还是还原」（默认 `MIRRAI_BOOTSTRAP_ADMIN=ask`，保留 `auto`/`manual` 与命令行入口）、C8.5 加密账号禁止新建/接受家庭分享（旧分享只读兼容）、C9.7 插件消息写 `messages.metadata.pluginId`（不加枚举、无迁移）、C9.8 群聊不加密/无日限两条边界。5 个提交 `f45ae9b6`/`f491325e`/`e6273cf3`/`bb08a3eb`/`9ce3db1c`；「待用户决定」从 11 条减到 **5 条**（剩 C8.8、C9.1、B9.1/B9.2、偏差 610/615/626/627、偏差 642），逐条见 `docs/exec-v6-progress.md` 的「用户决定（2026-11-28）」与批次日志「阶段 1 · 实现会话 · 2026-11-28」。
- 第五轮修复轮（2026-11-28，`5517e749`/`8deb8e75`/`680c8828`）修好 C3.2 承诺守卫与 C6.3 地址尾巴，并清理低危证据/文档；第五轮修复后独立验收（三遍）通过；提交见进度文件批次日志「修复会话 · 2026-11-28 · 按『第四轮修复后独立验收』再修（收尾）」。
- **2026-11-28 阶段 2（C9.1 QQ 官方机器人通道）已完成**：QQ 官方 WebSocket 长连接实现（`server/channels/qq.ts`），只处理单聊 `C2C_MESSAGE_CREATE`、六位口令绑定、未绑定不回不落库；设置页「机器人通道 → QQ」可填 AppID / AppSecret / Token（旧版）/ 环境 / intents / 命令前缀，凭据加密存 `channel_states.credentialsEnc`、只回打码 AppID，保存/清除/未配置状态齐全；`QQ_BOT_APP_ID` / `QQ_BOT_APP_SECRET` / `QQ_BOT_TOKEN` 作为无界面兜底（设置页优先）；迁移 `0087_qq_channel`；出站清单加 `channel-qq`。企业微信按用户决定不做、不列设置页。6 个提交 `affa2265`/`ee6ca53e`/`87d9427f`/`87f6f6f1`/`a369cabe`/`13193daa`；「待用户决定」从 5 条减到 **4 条**（剩 C8.8、B9.1/B9.2、偏差 610/615/626/627、偏差 642）。**C9.1 保持 🟡：真实 QQ 机器人账号没有验过**，见进度文件未验证清单与批次日志「阶段 2 · 实现会话 · 2026-11-28」。官方 Node SDK 存在（`@tencent-connect/qqbot-nodejs`）但不在依赖白名单，按用户决定自己实现官方 WS 协议、没有新增依赖。
- **2026-11-28 阶段 3（C8.8 手机原生外壳与系统推送）已完成（到源码 + 机器验收，真实环境未验）**：`mobile/ios/`（WKWebView + APNs）与 `mobile/android/`（WebView + FCM）两个薄壳源码，桥 `window.MirraiNative` / `mirraiNativeOnToken`，HTTPS-only；服务端 `server/_core/native-push.ts` 用 `node:http2` + `node:crypto` 发 APNs（ES256 provider JWT）与 FCM（服务账号 RS256 换 token），默认通知不带名字/正文、每台设备可开预览，死令牌自动删行；表 `native_push_devices`（迁移 `0088`，换账号转移、删账号带走）；设置页「数据 → 通知」显示配置状态与已登记手机；出站清单加 `native-push-apns` / `native-push-fcm`（默认关）。4 个提交 `30da3ec5`/`6252b45f`/`a93bac81`/`e3519a6e`；「待用户决定」从 4 条减到 **3 条**（剩 B9.1/B9.2、偏差 610/615/626/627、偏差 642）。**C8.8 保持 🟡：两个外壳没有构建/签名/装真机，没有 APNs Key / FCM 服务账号，没有一条真实推送**；本机只验到 `swiftc -typecheck`（iPhoneOS SDK）、`plutil -lint`、`xmllint` 与结构测试。见进度文件未验证清单与批次日志「阶段 3 · 实现会话 · 2026-11-28」。
- **2026-11-28 阶段 3 补修（C8.8 目标复验轮）**：修好三处实现缺陷 + 一处测试隔离：`pushToUser` 不再因为没有浏览器订阅就跳过手机推送（只有手机壳的账号原本收不到任何通知，`366d6318`，`push.test.ts` 7 通过）；同一安装换账号登录时预览开关不再被继承、同一账号重登记保留选择（`c96acc20`，`db-native-push.test.ts` 带库 5 通过）；设置页「发一条试试」在只有手机登记时也显示，手机外壳的 WebView 里也能测（`5ddce16e`，`PushSettings.test.tsx` 6 通过）；两个真实解包测试不再共用 `uploads/personas/1/5/imports/11`（`47ea3272`，重跑闸门曾看到 4 条 import 失败与 `ENOTEMPTY`）。复验：gate `756` 文件 / `6610` 用例（`6465 passed | 145 skipped`）、带库 31 文件 / **157** 用例（0 skipped）、迁移四步 + 45 次回滚/装回数字不变。**C8.8 仍 🟡**：真实构建/签名/真机/推送仍未验，未验证清单 8 行不变。见进度文件批次日志「阶段 3 · 补修 · 2026-11-28 · C8.8 缺陷与测试隔离」。
- **2026-11-28 阶段 2 补修（C9.1 机器人通道）**：四家机器人通道的 `start` 先同步占位再连接（窗口期内连点两次只连一份、启动中按停止不会再连上；QQ `bb0a6108`，Telegram/Discord/Matrix `6fdbde2c`），Discord 的 `stop()` 现在会真的关掉 WebSocket；`server/channels/` 9 文件/163 通过（QQ 41、Telegram 21、Discord 14、Matrix 14），C9.1 保持 🟡。见进度文件批次日志「阶段 2 · 补修 · 2026-11-28 · 机器人通道 start 竞态」。Feishu 通道同类竞态随后补修（`48869d09`，`feishu.test.ts` 19→21），`server/channels/` 现为 9 文件/165 通过。
- **2026-11-28 C8.3 真库冒烟在 HEAD 重跑通过**：临时库 `mirrai_v6_c83check` + 真服务（`MIRRAI_BOOTSTRAP_ADMIN=ask`）：启动后 `users` 0 行 → `POST /api/setup/create-admin` 200 建出 `admin`、一次性密码与 0600 凭据文件 → 再 POST 409；进程、库、凭据文件已清理，`mirrai_live` 未连接。C8.3 保持 ✅。见批次日志「阶段 2 · 补修 · 2026-11-28 · Feishu start 竞态与 C8.3 真库复验」。
- **2026-11-28 阶段 4（B9.1/B9.2 本地适配器与浅融合）：只到接口/数据准备/依赖清单/CLI/浅融合数学，训练没做（资源阻塞）；B9.1/B9.2 🔒 → ⬜。** `server/adapter/`（训练集切分：留出句不进训练、整段连发、偏好对；只读的 DB 读取；依赖清单与只读探测；训练计划与 5 类 blocker；适配器清单与权重哈希/路径穿越防护；训练闸门与失败不留半套；浅融合的 logits 纯函数接口），`pnpm adapter status/plan/export/train`，`docs/local-adapter.md`（依赖表、批准方式、命令、未验边界）。训练依赖（mlx-lm/mlx/transformers/peft/torch/llama.cpp）**不在白名单、没有安装**，批准用 `MIRRAI_ADAPTER_TRAINING_APPROVED=yes` 显式记录；本机硬件够（Apple M5 Max / 128 GB / 磁盘 3.1 TB）但缺已批准的依赖与真实数据。夹具冒烟：3600 条记录 → 2400 行 TA / 1200 组训练对，`plan` 报依赖与批准 blocker、`export` 写出 0600 的 JSONL 与不含原文的 plan.json、`train` 拒绝并退出 1。2026-11-28 第二轮用户只批准安装训练依赖：本机独立 venv（`~/.mirrai-adapter`，Python 3.12.14）装好 mlx-lm 0.32.2 / mlx 0.32.5 / transformers 5.24.1 / datasets 5.2.0，`pnpm adapter status` 已识别 MLX 路线；**没有下载模型、没有训练**（`MIRRAI_ADAPTER_TRAINING_APPROVED` 未设置），B9 仍 ⬜。单元/带库测试全绿（见上）；**没有训练、没有权重、没有效果数字**。3 个提交 `e92c30a2`/`46e4d686`/`344e3781`；「待用户决定」仍是 3 条，但 B9 的「做不做」换成「批准训练依赖 + 真实数据/算力」的资源阻塞。（这一轮之后，2026-11-28 第三轮已把 B9.1/B9.2 做完并标 🟡，见上一条。）
- **2026-11-28 阶段 4 第三轮（完成）：B9.1 本地适配器 / B9.2 浅融合 ⬜ → 🟡。** 补完训练配置/命令（`server/adapter/training-config.ts`：mlx-lm 的 `--config` YAML 与 `train-command.json`，键对照已安装的 mlx-lm 0.32.2 实际解析过）、推理加载（`inference.ts`：校验清单/权重、只接受本机地址、打印 `mlx_lm.server` 启动命令）、本地 provider（`local-provider.ts`：`model: "default_model"` + `adapters` 目录）、回退（`server/llm/fallback-provider.ts`：本地失败回退原模型，流式只在首 token 前回退，用量跟着真正回答的 provider）、路由开关（`routing.ts`：`MIRRAI_ADAPTER_INFERENCE` 默认关，接在 `server/chat/service.ts` 的回复 provider 上）与浅融合最小版（`fusion-provider.ts` + `fusion.ts` 的混合/重排：`MIRRAI_ADAPTER_FUSION` 默认关，本地采 3 条候选、用 TA 的字 n-gram 重排）。测试 +70 用例（`server/adapter` 131 通过 + 2 带库、`fallback-provider` 8、`scripts/adapter` 4）；临时库 `mirrai_v6_b9` 上桩训练命令走生产 `spawnSync` runner 写出 `adapter.json`（数据集/权重 sha256 一致）、桩推理服务端到端验「开关关→原模型 / 开+浅融合→本地 3 次请求且带 `adapters` / 无适配器→原模型 / 本地不可达→回退原模型」。**没有下载模型、没有真正训练、没有权重、没有真实效果数字**，真实训练/真实本地推理/浅融合效果进未验证清单。5 个实现/文档提交 `1b77cc0f`/`2228abba`/`8ad2f6e7`/`3e4cf636`/`a6281fee`（状态行双语）+ 收尾记录 `6265aaf2`；「待用户决定」从 3 条减到 **2 条**（剩偏差 610/615/626/627、偏差 642），阶段 4 收口。收尾 gate **763 文件 / 6690 用例**、带库 31 文件/157 用例、迁移四步 + 45 次整段回滚/装回数字不变。见进度文件批次日志「阶段 4 · 补充 · 2026-11-28 第三轮」。
- **2026-11-28 阶段 4 补充：带图片的轮次直接走原模型（B9.1，`aa83d370`）。** 用户指出的边界：聊天历史会把用户发过的图片以内联 `image_url` 放进请求，而回复路径不按 provider 的 `capabilities.vision` 过滤——本地适配器是文本模型，带图轮次会先发给它、失败一次再由 fallback 回退原模型（回复不丢，但白失败一次）。修法：`server/llm/fallback-provider.ts` 加 `skipPrimary` 钩子（跳过不算失败，invoke/stream 都覆盖），`server/adapter/routing.ts` 在本地 provider 不声明 vision 时用 `messagesHaveNonTextContent` 接入；声明 vision 的本地 provider 仍收图片；浅融合叠加同样跳过。`fallback-provider.test.ts` 8→11、`routing.test.ts` 9→13；全套 gate 763 文件 / 6697 用例（`6552 passed | 145 skipped`）、doc-links 110→111 条（记录提交新增一条链接），exit 0；DB/迁移没有改动。训练侧不变：数据集只取 `kind === "text"` 的行，图片/语音行不进训练。口径澄清：训练目标是语气，但这一版运行时是整个回复由本地适配器模型生成（不是强模型内容 + 适配器拼装），已写进 `docs/local-adapter.md`。见进度文件批次日志「阶段 4 · 补充 · 2026-11-28 · 带图片的轮次跳过本地适配器」。
- **2026-11-28 阶段 4 补充：适配器只改语气，完整回复仍走强模型（B9.1，`7f69f65d`）。** 用户决定的运行时模式：新增 `MIRRAI_ADAPTER_VOICE=on`（默认关、推荐）——每轮让本地适配器只用最近几条文字消息写一条语气示例（≤3 行/240 字/2.5 秒超时），清洗后作为带 material 围栏的 section 加进系统提示词，**完整回复仍由配置的强模型生成**；本地失败/超时/空输出就不加这一段。替换模式（`MIRRAI_ADAPTER_INFERENCE`，整条回复交给本地模型）与浅融合保留为备选；同时打开时语气模式优先且路由不接管回复；图片仍只给强模型。实现：`server/adapter/voice-hint.ts`、`resolveAdapterAvailability`、`routing.ts` 的 `voice-mode`、`persona-utils.ts`/`prompt.ts` 的 section、`service.ts` 接线、copy 表与出站清单。测试：`voice-hint.test.ts` 16、`inference` 12→15、`routing` 13→15、`prompt-layout` +3、`service` +2；全套 gate **764 文件 / 6723 用例**（`6578 passed | 145 skipped`）、doc-links 111 条，exit 0；DB/迁移未改。真实效果未量（未验证清单新增一行）。见进度文件批次日志「阶段 4 · 补充 · 2026-11-28 · 适配器只改语气」。
- **2026-11-28 阶段 4 补充：记录语气总结与设置页开关（B9.1，`2fad1393`）。** 按用户要求补上：① 分身设置 `settings.adapterVoice`（默认关）在「编辑人设 → 这个分身的开关 → 让本地适配器只参考语气」打开，`MIRRAI_ADAPTER_VOICE` 环境变量删除；② `server/adapter/voice-profile.ts` 用 `db.iterateRecords` 分页流式读整个记录、均匀抽样 TA 的文字行（≤4000 行/≤12000 字）让本地适配器写 ≤600 字语气总结，存 `<数据根>/adapter-voice/<id>.json`（0600，不进数据库/仓库），带记录版本：首次导入、每次追加记录（`afterRecordsChanged` 统一触发）、打开开关时后台刷新，版本变了重写、旧总结继续用；加密账号跳过；同一分身并发只生成一次；③ 每轮的语气示例保留；两段都只在开关打开时作为围栏内的语气参考进系统提示词，**完整回复仍由配置的强模型生成**，本地失败/超时/空输出不加段落；图片不发给本地模型。测试：`voice-profile.test.ts` 19、`voice-hint` 16→15、`prompt-layout` 10→13、`service` 112→113、`persona-settings` +1、`PersonaSwitches` +1；全套 gate **765 文件 / 6747 用例**（`6602 passed | 145 skipped`）、doc-links 111 条，exit 0；DB/迁移未改。真实效果未量。见进度文件批次日志「阶段 4 · 补充 · 2026-11-28 · 记录语气总结与设置页开关」。
- **2026-11-28 收尾复核（HEAD 全量复跑，交接前最后一轮）**：在 `exec/v6` 的 HEAD（阶段 4 第三轮收尾记录）上重跑 `corepack pnpm gate`（无 `--fast`、无 `DATABASE_URL`）退出码 0、`all seven steps passed`，**763** 文件 / **6690** 用例（`6545 passed | 145 skipped`）、doc-links 110 条/40 文件；临时库 `mirrai_v6_final` 上 31 个 DB 文件顺序跑 `31 passed (31)` / **157 passed (157)** / 0 skipped，迁移四步（`push` 63 表/174 索引/661 列 → `migrate` 86 → `--replay` 86 → `--rollback 1` 退 0088 → `migrate` 装回）与 **45 次**整段回滚/装回（34 表/72 索引/41 journal/369 列/`file_type` 5 值 ↔ 63/174/86/661/7 值）全部与记录一致，库已 `dropdb`、`mirrai_live` 未连接。顺手订正两处历史提交数（阶段 1 文档提交 2 → 4、阶段 4 第三轮起始提交数 1811 → 1807）并把本文件漏记的 `a6281fee` 补进阶段 4 提交列表。状态计数 ✅ 86 · 🟡 89 · ⛔ 1 · 🔒 0 · ⬜ 0、待用户决定 2 条不变；提交数 1813 → 1814（本复核提交）。见进度文件批次日志「阶段 4 · 收尾复核 · 2026-11-28」。
- **2026-11-28 修复后独立验收（用户决定施工）· 三遍**：5 个单元逐条功能复验 + 2 个单元审测试/证据 + 19 个合并工作包覆盖 176 行；施工自述未采信，关键项独立重跑。结论：**C9.1（QQ 通道）发现 2 条中危功能缺陷 → 由 🟡 降为 ⬜**（`server/routers.ts` 把环境 `production` 变成 `undefined`，沙箱→正式保存不进去；设置页声明 `detail.error` 却不显示连接错误），其余 175 行通过。计数 ✅86 · 🟡88 · ⛔1 · 🔒0 · ⬜1；待用户决定 2 条不变。逐条见进度文件批次日志「修复后独立验收（用户决定 2026-11-28）」。**2026-11-29 修复会话按该验收清单全部修**：C9.1 两条缺陷修好并补路由层/组件测试（另补 `binding.test.ts` 15、清凭据停通道、`channel-qq` 默认关、状态 chip 文案）；B9.1 的 0600 弱测改真断言、采集器与分身包导入也刷新语气总结、`adapters/`/`adapter-voice/` 进 `.gitignore`；B2.2 评测路径固定回法补测试；Feishu 顺序依赖、iOS 分享提示、`PRECONDITION_FAILED` 文案、`firstRunAccount` 映射、APNs 传输、`data-db` 恒真断言等逐项补/修；约 30 条证据数字、过期偏差与 `plugins.md`/`native-shells.md`/`macos-build-guide.md`/`mobile/README.md`/roadmap/发布说明 逐项订正。**C9.1 回到 🟡、计数回到 ✅86 · 🟡89 · ⛔1 · 🔒0 · ⬜0**；修复后 gate 767 文件 / 6763 用例、带库 31 文件/157 用例、迁移四步与 45 次回滚/装回不变。见进度文件批次日志「修复会话 · 2026-11-29」。
- **2026-11-29 修复会话（按独立验收清单）：C9.1 修好并回到 🟡，B9.1 的测试与刷新触发补强。** C9.1 两条中危功能缺陷（QQ 设置页「沙箱→正式」保存不进去、设置页不显示连接错误）修好并补路由层/组件测试，另有 B2.2 固定回法测试、Feishu 真实 SDK 构造缺陷（`new EventDispatcher({})`）、`channel-*` 默认关、`PRECONDITION_FAILED` 文案、`firstRunAccount` 映射、APNs 传输、`data-db` 恒真断言等测试质量问题逐项补/修。B9.1 侧：`voice-profile.test.ts` 的 0600 断言改成 `statSync` 真断言；新增 `refreshAdapterVoiceProfile`，采集器任务与分身包导入不再等下一轮聊天，写入后直接刷新语气总结；`.gitignore` 忽略 `adapters/`、`adapter-voice/`；`voice-hint.ts` 注释改为 `settings.adapterVoice`。修复后 gate **767 文件 / 6763 用例**；同日晚些的第二轮/第三轮收口后 HEAD 为 **768 文件 / 6770 用例**（`741 passed | 27 skipped` 文件、`6624 passed | 146 skipped` 用例），带库 31 文件 / 158 用例 / 0 跳过，迁移四步 + 45 次整段回滚/装回不变（journal 86、最新 `0088_native_push_devices`）。计数 ✅86 · 🟡89 · ⛔1 · 🔒0 · ⬜0；待用户决定 0 条。见进度文件批次日志「修复会话 · 2026-11-29 · 按『修复后独立验收（用户决定 2026-11-28）』修复」。
- **2026-11-29 第二轮：按用户决定收口待用户决定（2 → 0 条）。** 610/615 维持现状（615 在 `AvatarPicker` 相册超过 40 张时补了「先扫描最近 40 张」的中英繁说明）；642 先维持、同日第三轮改为规则收紧；626 已修：新增 `interfaceLocale()`，服务端 14 处用户可见文案不再把 `zh-Hant` 塌成 `zh`（内容匹配/外部 API 语言仍用 `contentLocale()`，没有新建繁体表——服务端启动时本来就注册 OpenCC）；627 已修：`server/personas/bundle-db.test.ts` 新增「导入写了一半后失败」的真库清理用例（不新增 DB 文件）。验证：gate **768 文件 / 6770 用例**（`741 passed | 27 skipped`、`6624 passed | 146 skipped`）、带库 31 文件/158 用例/0 跳过、迁移四步 + 45 次回滚/装回不变；3 个提交 `bcb223e3`/`5568af9c`/`a4bbd0b5`。见进度文件批次日志「修复会话 · 2026-11-29 · 第二轮」。
- **2026-11-29 第三轮：按用户要求收紧偏差 642（地址脱敏误吞普通短句）。** 你问能否用浏览器 ONNX 小模型保证；评估结论是不用模型（脱敏在服务端 `server/routers-v6/book.ts`/`shared/redact.ts`，浏览器模型会先下发未脱敏内容；小模型给不了零误吞零漏脱敏的保证；依赖/权重成本不成比例）。改为确定性规则收紧：命名建筑分支加「后缀前 10 个汉字内出现从句黑名单就拒绝」的负向前瞻（附近/有个/一个/旁边/市中心/楼下/…），真地址（万达广场、SOHO现代城、阳光花园、海龙大厦等）仍整段脱敏，自 `淮海中路1234号附近有个广场` 起普通短句不再被吞；回归语料并入 `server/importers/redact.test.ts`。余量：楼名本身含黑名单词时只脱敏到门牌号（安全方向），偏差 642 缩为残余边界。验证：gate 768 文件/6770 用例、带库 31/158、迁移四步+45 次回滚/装回不变。提交 `6d0f02e2` + 记录。见进度文件批次日志「修复会话 · 2026-11-29 · 第三轮」。
- **2026-11-29 阶段 4 补充：Windows/Linux 路线、发布包运行时与设置页三步（B9.1，`8360e214`/`984aeaf3`/`09c19cd7`/`45300454`/`59ac15cf`）。** 按用户「用户不都是 macOS」的要求：非 Apple 平台改走 **HF PEFT**（llama.cpp 上游移除 finetune，官方 be6d7c07d/PR #8669）——`train_peft.py` 训练、`serve_peft.py` 提供 loopback OpenAI 兼容服务，Apple Silicon 仍 MLX；`scripts/adapter/prepare-runtime.mjs` 生成可搬移 `adapter-runtime`（固定 uv+SHA-256、Python 3.12.10、CPU 包、脚本、runtime.json）并默认进 Windows zip/安装包与 macOS dmg，启动脚本只设 `MIRRAI_ADAPTER_RUNTIME`/`MIRRAI_ADAPTER_PYTHON`；设置 → 本地适配器三步：下载模型（固定 Qwen3-4B-Instruct-2507，revision 固定，大陆 hf-mirror/阿里云 PyPI+PyTorch 镜像，海外官方源，Range 续传+SHA-256；设置页自动询问 + 进度条）→ 训练（approval.json、后台 job、进度/取消、训练集删除）→ 启用（本地服务由 server-manager 按需后台启动，回复路径不等模型加载）；检测 NVIDIA/AMD，CUDA 版 torch 不进包体，用户确认后装到独立 `site-gpu` 并真实验证 `torch.cuda.is_available()`，AMD 走官方 ROCm 7.2.1 轮子，失败回退 CPU。测试新增 12 个文件；全套 gate **780 文件 / 6848 用例**（`6702 passed | 146 skipped`）、doc-links 111/40，exit 0；DB/迁移未改（带库 31/158、四步+45 次回滚沿用同日实测）。**Windows 实机、真实模型下载、真实 GPU 安装与真实训练/效果仍未验**（未验证清单 138→141），B9.1 保持 🟡。见进度文件批次日志「阶段 4 · 补充 · 2026-11-29 · Windows/Linux 路线、发布包运行时与设置页三步」。
- **2026-11-29 阶段 4 补充（后续）：固定模型与下载询问（B9.1，`8b8b4c5d`）。** 用户指出 Qwen2.5 太老，要求固定一个 Qwen3.x 模型并写死 Hugging Face/镜像地址，用户要用时自动询问下载并显示进度条。已固定 **`Qwen/Qwen3-4B-Instruct-2507`**（revision `cdbee75f…`，Apache-2.0，约 8.06 GB，纯文本 `Qwen3ForCausalLM`；Qwen3.5/3.8 多模态与 14B 全精度 LoRA 显存原因见 [docs/local-adapter-model.md](local-adapter-model.md)）；写死 huggingface.co / hf-mirror.com / ModelScope 地址；设置页无模型时自动弹询问（体积/来源/许可证/磁盘剩余），确认后对话框变进度视图（当前文件/字节/百分比/速度/ETA/取消续传/失败重试），完成提供「去训练」；状态接口加磁盘剩余，新增删除模型；下载器进度加速度/ETA。测试：model-registry 固定断言、下载速度/ETA、AdapterSettings 自动询问/确认下载、i18n 23 条；全套 gate **780 文件 / 6849 用例**、doc-links 117/41，exit 0；DB/迁移未改。**真实 8 GB 下载与真实训练仍未验**，B9.1 保持 🟡。见进度文件批次日志「阶段 4 · 补充 · 2026-11-29 · 固定 Qwen3-4B 模型与下载询问/进度条」。
- **2026-11-29 阶段 4 补充（后续）：按显存分档选模型（B9.1，`3fe10706`）。** 用户问 1.7B/4B 的显存需求，且有的用户只有 8 GB VRAM / 只有 CPU。估算：1.7B（权重 3.4 GB）batch1×seq1536 约 5.5–6.5 GB 显存，8 GB 卡可用，CPU 约 6–8 GB 内存；4B（权重 7.4–8 GB）batch1×seq1024 约 10–12 GB，8 GB 卡装不下、CPU 约 16–20 GB 内存且要跑几天。已改成两个固定档自动选：NVIDIA ≥16 GB 或 Apple ≥24 GB 统一内存 → Qwen3-4B（8.06 GB，batch1/seq1024）；8 GB/12 GB NVIDIA、AMD、Intel、CPU → Qwen3-1.7B（4.08 GB，batch1/seq1536）；`modelFitsHardware` 与 `startTraining` 拒绝装不下的档；设置页显示自动选择与理由，不再让用户挑。测试：档位推荐/适配、配置 maxSeqLength、UI 两档数据；全套 gate **780 文件 / 6850 用例**、doc-links 117/41，exit 0；DB/迁移未改。**显存/内存数字是估算，没有在真实 8 GB/16 GB/CPU 机器上实测；真实下载/训练仍未验**，B9.1 保持 🟡。见进度文件批次日志「阶段 4 · 补充 · 2026-11-29 · 按显存分档选 1.7B/4B」。
- **2026-11-29 阶段 4 补充（后续）：训练与推理统一 4-bit QLoRA（B9.1，`7580fb94`）。** 用户决定训练、推理都用 QLoRA，CPU/GPU 都 4-bit。Windows/Linux 的 `train_peft.py`/`serve_peft.py` 用 bitsandbytes `BitsAndBytesConfig` 加载 4-bit NF4 基座（双重量化、CUDA bf16/CPU fp32 计算、`prepare_model_for_kbit_training` + LoRA），运行时加 `bitsandbytes 0.50.2`；Apple Silicon 用 `mlx_lm convert -q --q-bits 4` 生成缓存的 `mlx-4bit/` 再训练/推理（`quantize.ts`，失败清理）。按 4-bit 重算档位：NVIDIA ≥8 GB 显存 → Qwen3-4B（batch1/seq512），Apple ≥16 GB 统一内存 → 4B，更小显卡/AMD/Intel/CPU → Qwen3-1.7B（batch1/seq1536）；`startTraining` 拒绝装不下的档。设计文档补 4-bit 显存估算。测试：quantize 8 条、配置/注册表/UI/i18n；`server/adapter` 257 通过 + 2 带库跳过；全套 gate **781 文件 / 6858 用例**、doc-links 117/41，exit 0；DB/迁移未改。**真实 4-bit 训练/推理（CPU/CUDA/ROCm/MLX）没有跑**，显存/速度是估算；未验证清单 141→142；B9.1 保持 🟡。见进度文件批次日志「阶段 4 · 补充 · 2026-11-29 · 训练与推理统一 4-bit QLoRA」。
- **2026-11-29 阶段 4 补充（后续）：本机 1.7B MLX QLoRA 端到端（B9.1，`8be0a0b3`）。** 用户要求在本机跑一遍 1.7B。在 Apple Silicon/M5 Max 上实测：应用下载器拉 Qwen3-1.7B（4.08 GB/9 文件/217.3 s，约 19 MB/s）→ `mlx_lm convert -q --q-bits 4`（1.3 s，输出 0.98 GB，峰值 RSS 3.18 GB）→ QLoRA 训练 64 条合成对话、8 步/8 层/batch1/seq256（冷 8.4 s/热 1.5 s，RSS 1.37 GB，可训练 2.490M/1720.575M，train loss 7.984，val 11.308→6.550，适配器 19.9 MB）→ `mlx_lm.server`（RSS 1.28–1.31 GB，30–60 token 0.17–0.33 s）→ `LocalAdapterProvider` 返回正常中文、`adapterVoiceSectionForTurn` 生成「在。」示例。发现并修掉两个真问题：Qwen3 模板默认 thinking 导致 content=null/应用空回复（转换后模板固定 `enable_thinking=false`，PEFT 脚本显式传 false）；server-manager 健康检查路径错（先根 `/health` 再 `/v1/models`）。测试：quantize 10、server-manager 8 等；全套 gate **781 文件 / 6863 用例**、doc-links 118/41，exit 0；DB/迁移未改。仍是合成数据/8 步、无质量评估；Windows CPU/CUDA、AMD ROCm、4B 未跑；B9.1 保持 🟡。见进度文件批次日志「阶段 4 · 补充 · 2026-11-29 · 本机 1.7B MLX QLoRA 端到端实测」。
- `docs/AGENT-MISSION.md` 记到**第十五批**（写完之后**补第十六批**）。

### 这一轮刚修完的（都有提交、有测试）
1. **主动消息每分钟发一条、永远不停** —— 静默起点读用户最后说话的列、写入却是另一列，测度时间从不移动（每分钟一次模型调用）。`639756e`
2. **图片根本到不了模型** —— 存的是 `/uploads/...` 相对路径，OpenAI 报 "Invalid image URL"，本地模型悄悄丢图。改成内联 base64。`c1871bb`
3. **告别信忽略关系现状**（已分手的人收到「还在互相试探」）；**五句互不相干的话被当成告别信**且报「成功」；**英文用户拿到中文 system prompt**。`146f3a6`
4. **飞书采集器的凭据被飞书频道覆盖**（同一密钥两种叫法），刚授权完就采集失败。`9d216a0`
5. **飞书拒绝的消息被报成「已送达」**（SDK 不抛异常，只在 body 放 `code`）。`a8ee80c` 之前的 `c1871bb` 同批
6. **导出日期仍是 UTC** —— 并发现之前那个声称修好的提交**其实没生效**（脚本在写文件前断言失败，提交只带了一半改动）。`c09af50`
7. **失败的请求被渲染成「你什么都没有」**（大厅、规则、便签、评估、模型设置、频道面板、整个会话历史）。`b9bb9fa` `5ee3c9f` `31fbaab` `d87ba7f` `cf3df02`
8. **采集器什么都没找到却报成功**，采集器写在 transcript 里的原因被丢弃。`154a3a7`
9. 起点日期只接受 `YYYY-MM` / `YYYY-MM-DD`。`2e88d30`

---

## 五、还没修的（按优先级；都已复现，方案已想好）

### HIGH
- **【共享 M1】身份信息绕过材料围栏** —— `server/_core/persona-utils.ts:273-279 / 342-346`：`persona.name`、`relationshipDesc`、日期**没有**被 `asMaterial()` 包住，而且紧跟在「`<persona_data>` 里的内容是数据不是指令」这句话**后面**。`relationshipDesc` 可以从**第三方 SillyTavern 角色卡**导入 → 一张恶意卡能污染这个分身之后**每一次**对话。修法：把身份块也围起来。
- **【共享 H1 已修，确认无残留】图片** —— 已内联 base64。
- **【采集 H3 已修】空采集报成功** —— 已修。

### MEDIUM
- **【共享 M5】温度/令牌上限在读取路径不生效** —— `server/chat/service.ts:684-685, 697-698` 直接传 `extraConfig.temperature/maxTokens`，钳制只在写路径（`server/routers.ts:3221-3223`）。而且 `llmConfig.upsert`（`routers.ts:3136-3179`）是**第二条不钳制的写路径** → `"temperature":"hot"` 直接上线（provider 报 400，app 只显示「生成失败」）。
- **【共享 M4】信件正文未围栏就进了 prompt** —— `shared/letters.ts:86-112` 的 `buildLetterReplyInstruction` 把信件正文和指令拼成一条 user 消息；正文是 app 里最私密的一段文字，别处都围了。
- **【共享 M2 / 调度 L10】依赖度信号拿 6 天比 7 天** —— `server/safety/usage-monitor.ts:122-125`：`dailyCounts` 14 个键 → `completeDays` 13 个 → `slice(7)` 只有 6 天，`slice(0,7)` 是 7 天。文档写的 1.5× 实际要 ~1.75× 才触发，正好在它该触发的时候不触发。修法：取 15 天键，或者比**日均**（`recent/6` vs `previous/7`）。
- **【调度 M2】照片「今天又是这张」提醒早一天触发** —— `server/scheduler/reminders.ts:264` 用 `createdAt.toISOString().slice(0,10)`；`persona_files.createdAt` 是**不带时区**的 timestamp（= 服务器墙钟），`toISOString()` 转成 UTC → 早上 8 点前上传的照片被归档到**前一天**。修法：`localDateKey(createdAt)`（`shared/timezone.ts` 已导出）。顺带：`server/scheduler/reminders.test.ts:245` 用的是 UTC 午夜，本身依赖时区。
- **【调度 M4】Redis 还在但已死 → 整轮扫描被掐死** —— `server/scheduler/index.ts:98-103`：`connectRedis()` 返回缓存的 handle 而不检查 `client.isOpen`；node-redis 关掉 client 后，`withRedisLock` 的 `SET` 抛 `ClientClosedError` → `runTick` reject → **三个 sweep 那一分钟全跳过**。模块自己的注释写着「没有 Redis 也得扫」。修法：(a) `isOpen === false` 就当没有 handle；(b) `runTick` 在 `withRedisLock` 抛错时退回无锁执行。
- **【调度 M3 / 共享 LOW】日界用固定偏移，夏令时错一小时** —— `server/db.ts:3097`（`startOfUserDay`）、`server/_core/user-day.ts:33`（`userHourColumn`）、`server/chat/service.ts:515-521`、`server/safety/usage-monitor.ts:55` 还在用 `dayShiftMinutes` 固定偏移，而 `userDayColumn` 已经改成用区域名（逐行 DST 正确）。跨夏令时的那一天，「5 条/天」的安全计数、图表的边界都偏一小时，**同页两图会互相矛盾**。
- **【采集 M2】飞书自己回自己** —— `server/channels/feishu.ts:163-289`：`event.sender` 声明了却从不读。飞书会把 bot 自己发的消息也投回来（事件里就带 `sender_type: "app"`），于是 bot 回自己 → 再回 → 无穷循环的模型调用。文件里 `feishu.ts:92-100` 的注释自己写了这个场景，但只修了并发没修回声。修法：取一次 bot 自己的 `open_id`（`client.bot.v3.info`），丢 `sender.sender_id.open_id` 相同的（或 `sender_type === "app"`）事件。
- **【采集 M1】飞书连接失败泄漏 WebSocket** —— `server/channels/feishu.ts:330-341`：连接状态不是 "connected" 时 `connections.delete(userId)` 后抛错，但**没调 `ws.close()`**；SDK 的 `WSClient` 还在重连，重试时会造出**第二个** client，而 `stop()` 因为 map 里已经没有它而关不掉。
- **【调度 L9】提醒在频道送达后仍出现在网页大厅** —— `server/db.ts:4038-4047` 的 `getActiveReminders` 只过滤 `dismissedAt IS NULL`，没过滤 `channel`；而 `reminders.ts:300-301` 写的是「绑定了频道就优先用频道，否则记给网页」。于是**同一个纪念日在微信和网页各出现一次**。修法：大厅只取 `channel = 'web'`。
- **【调度 M6】情绪快照「一天一行」是读后写，没有唯一索引** —— `server/chat/service.ts:1026-1058` + `drizzle/schema.ts:484-492`：`emotion_snapshots` 没有 `(personaId,userId,date)` 唯一索引（`diary_entries` 有）。单进程有 per-persona 队列挡着，**两个实例**就会写两行 → `totalDays` 把一天算成两天、消息数翻倍、趋势图画两个点。修法：加唯一索引 + 改成 upsert（迁移文件 + schema 两边都要改）。
- **【采集 M3】钉钉能授权但永远采不到** —— `server/collectors/types.ts:596-611` 要求 `options.chrome_profile`，而 tRPC `collector.start`（`routers.ts:2784-2794`）只组 `{ file }`，API 里根本没有这个字段，客户端表单也只渲染 `credentialKeys`。修法：加一个校验过的 `chromeProfile` 输入并透传，或者先把来源从列表里去掉。

### LOW
- **【调度 L7】主动消息的频道选择不确定** —— `server/chat/proactive-sweep.ts:31-54` 按数据库返回顺序遍历绑定；提醒 sweep（`reminders.ts:480-484`）是**显式排序**的。绑了微信+飞书的人，收到的渠道随数据库顺序变。
- **【调度 L8】网页兜底可能整天丢掉一条提醒** —— `server/scheduler/reminders.ts:339-349`：频道发送失败后 `forgetReminder(...)` 的错误被吞掉 → 重新 claim 撞唯一索引 → 返回 false → 提醒既没发也没显示，而旧行还在，`hasReminderDelivery` 当天一直为真。
- **【共享 LOW】`server/chat/service.ts:1093-1095`** —— 当天已经说过关心话时，流式路径仍然发 `delta: "\n\n"`，但存下来的消息过滤掉了空文本 → 气泡和记录每次差两个空行。
- **【共享 LOW】`shared/timezone.ts:241-249`** —— `previousDateKey` / `zonedDayKeySince` 用 `Date.UTC(year,…)`，而 `Date.UTC` 会把 0–99 年映射到 1900–1999：`previousDateKey("0099-12-31")` 得到 `"1999-12-30"`（应为 `"0099-12-30"`）。只影响公元 100 年前，但错 1900 年。
- **【共享 LOW】`server/_core/behavior-profile.ts:125-134` + `shared/behavior-profile.ts:127,165`** —— `fitBehaviorProfile` 返回的 `samples` 把「分身先开口、`gapSeconds` 为 0」的轮次也数进去了，而拟合时排除了它们 → 5 个真实间隔 + 3 次先开口，能通过 `BEHAVIOR_MIN_SAMPLES = 8` 的门槛，然后声称「根据 8 轮交流测得」。
- **【共享 LOW】`shared/micro-rules.ts:83-87`** —— `toConfidence(undefined)` → `Number("")` = 0 → 有限 → **0**，而不是非数字值该得的 0.5；没存置信度的规则被报成「0% 确定」而不是「未知」。
- **【共享 LOW】`shared/user-side.ts:357-366`** —— `parseRecalledIds("[null]")` → `Number(null)` = 0 → `[0]`。
- **【采集 M4】采集器的失败信息是硬编码英文**，而且给的建议 app 根本做不到：`server/collectors/runner.ts:874-901`、`types.ts:427-431`（"produced no output"、"output could not be parsed"、"printed more than the output limit allows… **Collect a smaller range, or raise the limit**"——`limit` 是**解析之后**才生效的，1 MiB 上限是硬编码常量）。中文优先的应用里给英文报错。修法：搬进 `shared/copy/errors.ts`，把 `locale` 传进 `normaliseCollectorOutput`，并且说用户真能做的事。
- **【采集 M5】正在跑的采集没法取消** —— `cancelCollectorJob()` 在 `server/collectors/jobs.ts:583-606` 实现并导出，但**没有任何 tRPC 过程调用它**，客户端也只有 `listSources/listJobs/start/authorizeSource/preview/getJob`。三十分钟的采集停不下来。修法：加 `collector.cancel`（校验 `job.userId === ctx.user.id`）+ 一个按钮。
- **【采集 M6】`notifyStop` 从没被调用** —— `server/wechat/bot.ts:28, 653-692`：`stopWeChatBot()` 只中止轮询并清凭据，从没告诉后端「客户端停了」（`server/wechat/ilink/client.ts:456-471` 有这个接口）。
- **【采集 M7】去重标记在处理之前就写入** —— `server/wechat/bot.ts:837, 903-913`：`hasProcessedMessage()` 先把 id 塞进 `processedMessageIds` 再返回 false；如果之后处理失败（模型报错、发送被拒），这个 id 就**永远**被丢掉；而且这个 set 是进程内的，重启后同一条消息会被答两次。
- **【采集 L1】输出上限算的是字符不是字节** —— `server/collectors/runner.ts:110` 用 `buffer.length`；注释写「一兆字节」，实际中文约 3 MiB。
- **【采集 L2】`skill-engine/tools/email_parser.py:436-441`** —— `--format json` 加 `--output <file>` 时，载荷既写文件又打到 stdout；文本分支（443-449）只在没有 `--output` 时打印。两个分支不一致。
- **【采集 L3】`server/collectors/db-store.ts:91-93`** —— `pruneCollectionJobs` 每次快照写入都跑（进度 tick 也写）→ 每个 tick 多一次 `SELECT … OFFSET` + `DELETE`，而且在 per-job 写入链里拖慢它。只该在终态那次写时剪枝。
- **【采集 L4】`server/channels/feishu.ts:567-581`** —— `restore()` 调用 `this.start(userId)` 不带 locale → 恢复的飞书频道即使对英文用户也用中文报错。
- **【采集 L5】`server/wechat/bot.ts:311-320` vs `518-549`** —— 正好在后端确认的那一刻取消登录，登录**仍然完成**：轮询在 `await pollQrLogin(...)` 里，`"confirmed"` 分支无视取消直接存 token 并启动 bot。
- **【采集 L6】`server/collectors/jobs.ts:276-281`** —— `isCancellation()` 对消息文本匹配 `/cancel|abort/i`，所以一条真错误里含 "cancel" 会被报成 `interrupted` 而不是 `failed`。
- **【采集 L7】`server/wechat/bot.ts:149-167`** —— `getAccount()` 给任意 `userId` 都建 `AccountState`，`accounts` 从不清理；`noteDeliveryFailure()` 也会建。小小的、无限增长。
- **【采集 L8】`server/channels/commands.ts:66`** —— `clearActivePersona` 导出了却从没被调用（只调 `clearAllActivePersonas`），所以单个会话的覆盖只能用 `/使用` 覆盖掉才能清。

### 还没审完的地方（下一轮子代理的方向）
- `server/routers.ts`（约 180 KB）只被顺带读过
- `server/chat/outbound.ts`、`server/chat/farewell-candidates.ts` 的其余分支
- `client/src/pages/` 里还没细审的：`Landing`、`Login`、`Onboarding`、`Upload`、`PersonaEdit`（部分）
- `scripts/`、`drizzle/` 里除 schema 外的迁移
- 打包产物（Docker / 桌面端）的路径与依赖

---

## 六、建议的下一步（照这个顺序）

1. **共享 M1：身份信息围栏**（安全，最高优先）
2. **共享 M5：温度/令牌上限在读取路径钳制** + 堵上 `llmConfig.upsert` 这条不钳制的写路径
3. **调度 M2：照片提醒的 UTC 日期**（一行改动）
4. **调度 M4：Redis 死了要退回无锁扫描**（一行判断 + 一个 fallback）
5. **调度 L9：提醒的 channel 过滤**（一行过滤）
6. **共享 M2 / 调度 L10：依赖度 6 比 7**
7. **共享 M4：信件正文围栏**
8. **采集 M2 + M1：飞书自己回自己 / WebSocket 泄漏**
9. **调度 M3：日界的夏令时**（工作量最大，需要 `userStartOfDayColumn` 之类的新列 + 迁移）
10. **调度 M6：情绪快照的唯一索引**（schema + 迁移 + upsert）
11. 剩下的 LOW 批量处理

每修一个：**一个提交** → 跑三件套（tsc / vitest / vite build）→ 再修下一个。

---

## 七、收尾清单（宣告达成之前必须做完）

- [ ] `docs/AGENT-MISSION.md` 补**第十六批**（写清这一轮修了什么、为什么）
- [ ] 实机复验：重新 esbuild 打包 → 重启 3111 → 至少验这几条
      - `POST /api/auth/login` 成功
      - `GET /api/trpc/persona.list` 正常
      - `GET /api/trpc/safety.events` 正常
      - `POST /api/chat/stream` 收到 `event: done`
      - `POST /api/trpc/letter.write` 正常
      - `POST /api/trpc/chat.export`（中文）正常、含关系大事记
- [ ] 全量 `tsc --noEmit` 干净、`vitest run` 全绿、客户端 `vite build` 通过
- [ ] 工作区干净、每个修复一个提交
- [ ] 把「已知未修 + 原因」如实写进 `docs/AGENT-MISSION.md`

---

## 八、已经确认是「没问题」的（别再审一遍）

三个子代理各自给了「检查过且正常」的清单，摘录关键项：

**调度/提醒**：`isQuietHour`（跨午夜、边界、坏规格）· `shared/timezone.ts` 的 `zonedHour`/`zonedMinute`/`zonedOffsetMinutes`（含 Kolkata 330、Kathmandu 345）· `userDayColumn`（逐行 DST、无绑定参数所以 GROUP BY 文本一致、`safeZoneName` 防注入）· `collectReminders` 的 MM-DD 与 YYYY-MM-DD 匹配、「在一起几年」的算术 · `deliverReminder` 先占坑再发（真唯一索引 `reminder_deliveries_dedupe_idx`）· `runReminderSweep` 的逐分身隔离与绑定排序 · `answerDueLetters` 先占坑再答、**信+消息同一事务**、15 分钟陈旧窗口比最坏模型调用长、失败后保持 `waiting` 并一小时后重排、睡着的分身延后、12 小时间隔在**回答时**才检查 · `maybeCompactHistory` 覆盖范围**递增**（不滑动）、节流只数新驱逐的 · `withRedisLock`（NX/PX、token 校验释放、租约续期）· `startScheduler`/`stopScheduler` 幂等 · 主动 sweep 静默小时**在模型调用之前**检查、消息**先存后发**、失败退避 · `resolveProactiveDeadline` 的可复现抽取 · `resolvePresence`/`mayReachOut`

**采集器/渠道**：每个内存 map 的**按用户隔离**（`restoredCredentials` 按 `${userId}:${source}`、`activePersonaOverrides` 按 `${userId}:${conversationKey}`、微信/飞书各自的 map）· 所有 DB 读都带 `userId`（路由另外还查 `live.userId === String(ctx.user.id)`）· 凭据静态加密（AES-256-GCM）、`restoredCredentials` 的明文在 job 的 `finally` 里清掉 · 子进程环境用 `subprocessEnvironment()`（**没有** `JWT_SECRET`/凭据密钥/`DATABASE_URL`/provider key）· 凭据文件 0600 权限写在 `mkdtemp` 目录里并 `finally` 删除、token 不上命令行 · **没有命令注入/路径穿越**（`spawn` 无 shell、`--file` 走 `resolveUploadPath`）· 导入幂等（`source|timestamp|content` 键 + 同内容出现次数计数）· 队列记账（槽位只还一次、队列上限 20 总/3 每用户、per-job 写入链防止慢写落在终态之后）· 进程组 kill（SIGTERM→5 秒后 SIGKILL，`detached: true`）· 微信发送路径（`ret !== 0` 会抛、`WechatAdapter.send` 对 false 会抛）· 飞书**入站**回复路径正确（会检查 `code`）· `/使用` 只会选调用者自己的分身、毕业路径重查模式/在场/资格、信先存后发 · 斜杠指令用**用户保存的 locale**（命令文本只当兜底）· 微信/飞书的**按会话顺序**处理 · `skill-engine/install_*.py` 的 slug 由 `skillSlug()` 生成 → 用户输入到不了穿越

**共享逻辑**：`server/_core/material.ts` 的 nonce 围栏**无法伪造**（块里装不下 8 位十六进制 nonce）· `persona-utils.ts` 自己的 `asMaterial` 会剥掉所有写法的 `</PERSONA_DATA>` → 围栏无法提前闭合 · `server/chat/service.ts` 的 per-persona 队列（`takeTurn`/`withPersonaTurn`）不重入 · 危机短路在调模型**之前**记录事件并返回 · 中止路径保留半截回答并删掉孤立的用户消息 · 失败的轮次不存「（沉默）」、不计数、不调情绪分类 · 摘要节流量的是**新的一段** · 情绪快照的查/写用同一个（用户的）日期键 · 毕业闸门与冷却 · `server/chat/memory-extract.ts` 的抽取窗口与尝试间隔**分开**、「答案读不出来」与「没什么可记」是**两回事**、只有前者才不推进窗口 · `server/safety/crisis.ts` 的中文按去空白匹配、英文按带空格匹配、全角标点与印刷撇号归一 · `buildCrisisResponse`/`buildGentleCheckIn` 的 locale 正确 · `server/safety/trajectory.ts` 的 `ratioOf` 数的是**消息**不是命中次数、比例钳在 0–100、小数读成百分比 · `server/chat/retrieval.ts` 的 `clampTopK`、锚点上限 10、置顶记忆保留 · `server/chat/outbound.ts` **不信任模型的答案**（每个 id 必须属于用户消息、每段文字必须逐字相同）· `server/_core/behavior-profile.ts` 的 `exchangesFromRecords` 把连续的分身消息并成一段 · `server/chat/farewell-candidates.ts` 的 `parseFarewellCandidates` 认 JSON 数组/对象/编号列表/纯文本行、**拒绝**把坏 JSON 当句子读 · `shared/copy/**` 每一项都有双语、占位符集合一致、无「拉丁字母冒充中文」、无死键

---

## 九、已知的、无法在本环境解决的事（如实记录，不要假装修了）

- **网络工具不可用**（`web_search` / `web_fetch` 在本会话不可用）→ 危机热线（12356、010-8295-1332、findahelpline.com、988）**从未被人核实过**，文件里已如实写明这一点。
- **桌面端（macOS/Windows）不自带 Python** → 采集器和「写技能包」那一步在桌面端会失败；Docker 镜像已装 Python3（`server/packaging.test.ts` 有守卫）。彻底解决要打包一个 Python 运行时（PyInstaller 之类），工作量很大，**尚未做**。
- **读 aloud（Microsoft Edge TTS）是 app 唯一一条出站到第三方的路** —— 可配置、已披露，默认 `TTS_ENABLED=false`。
