# 第六阶段路线：把十九个工作包收成可以交出去的状态

> 这份文件是**状态盘点**，不是施工计划。施工与验收手册是 [`exec-v6.md`](exec-v6.md)，164 条建议的来由在 [`ideas-v6.md`](ideas-v6.md)，逐条的提交号与证据在 [`exec-v6-progress.md`](exec-v6-progress.md)。本文件按工作包把进度表收成一张表：每一包做到哪一步、落点在哪、还差什么。
>
> 状态：✅ 已实现并有测试 · 🟡 已实现、机器验收通过、真实效果未量 · ⬜ 未做 · ⛔ 本阶段决定不做 · 🔒 条件未满足，不执行
>
> **盘点时间**：2026-11-27 · 盘点对象 `/Users/ch1rpy/Desktop/Mirrai`（分支 `exec/v6`，没有推送、没有合并）
>
> **复盘时间**：2026-11-27（2026-11-28 按第三轮收尾修复同步计数；2026-11-28 阶段 1「用户决定第一批」、阶段 2「C9.1 QQ」、阶段 3「C8.8 手机原生外壳与推送」与阶段 4「B9.1/B9.2 适配器准备」后各再同步一次；2026-11-28 C8.8 三处缺陷补修、2026-11-28 C9.1 机器人通道 start 竞态与 Feishu 补修后再同步；2026-11-28 阶段 4 第三轮 B9.1/B9.2 完整实现与机器验收后再同步；2026-11-29 修复后独立验收发现的 C9.1 两条缺陷修复、各测试数字按 HEAD 订正后再同步） · 本文件随 WP18 收尾整理，状态、提交号、测试数与验收证据都引用自 [`exec-v6-progress.md`](exec-v6-progress.md)。WP18 的 P18.1–P18.5 已在 2026-11-27 完成：**P18.4（独立抽查）由另一个不带实施上下文的验收会话做完**（每包抽 3 条 + 14 条必查，去重 66 条全部重跑通过，名单与逐条证据见进度文件批次日志）。
>
> **它和前几份的关系**
>
> - 第六阶段的施工与验收手册是 [`exec-v6.md`](exec-v6.md)：每条怎么做、边界、验收清单都以它为准。
> - 164 条建议来自 [`ideas-v6.md`](ideas-v6.md)；两份冲突时以手册为准。
> - 逐条的提交号、验收证据、偏差表、未验证清单、待用户决定在 [`exec-v6-progress.md`](exec-v6-progress.md)。本文件只做摘要，状态与数字冲突时以进度表为准。
> - v5 及更早的路线图（[`roadmap-v5.md`](roadmap-v5.md)）不重做；它们记录的是当时的状态，不回填。
>
> 合计 **176 行**：P0.1–P0.7（7 条）、164 条建议（A1–A9、B1.1–B9.3、C1.1–C10.7）、P18.1–P18.5（5 条）。状态合计 **✅160 · 🟡14 · ⛔2 · 🔒0 · ⬜0**（2026-11-30 第十轮后：B3.4 投影 53 对反事实盲判 88.7%/90.6% 翻 ✅、B6.5 时期边界修掉「散文/测量池不切」缺陷并真实语料+模型探针验证翻 ✅、B6.9 真实抽取 5/5 条 said 记忆翻 ✅；B6.1/B6.2 离线缺陷修好但干净盲判中性/负向、C4.1 UI 诚实性缺陷修好，仍 🟡）；2026-11-30 第十二轮第二轮真人复核（`REVIEW.md`）采纳 B3.8、C4.1、B6.2 翻 ✅；2026-12-01 第十三轮第三轮真人复核（`REVIEW3.md`）采纳 B3.7、C3.2 翻 ✅；2026-12-01 第十四轮第四轮真人复核（`REVIEW4.md`）采纳 C4.4、C6.6 翻 ✅；2026-12-01 第十五轮第五轮真人复核（`REVIEW5.md`）采纳 C3.6 翻 ✅（全部可自主验证项收口）；2026-12-01 第十六轮用户决定 B9.2/B9.3 本阶段不做（⛔，实现保留默认关）；2026-12-01 第十七轮用户重开 B7.7 音色克隆（🟡：本机 MLX 零样本 + 云端 voice_id 已落地，真实验收部分见进度文件）；P18.4 独立抽查已完成，176 行全部收口（2026-11-28 阶段 4 第三轮把 B9.1/B9.2 从 ⬜ 改为 🟡：训练配置/命令、推理加载、默认关的模型路由开关与回退、浅融合重排全部实现并做了桩模型端到端验收，但**没有下载模型、没有真正训练、真实效果未量**；建议数 164 条里 **140 ✅ / 23 🟡 / 1 ⛔ / 0 ⬜**（2026-11-30 第十轮后））。 第十一轮（2026-11-30）按第一轮真人判断修复 D3/D6/D7/D9/D10/D11 与 C 系列五条；**计数暂不变**，第二轮复核返回后再动。

## 哪些只到 🟡、为什么

**🟡 = 机器验收全过，但「更像 TA」这类效果还没在真实数据上量过。** 量它需要三样本机没有的东西：真实聊天记录、真实模型（本机没有配任何 LLM provider，测试里的 provider 全是桩），以及真人盲测、真机或真实外部账号。缺一样，这一层就只能证明「开关接对了、围栏没破、测试绿」，不能证明「加了它之后更像 TA」，所以最高只能标 🟡。逐条缺什么、该跑的命令、谁来跑，都在 [`exec-v6-progress.md`](exec-v6-progress.md) 的「未验证清单」。

14 条 🟡 按工作包分布（2026-12-01 第十七轮后；B9.2/B9.3 已按用户决定不做；全部为外部资源/已接受决策项；另有 5 条跨条目缺口在进度文件）：

| WP0 准备 | 0 | WP1 地基 | 0 |
| WP2 修补 | 0 | WP3 读完全部记录 | 0 |
| WP4 尺子 | 0 | WP5 语气指纹与硬约束 | 2 |
| WP6 生成方式 | 1 | WP7 动作与情绪 | 0 |
| WP8 TA 的世界 | 2 | WP9 时间与节奏 | 1 |
| WP10 文字之外 | 2 | WP11 回看真实记录 | 1 |
| WP12 把话带回真人 | 1 | WP13 异地、告别、悼念 | 0 |
| WP14 日常可用 | 2 | WP15 通道与生态 | 2 |
| WP16 安全与伦理 | 0 | WP17 模型层 | 0 |

WP0–WP4 全部 ✅（2026-11-30 第六轮按进度文件把早期遗留的 WP1–WP4 行逐个同步为 ✅，计数与 `exec-v6-progress.md` 一致）；WP5 剩 **B3.5–B3.6** 两条 🟡（B3.4 第十轮、B3.8 第十二轮、B3.7 第十三轮翻 ✅）；WP8 剩 **B6.1、B6.4** 两条 🟡（B6.5、B6.9 第十轮、B6.2 第十二轮按 D3=A 收口翻 ✅；B6.1 离线修好但干净盲判中性）；WP7 已 8/8 ✅（B4.1–B4.8）；WP12 剩 **C4.6** 一条 🟡（C3.6 第十五轮、C4.4 第十四轮翻 ✅；C4.6 等持证咨询师）、WP13 已 15/15 ✅（C6.6 第十四轮翻 ✅）；WP17 两条 🟡（B9.2 浅融合真实效果、B9.3 logit_bias/grammar 真实模型）。按「缺什么」粗分（未验证清单见进度文件，具体以后者为准）：

- **真实模型下的生成效果**（27 行）：WP5–WP8 的大部分层（B2.x、B3.x、B4.x、B6.x）。单测证明层按测量值发出、开关与围栏正确；桩模型端到端证明「训练→清单→推理→回退→重排」的管线通，但「加了这一层是否更像 TA、是否少编往事」只能跑 `pnpm eval --compare` / `--ablate` 才量得出来，适配器还要先有真实模型和真实记录才能训练。
- **真实浏览器与真机观感**（28 行）：WP10 的语音、表情、照片、视频、通话、B7.7 克隆语音和界面版式，WP11 的地图与打印，WP13 的纪念册打印，WP14 的可访问性、繁体、备份还原、应用锁，WP16 的深夜保护与解释页。jsdom 只证明组件接线与属性。
- **真实记录上的数字**（12 行）：年报、心电图、检索、等待尺、镜子等，夹具只证明算法与分桶，不证明这些数字对本人有意义。
- **真实外部账号与服务**（9 行）：微信、飞书、Telegram、Discord、Matrix 的一部分，SMTP 邮件，第三方 OpenAI 兼容客户端，真 Redis 上的两进程锁，真 Ollama 下的语义危机阈值。
- **其他真实环境**（17 行）与**文档/未实现**（7 行）：whisper.cpp 与 piper 真机、Windows/macOS 完整打包链、大分身导出耗时等；`wechat-html` 因为没有稳定静态 schema 未实现。

另外两处特殊状态：

- **⛔ 2 条**：B9.2 浅融合、B9.3 logit_bias/形状约束。用户 2026-12-01 决定本阶段不做（公开 API 只给 top-k logprobs、无完整 logits/GBNF），实现保留、默认关。B7.7 音色克隆已按用户决定重开（🟡，见 WP10 与进度文件）。
- **没有 ⬜ 了**：2026-11-28 阶段 4 第三轮把 B9.1 本地适配器、B9.2 浅融合从 ⬜ 改为 🟡——训练配置/命令、推理加载、默认关的模型路由开关与回退、浅融合重排全部实现，并用桩训练命令 + 桩推理服务端到端验收；但**没有下载模型、没有真正训练、没有权重**，真实效果未量，见进度文件的「未验证清单」。

## WP0 准备

（共 7 条：✅ 7）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| P0.1 | 分支、钩子、基线、进度文件 | ✅ | `docs/exec-v6-progress.md` | 提交 b3710ef、2fe5653；`git branch --show-current` → `exec/v6`；进度表 176 行 |
| P0.2 | 一条命令的总闸门 | ✅ | `scripts/gate-all.mjs` | 提交 b298550；`server/gate-script.test.ts` 3 通过 |
| P0.3 | 黄金快照 | ✅ | `shared/copy/prompt.ts` | 提交 e506484；`server/chat/prompt-golden.test.ts` 10 通过 |
| P0.4 | `personas.settings` 与 `styleProfile` 两列 | ✅ | `shared/persona-settings.ts`、`drizzle/schema.ts`、`drizzle/0044_persona_settings_and_style_profile.sql` | 提交 1e44f5d、e59ec6d；`shared/persona-settings.test.ts` 5 通过、`server/routers.persona-settings.test.ts` 3 通过；临时库四步与升级路径通过 |
| P0.5 | 夹具人物「小满」 | ✅ | `server/test-fixtures/xiaoman.ts`、`server/test-fixtures/render.ts`、`server/test-fixtures/seed-db.ts` | 提交 b1fe349、c785e6a、34f5564、ae2918e（验收修复）；2026-11-27 独立复验通过（41 通过、构建 76–100ms、往返 4904/4904），语音分母收紧 428d709；`xiaoman.test.ts` 41 通过 |
| P0.6 | 生成路径收拢 | ✅ | `server/chat/service.ts`、`server/eval/run.ts`、`server/chat/generate.ts` | 提交 1588608、b089be8、58d1123；`server/chat/service.test.ts` 通过、`stream.test.ts` 通过；闸门 266 passed |
| P0.7 | 出站清单 | ✅ | `shared/egress.ts`、`client/src/components/v6/EgressList.tsx`、`docs/egress.md` | 提交 16ad889、e6e22c1；`server/egress.test.ts` 4 通过、`EgressList.test.tsx` 通过 |

## WP1 地基：一个记录库

（共 11 条：✅ 11）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| A1 | 上传即入库 | ✅ | `server/collectors/db-store.ts`、`server/db.ts`、`server/routers-v6/import.ts` | 提交 6cf669d、c017aed、6736dc3；`server/db-records.test.ts` 5 通过、`server/routers.file-upload-import.test.ts` 通过 |
| A2 | 角色名归一 | ✅ | `server/skill-engine/roles.ts` | 提交 042d0bf；`roles.test.ts` 3 通过、`pipeline-v5-seam.test.ts` 通过 |
| A3 | 导入向导与解析预览 | ✅ | `server/importers/formats/wechat-csv.ts`、`server/importers/roles.ts` | 提交 267d8c6；`csv-not-unlabelled.test.ts` 通过 |
| A4 | 蒸馏直接读结构化行 | ✅ | `server/collectors/db-store.ts`、`server/routers.ts`、`server/skill-engine/pipeline.ts` | 提交 042d0bf、507c44c；`pipeline-v5-seam.test.ts` 2 通过、`db-store.test.ts` 通过 |
| C1.1 | 格式感知的导入器 | ✅ | `server/importers/detect.ts`、`server/importers/archive.ts`、`server/routers-v6/import.ts` | 提交 5723b34、29196ef、e9e6811；`roundtrip.test.ts` 15 通过、`detect.test.ts` 17 通过 |
| C1.2 | 导入向导与解析预览 | ✅ | `client/src/components/v6/ImportWizard.tsx`、`server/routers-v6/import.ts`、`client/src/pages/Upload.tsx` | 提交 267d8c6、50ab2ec；`ImportWizard.test.tsx` 5 通过、`routers-v6/import.test.ts` 通过 |
| C1.3 | 消息类型不丢 | ✅ | `server/importers/normalize.ts`、`server/importers/formats/wechat-csv.ts`、`shared/records.ts` | 提交 25d6d1a、14274b4；`normalize.test.ts` 通过、`wechat-csv.test.ts` 通过；闸门 299 passed |
| C1.4 | 多来源合并 | ✅ | `shared/scenes.ts`、`server/collectors/db-store.ts` | 提交 b80fc5f；`shared/scenes.test.ts` 通过、`db-store.test.ts` 通过；闸门 303 passed |
| C1.5 | 增量导入 | ✅ | `server/collectors/db-store.ts`、`server/_core/style-profile.ts`、`client/src/components/v6/StaleRecordsBanner.tsx` | 提交 d2858ff；`db-records.test.ts` 7 通过、`style-profile.test.ts` 4 通过 |
| C1.6 | 素材管理 | ✅ | `server/routers-v6/record.ts`、`client/src/components/v6/RecordSources.tsx`、`client/src/pages/Upload.tsx` | 提交 0b53159、d856d0e；`routers.file-delete.test.ts` 2 通过、`routers-v6/record.test.ts` 3 通过 |
| C1.7 | 导入时脱敏 | ✅ | `server/routers-v6/import.ts`、`client/src/components/v6/ImportWizard.tsx`、`server/importers/redact.ts` | 提交 825c73c；`redact.test.ts` 9 通过、`import.test.ts` 通过 |

## WP2 修补：大厅与锚点

（共 5 条：✅ 5）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| A5 | 拿掉「每日来信 · TA 想对你说」 | ✅ | `client/src/pages/Lobby.tsx`、`client/src/i18n/zh.ts`、`client/src/i18n/en.ts` | 提交 21981ee；`Lobby.test.tsx` 通过、`i18n.test.ts` 通过；闸门 310 passed |
| A6 | 「想你了」换成中性的数；推荐遵守状态 | ✅ | `client/src/pages/Lobby.tsx`、`client/src/lib/lobby-eligibility.ts`、`shared/timezone.ts` | 提交 8614668、d9f679d；`Lobby.test.tsx` 通过、`lobby-eligibility.test.ts` 5 通过 |
| A7 | 拿掉连续打卡、成就徽章、对话排行 | ✅ | `client/src/pages/Lobby.tsx`、`client/src/pages/Analytics.tsx`、`client/src/components/v6/Milestones.tsx` | 提交 8ceb9b8、3b5575e；`Lobby.test.tsx` 通过、`Analytics.test.tsx` 通过；闸门 313 passed。2026-11-28 用户决定：`computeIntimacy` 的连续天数保留（维持现状），只作记录、不改代码（见进度文件「用户决定（2026-11-28）」与 `f45ae9b6`） |
| A8 | 分身自己说的话不能变成 TA 的事实 | ✅ | `client/src/components/v6/MemoryReview.tsx`、`server/chat/memory-extract.ts`、`client/src/pages/Chat.tsx` | 提交 2cfd462、0be929c、d14ba9d；`memory-extract-source.test.ts` 5 通过、`MemoryReview.test.tsx` 2 通过 |
| A9 | 危机热线核对 | ✅ | `server/safety/resources.ts`、`shared/egress.ts` | 提交 6ebeea3、17b934c；`resources.test.ts` 7 通过、`egress.test.ts` 4 通过 |

## WP3 读完全部记录

（共 11 条：✅ 11）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B1.1 | 分层蒸馏 | ✅ | `server/skill-engine/chunks.ts`、`server/skill-engine/pipeline.ts`、`client/src/pages/Upload.tsx` | 提交 93aa60d、1fd5c18、14faa43；`chunks.test.ts` 6 通过、`pipeline-chunked.test.ts` 7 通过；迁移 `0046_distillation_tables` 四步与升级路径通过 |
| B1.2 | 抽样分层 | ✅ | `server/skill-engine/chunks.ts` | 提交 dbd08ca、99e8b2f；`chunks.test.ts` 3 通过 |
| B1.3 | 全量事实抽取 | ✅ | `shared/memory-date.ts`、`shared/fact-cues.ts`、`server/skill-engine/facts.ts` | 提交 c1e9484、ce3c3d9、ad296b3；`memory-date.test.ts` 3 通过、`fact-cues.test.ts` 3 通过 |
| B1.4 | 全量动作标注 | ✅ | `shared/speech-acts.ts`、`server/skill-engine/label-acts.ts`、`shared/act-profile.ts` | 提交 89d0048、ade38b6；`acts-coverage.test.ts` 2 通过、`speech-acts.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B1.5 | 历史情绪回标 | ✅ | `server/skill-engine/label-emotions.ts` | 提交 db75f76；`act-buckets-emotion.test.ts` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B1.6 | 蒸馏完向用户追问 | ✅ | `shared/clarify.ts`、`client/src/components/v6/ClarifyCard.tsx` | 提交 4709167、ada73e8、41fe204；`shared/clarify.test.ts` 22 通过、`routers.clarify.test.ts` 3 通过 |
| B1.7 | 增量蒸馏 | ✅ | `server/skill-engine/observations.ts` | 提交 8499939、ad296b3；`pipeline-chunked.test.ts` 通过、`observations.test.ts` 通过；闸门 333 passed |
| B1.8 | 每句结论能点回原话 | ✅ | `shared/evidence-map.ts`、`client/src/components/v6/EvidenceList.tsx`、`client/src/pages/PersonaProfile.tsx` | 提交 420ef23、76a2694；`shared/evidence-map.test.ts` 4 通过、`routers.evidence.test.ts` 2 通过 |
| B1.9 | 人设版本史 | ✅ | `server/routers-v6/persona-version.ts`、`client/src/components/v6/VersionHistory.tsx`、`server/db.ts` | 提交 f965f92、298a524、77b0421；`db-persona-versions.test.ts` 2 通过、`persona-version.test.ts` 4 通过 |
| B1.10 | 把「我」也读一遍 | ✅ | `shared/user-side-profile.ts`、`server/chat/generate.ts` | 提交 26df59c、621c0ed；`shared/user-side-profile.test.ts` 2 通过、`generate.test.ts` 通过 |
| C10.1 | 不复现伤害 | ✅ | `shared/harm.ts`、`client/src/components/v6/HarmNotice.tsx` | 提交 178f815、4bde47e、092e6b8；`shared/harm.test.ts` 通过、`harm.test.ts` 通过；闸门 330 passed |

## WP4 尺子

（共 12 条：✅ 12）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B3.1 | 语气指纹（测量） | ✅ | `shared/style-fingerprint.ts`、`client/src/components/v6/FingerprintView.tsx`、`client/src/components/FidelityPanel.tsx` | 提交 00d6e7a、e774ee2、2b7272e；`shared/style-fingerprint.test.ts` 26 通过、`FingerprintView.test.tsx` 2 通过 |
| B3.2 | 指纹进尺子 | ✅ | `shared/style-fingerprint.ts`、`server/eval/metrics.ts`、`scripts/eval-run.ts` | 提交 2e05643；`shared/style-fingerprint.test.ts` 通过、`metrics.test.ts` 通过；闸门 341 passed |
| B8.1 | 自动盲测员 | ✅ | `server/eval/discriminator.ts`、`client/src/components/v6/DiscriminatorView.tsx`、`client/src/components/FidelityPanel.tsx` | 提交 e61eca3、cc0fa59；`discriminator.test.ts` 通过、`compare-cli.test.ts` 通过；闸门 343 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.2 | 应用内盲测 | ✅ | `client/src/pages/BlindTest.tsx`、`client/src/pages/BlindGuest.tsx`、`server/skill-engine/feedback-aggregate.ts` | 提交 3e0eedf、c74ebb7、906d812；`routers.blind.test.ts` 通过、`BlindTest.test.tsx` 通过；迁移 `0048_blind_sessions` 四步与升级路径通过；闸门 347 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.3 | 多轮漂移尺 | ✅ | `server/eval/drift.ts`、`scripts/eval-run.ts` | 提交 9babf31；`drift.test.ts` 通过、`prompt-fences.test.ts` 通过；闸门 348 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.4 | 模型试镜 | ✅ | `server/eval/audition.ts`、`client/src/components/v6/AuditionView.tsx`、`client/src/components/FidelityPanel.tsx` | 提交 55f47b3、2e5314b；`audition.test.ts` 通过、`routers.eval.test.ts` 通过；闸门 350 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.5 | 逐段消融 | ✅ | `server/eval/ablate.ts`、`server/eval/run.ts`、`scripts/eval-run.ts` | 提交 3e0eedf、23bd6fc、2b7272e；`compare-cli.test.ts` 通过、`run.test.ts` 通过；闸门 421 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.6 | 压噪声 | ✅ | `server/eval/metrics.ts`、`server/eval/run.ts` | 提交 3e0eedf、9c13769；`metrics.test.ts` 通过、`compare-cli.test.ts` 通过；闸门 341 passed |
| B8.7 | 标答分层 | ✅ | `server/eval/dataset.ts`、`server/eval/metrics.ts`、`server/eval/run.ts` | 提交 3e0eedf、dc2e6da、2b7272e；`dataset.test.ts` 通过、`metrics.test.ts` 通过；迁移 `0047_eval_cases_period` 四步与升级路径通过；闸门 421 passed |
| B8.8 | 二选一 | ✅ | `server/eval/ab-pairs.ts`、`client/src/components/v6/ChoiceBubble.tsx`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 3e0eedf、26e83a6、ef5bead；`service.test.ts` 通过、`ab-pairs.test.ts` 通过；迁移 `0049_fidelity_pairs` 四步与升级路径通过；闸门 353 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B8.9 | 保真面板加历史 | ✅ | `client/src/components/v6/FidelityHistory.tsx`、`client/src/components/FidelityPanel.tsx` | 提交 600eca3；`FidelityHistory.test.tsx` 通过、`routers.blind.test.ts` 通过；闸门 354 passed |
| B8.10 | 材料体检 | ✅ | `shared/material-report.ts`、`client/src/components/v6/MaterialReport.tsx`、`shared/periods.ts` | 提交 e80c4d0、ec91af6、cc50ed1；`material.test.ts` 3 通过、`material-report.test.ts` 通过 |

## WP5 语气指纹与硬约束

（共 7 条：✅ 5 · 🟡 2）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B2.7 | 长度硬上限 | ✅ | `shared/length-cap.ts`、`server/chat/generate.ts`、`server/llm/types.ts` | 提交 9147cf4、89f29db；`shared/length-cap.test.ts` 7 通过、`server/llm/providers/stop.test.ts` 4 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B3.3 | 指纹进重排 | ✅ | `server/chat/rerank.ts`、`server/chat/rerank-model.ts`、`server/chat/generate.ts` | 提交 020c183、78f2500；`rerank-empty-corpus.test.ts` 通过、`rerank.test.ts` 6 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B3.4 | 确定性投影 | ✅ | `shared/style-projection.ts`、`server/chat/generate.ts`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 16c888f、498033c；`shared/style-projection.test.ts` 27 通过、`generate.test.ts` 通过 2026-11-30 第十轮翻 ✅：53 对机制验证 ON/OFF（同一条真实模型回复 ± 投影）双判官 47:6=88.7%（p=5.8e-9）/48:5=90.6%（p=7.1e-10）；自动句末句号 20.9%→0%、styleDistance 0.3033→0.2205；caveat 反事实设计、顾言单分身 n.s.、laugh_runs 子规则 3/8 判差（后续） |
| B3.5 | 分态指纹 → 判别规则候选 | 🟡 | `server/skill-engine/state-rules.ts`、`client/src/components/MicroRulesEditor.tsx` | 提交 6dbb539；`state-rules.test.ts` 3 通过、`fidelity-prompt.test.ts` 通过 |
| B3.6 | 分态不完美自动起草 | 🟡 | `shared/imperfection-draft.ts`、`client/src/components/ImperfectionEditor.tsx`、`shared/copy/v6.ts` | 提交 b15124e；`shared/imperfection-draft.test.ts` 通过、`ImperfectionEditor.test.tsx` 通过；闸门 363 passed |
| B3.7 | TA 的词 | ✅ | `server/chat/generate.ts`、`client/src/components/v6/LexiconEditor.tsx`、`server/skill-engine/lexicon.ts` | 提交 d2397b8、7e4a4ff；`lexicon.test.ts` 5 通过、`fidelity-prompt.test.ts` 通过 2026-11-30 第十一轮：确认列表 19→7（去人名/宠物/截词/普通词，长短词合并），待第二轮复核 R1 2026-12-01 第十三轮按第三轮真人复核翻 ✅：确认列表 19→6（冰的 ordinary、13 条误报全清、6 条真说法全留、genuine recall 6/6），mine 路径同步清理陈旧未验证条目；旧数据需重蒸馏/手动拒绝 |
| B3.8 | 称呼史 | ✅ | `shared/address-history.ts`、`client/src/components/v6/AddressHistoryView.tsx`、`client/src/pages/PersonaProfile.tsx` | 提交 03c7200；`address-history.test.ts` 通过、`prompt-fences.test.ts` 通过；闸门 365 passed 2026-11-30 第十一轮：误报 4→0、真呼语保留、people-only 下人物表 P0.667→1.0，待第二轮复核 R2 2026-11-30 第十二轮按第二轮真人复核翻 ✅：误报 4→0、真呼语宝宝 196/唐悦 11/老婆 57 不变、陆沉仍空、真呼语保留 |

## WP6 生成方式

（共 8 条：✅ 7 · 🟡 1）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B2.1 | 把原话放进对话轮次 | ✅ | `shared/seed-safety.ts`、`server/chat/seed-turns.ts`、`server/chat/generate.ts` | 提交 5c7cb3c、2b5a53c；`shared/seed-safety.test.ts` 8 通过、`seed-turns.test.ts` 2 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.2 | 仪式应答表 | ✅ | `shared/ritual-table.ts`、`server/chat/generate.ts`、`client/src/components/v6/RitualsView.tsx` | 提交 eca88ed、4a9e816、cc50ed1；`shared/ritual-table.test.ts` 6 通过、`style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.3 | 示范检索换键 | 🟡 | `server/chat/exemplars.ts`、`server/chat/embeddings.ts`、`shared/egress.ts` | 提交 166458b、abf59f0、efdca0d；`exemplars.test.ts` 11 通过、`embeddings.test.ts` 11 通过；迁移 `0050_record_embeddings` 四步通过 |
| B2.4 | 先定内容，再换嗓子 | ✅ | `server/chat/generate.ts`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 915917e、1638e9e；`generate.test.ts` 通过、`PersonaSwitches.test.tsx` 通过；闸门 377 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.5 | 负例对 | ✅ | `server/chat/generate.ts`、`server/eval/dataset.ts`、`client/src/components/MessageBubble.tsx` | 提交 9d1bea6、2b834b7；`routers.fidelity-rewrite.test.ts` 3 通过、`generate.test.ts` 通过；迁移 `0051_fidelity_rewrite` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.6 | 防自污染 | ✅ | `shared/sample-pool.ts`、`shared/style-reminder.ts`、`server/chat/generate.ts` | 提交 51fccde、035613c、1638e9e；`shared/sample-pool.test.ts` 4 通过、`style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.8 | 按调用点分工，按分身调参 | ✅ | `server/llm/user-provider.ts`、`server/llm/extra-body.ts`、`shared/persona-settings.ts` | 提交 903a94f、c0b2f6b、f88cab5；`server/llm/purpose.test.ts` 通过、`user-provider.test.ts` 通过；闸门 382 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B2.9 | 提示词缓存 | ✅ | `server/_core/env.ts`、`scripts/fidelity-gate.ts` | 提交 54ea4ac；`prompt-layout.test.ts` 5+1 通过、`stop.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |

## WP7 动作与情绪

（共 8 条：✅ 8）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B4.1 | 邻接对 | ✅ | `shared/act-profile.ts`、`server/chat/generate.ts`、`client/src/components/V5FidelityEditors.tsx` | 提交 4febb6c、7cc254b；`shared/act-profile.test.ts` 9 通过、`generate.test.ts` 通过；2026-11-30 第六轮：更大样本盲判（200 次生成调用、active 40 对、双判官合并 42:38=52.5%）中性，保持 🟡；20 行人工核对仍无独立复核人；2026-11-30 第七轮：`3b294639`/`a39582a1` 第二道证据门（64 case 拒 13、NOOP 13/13），202 次调用六臂，20 行独立人工核对 2/20=10% 达标（≤10%），但 act 盲判合并 27:21=56.3%（p=0.47）中性 → 保持 🟡；第九轮 `21de12c2` act 指令收紧后 28 对双判官 32:24=57.1%（p=0.35），人工核对退到 3/20=15% → 保持 🟡 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.2 | 动作下面挂原话簇 | ✅ | `shared/act-clusters.ts`、`server/chat/generate.ts`、`server/chat/exemplars.ts` | 提交 9de5c63；`shared/act-clusters.test.ts` 4 通过、`style-profile.test.ts` 通过；2026-11-30 第六轮：同一批测量，active 39 对、双判官合并 40:38=51.3% 中性，保持 🟡；2026-11-30 第七轮：簇块加用法行，actClusters 25 对双判官 14:11 + 17:8 = 31:19=62%（p=0.119，第二判官 68% 正但不显著）→ 保持 🟡；第九轮用法行收紧后 28 对双判官 33:23=58.9%（p=0.23）→ 保持 🟡 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.3 | 情绪惯性 | ✅ | `shared/emotion-dynamics.ts`、`client/src/components/v6/PersonaSwitches.tsx`、`server/_core/emotion.ts` | 提交 554c965、b032823、7cc254b；`shared/emotion-dynamics.test.ts` 5 通过、`service.test.ts` 通过；迁移 `0052_emotional_state_since` 四步与升级路径通过；2026-11-30 第七轮：`4c2c4289` 相邻轮 dwell（13 个设计循环比值中位 1.00、旧指标语料上 `{}`）+ `inertiaLineForTurn` 显式材料（31/31 渲染），盲判 136 调用 31 对双判官 17:14+19:12=36:26=58.1%（p=0.25，预注册 22/31 未达）→ 保持 🟡；2026-11-30 第八轮：24 对 withdrawal-only（纯惯性层）行为差异 24/24 vs 7/24 明显，但盲判 13:11+12:12=25:23=52.1% 中性 → 保持 🟡（干净复测为负） 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.4 | 冲突与和好的剧本 | ✅ | `server/skill-engine/conflicts.ts`、`server/chat/generate.ts` | 提交 4d42d07、297ce15、7cc254b；`server/skill-engine/conflicts.test.ts` 4 通过、`generate.test.ts` 通过；2026-11-30 第七轮：`03df7b5a` 人际证据门 + 完整蒸馏 phase(a) 召回 11/13=0.846、精度 1.000、时长 1.85×；干净 forced-repair 24 对盲判 13:11+15:9=28:20=58.3%（p=0.31）→ 保持 🟡（机制成立、材料未让回复更像 TA） 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.5 | 雷区表 | ✅ | `server/chat/generate.ts`、`client/src/components/v6/TriggersView.tsx`、`client/src/pages/PersonaProfile.tsx` | 提交 ee32c67；`conflicts.test.ts` 通过、`style-profile.test.ts` 通过；闸门 388 passed；2026-11-30 第六轮翻 ✅：`bc5c0006`/`e6d919a2`/`54dad196`（雷区当轮进冷计划 + 按触发句选实测冷字 + 不用 repairLine 开场），自然 10 会话首句冷 20%→100%、跨轮追问 20/20、普通对照 0/24、独立双判官合并 41:18=69.5%（p=0.0038，两判官同向）；benign 非雷区句 6/6 误冷记为下一版语境门；2026-11-30 第七轮：`bbe2fe01` 语境门后 benign 误冷 **6/6→0/6**、触发 10/10 保持、普通对照 4.2%、92 调用 → ✅ 保持 |
| B4.6 | 会收尾的 TA | ✅ | `shared/session-profile.ts`、`server/chat/generate.ts`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 07019c3、0daab58、7cc254b；`shared/session-profile.test.ts` 6 通过、`generate.test.ts` 通过；2026-11-30 第七轮：0 调用语料分析证明旧验收第 2 条是范畴错误（被动收尾率 6h 0.529/0.650/0.671 vs 30min 0.499/0.645/0.558；任何信号线上精度 0.202/0.060/0.413），提议 2-A/2-B/2-C 新口径待用户决定；forced-allow 补充臂 43 对 21:22+25:18=46:40=53.5%（p=0.59）中性 → 保持 🟡 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.7 | 只接半句 | ✅ | `shared/multi-point.ts`、`shared/suppressions.ts`、`shared/copy/v6.ts` | 提交 62acc48；`shared/multi-point.test.ts` 3 通过、`fidelity-prompt.test.ts` 通过；2026-11-30 第七轮：`778ee421` 实测「接被问的那一件」信号（luchen 68 可比/32 informative、20W-12L、lift +0.0259），但 24 对盲判 14:10+14:10=28:20=58.3%（p=0.54），行为指标 OFF 已接近语料 → 保持 🟡；第九轮 `232b9730` 严格单答后真实 held-out 行为拉回语料（paired lift +0.0262≈+0.0259、回复更短、singlePick +16pp），但 32 对盲判 29:35=45.3%（p=0.53）反向 → 保持 🟡 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |
| B4.8 | 会话内的起话头 | ✅ | `shared/in-session.ts`、`server/chat/generate.ts` | 提交 4ad35f6、d29d4b2、7cc254b；`shared/in-session.test.ts` 通过、`generate.test.ts` 通过；2026-11-30 第七轮：`af507bef` 新 silent-start 指标（relatedRate 阿哲 .4698/顾言 .4730/陆沉 .6516），独立代理一致性 34/40=0.85（κ=0.818）达标，但盲判 20 对 9:11+13:7=22:18=55%（p=0.64）→ 保持 🟡；2026-11-30 第八轮：`94dabdce` 把分享行拆成独立层，28 对 share-line-only（ON 28/28、OFF 0/28）双判官 18:10+15:13=33:23=58.9% 中性 → 保持 🟡（隔离后仍无正向） 2026-11-30 用户裁决：中性/正收益变更保留 → ✅（负收益的第九轮指令改动已 revert `c7f571d8`/`447b431a`）。 |

## WP8 TA 的世界

（共 9 条：✅ 7 · 🟡 2）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B6.1 | 人物表 | 🟡 | `shared/people.ts`、`server/chat/generate.ts`、`client/src/components/v6/WorldEditors.tsx` | 提交 9e6dcc0、d82a6ee；`shared/people.test.ts` 8 通过、`generate.test.ts` 通过 2026-11-30 第十轮：假人根因修好（speaker 标签/宝/念念/旧 auto 行/路由上下文），离线精度 0.750/0.600/1.000→1.000/1.000/1.000、召回 1.0；干净盲判 13:10（56.5%）+9:14（39.1%）中性 → 保持 🟡 |
| B6.2 | 喜恶与立场 | ✅ | `shared/stances.ts`、`server/chat/generate.ts`、`client/src/components/v6/WorldEditors.tsx` | 提交 7d942a8；`shared/stances.test.ts` 5 通过、`generate.test.ts` 通过 2026-11-30 第十轮：`Stance.side` 丢掉讲用户的卡（用户视角行 11/4→0/0、精度 0.150/0.200→0.333）；干净盲判 7:15（31.8%）+6:16（27.3%）负向 → 保持 🟡（下一版产品决定默认开关/文案） 2026-11-30 第十一轮：按 D3=A 默认关（开关默认未勾选、people 仍开），待第二轮复核 R8 决定是否收口 2026-11-30 第十二轮按 D3=A 收口翻 ✅：默认不注入 stances、persona switches 默认未勾选、people 仍默认开、确认/编辑流程保留 |
| B6.3 | 日常节律 | ✅ | `server/skill-engine/routine.ts`、`shared/life-events.ts`、`server/chat/generate.ts` | 提交 46fc165、d29d4b2；`server/skill-engine/routine.test.ts` 通过、`shared/life-events.test.ts` 通过；闸门 397 passed；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B6.4 | 知识边界 | 🟡 | `server/skill-engine/knowledge-boundary.ts`、`shared/topic-domains.ts` | 提交 c280031；`knowledge-boundary.test.ts` 4 通过、`fidelity-prompt.test.ts` 通过 |
| B6.5 | 时间边界 | ✅ | `server/chat/prompt.ts` | 提交 ee77205；`prompt.test.ts` 通过、`prompt-golden.test.ts` 10 通过 2026-11-30 第十轮翻 ✅：`a786ba0a`/`bd923055`/`10fbe5e9` 选中时期时未标日期散文与无日期测量池整块不进提示词；fixture red→green；真实语料 P1 提示「吨吨」0 次（无时期对照 6 行）；真实模型 3 轮探针不冒充知道；残留 `plan.recalled` 元数据越界标题（下一项） |
| B6.6 | 事实核查 | ✅ | `server/chat/fact-check.ts`、`server/chat/generate.ts`、`client/src/components/MessageBubble.tsx` | 提交 5549ead、9f0d83d；`fact-check.test.ts` 5 通过、`service.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B6.7 | 记忆之间有关系 | ✅ | `server/chat/retrieval.ts`、`server/skill-engine/facts.ts`、`server/chat/memory-extract.ts` | 提交 1dcaf36；`db-delete-coverage.test.ts` 9 通过、`retrieval.test.ts` 通过；迁移 `0053_memory_entities` 四步与升级路径通过 |
| B6.8 | 忘的概率 | ✅ | `server/chat/retrieval.ts` | 提交 20a28b7；`retrieval.test.ts` 通过；闸门 401 passed |
| B6.9 | 自述账本 | ✅ | `server/chat/retrieval.ts`、`client/src/components/v6/MemoryReview.tsx`、`server/chat/farewell-candidates.ts` | 提交 881d917；`memory-extract-source.test.ts` 通过、`retrieval.test.ts` 通过；闸门 392 passed 2026-11-30 第十轮翻 ✅：`968adc17` 删除抽取提示自相矛盾句，分身自己的可核对行抽为 subject=said/source=chat；3 段真实对话 5/5 条 said（此前 0，全 citedRole=assistant、skipped=0）；caveat 3 段对话单语料 n 小 |

## WP9 时间与节奏

（共 9 条：✅ 8 · 🟡 1）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B5.1 | 读和回分开 | ✅ | `server/chat/inbox.ts`、`client/src/pages/Chat.tsx`、`server/channels/bridge.ts` | 提交 b7f507c、bdab495、4e62c84；`inbox.test.ts` 5 通过、`service.test.ts` 通过 |
| B5.2 | 真的晚点回 | ✅ | `server/chat/reply-jobs.ts`、`client/src/components/v6/PendingReply.tsx`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 632d2f1、c8c75e8、161a3ef；`reply-jobs.test.ts` 13 通过、`routers.pending-reply.test.ts` 4 通过；迁移 `0055_reply_jobs` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B5.3 | 条件化的延迟 | ✅ | `shared/reply-delay.ts`、`client/src/components/v6/DelayView.tsx`、`shared/behavior-profile.ts` | 提交 59d801e；`shared/reply-delay.test.ts` 4 通过、`service.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅；2026-11-30 第六轮翻 ✅：`4f5a6690`（64 点实测逆 CDF + 分位采样），每 band in-sample KS 0.19/0.055/0.15→0.010–0.016、planner 逐小时加权 KS 0.280/0.163/0.271→0.114/0.122/0.128（≤0.15，implied）、10 场景自然度双判官 8/10+8/10；corpus-big 林晚因 30 分钟投递上限 planner KS 0.391 记未验证清单 |
| B5.4 | 作息 | ✅ | `shared/routine-profile.ts`、`client/src/components/v6/DelayView.tsx`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 182da75；`shared/routine-profile.test.ts` 5 通过、`DelayView.test.tsx` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B5.5 | 正在输入 | ✅ | `shared/typing-profile.ts`、`client/src/components/v6/useTypingReveal.ts`、`client/src/components/MessageBubble.tsx` | 提交 32f5c75、be30d51；`shared/typing-profile.test.ts` 5 通过、`style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B5.6 | 撤回、补一句、拍一拍 | ✅ | `shared/quirks-profile.ts`、`server/_core/style-profile.ts`、`client/src/components/MessageBubble.tsx` | 提交 78fc095、c374b6f；`shared/quirks-profile.test.ts` 3 通过、`server/_core/style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B5.7 | 会话内追一句 | ✅ | `shared/double-text.ts`、`server/_core/style-profile.ts`、`server/chat/reply-jobs.ts` | 提交 bf8d483、9baa217；`shared/double-text.test.ts` 2 通过、`server/_core/style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B5.8 | 通道上同一套节奏 | 🟡 | `server/chat/inbox.ts`、`server/chat/silence-notice.ts`、`server/channels/bridge.ts` | 提交 dc21aab、32ed6d5；`inbox.test.ts` 通过、`silence-notice.test.ts` 2 通过 |
| C8.1 | 推送 | ✅ | `client/src/components/v6/PushSettings.tsx`、`shared/egress.ts`、`server/_core/notification.ts` | 提交 1c094f6、cbc794c、986b225；`push.test.ts` 4 通过、`routers.push.test.ts` 2 通过；迁移 `0054_push_subscriptions` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |

## WP10 文字之外

（共 15 条：✅ 13 · 🟡 2 · ⛔ 0）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B7.1 | 表情包 | ✅ | `server/importers/stickers.ts`、`server/routers-v6/sticker.ts`、`shared/sticker-stats.ts` | 提交 986044c、6f2f193、5eec6f1；`db-isolation.test.ts` 13 通过、`db-delete-coverage.test.ts` 9 通过；迁移 `0056_stickers` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.2 | 本地语音转写 | ✅ | `server/_core/local-endpoint.ts`、`server/_core/ffmpeg.ts`、`server/_core/stt.ts` | 提交 e8e3485；`server/_core/local-endpoint.test.ts` 5 通过、`server/_core/ffmpeg.test.ts` 12 通过（2026-11-29 按 HEAD 订正）；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.3 | 原声带 | ✅ | `server/media/transcribe.ts`、`shared/records.ts`、`client/src/pages/Voices.tsx` | 提交 24ec246、5e26738、7fd3a9f；`importers/media.test.ts` 9 通过、`db-media.test.ts` 7 通过（2026-11-29 按 HEAD 订正）；迁移 `0057_media` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.4 | 语音条习惯 | ✅ | `shared/voice-stats.ts`、`server/_core/style-profile.ts`、`server/chat/voice-note.ts` | 提交 9f6fa4c；`shared/voice-stats.test.ts` 6 通过、`server/_core/style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.5 | 韵律参数 | ✅ | `shared/prosody.ts`、`server/_core/prosody.ts`、`client/src/components/v6/ProsodyView.tsx` | 提交 36a6c0f；`shared/prosody.test.ts` 8 通过、`server/_core/prosody.test.ts` 4 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.6 | 本地 TTS | ✅ | `server/_core/tts.ts`、`client/src/components/v6/TtsNote.tsx`、`client/src/components/MessageBubble.tsx` | 提交 69848c3；`server/_core/tts.test.ts` 18 通过（2026-11-29 按 HEAD 订正；原文 19 是高报 1 条）、`TtsNote.test.tsx` 4 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.7 | 音色克隆 | 🟡 | `shared/voice-clone.ts`、`server/voice-clone/**`、`server/routers-v6/voice-clone.ts`、`client/src/components/v6/VoiceClonePanel.tsx` | 提交 `2210b84c`、`bf4bead0`、`d3def18a`；46+16+59+14+13+6+4+10+10 个测试通过；本机 MLX 2.13–2.18 秒/句、SIM 0.87–0.91，云端便利复刻真跑通（10.3s、测试音色已删）；仍缺真实用户外部 voice_id、Windows/Linux 运行时/安装包、真人盲评 |
| B7.8 | 照片 | ✅ | `server/_core/image-exif.ts`、`server/_core/persona-image.ts`、`server/_core/face-models.ts` | 提交 0eac981、d53a429、3e080e2；`db-memory-media.test.ts` 3 通过、`image-exif.test.ts` 4 通过；迁移 `0058_memory_media` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.9 | TA 发来一张照片 | ✅ | `shared/photo-stats.ts`、`server/chat/photo-turn.ts`、`server/chat/service.ts` | 提交 36fd07f；`shared/photo-stats.test.ts` 3 通过、`server/chat/photo-turn.test.ts` 6 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.10 | 视频 | ✅ | `server/skill-engine/video.ts`、`server/skill-engine/video-materials.ts`、`server/_core/ffmpeg.ts` | 提交 835e76e；`system-capabilities.test.ts` 1 通过、`video.test.ts` 4 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.11 | 截图导入 | ✅ | `server/importers/screenshot-merge.ts`、`server/importers/screenshot.ts`、`client/src/components/v6/ScreenshotImport.tsx` | 提交 4e22470；`screenshot-merge.test.ts` 6 通过、`screenshot.test.ts` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.12 | 动态 | ✅ | `server/importers/moments.ts`、`server/skill-engine/public-voice.ts`、`server/_core/style-profile.ts` | 提交 aad6930；`server/importers/moments.test.ts` 5 通过、`routers.screenshot.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.13 | 通话记录 | ✅ | `shared/call-stats.ts`、`server/_core/style-profile.ts`、`shared/style-profile.ts` | 提交 7de23a6；`shared/call-stats.test.ts` 4 通过、`server/_core/style-profile.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B7.14 | 电话模式 | 🟡 | `server/chat/call.ts`、`client/src/pages/Call.tsx`、`client/src/components/v6/PersonaSwitches.tsx` | 提交 e663d5b；`server/chat/call.test.ts` 16 通过、`Call.test.tsx` 2 通过 |
| B7.15 | 界面也是像的一部分 | ✅ | `client/src/components/v6/TimeBar.tsx`、`client/src/styles/skins.css`、`client/src/components/v6/SkinPicker.tsx` | 提交 6e8afd3；`TimeBar.test.tsx` 4 通过、`skins.test.ts` 1 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |

## WP11 回看真实记录

（共 12 条：✅ 11 · 🟡 1）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C2.1 | 那年今天 | ✅ | `server/records/on-this-day.ts`、`client/src/components/v6/OnThisDay.tsx`、`client/src/pages/Lobby.tsx` | 提交 15e345c；`server/records/on-this-day.test.ts` 4 通过、`client/src/components/v6/OnThisDay.test.tsx` 4 通过 |
| C2.2 | 原话检索 | ✅ | `client/src/components/v6/RecordSearch.tsx`、`client/src/pages/Records.tsx`、`client/src/components/CommandPalette.tsx` | 提交 6617bd7；`server/routers.record-search.test.ts` 6 通过、`server/db-search.test.ts` 通过 |
| C2.3 | 这句是原话吗 | ✅ | `server/records/nearest.ts`、`client/src/components/v6/SaidBefore.tsx`、`client/src/components/MessageBubble.tsx` | 提交 dd11cd4；`server/records/nearest.test.ts` 6 通过、`client/src/components/v6/SaidBefore.test.tsx` 3 通过 |
| C2.4 | 关系年报 | ✅ | `server/records/report.ts`、`client/src/pages/Report.tsx`、`client/src/pages/Analytics.tsx` | 提交 b7ef9d4、c7249e2；`server/records/report.test.ts` 7 通过、`server/routers.record-report.test.ts` 4 通过；临时库四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C2.5 | 关系心电图 | ✅ | `server/records/timeline.ts`、`server/chat/prompt.ts`、`client/src/components/v6/TimelineChart.tsx` | 提交 b7ef9d4、c7249e2；`server/records/timeline.test.ts` 5 通过、`server/routers.turning-point.test.ts` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C2.6 | 第一次与最后一次 | ✅ | `server/records/firsts.ts`、`client/src/components/v6/FirstsList.tsx` | 提交 b7ef9d4、c7249e2；`server/records/firsts.test.ts` 4 通过、`FirstsList.test.tsx` 3 通过（2026-11-29 按 HEAD 订正） |
| C2.7 | 我们的词典 | ✅ | `client/src/components/v6/OurDictionary.tsx` | 提交 c7249e2；`client/src/components/v6/OurDictionary.test.tsx` 4 通过 |
| C2.8 | 地图与歌单 | 🟡 | `server/records/places.ts`、`server/records/songs.ts`、`client/src/components/v6/PlacesSongs.tsx` | 提交 662e4da、b7ef9d4、c7249e2；`server/records/places.test.ts` 3 通过、`songs.test.ts` 2 通过 |
| C2.9 | TA 的说明书 | ✅ | `server/_core/export-html.ts`、`shared/fingerprint-prose.ts` | 提交 b7ef9d4、c7249e2；`server/export-html.test.ts` 9 通过、`shared/fingerprint-prose.test.ts` 4 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C2.10 | 时间线阅读器 | ✅ | `client/src/pages/Records.tsx`、`server/routers-v6/record.ts`、`server/db.ts` | 提交 14ea90d、66f2d6e；`server/db-record-page.test.ts` 4 通过、`server/routers.record.test.ts` 7 通过；临时库四步与升级路径通过 |
| C8.6 | 全文检索与语义检索 | ✅ | `shared/search-tokens.ts`、`server/chat/embeddings.ts`、`server/db.ts` | 提交 fa12604；`shared/search-tokens.test.ts` 6 通过、`server/db-search.test.ts` 5 通过；临时库四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C8.7 | 示范检索改成查询 | ✅ | `server/chat/exemplar-query.ts`、`server/chat/service.ts`、`server/chat/prompt.ts` | 提交 d100c62；`server/chat/exemplar-query.test.ts` 5 通过、`server/chat/service.test.ts` 113 通过（2026-11-29 按 HEAD 订正）；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |

## WP12 把话带回真人、「我」这一侧

（共 14 条：✅ 13 · 🟡 1）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C3.1 | 等待尺 | ✅ | `shared/reply-delay.ts`、`client/src/components/v6/WaitGauge.tsx` | 提交 ac94c41；`shared/reply-delay.test.ts` 5 通过、`WaitGauge.test.tsx` 6 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C3.2 | 排练室 | ✅ | `shared/rehearsal.ts`、`client/src/pages/Rehearsal.tsx` | 提交 ab5b167、93dea5d、e0ae176；`shared/rehearsal.test.ts` 7 通过、`routers.rehearsal.test.ts` 11 通过；临时库四步与升级路径通过 2026-11-30 第十一轮：路由传 history + 预算 1024，5 次真实调用 200、无「（沉默）」，待第二轮复核 R3 2026-12-01 第十三轮按第三轮真人复核翻 ✅：真实路由 6 次调用全 200，展示卡均短句、用阿哲自己的词、无「收到」/「（沉默）」，写不出具体安排的说安排卡如实不展示 |
| C3.3 | 出口常开 | ✅ | `client/src/components/MessageBubble.tsx`、`client/src/components/v6/OutboundEntry.tsx`、`client/src/components/v6/OutboundDrawer.tsx` | 提交 d5d6ae7；`server/routers.outbound.test.ts` 7 通过、`MessageBubble.test.tsx` 通过 |
| C3.4 | 读懂这一句 | ✅ | `server/records/decode.ts`、`client/src/pages/Decode.tsx` | 提交 026d8b7、f737726；`server/records/decode.test.ts` 7 通过、`server/routers.record-decode.test.ts` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C3.5 | 说出口了 | ✅ | `client/src/components/OutboundLetters.tsx` | 提交 dfa8dc0；`routers.outbound.test.ts` 15 通过、`OutboundLetters.test.tsx` 20 通过；临时库四步与升级路径通过 |
| C3.6 | 措辞助手 | ✅ | `shared/wording.ts`、`client/src/components/OutboundLetters.tsx`、`shared/copy/v6.ts` | 提交 4606468；`shared/wording.test.ts` 9 通过、`routers.outbound.test.ts` 通过；临时库四步与升级路径通过 2026-12-01 第十五轮按第五轮真人复核翻 ✅：最终提交单次生产请求首答即出建议（R9 道歉句 1 条保留「你妈」、不在 few-shot 的新道歉句 2 条），产品行为变更（首答为空最多再问一次）被接受为兜底 |
| C3.7 | 见面清单 | ✅ | `client/src/components/LetterBox.tsx`、`client/src/components/v6/MeetDayNote.tsx` | 提交 85e42ff；`routers.letter-done.test.ts` 3 通过、`LetterBox.test.tsx` 14 通过；临时库四步与升级路径通过 |
| C4.1 | 镜子 | ✅ | `shared/mirror.ts`、`client/src/pages/Mirror.tsx` | 提交 904322a、ebc4201；`shared/mirror.test.ts` 6 通过、`Mirror.test.tsx` 4 通过 2026-11-30 第十轮：UI 诚实性缺陷修好（`f6d4a9d1`；无情绪标注显示「量不出来」，followUp available/reason 兼容旧 profile）；条目仍 🟡（C 系列需真人读） 2026-11-30 第十一轮：短句写明抽样分母、k=0 不再「其中 0 次之后」、延迟句精确到秒，待第二轮复核 R4 2026-11-30 第十二轮按第二轮真人复核翻 ✅：镜子写明抽样分母与疏离标签、k=0 不再「其中 0 次之后」、延迟句「X 分 Y 秒」都不短于中位数、数字可核对 |
| C4.2 | 聊完之后 | ✅ | `server/safety/checkins.ts`、`client/src/components/v6/AfterChat.tsx` | 提交 fa06008、cf86f46；`checkins.test.ts` 12 通过、`routers.checkin.test.ts` 4 通过；临时库四步与升级路径通过 |
| C4.3 | 情感健康趋势、毕业建议是怎么来的 | ✅ | `client/src/components/v6/WellbeingTrends.tsx`、`client/src/components/v6/GraduationReasons.tsx` | 提交 61bdc2a、e0d8af8；`graduation-checkins.test.ts` 4 通过、`WellbeingTrends.test.tsx` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C4.4 | 角色互换 | ✅ | `client/src/pages/Roleplay.tsx`、`server/chat/roleplay.ts` | 提交 e05ab99、9a7b266；`chat/roleplay.test.ts` 4 通过、`routers.roleplay.test.ts` 9 通过；临时库四步与升级路径通过 2026-11-30 第十一轮：双语人称规则 + 禁「你来找你」，重测 6 轮 0 重复指代，待第二轮复核 R5 2026-12-01 第十四轮按第四轮真人复核翻 ✅：在最终含糊规则上整轮 6 轮重跑，6/6 无午饭、0/6 钟点、0/6 整句回声、0/6 反向指代，轮 4「还不一定 看情况吧」 |
| C4.5 | 自己的日记 | ✅ | `client/src/components/v6/MyJournal.tsx`、`client/src/components/v6/PersonalTimeline.tsx` | 提交 f98561b、ca77708；`routers.journal.test.ts` 4 通过、`journal-no-model.test.ts` 通过；临时库四步与升级路径通过 |
| C4.6 | 带去给咨询师 | 🟡 | `server/_core/export-html.ts`、`client/src/components/v6/CounselorExport.tsx` | 提交 6c9f0f8、74f9457；`export-html.test.ts` 15 通过、`routers.counselor.test.ts` 2 通过 2026-11-30 第十一轮：安全类型中文化 + 空态范围说明，待第二轮复核 R6（复核者非持证咨询师） |
| C10.4 | 不变成监视工具 | ✅ | `drizzle/schema.ts`、`server/scheduler/index.ts` | 提交 796cb87；`server/no-surveillance.test.ts` 5 通过 |

## WP13 异地、告别、悼念

（共 15 条：✅ 15）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C5.1 | 见面倒计时 | ✅ | `shared/persona-state.ts`、`client/src/components/v6/MeetCountdown.tsx`、`client/src/components/v6/LdrSettings.tsx` | 提交 9bfe1a5；`shared/persona-state.test.ts` 11 通过、`MeetCountdown.test.tsx` 6 通过 |
| C5.2 | TA 那边 | ✅ | `shared/sun.ts`、`server/routers-v6/ldr.ts`、`client/src/components/v6/TheirSide.tsx` | 提交 2eb34ac；`shared/sun.test.ts` 12 通过、`server/routers-v6/ldr.test.ts` 7 通过 |
| C5.3 | 时间胶囊 | ✅ | `server/routers-v6/scheduled.ts`、`server/scheduler/scheduled-items.ts`、`client/src/components/v6/ScheduledList.tsx` | 提交 485369d；`server/db-scheduled.test.ts` 3 通过、`server/routers-v6/scheduled.test.ts` 8 通过；迁移 `0071_scheduled_items` 四步与升级路径通过 |
| C5.4 | 重新联系上那天 | ✅ | `client/src/components/v6/ReunionSummary.tsx`、`client/src/pages/PersonaProfile.tsx`、`client/src/pages/PersonaEdit.tsx` | 提交 2f7393a；`server/routers.reunion.test.ts` 6 通过、`ReunionSummary.test.tsx` 5 通过 |
| C5.5 | 邮件信箱 | ✅ | `server/_core/mail.ts`、`server/routers-v6/email.ts`、`server/chat/letters.ts` | 提交 54f7a3a、74427db；`server/_core/mail.test.ts` 11 通过、`server/routers-v6/email.test.ts` 5 通过 |
| C6.1 | 渐进式告别 | ✅ | `shared/persona-state.ts`、`server/chat/service.ts`、`server/channels/bridge.ts` | 提交 e42e7da；`shared/persona-state.test.ts` 11 通过、`server/chat/service.test.ts` 86 通过 |
| C6.2 | 封存 | ✅ | `shared/persona-state.ts`、`client/src/components/v6/SealSettings.tsx`、`client/src/pages/Lobby.tsx` | 提交 1e35222；`shared/persona-state.test.ts` 11 通过、`server/sealed-guard.test.ts` 7 通过 |
| C6.3 | 纪念册 | ✅ | `server/routers-v6/book.ts`、`client/src/pages/Book.tsx` | 提交 92e0975、86263c7；`server/routers-v6/book.test.ts` 5 通过、`client/src/pages/Book.test.tsx` 3 通过 |
| C6.4 | 留下三句话 | ✅ | `client/src/components/v6/KeepThree.tsx`、`client/src/pages/Graduation.tsx`、`client/src/pages/Lobby.tsx` | 提交 26e7798；`server/routers.kept-quotes.test.ts` 4 通过、`KeepThree.test.tsx` 2 通过 |
| C6.5 | 没说完的话、互相读信、毕业后回访 | ✅ | `server/records/unsaid.ts`、`server/chat/unsaid.ts`、`server/routers-v6/unsaid.ts` | 提交 01c1994、31be290、b718e0c；`server/records/unsaid.test.ts` 4 通过、`server/chat/unsaid.test.ts` 3 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C6.6 | 多种结局 | ✅ | `server/chat/farewell.ts`、`client/src/components/v6/GraduationKindPicker.tsx`、`client/src/pages/Graduation.tsx` | 提交 974fd44；`server/farewell.test.ts` 12 通过、`GraduationKindPicker.test.tsx` 1 通过 2026-11-30 第十一轮：kind 进两遍提示词 + 兜底按 kind + 最小长度/反越界，重测 4 封（3 封走 kind-aware 兜底），待第二轮复核 R7 2026-12-01 第十四轮按第四轮真人复核翻 ✅：同一次真实重测 4/4 `degraded=false`（186/215/133/160 字），0 相邻重复、0 双向人称问题、0 越界、kind 落点通过 |
| C7.1 | 悼念模式 | ✅ | `shared/graduation-mode.ts`、`shared/proactive-decision.ts`、`server/chat/proactive-sweep.ts` | 提交 c7a9a4f、478aa2e；`server/graduation-mode.test.ts` 8 通过、`shared/proactive-decision.test.ts` 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C7.2 | 家人共用一个分身 | ✅ | `server/routers-v6/share.ts`、`shared/persona-sharing.ts`、`server/chat/service.ts` | 提交 219e8af、6116eaa、b46a562；`server/db-sharing.test.ts` 1 通过、`server/routers-v6/share.test.ts` 6 通过 |
| C7.3 | 留声 | ✅ | `client/src/pages/Voices.tsx`、`client/src/components/v6/VoicesEntry.tsx`、`client/src/pages/PersonaProfile.tsx` | 提交 f6afa64；`client/src/pages/Voices.test.tsx` 11 通过、`client/src/components/v6/VoicesEntry.test.tsx` 2 通过 |
| C7.4 | 口述补全 | ✅ | `shared/oral.ts`、`server/oral/extract.ts`、`server/routers-v6/oral.ts` | 提交 aa512b4、36e75bb、4fdc42e；`shared/oral.test.ts` 10 通过、`server/oral/extract.test.ts` 9 通过；迁移 `0073_oral_accounts` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |

## WP14 日常可用

（共 12 条：✅ 10 · 🟡 2）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C1.8 | 没有记录的人 | ✅ | `server/templates/interview.ts`、`server/routers-v6/interview.ts`、`shared/described.ts` | 提交 4c5c630、c78c48b；`server/templates/interview.test.ts` 通过、`server/routers-v6/interview.test.ts` 10 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C8.2 | 全局信箱与未读 | ✅ | `client/src/pages/Letters.tsx`、`client/src/components/v6/MailboxEntry.tsx`、`server/scheduler/scheduled-items.ts` | 提交 7fb2705；`server/db-letter-inbox.test.ts` 3 通过、`server/routers.letter-inbox.test.ts` 9 通过；迁移 `0074_letter_inbox` 四步与升级路径通过 |
| C8.3 | 完整备份与还原 | ✅ | `server/_core/backup-format.ts`、`server/_core/backup-tables.ts`、`server/routers-v6/backup.ts`；阶段 1 加 `client/src/pages/Setup.tsx`、`server/bootstrap/setup-route.ts` | 提交 4efb10e、f69d4b5（原实现）；阶段 1 `f491325e`：空实例首次启动先问「新建还是还原」（默认 `MIRRAI_BOOTSTRAP_ADMIN=ask`，保留 `auto`/`manual` 与命令行），`bootstrap.test.ts` 14、`setup-route.test.ts` 9、`Setup.test.tsx` 8 通过；迁移 `0080_user_backup_settings` 四步与升级路径通过（本阶段无新迁移）；2026-11-28 HEAD 重跑真库冒烟：空库 `ask` 启动 `users` 0 行 → `POST /api/setup/create-admin` 200 建出 `admin`、一次性密码与 0600 凭据文件 → 再 POST 409 |
| C8.4 | 应用锁 | ✅ | `shared/lock.ts`、`server/_core/uploads.ts`、`server/chat/call.ts` | 提交 1f92bf1、0fd9813、723aa68；`shared/lock.test.ts` 6 通过、`server/lock.test.ts` 22 通过；迁移 `0081_app_lock` 四步与升级路径通过 |
| C8.5 | 静态加密 | ✅ | `server/_core/encrypted-values.ts`、`server/encryption/lock.ts`、`server/routers-v6/encryption.ts`、`server/routers-v6/share.ts` | 提交 d8dd7bf、0eb8b5e、7b65893（原实现）；阶段 1 `e6273cf3`：加密账号禁止新建/接受家庭分享、旧分享只读兼容（偏差 643/644），`lock.test.ts` 13、`share.test.ts` 10、带库 `db-sharing.test.ts` 5 通过；迁移 `0082_user_encryption` 四步与升级路径通过（本阶段无新迁移） |
| C8.8 | 原生外壳 | 🟡 | `client/src/pages/ShareInbox.tsx`、`client/src/pages/ChatLast.tsx`、`mobile/`、`server/_core/native-push.ts` | 提交 d9caab6、7d72d6e、13c50e7（PWA/macOS/Windows）；`30da3ec5`/`6252b45f`/`a93bac81`/`e3519a6e`（手机薄壳 + APNs/FCM + 设置页 + 文档）；`sw-privacy.test.ts` 14、`pwa-copy.test.ts` 6、`native-push.test.ts` 21、`mobile-shell.test.ts` 6 通过；迁移 `0088_native_push_devices` 四步与 45 次回滚/装回通过；`366d6318`/`c96acc20`/`5ddce16e`（补修：手机推送不依赖浏览器订阅、换账号重置预览、只有手机也能「发一条试试」）；`push.test.ts` 7、`db-native-push.test.ts` 带库 5、`PushSettings.test.tsx` 6 通过。**真实外壳构建/签名/真机推送未验，🟡 不变** |
| C8.9 | 成本面板 | 🟡 | `server/llm/usage.ts`、`server/llm/budget.ts`、`server/chat/generate.ts` | 提交 1920587、30561c4、5846be3；`server/db-llm-usage.test.ts` 4 通过、`server/llm/usage.test.ts` 12 通过；迁移 `0075_llm_usage` 四步与升级路径通过 |
| C8.10 | 对话管理 | ✅ | `server/routers-v6/mark.ts`、`server/chat/quoted-records.ts`、`server/chat/generate.ts` | 提交 774be7a、a073df8；`server/routers-v6/mark.test.ts` 10 通过、`server/chat/quoted-records.test.ts` 7 通过；迁移 `0077_message_marks` 四步与升级路径通过 |
| C8.11 | 撤销与回收站 | ✅ | `client/src/components/v6/UndoToast.tsx`、`client/src/components/v6/RecycleBin.tsx`、`client/src/components/v6/MemoryReview.tsx` | 提交 b38d7c6、97a22d6、2aa5045；`server/db-soft-delete.test.ts` 17 通过、`UndoToast.test.tsx` 4 通过；迁移 `0078_soft_delete` 四步与升级路径通过 |
| C8.12 | 一键诊断 | ✅ | `shared/system-diagnose.ts`、`client/src/components/v6/Diagnostics.tsx` | 提交 5f57c90、f1fc4cb；`server/system-diagnose.test.ts` 76 通过、`server/system-diagnose-router.test.ts` 7 通过 |
| C8.13 | 场景可编辑 | ✅ | `shared/scene-range.ts`、`server/chat/scene-range.ts`、`client/src/components/v6/ScenePanel.tsx` | 提交 fedb246、3595964；`server/scenes-edit.test.ts` 14 通过、`shared/scene-range.test.ts` 8 通过；迁移 `0079_scene_record_range` 四步与升级路径通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C8.14 | 可访问性、繁体界面、英文情绪触发词 | ✅ | `client/src/components/v6/AccessibilitySettings.tsx`、`shared/han-normalize.ts`、`server/safety/crisis.ts` | 提交 b49f4a0、cdaa3ac、3d5194e；`AccessibilitySettings.test.tsx` 通过、`client/src/a11y.test.tsx` 通过 |

## WP15 通道与生态

（共 8 条：✅ 6 · 🟡 2）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C9.1 | 更多通道 | 🟡 | `server/channels/binding.ts`、`server/channels/telegram.ts`、`server/channels/discord.ts`、`server/channels/matrix.ts`、`server/channels/qq.ts` | 提交 73656e9、786348d、22a1578、f2b1b38、8301db7（Telegram/Discord/Matrix）；`affa2265`/`ee6ca53e`/`87d9427f`/`87f6f6f1`/`a369cabe`/`13193daa`（QQ 官方 WebSocket 长连接、凭据配置面、出站、文档、停止状态）；`server/channels/binding.test.ts` 15 通过（2026-11-29 按 HEAD 订正；原文 17 是笔误）、`qq.test.ts` 42 通过（2026-11-29 补「清凭据停通道」用例后订正）、`telegram.test.ts` 21 通过；`bb0a6108`/`6fdbde2c`（补修：四家通道 start 先同步占位再连接——同时两次启动只连一份、启动中停止不会再连；Discord 停止会关 WebSocket）；`discord.test.ts` 14、`matrix.test.ts` 14 通过，`server/channels/` 9 文件 163 通过；`48869d09`（补修：Feishu 通道同样先同步占位再连接，`feishu.test.ts` 19→21，`server/channels/` 现 165 通过）；迁移 `0084_more_channels` 与 `0087_qq_channel` 四步、44 次回滚/装回通过。2026-11-29 修复：独立验收发现 QQ 环境从沙箱切回正式保存不进去、设置页不显示连接错误两条中危缺陷，已修并补路由层/组件测试（`routers.channel-qq.test.ts`、`BotChannels.test.tsx`）。**真实 QQ 账号未验，🟡 不变**；企业微信不做 |
| C9.2 | OpenAI 兼容端点 | ✅ | `server/chat/service.ts`、`server/_core/api-keys.ts`、`server/routers-v6/api-keys.ts` | 提交 c5a0d80、73b3dcd；`server/db-api-keys.test.ts` 4 通过、`server/openai-compat.test.ts` 21 通过；迁移 `0083_api_keys` 四步与升级路径通过 |
| C9.3 | MCP 服务 | ✅ | `scripts/mcp-server.ts`、`server/db.ts` | 提交 e0644d0、8c853fa；`server/mcp/mcp.test.ts` 23 通过、`mcp.test.ts` 通过 |
| C9.4 | 工具调用 | ✅ | `server/llm/tools.ts`、`server/chat/persona-tools.ts`、`server/chat/checkin.ts` | 提交 2936e5a、774e50a、32ca485；`server/llm/providers/tools.test.ts` 13 通过、`server/llm/capabilities.test.ts` 5 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C9.5 | 分身包 | ✅ | `server/_core/bundle.ts`、`server/personas/bundle-route.ts`、`client/src/components/v6/PersonaBundle.tsx` | 提交 4a52323、a096901、fef535e；`server/_core/bundle.test.ts` 8 通过、`server/personas/bundle-route.test.ts` 13 通过 |
| C9.6 | 命令行 | ✅ | `scripts/mirrai.ts`、`scripts/eval-run.ts`、`scripts/backup.ts` | 提交 9f8d97d；`scripts/mirrai.test.ts` 17 通过、`mirrai.test.ts` 通过 |
| C9.7 | 插件系统与文档站 | ✅ | `server/routers-v6/plugins.ts`、`server/routers-v6/import.ts`、`client/src/components/v6/Plugins.tsx`、`server/channels/bridge.ts`、`server/chat/service.ts` | 提交 e5df625、a0e0161、c08a776（原实现）；阶段 1 `bb08a3eb`：插件消息复用通道名、来源写 `messages.metadata.pluginId`（不加枚举、无迁移），`bridge.test.ts` 14、`service.test.ts` 110 通过；`docs/plugins.md` 写明 |
| C9.8 | 群聊 | 🟡 | `client/src/pages/Group.tsx`、`client/src/components/v6/GroupRooms.tsx`、`client/src/components/v6/GroupChatSetting.tsx` | 提交 e201f1b、d13fdb0、65a5109（原实现）；阶段 1 `9ce3db1c`：用户决定群聊内容保持明文（偏差 645）、群聊不设每日条数上限（偏差 646），写进 `docs/encryption.md` 与发布说明；`server/db-groups.test.ts` 6 通过、`style-profile.test.ts` 通过；迁移 `0085_group_chat` 四步与升级路径通过 |

## WP16 安全与伦理

（共 5 条：✅ 5）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| C10.2 | 语义危机识别 | ✅ | `server/safety/crisis-indirect.ts`、`server/safety/crisis-semantic.ts`、`server/safety/crisis.ts` | 提交 af75aec、bbf04ad；`crisis-indirect.test.ts` 11 通过、`crisis-semantic.test.ts` 8 通过；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| C10.3 | 同意工具 | ✅ | `server/routers-v6/consent.ts`、`server/consent/purge.ts`、`server/chat/service.ts` | 提交 ef49f9c、8840df8、de777bc；`server/consent/purge-db.test.ts` 2 通过、`server/routers-v6/consent.test.ts` 10 通过；迁移 `0086_consent_removals` 四步与升级路径通过 |
| C10.5 | 深夜保护 | ✅ | `server/safety/usage-monitor.ts`、`server/chat/service.ts`、`client/src/pages/Chat.tsx` | 提交 1d93e00；`server/safety/usage-monitor.test.ts` 32 通过、`server/chat/service.test.ts` 100 通过 |
| C10.6 | 全局推断视图 | ✅ | `server/inference/list.ts`、`server/routers-v6/inference.ts`、`server/chat/generate.ts` | 提交 3a24703、6982579；`server/inference/list.test.ts` 9 通过、`server/routers-v6/inference.test.ts` 5 通过 |
| C10.7 | 重建标记 | ✅ | `server/records/provenance.ts`、`server/chat/service.ts`、`server/chat/reply-jobs.ts` | 提交 c95c483；`server/records/provenance.test.ts` 8 通过、`server/chat/service.test.ts` 103 通过 |

## WP17 模型层

（共 3 条：✅ 1 · ⛔ 2）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| B9.1 | 本地适配器 | ✅ | `server/adapter/`（dataset/data/dependencies/plan/manifest/export/train/training-config/inference/local-provider/routing）、`server/llm/fallback-provider.ts`、`scripts/adapter.ts` | 提交 baaf8ab（解锁检查，现为建议闸门）、`e92c30a2`、`46e4d686`、`344e3781`、`1b77cc0f`（训练配置/命令）、`2228abba`（推理加载/默认关路由/回退）、`3e4cf636`（CLI/文档）；`server/adapter/*.test.ts` 131 通过（+2 带库）、`fallback-provider.test.ts` 8、`scripts/adapter.test.ts` 4；临时库 `mirrai_v6_b9` 上用桩训练命令跑通 export→train→manifest（权重 sha256、数据集 sha256 一致），桩推理服务端到端验过「开关关→原模型 / 开→本地 3 次请求且带 `adapters` / 无适配器→原模型 / 本地不可达→回退原模型」；2026-11-28 补修 `aa83d370`：带图片的轮次直接走原模型（本地文本适配器 0 次调用，`fallback-provider` 8→11、`routing` 9→13，全套 763 文件 / 6697 用例）；2026-11-28 用户决定运行时模式后加 `7f69f65d`：语气参考模式 `MIRRAI_ADAPTER_VOICE`（默认关、推荐）——本地适配器只写一条语气示例进系统提示词、完整回复仍走强模型，替换模式与浅融合保留为备选（`voice-hint.test.ts` 16 等，全套 764 文件 / 6723 用例）；2026-11-28 再补 `2fad1393`：语气开关进分身设置页（`settings.adapterVoice`），本地适配器在首次导入/追加记录时流式读完整个记录并总结语气（`adapter-voice/<id>.json` 0600、记录版本变更后台刷新、加密账号跳过），每轮示例保留，两段都只是提示词里的语气参考、完整回复仍走强模型（`voice-profile.test.ts` 19 等，全套 765 文件 / 6747 用例）；2026-11-29 补跨平台的一键包：非 Apple 平台改走 HF PEFT（llama.cpp 上游移除 finetune），发布包带 `adapter-runtime`（固定 uv + Python 3.12.10 + CPU 训练/推理包 + 脚本），设置页三步（模型下载/训练/启用）、大陆与海外下载线路、NVIDIA/AMD 检测与可选加速安装；Windows 实机、真实下载、真实 GPU 安装与真实训练未验；随后又改成 4-bit QLoRA（bitsandbytes NF4 / MLX 4-bit 转换，训练与推理一致）并按显存档选 Qwen3-1.7B/4B（`platform` 8 / `runtime` 10 / `hardware` 8 / `mirrors` 6 / `model-download` 6 / `acceleration` 8 / `jobs` 5 / `quantize` 6 / `AdapterSettings` 3 等）；**没有下载模型、没有真正训练、没有权重、真实数据未用**，真实效果未量；2026-11-30 第六轮：按 `exec-v6-progress.md` 同步状态 🟡→✅ |
| B9.2 | 浅融合 | ⛔ | `server/adapter/fusion.ts`、`server/adapter/fusion-provider.ts` | 提交 `e92c30a2`、`46e4d686`、`8ad2f6e7`（运行时与重排）、`3e4cf636`；`fusion.test.ts` 13、`fusion-rerank.test.ts` 13、`fusion-provider.test.ts` 10 通过（bias 数学、混合/重排、采 3 条、无模型只采 1 条、失败交给回退）；`MIRRAI_ADAPTER_FUSION` 默认关、只有适配器开关开着才生效；**没有逐 token logits 后端、真实效果未量**（最小版是候选重排） 2026-12-01 第十六轮用户决定本阶段不做（⛔）：公开 API 只给 top-k logprobs、无完整 logits，目标用户几乎都用大模型 API；实现与测试保留、默认关 |
| B9.3 | logit_bias 与形状约束 | ⛔ | `shared/style-fingerprint.ts`、`server/llm/logit-bias.ts`、`server/chat/generate.ts` | 提交 8625738、c228021；`shared/style-fingerprint.test.ts` 通过、`server/llm/logit-bias.test.ts` 13 通过 2026-12-01 第十六轮用户决定本阶段不做（⛔）：MiniMax 忽略 logit_bias/grammar、OpenAI 仅部分 logit_bias 无 GBNF；实现与测试保留、默认关 |

## WP18 收尾

（共 5 条：✅ 5）

| 编号 | 一句话 | 状态 | 落点 | 验收依据 |
|---|---|---|---|---|
| P18.1 | 文档对齐 | ✅ | `README.md`、`README.en.md`、`.env.example`、`docs/roadmap-v6.md`、`scripts/check-doc-links.mjs` | 提交 395162f、36f4c68、1b1800e；`server/env-example.test.ts` 3 通过、`server/egress.test.ts` 5 通过；闸门七步全绿（725 文件 / 6080 用例 / 122 跳过） |
| P18.2 | 一次从头到尾的冒烟 | ✅ | `scripts/live-stub-model.mjs`、`docs/exec-v6-progress.md` | 草稿库 `mirrai_v6_p182` 上七步全走完；「晚安」桩请求 +0、第二分身记录 4904=4904；提交 5990358（只有批次日志） |
| P18.3 | 整体复验 | ✅ | `scripts/gate-all.mjs`、`docs/exec-v6-progress.md` | 干净树 `fd3cdd7` 上重跑：闸门七步、数据库四步（84 条迁移 / `--replay` / `--rollback 1`）、带库全量 725 文件 6081 用例 0 跳过、静态项全过；发现并修测试隔离问题（e198858）；提交 053f17f |
| P18.4 | 独立抽查 | ✅ | `docs/exec-v6-progress.md` | 2026-11-27 由独立验收会话完成：19 个工作包各抽 3 条（`sha256("exec-v6\|WP<n>\|<编号>")` 升序）+ 14 条必查，去重 66 条从头重跑全部通过；开工/收尾闸门 725 文件 6081 用例 122 跳过；无条目降级；4 条低影响跟进项同日修复（提交 738b228、02b25d6、b5e402d、da7ce1d，偏差 605–608）；名单、38 条抽样/必查集里的边界试验（B3.5 无记录，可核 37/38）与发现见进度文件批次日志 |
| P18.5 | 交接 | ✅ | `docs/releases/v1.4.0-draft.md`、`docs/exec-v6-progress.md` | 发布说明草稿、给用户的摘要（状态条数/未验证清单全文/待决定全文/核心命令）、最终确认；提交见进度表 P18.5 行 |

---

## 怎么读这张表 / 还有哪些没做

- 每行的「验收依据」只写提交号（最多 3 个）、最关键的测试文件与通过数、以及数据库迁移四步这类一句话。完整的证据、闸门数字与批次记录在 [`exec-v6-progress.md`](exec-v6-progress.md) 的进度表；两边冲突时以进度表为准。
- 「落点」取自每条建议的「做法」和进度表证据里出现的模块，只列 1–3 个最关键的，不是完整改动清单；测试文件放在「验收依据」里，不占落点。
- 🟡 的 89 条逐条缺什么、该跑哪条命令、谁来跑，在进度文件的「未验证清单」；本机为什么最高只能到 🟡，见上一节。
- **没有剩余待用户决定项**：2026-11-29 用户已对原来的 2 条拍板——偏差 610（`strip_period` 规则文字）、615（人脸扫描 40 张 + 界面说明）、642（地址命名建筑）同日改为规则收紧（命名建筑分支加从句黑名单，普通短句不再被吞，真地址仍整段脱敏；余量为楼名含黑名单词时只脱敏到门牌号）；626（服务端用户可见文案在 zh-Hant 下转繁体）、627（导入失败清理补真库用例）已修。详见进度文件「用户决定」与批次日志「修复会话 · 2026-11-29 · 第二轮」。A7、C8.3、C8.5、C9.7、C9.8 两条、C9.1（QQ 做、企业微信不做）、C8.8（手机原生外壳与系统推送：做，代码+文档+测试已交、真实构建/签名/真机未验）与 B9.1/B9.2（做；训练配置/命令、推理加载、默认关路由与回退、浅融合重排已实现并桩验收，🟡，真实训练与效果未量）已在 2026-11-28 由用户拍板，记录在进度文件的「用户决定（2026-11-28）」。
- 实现与手册不一致的地方在进度文件的「偏差表」（646 条：636 条历史 + 2026-11-28 新增 637–646）；影响大的几条按 P18.5 的摘要再列一次。
- WP18 的 P18.4（独立抽查）已在 2026-11-27 完成：不带实施上下文，按工作包各抽 3 条（SHA-256 种子）重新跑验收，并必查 A1、A2、A8、B1.1、B2.1、B2.2、B5.1、B5.2、C7.2、C8.3、C8.5、C8.11、C10.1、C10.3；去重后 66 条全部通过，没有条目降级，详细名单与逐条证据在进度文件的批次日志。P18.5 照 [`v1.3.0.md`](releases/v1.3.0.md) 的写法写了发布说明草稿，没改版本号、没打标签。
- 盲测记录按 [`baseline.md`](eval/baseline.md) 的约定；本阶段还没有真人被试做过盲测，「真人盲测命中率」这一项仍是未验证。
