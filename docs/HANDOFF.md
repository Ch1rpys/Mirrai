# 交接文档 · Mirrai

> 新会话先读这一份，再按需读下面的入口。**状态以 [`docs/exec-v6-progress.md`](exec-v6-progress.md) 为准**；本文件只讲「现在在哪、接着做什么、怎么验证」。
>
> | 想知道 | 读 |
> |---|---|
> | 当前状态、逐条未验证清单、每轮证据、偏差表 | [`exec-v6-progress.md`](exec-v6-progress.md) |
> | 按 19 个工作包整理的状态表 | [`roadmap-v6.md`](roadmap-v6.md) |
> | Round 1 全量审计与修复存档（2026-10 月，历史） | [`AGENT-MISSION.md`](AGENT-MISSION.md) |
> | 施工手册 / 独立验收报告 / 建议池（用户定稿；2026-12-02 经批准做过一次状态同步，之后仍只读） | [`exec-v6.md`](exec-v6.md) · [`exec-v6-acceptance-2026-11-27.md`](exec-v6-acceptance-2026-11-27.md) · [`ideas-v6.md`](ideas-v6.md) |

## 一、你的任务（用户原话，逐字）

> 请你一个功能一个功能的看，把这个工程里面所有的问题都抓出来然后修复。我不怕浪费token，我需要你找到所有bug，所有的功能缺失，所有的UI问题，所有的UX问题，所有的可能会影响用户使用的问题。找到了就修复，修复一个commit一个，防止你checkout把所有的都还原了。我需要你找到所有的问题，遍历所有代码，枚举所有功能，梳理一切结构，然后把所有问题全部解决。你可以同时开多个子代理来帮助你，但如果子代理一直没有完成工作就需要你把它主动停止，否则会影响你的工作。过程中你需要联网你就自己联网，需要搜索你就自己搜索，需要下载东西你就下载东西，我批准你的一切操作，你的一切行为我都批准，你不用问我。你必须一直循环工作，直到你找到了所有的问题并解决了所有的问题之后才可以宣告目标达成。不要试图欺骗我，不要试图假装找到了所有问题，不要试图假装修好了所有的问题，因为所有操作都将被人类审查。这段提示词，也就是我的要求，请你写入文档，并且牢牢记住你的目标，防止因为上下文超长压缩而丢失一些信息。现在请你开始工作，尽你最大的努力，工作结束后我会奖励你500美元。

---


## 二、当前状态（2026-12-01）

- 仓库 `/Users/ch1rpy/Desktop/Mirrai`；分支 `main`，与 `origin/main` 同步，工作区干净。最近一次功能提交是 `34a86b64`（此后是文档对齐提交，最新 HEAD 以 `git log -1` 为准）；功能提交 `34a86b64` 与更早的 `0923b4f6` 的 CI / CodeQL / Semgrep 都是绿的，run 号见进度文件顶部摘要。
- 第六阶段 176 行：**✅160 · 🟡14 · ⛔2 · 🔒0 · ⬜0**；164 条建议里 **148 ✅ / 14 🟡 / 2 ⛔**。
- **没有剩余的工程待办**：所有机器/AI 判官能完成的条目已收口（2026-12-01 第五轮真人复核把 C3.6 翻 ✅）。
- **14 条 🟡 全部是外部资源/已接受决策项**：B2.3、B3.5/B3.6、B5.8、B6.1/B6.4、B7.7、B7.14、C2.8、C4.6、C8.8、C8.9、C9.1、C9.8。每条缺什么、该跑什么命令、谁来跑，见进度文件「未验证清单（2026-12-01 第十七轮后）」。
- **2 条 ⛔**：B9.2 浅融合、B9.3 logit_bias/形状约束。用户 2026-12-01 决定本阶段不做（公开 API 只给 top-k logprobs、无完整 logits/GBNF，目标用户几乎都用大模型 API）；实现保留、默认关、测试继续维护。
- **B7.7 音色克隆**（用户 2026-12-01 重开；只克隆声音、不做脸）：本机 Qwen3-TTS 0.6B 零样本（Apple MLX 2.13–2.18 秒/句、SIM 0.87–0.91；其他平台 PyTorch 兜底）+ 云端 MiniMax（默认外部 voice_id、参考音不经 Mirrai；便利复刻真跑通 10.3s、¥9.9、测试音色已删）。只在用户打开「发语音条聊天」时使用，气泡标注「AI 合成 · 复刻自录音」。仍缺：真实用户外部 voice_id、Windows/Linux 运行时与安装包、真人盲评。
- 最近一次机器验证（2026-12-01/02，文档对齐与定稿文档状态同步后重跑）：`corepack pnpm gate` exit 0 / 七步全过 / 802 文件（775 passed | 27 skipped）/ 7665 用例（7519 passed | 146 skipped）/ doc-links 全解析（49 个文件；链接数随文档增补变化，最新以 `node scripts/check-doc-links.mjs` 输出为准）；带库测试 38 文件 / 303 用例 / 0 跳过；迁移 0089（journal 87、表 63 / 列 662，迁移 / replay / 回滚 0089 / 装回四步通过）。


## 三、实机验证环境（改完服务端要重启再验）

| 项 | 值 |
|---|---|
| 数据库 | `postgresql://ch1rpy@localhost:5432/mirrai_live`（已存在；2026-12-01 快照：测试账号 `testuser` / `testpassword`、42 个用户、3 个「小A」分身） |
| 服务端口 | **3111** |
| 环境变量 | `JWT_SECRET`（64 位十六进制）、`UPLOAD_DIR=/tmp/mirrai_uploads`、`MIRRAI_BOOTSTRAP_ADMIN=manual` |
| 用户 1 | `testuser`；时区 `America/New_York` |
| 登录 | `POST /api/auth/login`（**不是** tRPC），cookie 存 `/tmp/mirrai_cookies.txt` |
| tRPC 查询 | `GET /api/trpc/<proc>?input=<urlencoded {"json":{…}}>` |
| 日志 | `/tmp/mirrai_server.log` |

```bash
cd /Users/ch1rpy/Desktop/Mirrai
node node_modules/esbuild/bin/esbuild server/_core/index.ts --platform=node \
  --packages=external --bundle --format=esm --outdir=dist
pkill -f "node dist/index.js"; sleep 1
DATABASE_URL=postgresql://ch1rpy@localhost:5432/mirrai_live \
JWT_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef \
UPLOAD_DIR=/tmp/mirrai_uploads MIRRAI_BOOTSTRAP_ADMIN=manual PORT=3111 \
nohup node dist/index.js > /tmp/mirrai_server.log 2>&1 &
```

---


## 四、接着做什么

1. **没有代码可修。** 继续这个任务只能做外部资源验收（需要用户提供真实账号 / 设备 / 持证咨询师 / 真人听评，或 Windows/Linux 打包机器），或者等用户指出新问题。
2. 做外部验收前先确认资源真的具备；**不要把桩模型、模拟器、自测结果写成真实验收**。进度文件每条都写了该跑的命令与执行者。
3. 如果用户提出新需求：按下面的硬约束与验证流程做，一个修复一个提交，不伪造完成状态。


## 五、硬约束

| 约束 | 说明 |
|---|---|
| 一个修复一个提交 | `git add <具体文件>` 后 `git commit`，不要 `git add -A` |
| **禁止** `git checkout -- .` / `git restore .` | 会把整个工作区还原掉；只允许针对单个文件 `git checkout HEAD -- <file>` |
| 诚实 | 不许假装修好了；修不好就写「已知未修 + 原因」，没验证的写「未验证」 |
| 必须验证 | 改代码跑 `corepack pnpm gate`；改 DB 跑「迁移四步 + 带库测试」；改文档跑 `node scripts/check-doc-links.mjs` |
| 只读文档 | `docs/exec-v6.md`、`docs/exec-v6-acceptance-2026-11-27.md`、`docs/ideas-v6.md` 是用户定稿输入，默认**不要编辑**；2026-12-02 用户批准过一次状态同步，之后仍要改先问 |
| 不声称上线 | 文档站只在本地构建、从未部署；「已上线」要有部署或线上证据 |
| 子代理 | 可以开；卡住不动的要主动停掉，否则占资源 |

---


## 六、仓库与工具链（照抄即可用）

- 栈：React 19 + Vite + tRPC v11 + Tailwind v4（前端）；Express + tRPC + Drizzle/Postgres + Redis（后端）；`shared/` 是前后端共用的规则与文案。
- **Node 用 24**（本机 v24.14.1；`package.json` 要求 `>= 24`），包管理器用 corepack：`corepack pnpm`。

```bash
# 一条命令的七步闸门（不用 --fast，不带 DATABASE_URL）
corepack pnpm gate

# 单独跑时用这些（等价于闸门的各步）
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run --reporter=dot
node node_modules/vite/bin/vite.js build
node node_modules/esbuild/bin/esbuild server/_core/index.ts --platform=node \
  --packages=external --bundle --format=esm --outdir=dist
node scripts/check-doc-links.mjs

# 带库测试（临时库，顺序跑；用完 dropdb）
DATABASE_URL=postgresql://ch1rpy@127.0.0.1:5432/<临时库> \
  corepack pnpm vitest run --no-file-parallelism <测试文件...>
```

- **迁移**：新字段必须同时改 `drizzle/schema.ts` **和**写手写迁移 `drizzle/00XX_*.sql`（带 `-- mirrai: idempotent-migration` 与 `-- mirrai: down` 段）。`node scripts/migrate.mjs` 应用；`--replay` 重放全部 up 验幂等；`--rollback N` 回退。**不要** `drizzle-kit push`（会删掉只在迁移里的对象）。`server/schema-parity.test.ts`、`server/schema-coverage.test.ts` 会查。
- **文案**：`copy(locale, key)`；客户端字典 key 类型来自 `client/src/i18n/zh.ts`，新增 key 三语言（zh / en / zh-Hant）都要有而且必须真的被读到。`server/i18n.test.ts` 扫裸中文（允许的输入字面量加 `// i18n:allow-input`，标记必须在**前一行**）。
- **测试 mock**：改了 `server/llm` / `server/db` 的导出，同步改测试里的 `vi.mock(...)`；LLM mock 返回 `{ text }` 而不是裸字符串。
- ⚠️ 历史教训：`pnpm check` 的输出曾被 `| grep "error TS"` 吞掉，类型检查很久没真跑过。现在用上面的命令并读完整输出。

---


## 七、已知边界（不要假装修好了）

- **桌面端（macOS/Windows）不自带 Python** → 采集器和「写技能包」在桌面端会失败；Docker 镜像已装 Python3（`server/packaging.test.ts` 有守卫）。彻底解决要打包 Python 运行时（PyInstaller 之类），**尚未做**。
- **出站**：所有联网出口登记在 [`docs/egress.md`](egress.md)（LLM provider、MiniMax 语音、微信/飞书、推送、地图、TTS 等），`server/egress.test.ts` 守着「新增出站不登记就红」。文档站本地构建，从未部署。
- **危机热线号码**已逐条核对来源、由测试钉住（A9），没有对外宣称过「已由真人复核」；上线前仍应人工复核一次（清单会变）。
- **B7.7 本机复现环境**（不在仓库）：`~/.mirrai-voice`（PyTorch/MLX venv）、`~/.mirrai-gsv`（GPT-SoVITS 对照）、`/tmp/qwen3tts-src`、`/tmp/voice-e2e`（参考音与输出）。这些是复现用资产，不是项目文档。
