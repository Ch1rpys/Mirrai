# AGENTS.md

Mirrai（「不在身边的时候，TA 还在这里」）：上传聊天记录、重建数字分身、再帮你好好告别的开源 AI 陪伴应用。本文件只保留在这个仓库里干活需要知道的最短信息；面向用户和自托管者的文档在 `docs/`。

**当前状态（2026-12-02）**：`v1.4.0` 已发布（GitHub Release 带 macOS dmg 与 Windows 安装包）；`package.json` 是 `1.4.0`；更新内容在 `docs/releases/v1.4.0.md`，还没完成、还在等真实条件的部分在 `docs/releases/undone-v1.4.0.md`。`docs/` 只放面向用户和自托管者的文档；不要再加开发过程记录、交接文档或 AI 任务笔记。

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

## 规则（每次都要遵守）

- 一个修复一个提交；用 `git add <具体文件>` 再 `git commit`，**不要** `git add -A`。
- **禁止** `git checkout -- .` / `git restore .`；只能对单个文件 `git checkout HEAD -- <file>`。
- 改了代码跑 `corepack pnpm gate`；改了数据库按「迁移四步 + 带库测试」复验；改了文档跑 `node scripts/check-doc-links.mjs`。
- 诚实：没验证的写「未验证」，不声称已上线/已修复；「已上线」需要部署或线上证据（本项目的文档站只在本地构建，从未部署）。
- 用 `docs/` 里已有的文档结构，不要往仓库里新加开发过程记录、交接文档或 AI 专用的任务笔记。
- 发布说明在 `docs/releases/v1.4.0.md`，未完成事项在 `docs/releases/undone-v1.4.0.md`。
