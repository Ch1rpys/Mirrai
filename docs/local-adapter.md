# 本地适配器与浅融合（B9.1 / B9.2）

> **状态：⬜ 资源阻塞。** 2026-11-28 用户决定「本地适配器与浅融合要做」，本轮把**不需要训练的部分**做完了：训练集切分、训练计划与依赖清单、适配器清单、浅融合（B9.2）的 logits 接口、CLI、文档与测试。同一天的第二轮决定**只批准安装训练依赖**，所以本机已经用独立 venv 装好了 `mlx-lm` 等（版本见第三节，`pnpm adapter status` 已识别 MLX 路线），但**没有下载任何模型、没有训练任何东西**（用户明确不批准这两步）；`mirrai_live` 里的真实记录不能被开发会话读写，真实效果要用你自己的数据在你的机器上量。这件事因此仍是「待用户决定（资源阻塞）」——下载模型、训练、真实数据评估是剩下的批准与执行步骤。**不要把它当成已经完成**：没有权重、没有训练、没有在真实数据上量过。

## 一、这是什么

来自 `ideas-v6.md` 的两条建议（v5 起一直 🔒）：

- **B9.1 本地适配器。** 形状是 QLoRA：Apple Silicon 上用 [MLX](https://github.com/ml-explore/mlx)（`mlx-lm`），其他平台用 llama.cpp 系。训练对是「上下文窗口 → TA 的整段连发」，留出句不进训练，B2.5 的负例对做对比。它和 B2.4 配合：强模型管内容，适配器只管声音。落点：`server/adapter/`。
- **B9.2 浅融合。** 本地推理拿得到每个 token 的 logits 时，把 TA 自己的字 n-gram 模型接成 logits processor，在每个 token 上加权。它只对能导出 logits 的本地后端成立（`llama.cpp`、`mlx`）；Ollama 的 API 只回文本，不支持；云端 provider 的 logits 拿不到，也不应该拿。

## 二、这一轮交付了什么（可机器验收的部分）

| 部分 | 文件 | 说明 |
|---|---|---|
| 训练集切分 | `server/adapter/dataset.ts` | 上下文 → 整段连发；留出句（`eval_cases` 的 `expected`）按内容与 record id 双重排除；含留出句的整段连发整段丢弃；媒体/空行不算；长句直接丢弃而不截断；确定性排序与上限；偏好对（A/B 二选一、用户写的 rewrite）单独收集 |
| 数据读取 | `server/adapter/data.ts` | 只读 `collected_messages`、`eval_cases`、`fidelity_pairs`、`fidelity_feedback`；rewrite 的负例是用户标「不像」的原句；record 被清掉时跳过而不是猜 |
| 依赖清单 | `server/adapter/dependencies.ts` | 逐项列出名称、用途、许可证、估计体积、为什么需要；只读探测本机（`python3 --version`、import、PATH 查找），**app 本身不安装、不下载**；解释器按 `MIRRAI_ADAPTER_PYTHON` → `~/.mirrai-adapter/bin/python3` → PATH 解析，venv 装好后不用激活也能被认出 |
| 训练计划 | `server/adapter/plan.ts` | 就绪与否、阻塞项（依赖/批准/基础模型/数据量/切不出对）、步数与 token 估算；步数上限 400 |
| 适配器清单 | `server/adapter/manifest.ts` | 权重放在数据目录 `adapters/<personaId>/`（不进仓库、不进数据库）；清单记录基础模型、数据集 sha256、权重文件与 sha256；坏清单/权重被改/路径越界一律读成「没有适配器」 |
| 训练命令的闸门 | `server/adapter/train.ts` | 计划不 ready、没批准、命令不是该引擎的入口、数据集不在 → 不启动；成功后把权重与清单放在一起；失败或不产出权重 → **不写清单** |
| 浅融合接口 | `server/adapter/fusion.ts` | 候选字集、按 TA n-gram 模型算每个候选的 bias（softmax 后减去均匀分布、按权重缩放、双向 clamp）、把 bias 加到 logits；默认关；后端能力表（`llama.cpp`/`mlx` 支持，Ollama 不支持） |
| 导出 | `server/adapter/export.ts` | 训练命令读的 JSONL（chat 格式）、偏好对 JSONL、`plan.json`（只含数字与依赖，不含记录原文） |
| CLI | `scripts/adapter.ts`，`package.json` 的 `adapter` | `status` / `plan` / `export` / `train` 四个子命令，见下 |
| 测试 | `server/adapter/*.test.ts`、`scripts/adapter.test.ts` | 数据集规则、留出句排除、依赖探测（注入 probe，不装任何东西）、计划 blocker、清单与篡改检测、训练闸门与失败不留半份清单、浅融合数学、CLI 参数；DB 读取有一个带库用例 |

**刻意没做**：没有 `pip install`、没有下载模型权重、没有新增 npm 依赖、没有训练脚本的可执行后端、没有把 B9.2 接进任何 provider（没有本地 logits 后端）。`server/eval/unlock-check.ts` 仍然是训练前的建议闸门；它不再代表「锁着」，但它的四条件是决定要不要训练的依据。

## 三、依赖清单（需要你批准）

这些包**都不在**手册 §1.3 的依赖白名单内（白名单只有 fflate、exifr、web-push、nodemailer、@modelcontextprotocol/sdk、@simplewebauthn/*、js-tiktoken、opencc-js、leaflet、@vladmandic/face-api、vitepress），所以应用没有把它们放进 `package.json`，也不会在启动时 import；它们只在一个**独立的 Python venv**（`~/.mirrai-adapter`）里，供 `pnpm adapter` 在本机使用。安装已经由你 2026-11-28 第二轮批准，版本以实际安装为准；清单以 `server/adapter/dependencies.ts` 为准，`pnpm adapter status` 会实时探测。

| 包/工具 | 类型 | 用途 | 许可证 | 本机状态 |
|---|---|---|---|---|
| `mlx-lm` 0.32.2 | Python 模块 | Apple Silicon 上的 QLoRA 微调与本地推理（推荐路线） | MIT（安装的 METADATA 与官方 PyPI JSON 都是 MIT） | **已安装**（venv，Python 3.12.14；import 通过） |
| `mlx` 0.32.5 | Python 模块 | mlx-lm 的底层数组/Metal 运行时 | MIT | **已安装**（venv；`mlx-metal 0.32.5` 随它安装） |
| `transformers` 5.24.1 | Python 模块 | 读本机 instruct 模型的 tokenizer 与权重配置 | Apache-2.0 | **已安装**（venv；import 时提示没有 PyTorch，属预期，Apple Silicon 路线不需要） |
| `datasets` 5.2.0 | Python 模块 | 读 JSONL（可选；mlx-lm 也能直接读） | Apache-2.0 | **已安装**（`mlx-lm[train]` 的 extra） |
| `peft` | Python 模块 | 非 MLX 路线的 LoRA/QLoRA 适配层 | Apache-2.0 | 未安装（Apple Silicon 路线不需要） |
| `torch` | Python 模块 | 非 Apple 平台的训练后端 | BSD-3-Clause | 未安装（Apple Silicon 路线不需要；体积大） |
| `llama.cpp`（`llama-finetune` / `llama-server`） | 二进制 | 非 Apple 平台的 QLoRA 训练与本地推理；B9.2 需要它能导出 logits | MIT | 未安装（Apple Silicon 路线不需要） |

实际 venv 体积 **602 MB**（含 `mlx` 255 MB / `transformers` 59 MB / `mlx_lm` 2.9 MB / `datasets` 5.1 MB 等）；体积数字来自本机 `du -sh`，不是估计。`mlx-metal` 是 `mlx` 的自带后端，不需要单独批准。

**安装源（诚实记录）**：本机到官方 PyPI 的下载被限速到约 10 KB/s（`pypi.org/simple/mlx/` 60 秒只传了 373 KB，官方 `files.pythonhosted.org` 同样约 8 KB/s），装完这套依赖会需要数小时；因此这次经你批准安装时使用了清华 TUNA 的 PyPI 镜像（`https://pypi.tuna.tsinghua.edu.cn/simple`，UV 安装，2026-11-28）。镜像只用来取与 PyPI 同名的包；`mlx-lm 0.32.2` 的 MIT 许可证与版本用**官方 pypi.org 的 JSON** 交叉核对过，安装后用 `import` 与实际版本号验证。没有从任何来源不明的站点下载，也没有让包执行构建脚本以外的动作。

许可证来自安装包的 METADATA 与官方 PyPI JSON（`License-Expression: MIT` / `License: Apache-2.0`）；未逐字复核每个依赖的 LICENSE 文件。

**安装（已完成，2026-11-28 第二轮批准）**：本机用独立 venv，没有改动系统 Python，也没有把包写进 `package.json`：

```bash
/opt/homebrew/bin/python3.12 -m venv ~/.mirrai-adapter
uv pip install --python ~/.mirrai-adapter/bin/python \
  --index-url https://pypi.tuna.tsinghua.edu.cn/simple "mlx-lm[train]"
```

装完的验证（实际跑过）：

```bash
~/.mirrai-adapter/bin/python -c "import mlx, mlx_lm, transformers, datasets; ..."
# mlx 0.32.5 / mlx_lm 0.32.2 / transformers 5.24.1 / datasets 5.2.0
node node_modules/tsx/dist/cli.mjs scripts/adapter.ts status
# Python 3.12.14（/Users/ch1rpy/.mirrai-adapter/bin/python3）
# MLX 路线：可以
# llama.cpp 路线：还不行（缺 peft、torch、llama-finetune）
# 训练依赖批准：未批准
```

**训练还没有被批准**：用户第二轮只批准安装依赖，没有批准下载模型或训练。`MIRRAI_ADAPTER_TRAINING_APPROVED` 仍未设置，`pnpm adapter train` 会继续拒绝启动。等你想继续训练时，需要先明确批准「下载一个本机 instruct 模型 + 用夹具或你的真实数据跑一次训练」，再设置：

```bash
export MIRRAI_ADAPTER_TRAINING_APPROVED=yes
```

安装源与版本见上一节；`mlx-lm` 需要 Python ≥ 3.11，本机系统 Python 3.9.6 不能用，这也是为什么用 `~/.mirrai-adapter` 的独立 3.12 venv。

**硬件**：QLoRA 训练一个 7B 级别的 instruct 模型，建议 ≥ 32 GB 统一内存（Apple Silicon）或 ≥ 16 GB 显存的 NVIDIA GPU。这台开发机是 Apple M5 Max / 128 GB / 磁盘剩 3.1 TB，硬件够；**它缺的是已批准的依赖和真实数据**——所以状态是资源阻塞，不是硬件不够。

## 四、怎么用

```bash
# 1. 看本机环境、某个分身有没有适配器
pnpm adapter status --persona <id>

# 2. 只读地切一份训练集，打印示例数/步数/token 估算/依赖清单/阻塞项
pnpm adapter plan --persona <id> --user <id> --engine mlx --base-model <本机 instruct 模型>

# 3. 导出训练命令要读的文件（train.jsonl / preferences.jsonl / plan.json）
pnpm adapter export --persona <id> --user <id> --out /tmp/mirrai-adapter \
  --engine mlx --base-model <本机 instruct 模型>

# 4. 写一个训练命令文件（示例，按你的环境改），然后跑
cat > /tmp/mirrai-adapter/command.json <<'JSON'
{
  "command": "python3",
  "args": ["-m", "mlx_lm.lora",
           "--model", "<本机 instruct 模型路径>",
           "--train", "--data", "/tmp/mirrai-adapter",
           "--adapter-path", "/tmp/mirrai-adapter/adapter",
           "--iters", "300", "--batch-size", "2"],
  "artifacts": ["adapters.safetensors"]
}
JSON
MIRRAI_ADAPTER_TRAINING_APPROVED=yes \
  pnpm adapter train --persona <id> --user <id> --out /tmp/mirrai-adapter \
  --base-model <本机 instruct 模型> --command /tmp/mirrai-adapter/command.json
```

成功的标志：`/tmp/mirrai-adapter/adapter.json`（在数据目录的 `adapters/<personaId>/` 下）写出，权重文件的 sha256 在清单里；`pnpm adapter status --persona <id>` 显示「已有适配器」。失败时**不会**留下清单——半份适配器不会被当成可用。

## 五、数据从哪来、到哪去

- 只读你**自己导入**的记录（`collected_messages`）；留出句（`eval_cases` 里将来要考的句子）不进训练；A/B 选择与 rewrite 是你自己在这个应用里做过的选择。
- 训练集写到 `--out` 指定的本机目录；`plan.json` 只含数字与依赖名，不含记录原文。
- 训练命令在这台机器上跑；**没有新增出站请求**，没有把记录发给任何服务。本轮安装依赖时只访问了 PyPI 镜像（见第三节），**没有下载模型权重**；将来下载模型是 `mlx-lm` 的行为，需要你单独批准。
- 适配器权重放在数据目录 `adapters/<personaId>/`，不进仓库、不进数据库；删账号时权重目录不在数据库清理范围内（个人数据目录由你自己管理），这一点写在文档而不是承诺自动清理。

## 六、还没有验的（要你或后续会话来验）

- **没有训练过任何东西**：依赖已经装好（MLX 路线可探测），但没有下载任何模型、没有权重、没有训练耗时/内存/损失/效果数字；训练与模型下载仍需要你的明确批准。
- **没有在真实数据上量过「更像」**：训练前用 `pnpm eval -- --persona <id> --user <id> --save` 存一次基线，训练后用同一套题 `--compare` / `--gate`；盲测命中率和判别器 AUC 要看真实的人。
- **B9.2 没有接进任何推理路径**：mlx 包已装（mlx-lm 0.32.2 等），但还没有把 logits 接进任何推理路径；`llama.cpp` 没有安装。`server/adapter/fusion.ts` 只有经过测试的纯函数接口，等后端接线后再量。
- **没有界面**：没有「训练」按钮，也没有适配器状态页；CLI 是这一阶段的入口。
- **没有删权重的入口**：`adapters/<personaId>/` 由你自己删；以后可以加 `pnpm adapter remove`。
- **真实数据是资源阻塞的另一半**：开发会话不碰 `mirrai_live`；你需要在你的机器上用一个真实分身跑（数据条件见 `pnpm adapter plan`，v5 要求 TA 的文本行约 ≥ 1000 行）。

验的顺序：`pnpm adapter status`（依赖）→ `pnpm adapter plan`（数据/计划）→ `pnpm adapter export`（切分正确、留出句没进训练）→ 安装依赖并批准 → `pnpm adapter train`（训练完成、清单与哈希）→ 在真实分身上 `pnpm eval --compare` / 盲测。每一步把结果写回进度文件的未验证清单；在那之前 B9.1/B9.2 保持 ⬜。
