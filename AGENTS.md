# AGENTS.md

Mirrai（「不在身边的时候，TA 还在这里」）：上传聊天记录、重建数字分身、再帮你好好告别的开源 AI 陪伴应用。本文件是下一个在这个仓库里干活的 Agent 的入口；**当前状态以 `docs/exec-v6-progress.md` 为准**（本文件只做最短索引，2026-12-01 校对）。

## 怎么跑起来

- Node 24（`package.json` 要求 `>= 24`）；包管理器用 corepack：`corepack pnpm install`。
- 起开发：`cp .env.example .env`，填 `DATABASE_URL`、`JWT_SECRET`、至少一个 LLM provider 的 Key，`node scripts/migrate.mjs`，然后 `corepack pnpm dev`；生产用 `corepack pnpm build && corepack pnpm start`。
- 一键闸门（改完代码必跑）：`corepack pnpm gate`（七步：typecheck、全量测试、中文文案审计、fidelity 结构闸门、客户端构建、服务端打包、文档链接；skip-audit 与 i18n 在测试步里）。不要加 `--fast`，不要设 `DATABASE_URL`。
- 数据库测试：`DATABASE_URL=postgresql://ch1rpy@127.0.0.1:5432/<临时库> corepack pnpm vitest run --no-file-parallelism <文件>`（临时库，用完 `dropdb`；不要连 `mirrai_live` 做测试）。
- 迁移是手写的 `drizzle/NNNN_*.sql`（带 `-- mirrai: idempotent-migration` 和 `-- mirrai: down` 段），用 `node scripts/migrate.mjs`（`--replay` / `--rollback N` 复验）；**不要** `drizzle-kit push` 去删对象。

## 技术栈与约定

- `client/`：React 19 + Vite + Tailwind v4 + tRPC v11；`server/`：Express + tRPC + Drizzle/Postgres + Redis；`shared/`：前后端共用规则与 zh / en / zh-Hant 文案；`drizzle/`：schema 与手写迁移；`scripts/`：闸门、迁移、打包、语音运行时。
- 用户可见文案走 `copy(locale, key)`：新增 key 要三种语言都补，并且真的被读到；`server/i18n.test.ts` 扫裸中文（允许的字面量加 `// i18n:allow-input` 标记）。
- 加字段必须同时改 `drizzle/schema.ts` 和写一个新迁移；`server/schema-parity.test.ts`、`server/schema-coverage.test.ts` 会查。`pgEnum` 数组里的注释不能带双引号。
- 改了 `server/llm` / `server/db` 的导出，要同步改测试里的 `vi.mock(...)`；mock 的 LLM 返回 `{ text }` 而不是裸字符串。

## 当前状态（2026-12-01）

- `main` 与 `origin/main` 同步，工作区干净；最近一次功能提交是 `34a86b64`（之后是文档对齐提交，最新 HEAD 以 `git log -1` 为准）。CI / CodeQL / Semgrep 在具体提交上的记录见 `docs/exec-v6-progress.md` 顶部摘要与提交记录。
- 第六阶段 176 行：**✅160 · 🟡14 · ⛔2 · 🔒0 · ⬜0**（164 条建议：148 ✅ / 14 🟡 / 2 ⛔）。**没有剩余工程待办**：所有机器/AI 判官能完成的条目已收口。
- 14 条 🟡 全部是外部资源/已接受决策项：B2.3、B3.5/B3.6、B5.8、B6.1/B6.4、B7.7、B7.14、C2.8、C4.6、C8.8、C8.9、C9.1、C9.8。逐条缺什么、该跑什么命令、谁来跑，见 `docs/exec-v6-progress.md` 的「未验证清单」。
- 2 条 ⛔：B9.2 浅融合、B9.3 logit_bias/形状约束。用户 2026-12-01 决定本阶段不做（公开 API 只给 top-k logprobs、无完整 logits/GBNF）；实现保留、默认关。
- B7.7 音色克隆（用户 2026-12-01 重开，只克隆声音、不做脸）：本机 Qwen3-TTS 0.6B 零样本 + 云端 MiniMax 已落地并真实跑过；仍缺真实用户外部 voice_id、Windows/Linux 运行时与安装包、真人盲评。
- 下一步：没有代码可修；继续只能做外部资源验收（需要用户提供真实账号/设备/持证咨询师/真人听评）或用户新指定的问题。**不要把桩模型/模拟结果写成真实验收。**

## 规则（每次都要遵守）

- 一个修复一个提交；用 `git add <具体文件>` 再 `git commit`，**不要** `git add -A`。
- **禁止** `git checkout -- .` / `git restore .`；只能对单个文件 `git checkout HEAD -- <file>`。
- 改了代码跑 `corepack pnpm gate`；改了数据库按「迁移四步 + 带库测试」复验；改了文档跑 `node scripts/check-doc-links.mjs`。
- 诚实：没验证的写「未验证」，不声称已上线/已修复；「已上线」需要部署或线上证据（本项目的文档站只在本地构建，从未部署）。
- 三份定稿文档默认只读：`docs/exec-v6.md`（施工手册）、`docs/exec-v6-acceptance-2026-11-27.md`（验收报告）、`docs/ideas-v6.md`（建议池）。2026-12-02 用户批准做过一次性状态同步（B7.7 重开、B9 状态），之后仍按只读处理，要改先问。
- 交接入口：`docs/HANDOFF.md`；状态源：`docs/exec-v6-progress.md`；工作包视图：`docs/roadmap-v6.md`；实机验证环境与命令在 `docs/HANDOFF.md`。
