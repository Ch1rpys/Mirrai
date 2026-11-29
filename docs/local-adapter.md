# 本地适配器与浅融合（B9.1 / B9.2）

> **状态：🟡 机器验收通过、真实效果未量。** 2026-11-28 用户决定「本地适配器与浅融合要做」。这一版把 B9.1/B9.2 的**全部代码路径**做完了，并用桩模型/桩训练命令把整条链路机器验收了一遍：
>
> - **训练侧**：训练集切分、训练计划、依赖清单、适配器清单、**mlx-lm 训练配置与命令文件生成**、`pnpm adapter`（`status` / `plan` / `export` / `train`）；`export` 写出 `mlx_lora_config.yaml` 与 `train-command.json`，`train` 跑它们。
> - **推理侧**：**加载**（校验清单与权重、解析本机服务地址、给出启动本地服务的命令）；**语气参考模式**（在分身设置页打开，默认关；本地适配器先从 TA 的全部记录里总结说话方式并在首次导入/每次追加记录时刷新，再在每轮写一条语气示例，两者都放进系统提示词，**完整回复仍由设置里的强模型生成**；本地失败/超时就不加这一段）；**替换模式**（`MIRRAI_ADAPTER_INFERENCE`，默认关；整个回复交给本地适配器模型，**任何失败回退原模型**）；**浅融合**（`MIRRAI_ADAPTER_FUSION`，默认关，只作用于替换模式；最小版本＝本地模型写 3 条候选、用 TA 自己的字 n-gram 模型重排）。
> - **2026-11-29 补充（用户要求跨平台 + 一键包）**：非 Apple 平台不再走 llama.cpp（上游已移除 `finetune`，官方提交 be6d7c07d / PR #8669），改用 **HF PEFT**（torch + transformers + peft）训练、自带 `serve_peft.py` 推理；发布包（Windows zip/安装包、macOS dmg）新增 `adapter-runtime`：固定版本的 uv、Python 3.12.10、CPU 版训练推理包、两个 Python 脚本；设置页新增「本地适配器」三步（下载模型 / 训练 / 启用），含下载线路（中国大陆镜像或海外官方源）、NVIDIA/AMD 显卡检测与可选加速安装、后台任务进度与取消。**Windows/macOS 的真实构建、真实运行、真实模型下载与 GPU 安装都还没有在这台 Mac 上验过**（见第六节），但代码、构建脚本、dry-run 与单测都在。
>
> - **没有做的**：没有下载任何模型、**没有真正训练过**、没有权重、没有在真实数据上量过效果；也没有在 Windows 实机上跑过一键包。真实训练需要你批准下载模型并运行，真实效果需要你自己的记录和认识 TA 的人。
>
> 机器验收的边界写在第六节：桩训练命令写出来的 20 字节「权重」不是模型，桩推理服务返回的固定句子不是效果。**不要把这一版的 🟡 读成「已经能用」**——它是「代码完整、测试与桩验收都过，真实数字未量」。

## 一、这是什么

来自 `ideas-v6.md` 的两条建议（v5 起一直 🔒，2026-11-28 用户决定要做）：

- **B9.1 本地适配器。** QLoRA：Apple Silicon 上用 [MLX](https://github.com/ml-explore/mlx)（`mlx-lm`）；其他平台用 **HF PEFT**（torch + transformers + peft）训练、用自带的 `scripts/adapter/serve_peft.py` 推理——原来的 llama.cpp 训练路线已随上游移除 `finetune` 不可用（[be6d7c07d](https://github.com/ggml-org/llama.cpp/commit/be6d7c079173d941b4f784500f9148f46cec2724)，PR #8669）；旧的 `llama.cpp` 引擎只保留读已有清单。训练对是「上下文窗口 → TA 的整段连发」，留出句不进训练，B2.5 的负例对做对比。它和 B2.4 配合：强模型管内容，适配器只管声音。落点：`server/adapter/`。**两种运行时**：① **语气参考模式**（在分身的设置页打开「让本地适配器只参考语气」，推荐）——本地适配器先从 TA 的记录里总结说话方式（首次导入与每次追加记录时在后台刷新），再在每轮写一条语气示例，两者都放进系统提示词的围栏里，**完整回复仍由设置里的强模型生成**；② **替换模式**（`MIRRAI_ADAPTER_INFERENCE=on`，上一版的最小实现，保留作备选）——这个分身的整个回复由本地适配器模型生成，失败回退原模型。两者默认关、可同时配置但以语气参考模式为准。训练数据本身**只包含文字**（媒体行不进训练，见第五节）。
- **B9.2 浅融合。** 完整形态是逐 token 的 logits processor：把 TA 自己的字 n-gram 模型接成处理器，在每个 token 上加权。**这需要本地后端交出每个 token 的 logits**。这一版能接的本地服务是 mlx-lm 的 OpenAI 兼容服务器，它只回文本（`mlx_lm/server.py` 的 `/v1/chat/completions` 不回 logits）——所以按用户批准的「混合/重排最小版本」落地：本地模型写几条候选，n-gram 模型重排。逐 token 的纯函数接口（`fusionBias` + `applyFusionBias`）保留并有测试，等一个能导出 logits 的后端时接上即可。

## 二、这一版交付了什么（逐文件）

| 部分 | 文件 | 说明 |
|---|---|---|
| 训练集切分 | `server/adapter/dataset.ts` | 上下文 → 整段连发；留出句（`eval_cases` 的 `expected`）按内容与 record id 双重排除；含留出句的整段连发整段丢弃；媒体/空行不算；长句直接丢弃而不截断；确定性排序与上限；偏好对（A/B 二选一、用户写的 rewrite）单独收集 |
| 数据读取 | `server/adapter/data.ts` | 只读 `collected_messages`、`eval_cases`、`fidelity_pairs`、`fidelity_feedback`；rewrite 的负例是用户标「不像」的原句；record 被清掉时跳过而不是猜 |
| 依赖清单 | `server/adapter/dependencies.ts` | 逐项列出名称、用途、许可证、估计体积、为什么需要；只读探测本机（`python3 --version`、import、PATH 查找），**app 本身不安装、不下载**；解释器按 `MIRRAI_ADAPTER_PYTHON` → `~/.mirrai-adapter/bin/python3` → PATH 解析 |
| 训练计划 | `server/adapter/plan.ts` | 就绪与否、阻塞项（依赖/批准/基础模型/数据量/切不出对）、步数与 token 估算；步数上限 400 |
| **训练配置与命令** | `server/adapter/training-config.ts` | 生成 `mlx_lm.lora --config` 读的 YAML（键按已安装的 mlx-lm 0.32.2 的 `CONFIG_DEFAULTS` 与 `mlx_lm/tuner/datasets.py` 核对过：`model` / `train` / `data` / `adapter_path` / `iters` / `batch_size` / `num_layers` / `learning_rate` / `seed` / `max_seq_length` / `grad_checkpoint` / `save_every` / `steps_per_report` / `steps_per_eval` / `val_batches` / `lora_parameters`）与 `train-command.json`；只含路径、数字与开关，确定性、可 diff；字符串按 JSON 引号输出，路径里的 `:`/`#`/空格不会变成 YAML 语法 |
| 适配器清单 | `server/adapter/manifest.ts` | 权重放数据目录 `adapters/<personaId>/`（不进仓库、不进数据库）；清单记基础模型、数据集 sha256、权重文件与 sha256；坏清单/权重被改/路径越界一律读成「没有适配器」 |
| 训练命令的闸门 | `server/adapter/train.ts` | 计划不 ready、没批准、命令不是该引擎的入口、数据集不在 → 不启动；成功后把权重与清单放在一起；失败或不产出权重 → **不写清单**；生产 runner 是 `spawnSync`、无 shell |
| **推理加载** | `server/adapter/inference.ts` | `MIRRAI_ADAPTER_INFERENCE`（默认 off，只有字面 `on` 打开）、`MIRRAI_ADAPTER_SERVER_URL`（默认 `http://127.0.0.1:8080/v1`，**只接受本机地址**：127.0.0.1 / ::1 / localhost）；读清单并重新校验权重哈希；给出 `mlx_lm.server --model … --adapter-path …`（或 `llama-server --lora …`）的启动命令 |
| **本地推理提供者** | `server/adapter/local-provider.ts` | 对本地服务发 OpenAI 兼容请求；`model` 用服务的 `default_model` 别名（mlx-lm 的 `_model_map` 把它指到启动时的模型，不会重新加载），`adapters` 字段指向校验过的适配器目录；不声明 tools/vision 能力 |
| **回退** | `server/llm/fallback-provider.ts` | 先试本地；失败就用原模型。流式只在「第一个 token 还没发出去」时回退，已经发出半句就报错而不拼接；`name`/`modelName`/`lastUsage` 跟着**真正回答的那个 provider**，用量账本不会把云模型的钱记成本地 |
| **语气参考：记录总结** | `server/adapter/voice-profile.ts` | 分身设置打开后，本地适配器从 TA 的全部记录里抽样（最多 4000 条文字行 / 12000 字，均匀抽样并保留最近一段），让它写一份「TA 怎么说话」的总结（≤600 字，只描述语气，不复述内容/人名/地点/事实）。存在数据目录 `adapter-voice/<personaId>.json`（0600，进不了数据库和仓库）；记录版本变了就在后台重写，旧总结在新总结出来前继续用；加密账号不生成（明文总结落盘与加密承诺冲突）；失败只是没有总结。首次导入与每次追加记录后自动刷新，打开开关时也会立刻开始。刷新触发的准确路径：导入向导/CLI、追加导入、「那年今天」与截图写入走 `afterRecordsChanged`；采集器任务与分身包导入显式调用 `refreshAdapterVoiceProfile`。数据根若在仓库根（开发默认），`.gitignore` 已忽略 `adapter-voice/` 与 `adapters/`。 |
| **语气参考：本轮示例** | `server/adapter/voice-hint.ts` | 设置打开后、这个分身有校验过的适配器时，用最近几条**文字**消息让本地适配器写一条语气示例（最多 3 行、240 字、2.5 秒超时），清洗后作为一个**带围栏**的 section 加进系统提示词（heading 与说明在围栏外，示例在围栏里；说明写明只参考语气、不要照抄内容/事实/记忆/承诺）。**完整回复仍由设置里的模型生成**；本地失败/超时/空输出 → 不加 section，回复照旧。不读图片、不把图片发给本地模型。 |
| **路由开关（替换模式）** | `server/adapter/routing.ts` | 默认关时返回原 provider 对象（不读清单、不建第二个 provider）；**分身设置打开语气参考时直接返回原 provider（语气参考模式不接管回复）**；`MIRRAI_ADAPTER_INFERENCE=on` 且适配器可用时本地 provider + 回退包一层，接在 `server/chat/service.ts` 的回复路径上 |
| **浅融合（最小版）** | `server/adapter/fusion.ts`、`server/adapter/fusion-provider.ts` | 逐 token 的 `fusionBias`/`applyFusionBias` 保留；运行版是「采 3 条 → 字 n-gram 打分（按长度归一）→ 标准化后按权重与原分数混合 → 取最高」。`MIRRAI_ADAPTER_FUSION` 默认 off，且只有适配器开关开着才生效；没有 n-gram 模型（记录不够）时只采一条 |
| 导出 | `server/adapter/export.ts` | 训练命令读的 JSONL（chat 格式）、偏好 JSONL、`plan.json`（只含数字与依赖，不含记录原文） |
| CLI | `scripts/adapter.ts`，`package.json` 的 `adapter` | `status` / `plan` / `export` / `train`，见第 4 节；`status --json` 带推理与浅融合开关状态、某个分身的适配器是否可用与服务启动命令 |
| 出站清单 | `shared/egress.ts` 的 `adapter-local` | 新增一条出站条目：只连本机服务、只发对话与适配器目录路径；默认关；`docs/egress.md` 同步 |
| 测试 | `server/adapter/*.test.ts`、`server/llm/fallback-provider.test.ts`、`scripts/adapter.test.ts` | 见第五节 |

开工前已有的实现（训练集、计划、清单、闸门、依赖探测、CLI 前四个子命令）在这一版继续保留，没有删测试、没有放宽断言。

## 二点五、Windows / Linux 路线与一键包运行时（2026-11-29）

### 2.5.1 为什么不是 llama.cpp

v5 的计划是「Apple Silicon 用 MLX，其他平台用 llama.cpp 系」。2026-11-29 核对上游时发现：llama.cpp 在提交 `be6d7c079173d941b4f784500f9148f46cec2724`（PR #8669）里移除了 `finetune` 与 `train-text-from-scratch`，`llama-finetune` 已不存在；继续按旧计划做 Windows 训练会是一条死路。因此非 Apple 平台改为：

- **训练**：HF PEFT（`torch` + `transformers` + `peft` + `accelerate` + `safetensors`）跑 `scripts/adapter/train_peft.py`，LoRA 配置由 `server/adapter/training-config.ts` 生成（`peft_train_config.json`），产物是 `adapter_model.safetensors` + `adapter_config.json`。
- **推理**：`scripts/adapter/serve_peft.py` 起一个只绑定 loopback 的 OpenAI 兼容服务（`/health`、`/v1/models`、`/v1/chat/completions`，支持流式），`server/adapter/local-provider.ts` 对 PEFT 引擎不再发送 mlx 专用的 `adapters` 字段，因为适配器在服务启动时已经加载。
- **引擎选择**：`server/adapter/platform.ts` 的 `recommendedAdapterEngine()` 只对 Apple Silicon 返回 `mlx`，其余平台返回 `peft`；`pnpm adapter --engine` 仍可显式指定，`llama.cpp` 仅供读旧清单。
- **浅融合（B9.2）**：PEFT 服务不导出逐 token logits，所以浅融合仍只适用于能导出 logits 的后端；本次没有为 PEFT 接浅融合。

### 2.5.2 运行时怎么进一键包

构建期由 `scripts/adapter/prepare-runtime.mjs` 生成 `adapter-runtime/`：

```
adapter-runtime/
  uv(.exe)              # 固定 0.13.10，带 SHA-256 校验
  python/               # uv 安装的独立 Python 3.12.10（可搬移）
  site/                 # CPU 训练/推理包（Windows/Linux: torch 2.9.1 + transformers/peft/accelerate/bitsandbytes（4-bit QLoRA）等；macOS: mlx-lm/mlx）
  site-gpu/             # 可选加速层，用户确认后由应用写入（不覆盖 site/）
  scripts/              # train_peft.py + serve_peft.py
  runtime.json          # 版本、平台、pythonRelPath、siteDir、accelSiteDir、包版本、镜像、builtAt
```

- **Windows**：`build-windows-app.ps1` 在打包前调用 `prepare-runtime.mjs --platform win32-x64`，把 `adapter-runtime` 放进 `Mirrai-Windows-x64`；`start.ps1` 只在它存在时设 `MIRRAI_ADAPTER_RUNTIME` 与 `MIRRAI_ADAPTER_PYTHON`（不改全局 PATH）。安装包脚本本身递归打包整个目录树，所以 zip 与安装包都带运行时；`-SkipAdapterRuntime` 只留给明确不要运行时的构建。
- **macOS**：`build-macos-app.sh` 用 `prepare-runtime.mjs --platform darwin-arm64` 放进 `Contents/Resources/adapter-runtime`，`start.sh` 设同样两个变量；`SKIP_ADAPTER_RUNTIME=1` 可跳过。Intel Mac 的构建会跳过（MLX 路线不适用）。
- **体积**：Windows 运行时估计 1–1.5 GB（CPU torch 占大部分），macOS 约 600–900 MB；构建脚本会打印目录大小，超过 2.5 GB 给警告。
- **可搬移**：Python 由 uv 的 standalone 构建安装，包在 `site/`，不是 venv 的绝对路径；`runtime.json` 里存的是相对路径。启动脚本按 `runtime.json` 找解释器。
- **下载源**：构建机默认用官方 PyPI（`--mirror global`），也可以 `--mirror cn` 用阿里云 PyPI。**用户侧**的下载线路在设置页里选（见 2.5.3），运行时构建本身不决定用户线路。

### 2.5.3 设置页的三步（模型 / 训练 / 启用）

`client/src/components/v6/AdapterSettings.tsx` 挂在「设置 → 本地适配器」，对应 `server/routers-v6/adapter.ts`：

1. **下载模型**：按硬件自动选**两个固定档之一**——8 GB 以上显存的 NVIDIA 与 Apple Silicon ≥16 GB 用 **`Qwen/Qwen3-4B-Instruct-2507`**（约 8.06 GB），小于 8 GB 的显卡、AMD、Intel 和纯 CPU 用 **`Qwen/Qwen3-1.7B`**（约 4.08 GB）；两者都 Apache-2.0、revision 固定、纯文本 `Qwen3ForCausalLM`。**训练与推理都使用 4-bit QLoRA**：Windows/Linux 由 bitsandbytes 在加载时做 NF4 量化，Apple Silicon 先用 `mlx_lm convert -q --q-bits 4` 转成 4-bit MLX 模型再训练/推理。目录表、官方地址、`hf-mirror.com` 镜像与 ModelScope 备用页在 `server/adapter/model-registry.ts`；显存估算、档位规则、为什么不是 Qwen3.5/14B、下载询问流程与进度条设计见 [本地适配器模型设计](local-adapter-model.md)。模型目录在数据根 `models/<id>/`。下载器是 Node 实现（`server/adapter/model-download.ts`）：按 region 选 Hugging Face 官方或 `hf-mirror.com`，逐文件下载、`Range` 断点续传、LFS SHA-256 校验、`.part` 清理，完成才写 `model.json`；只下载、不上传，不发送任何记录。打开设置页时若没有模型会自动弹出确认框（显示体积、许可证、来源、磁盘空间），用户确认后显示总进度条（字节/百分比/速度/预计剩余），可取消并续传。
2. **训练**：用户选分身，确认后写 `approval.json`（记录 engine/modelId/时间），后台 job 调 `trainAdapterForPersona`：确认批准 →（MLX 路线先做一次 4-bit 转换）→ 读记录切训练集 → 在 `adapter-work/<personaId>/` 写 JSONL 与 4-bit QLoRA 配置（NF4、双量化、compute dtype 自动）→ 用随包 Python 跑训练、逐行解析进度 → 成功后把权重与 `adapter.json` 放进数据目录；**训练集在 finally 里删除**，取消/失败不留半套适配器。CLI 的 `MIRRAI_ADAPTER_TRAINING_APPROVED=yes` 仍然有效（两条批准路径都算用户批准）。
3. **启用**：回到分身设置打开「让本地适配器只参考语气」。设置页说明了这一点，并给出跳转链接。

**下载线路**：`server/adapter/mirrors.ts` + `state.ts` 的 `region.json`；首次打开按系统时区猜（大陆时区 → 中国大陆），用户可随时切换。中国大陆线路：PyPI 用阿里云 → 清华 → 交大；PyTorch CUDA 轮子用 `mirrors.aliyun.com/pytorch-wheels/<cuXXX>` → 交大 → 官方；模型用 `hf-mirror.com`。海外线路：PyPI / `download.pytorch.org` / `huggingface.co`。

**显卡加速（可选）**：`server/adapter/hardware.ts` 检测 NVIDIA（`nvidia-smi`，带 CUDA 版本）与 AMD（Windows 视频控制器列表）；`acceleration.ts` 生成计划：NVIDIA 按驱动 CUDA 版本选 cu126/cu128/cu130 的 `torch==2.9.1+cuXXX`，AMD 在 Windows x64 上用 AMD 官方 ROCm 7.2.1 轮子（需要 AMD 支持列表内的显卡与 26.2.2+ 驱动）。安装到 `site-gpu` 临时目录 → 用真实 `import torch; torch.cuda.is_available()` 验证 → 才提升为正式层；失败删除临时目录，CPU 运行时不受影响。卸载就是删 `site-gpu` 与状态文件。

**后台任务**：`server/adapter/jobs.ts` 把下载/训练/GPU 安装都做成 job（进度、阶段、日志、取消、磁盘快照）；设置页轮询，应用重启后旧的 running 快照显示为「已中断」而不是永远转圈。

### 2.5.4 这一块的验证边界

- 已验：`prepare-runtime.mjs` 的 dry-run 与真实 uv 下载/校验/解包、桩 Python 下完整编排（runtime.json 被 `server/adapter/runtime.ts` 读取）、构建脚本语法（`bash -n`）、Windows/macOS 打包脚本结构测试；4-bit 配置/MLX 转换命令与训练/推理脚本的 `py_compile`、quantize 单测；模型下载器用本地 HTTP fixture 验了断点续传/哈希校验/断线重试；加速计划与安装（注入进程 runner）验了验证失败回退；设置页组件与 i18n 测试。
- 未验：**Windows 实机上的构建、PowerShell 语法解析、smoke test、安装包体积与 ZIP64**；macOS 真实 dmg 构建与嵌套 Python 的签名/公证；真实的模型下载（网络/镜像速度）；真实 GPU 安装（CUDA/ROCm 驱动与轮子）；**bitsandbytes 4-bit QLoRA 在 Windows CPU/CUDA/ROCm 与 MLX 上的真实训练/推理**（脚本只过了语法检查，4-bit 数字是估算）；真实训练（仍然没有模型/权重/训练）。这些都在第六节。

## 三、依赖、许可证与资源

### 3.1 已经安装的训练依赖（2026-11-28 第二轮用户批准安装）

装在**独立的 Python venv**（`~/.mirrai-adapter`，Python 3.12.14），不是应用的 npm 依赖、不在 `package.json` 里、应用启动时不 import。版本与许可证来自安装包的 METADATA，并与官方 PyPI JSON 交叉核对过。

| 包 | 版本 | 许可证 | 用途 | 体积 |
|---|---|---|---|---|
| `mlx-lm` | 0.32.2 | MIT | Apple Silicon 上的 QLoRA 训练与本地推理；`mlx_lm.lora` / `mlx_lm.server` | 2.9 MB |
| `mlx` | 0.32.5 | MIT | 底层数组 / Metal 运行时（含 `mlx-metal 0.32.5`） | 255 MB |
| `transformers` | 5.24.1 | Apache-2.0 | 读 tokenizer 与模型配置（两条路线都用） | 59 MB |
| `datasets` | 5.2.0 | Apache-2.0 | mlx-lm 的可选数据读取依赖 | 5.1 MB |

venv 总大小 **602 MB**（`du -sh` 实测）。**没装的**：`peft` / `torch`（非 Apple 平台路线，体积大）、`llama.cpp`（`llama-finetune` / `llama-server`，需自行编译或取官方 release）。它们不在手册 §1.3 的依赖白名单内，安装已经过用户批准；应用没有把任何一个写进 `package.json`。

### 3.2 显存 / 内存 / 训练时间（估计，未在本机实测）

以下数字是**估计**，来源是仓库内已安装的 mlx-lm 0.32.2 官方文档 `mlx_lm/LORA.md`（[官方仓库](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/LORA.md)）的「Memory Issues」一节与 QLoRA 的常见量级；本机**没有下载过模型、没有跑过训练**，所以没有实测值。

| 场景 | 建议内存/显存 | 说明 |
|---|---|---|
| 7B 模型 LoRA（fp16 权重） | ≥ 32 GB 统一内存 / ≥ 24 GB 显存 | mlx-lm 文档的示例：32 GB 的 M1 Max 用 `batch-size 1`、`num-layers 4` 能跑 Mistral-7B，约 250 token/s（wikisql 数据） |
| 7B 模型 **QLoRA**（4-bit 量化权重） | ≥ 16 GB 统一内存 / ≥ 12–16 GB 显存 | `mlx_lm/convert.py -q` 先量化再训练；本仓库导出的配置开了 `grad_checkpoint`，默认 `num_layers 16`、`batch_size 2`、`max_seq_length 2048` |
| 1B–3B 模型 QLoRA | 8–16 GB 统一内存 | 想先小规模试跑一条链路时用；本仓库的配置键一样，只换 `--model` |
| 训练时间（估计） | 1200 组训练对 × 3 轮 ≈ 300k token：M 系列 32 GB 约 20–60 分钟；M5 Max 128 GB 会更快 | mlx-lm 文档给出的 250 token/s 是 batch 1 / 4 layers 的量级；真实时间受模型、层数、序列长度影响，**没有任何实测数字** |

**本机硬件够**：Apple M5 Max / 128 GB 统一内存 / 磁盘剩 3.1 TB；缺的是「下载模型 + 真正训练」这一步的批准与真实数据。

### 3.3 安装源（诚实记录）

本机到官方 PyPI 的下载被限速到约 10 KB/s，所以 2026-11-28 经用户批准安装时使用了清华 TUNA 的 PyPI 镜像（`https://pypi.tuna.tsinghua.edu.cn/simple`，`uv pip install "mlx-lm[train]"`）。镜像只用来取与 PyPI 同名的包；`mlx-lm 0.32.2` 的 MIT 许可证与版本用**官方 pypi.org 的 JSON** 交叉核对过。没有从来源不明的站点下载，也没有让包执行额外的构建脚本。

## 四、怎么用

### 4.1 现在的状态（只读检查）

```bash
# 本机训练环境、依赖是否装齐、是否已批准、某个分身有没有适配器、推理/浅融合开关
pnpm adapter status --persona <id>
pnpm adapter status --persona <id> --json
```

`status --json` 的关键字段：`dependencies.mlxReady`、`approved`、`inference.switch`（`enabled`/`serverUrl`/`reason`）、`inference.fusion`、`inference.persona`（`available` 与 `serverCommand`）、`persona`（`state`/`baseModel`/`trainedAt`）。

### 4.2 真正训练一次（需要你批准并下载模型）

训练仍然被显式的批准变量挡住，默认不会跑：

```bash
export MIRRAI_ADAPTER_TRAINING_APPROVED=yes        # 只有读到这个字面值才会启动
export MIRRAI_DATA_ROOT=~/mirrai-data              # 适配器权重会放在 <数据目录>/adapters/<id>/

# 1. 看计划：TA 的文本行、示例数、步数、token 估算、依赖清单与阻塞项
pnpm adapter plan --persona <id> --user <id> --engine mlx --base-model <本机 instruct 模型路径>

# 2. 导出训练集、mlx-lm 配置、训练命令
pnpm adapter export --persona <id> --user <id> --out ~/mirrai-adapter-out \
  --engine mlx --base-model <本机 instruct 模型路径>

# 3. 跑训练（默认读 export 写出的 train-command.json；训练完把权重与 adapter.json 放进数据目录）
pnpm adapter train --persona <id> --user <id> --out ~/mirrai-adapter-out \
  --base-model <本机 instruct 模型路径>
```

- 模型从哪来：`mlx-lm` 的 `--model` 接受 Hugging Face 仓库名或本地路径；**下载模型是它的行为，需要你单独批准**。本仓库不替你下载、也不提交权重。
- `export` 的 `train.jsonl` 是 chat 格式（`{"messages":[{role,content},…]}`，最后一条 assistant 是 TA 的连发），`mlx_lm/tuner/datasets.py` 直接读；`mlx_lora_config.yaml` 的 16 个键已用**安装好的 mlx-lm 0.32.2 的 argparse 与 `CONFIG_DEFAULTS`** 核对过（`unknown: []`）。
- 训练没跑完/没产出权重时**不会写 `adapter.json`**，半份适配器不会被当成可用。

### 4.3 打开本地推理（需要先有适配器）

不管哪种模式，先按 `status --persona <id> --json` 输出的 `serverCommand` 启动本地服务：

```bash
python -m mlx_lm.server --model <本机 instruct 模型路径> \
  --adapter-path <数据目录>/adapters/<id> --host 127.0.0.1 --port 8080
export MIRRAI_ADAPTER_SERVER_URL=http://127.0.0.1:8080/v1   # 可省，这是默认值
```

**A. 语气参考模式（推荐，完整回复仍走强模型）**

在分身的设置页（编辑人设 →「这个分身的开关」）打开「让本地适配器只参考语气」。打开时会立刻开始在后台生成记录总结；之后每次导入/追加记录都会刷新（导入向导、截图/「那年今天」写入、采集器任务与分身包导入都覆盖）。

- **记录总结**：本地适配器从 TA 的全部记录里抽样（最多 4000 条文字行 / 12000 字，均匀抽样并保留最近一段），写一份 ≤600 字的「TA 怎么说话」；存在数据目录 `adapter-voice/<personaId>.json`（0600），记录版本变了后台重写，旧总结继续用；加密账号不生成。
- **本轮示例**：每轮再让本地适配器只用最近几条文字消息写一条「TA 现在会怎么回」的示例（最多 3 行、240 字、2.5 秒超时）。
- 两者都放进系统提示词：heading 与说明在 material 围栏外、内容在围栏里，说明写明**只参考语气、长度、标点、分条方式，不要照抄内容/事实/记忆/承诺**。
- **完整回复仍由你在设置里配置的模型生成**；本地失败、超时、输出为空、适配器不可用 → 不加对应段落，回复与没开适配器时完全一样。
- 只把文字发给本地模型；当前这轮或历史里的图片不会发给它（图片仍由强模型看）。
- 代价：每轮多一次本地小请求（约 160 token、2.5 秒上限），记录总结只在导入/打开开关时后台跑一次。`MIRRAI_ADAPTER_INFERENCE` 同时开着时，本模式优先——回复**不会**交给本地模型。
- 生成的总结与示例都是模型输出，不是 TA 的原话；在云端提示词里它们是「参考」，但仍可能被强模型部分照抄——真实效果未量（见第六节）。

**B. 替换模式（整条回复交给本地模型，备选）**

```bash
export MIRRAI_ADAPTER_INFERENCE=on
export MIRRAI_ADAPTER_FUSION=on   # 可选：浅融合重排
```

- 打开后，**这个分身**的回复先走本地服务（请求里带 `model: "default_model"` 与 `adapters: "<适配器目录>"`）；本地没起、超时、报错、权重校验失败 → **回退到设置里配的模型**，回复不会因此丢掉；日志一行（不含对话内容）。
- 浅融合：本地模型每次回复要跑 3 条候选再挑，所以会比不融合慢、本地算力花 3 倍；没有足够记录建 n-gram 模型时自动只跑 1 条。
- **带图片的轮次直接用原模型。** 本地适配器是文本模型；当前这轮或历史窗口里有用户发的图片时（消息里带 `image_url` 分片），请求会直接交给设置里配置的原模型去看图，不会先发给本地模型再失败回退。判断依据是 provider 的 `capabilities.vision`，以后换成能看图的本地服务会自动恢复这条路径。

两种模式的服务地址都**只接受本机**（127.0.0.1 / ::1 / localhost）；填局域网或外网地址会被拒绝，不会把对话发出去。

### 4.4 一键只看「该不该训练」

```bash
pnpm eval -- --unlock-check --persona <id> --user <id>
```

只读、不调模型，打印四个解锁条件（便宜层与重排是否都开、非本人盲测命中率、理由里「用词」占比、TA 的文本行数）与 `unlocked: true/false`，另附判别器 AUC 作参考。**它不会因为 true 就开始训练**。

## 五、测试与机器验收

### 5.1 单元/结构测试（HEAD 实测 **262 通过** + 2 个带库跳过；另有 `prompt-layout.test.ts` 13 与 `chat/service.test.ts` 113 覆盖提示词接线）

| 文件 | 通过数 | 覆盖 |
|---|---|---|
| `server/adapter/dataset.test.ts` | 12 | 切分规则、留出句排除、偏好对 |
| `server/adapter/fusion.test.ts` | 13 | 逐 token bias 数学、clamp、关闭不动 logits、后端能力表 |
| `server/adapter/fusion-rerank.test.ts` | 13 | 长度归一、标准化、混合权重、重排选择、关闭保持原序 |
| `server/adapter/fusion-provider.test.ts` | 10 | 采 3 条、无模型只采 1 条、部分失败跳过、全部失败抛出（交给回退）、用量求和 |
| `server/adapter/inference.test.ts` | 15 | 开关默认关、只认 `on`、只接受本机地址、清单校验、坏权重=没有适配器、启动命令、`resolveAdapterAvailability`（语气参考模式不依赖替换开关） |
| `server/adapter/local-provider.test.ts` | 6 | `adapters` 字段与 `default_model`、私有字段合并、能力声明、用量透传 |
| `server/adapter/routing.test.ts` | 15 | 默认关时**不读清单不建 provider**、远程地址拒绝、本地失败回退、浅融合开关叠加、聊天路径接线、**带图片的轮次跳过本地适配器**（视觉本地 provider 保留图片）、**语气参考模式优先且不路由回复** |
| `server/adapter/voice-profile.test.ts` | 19 | 只读 TA 的文字行、长记录的均匀抽样与最近段、字符预算、总结清洗、0600 落盘/坏文件、加密账号/记录太少/无适配器→不生成、旧总结保留、同一分身并发只生成一次、版本变化后台刷新 |
| `server/adapter/voice-hint.test.ts` | 15 | 开关默认关（设置项）、只取最近 6 条文字、语言随界面、示例清洗（引号/围栏/前缀/persona_data 标签）、行数与长度上限、围栏 section、本地失败/超时/空输出→不加 section、超时与 token 上限 |
| `server/adapter/platform.test.ts` | 8 | 平台/推荐引擎（只有 Apple Silicon 用 MLX）、Windows 的 venv 路径与 `python`/`.exe` 查找、命令名归一化、runtime 搜索路径 |
| `server/adapter/runtime.test.ts` | 10 | runtime.json 读取/越界拒绝/缺解释器、GPU 层优先的 `PYTHONPATH`、开发 checkout 的脚本目录回退 |
| `server/adapter/hardware.test.ts` | 8 | NVIDIA `nvidia-smi` 解析与 CUDA 版本、AMD 视频控制器解析、Apple Silicon、无 GPU/命令失败回退、机器摘要 |
| `server/adapter/mirrors.test.ts` | 6 | CUDA 版本→轮子标签、中国大陆/海外索引顺序、时区猜线路、AMD 官方轮子 URL 与驱动要求 |
| `server/adapter/state.test.ts` | 5 | region/approval 0600 原子写、坏文件读成未设置、清空批准 |
| `server/adapter/model-registry.test.ts` | 5 | 模型 revision/许可证固定、推荐模型、目录安全、只有完整下载才交给训练 |
| `server/adapter/model-download.test.ts` | 6 | 固定 revision 的下载、进度到 100%、`Range` 续传、SHA-256 拒绝坏字节、端点回退、第二次不重复下载、取消 |
| `server/adapter/acceleration.test.ts` | 8 | CUDA/AMD 计划、无 runtime/无 uv/无 GPU 的拒绝、临时层验证后提升、验证失败回退、卸载 |
| `server/adapter/jobs.test.ts` | 5 | 进度/日志/成功/失败/取消、重启后 running 快照变 failed、列表顺序 |
| `server/adapter/training-service.test.ts` | 4 | 未下载模型、未批准、未知模型、已移除 llama.cpp 路线的拒绝 |
| `server/adapter/quantize.test.ts` | 10 | MLX `mlx_lm convert -q --q-bits 4` 命令、缓存命中、转换成功校验、失败清理、无 config 拒绝、4-bit 配置同时出现在训练与推理脚本、bitsandbytes 只进 Windows/Linux 运行时、thinking 模板固定 |
| `server/adapter/server-manager.test.ts` | 8 | 后台启动/健康检查后 running、同一分身不重复启动、换分身停旧服务、没有适配器/子进程早退的失败、停止 |
| `client/src/components/v6/AdapterSettings.test.tsx` | 3 | 三步说明与机器摘要、下载线路切换、GPU 安装确认 |
| `server/llm/fallback-provider.test.ts` | 11 | 主用成功/失败/双失败、流式「发出前才回退」、用量归属、转录、`skipPrimary`（带图请求直接走原模型，不算失败） |
| `server/adapter/training-config.test.ts` | 10 | 配置键、步数上限、无记录原文、YAML 引号、命令生成、llama.cpp 路线 |
| `server/adapter/train.test.ts` | 10 | 每个拒绝路径、失败不留清单、成功写清单、权重路径穿越防护 |
| `server/adapter/manifest.test.ts` | 8 | 清单往返、坏清单、权重被改、路径穿越 |
| `server/adapter/dependencies.test.ts` | 9 | 依赖表、只读探测、解释器优先级 |
| `server/adapter/plan.test.ts` | 7 | 五类 blocker、估算与步数上限 |
| `server/adapter/export.test.ts` | 5 | JSONL 形状与确定性、plan.json 不含原文 |
| `server/adapter/cli.test.ts` | 7 | 参数解析与拒绝 |
| `scripts/adapter.test.ts` | 2（+本次新增 CLI 冒烟） | 命令存在、文档口径、`status --json` 真跑 |
| `server/adapter/data-db.test.ts` | 2（带库，未设 `DATABASE_URL` 时跳过，已在 `skip-audit` 登记） | 真实查询、留出句与偏好对 |

结构测试还守着两条：`server/eval/unlock-check.test.ts` 断言 `server/adapter/` 里没有训练运行时 import、没有 `pip/npm install`、适配器代码里没有 `fetch(`；`server/egress.test.ts` 守着新增的本机出站条目与 `docs/egress.md` 逐单元格一致。

### 5.2 桩模型端到端验收（临时库，亲手跑）

2026-11-28 用临时库 `mirrai_v6_b9`（用完已 `dropdb`，`mirrai_live` 未连接）造了 1 个用户、1 个分身、2400 条记录（1200 条 TA 文本行），把整条链路从上到下跑了一遍：

1. `adapter plan` → 1200 组训练对、400 步、约 99600 token、MLX 路线 ready、无 blocker；
2. `adapter export --base-model /tmp/fake-instruct-model` → `train.jsonl`（1200 组，sha256 `5371fe1e…`）、`mlx_lora_config.yaml`（16 个键，安装的 mlx-lm 0.32.2 解析 `unknown: []`）、`train-command.json`、文件权限 0600；
3. `adapter train` 用**桩训练命令**（`python3 -c "open('adapters.safetensors','wb').write(...)"`，20 字节）走生产 runner：写出 `adapters/1/adapter.json`，`datasetSha256` 与导出文件一致，权重 sha256 `acf275f5…`；
4. `adapter status --persona 1 --json`（推理开关 on）→ `inference.persona.available: true`，`serverCommand = python -m mlx_lm.server --model … --adapter-path /tmp/b9-data/adapters/1 --host 127.0.0.1 --port 8080`；
5. 在 `127.0.0.1:18123` 起一个**桩本地推理服务**（固定回 3 条候选），用真实路由代码跑四种情形：
   - 开关关 → 原 provider 回答（云端桩），本地 0 次请求；
   - 开关开 + 浅融合开 → 本地服务收到 **3** 次请求，请求体是 `{"model":"default_model", …, "adapters":"/tmp/b9-data/adapters/1"}`，返回 `在的呀，这是第42句`（= 用真实 `getRerankModel` 从 fixture 记录上量的 n-gram 模型算出的重排第一名），用量累加 30/15；
   - 分身没有适配器 → 原 provider；
   - 本地服务不可达 → 一行日志后回退原 provider，回答照常；
6. `pnpm eval -- --unlock-check --persona 1 --user 1` → 退出码 0，四条件与 `unlocked: false`。

**这些证据证明管线通了，不证明效果**：那 20 字节不是权重、桩服务不生成文字、`fake-instruct-model` 不存在，真实训练与真实推理一次都没跑过。

## 六、还没有验的（要你或后续会话来验）

- **没有真正训练过**：依赖已装好、配置与命令生成已验证，但没有下载任何模型、没有权重、没有训练耗时/峰值内存/损失曲线数字。真数字要用你的模型与真实分身跑出来。
- **带图聊天的端到端没在真实视觉 provider 上跑过**：单测覆盖「含 `image_url` 分片就跳过本地适配器 / 声明 vision 的本地 provider 保留图片」，但没有真实模型+真图跑一轮；真实原模型看图的那条路是应用原有行为。
- **没有在真实数据上量「更像」**：训练前 `pnpm eval -- --persona <id> --user <id> --save` 存基线，训练后同一套题 `--compare` / `--gate`，再请认识 TA 的人盲测；这些数字现在一个都没有。
- **语气参考模式的真实效果没量**：没有真实适配器、没有真实强模型，所以「记录总结与示例放进提示词后回复是否更像 TA、强模型会不会照抄总结/示例里的内容/承诺、每轮多一次本地调用在真实对话里是否可接受」都没有数字；单测只覆盖开关、抽样、清洗、围栏、失败降级、刷新触发与提示词接线。
- **Windows 一键包与运行时没有实机验过**：Windows 构建脚本、PowerShell 语法、smoke test、ZIP64/安装包体积、真实 `adapter-runtime` 内容、Windows 上的 Python/torch 导入都只在本机做了 dry-run/桩验证；没有 Windows 机器，也没有在 macOS 上跑完整 dmg 构建与嵌套二进制签名/公证。
- **模型下载与 GPU 安装没有真实网络验证**：下载器只用本地 HTTP fixture 验了协议行为；没有从 hf-mirror/Hugging Face 真下过 3–15 GB 模型，也没有在真实 NVIDIA/AMD 机器上装过 CUDA/ROCm 轮子、验证驱动匹配。中国大陆镜像的实际速度与可用性同样没有量。
- **真实训练仍然没有做**：没有下载模型、没有权重、没有训练耗时/内存/损失；设置页的训练链路只到「拒绝条件 + 配置生成 + 桩 runner」，真实跑一次 PEFT 训练与真实效果都还没有。
- **4-bit QLoRA 的覆盖不完整**：2026-11-29 已在**本机 Apple Silicon（M5 Max）用 1.7B + MLX** 实际跑通下载、4-bit 转换、QLoRA 训练（64 条合成数据、8 步）、本地服务与一次推理（见 [模型设计 §9](local-adapter-model.md)）；但 **Windows CPU/CUDA、AMD ROCm、4B 档**的 4-bit 训练/推理仍没有真跑，PEFT 脚本只过了 `py_compile`，显存/速度/量化质量损失没有系统实测。
- **本地推理没有对着真模型跑过**：本机没有 mlx 模型，`mlx_lm.server` + 真实适配器的一次真实生成没有发生；桩验收只证明请求形状与回退。
- **浅融合的真实效果没量**：重排版本比逐 token 版本多花 2 次本地采样；它把回复往 TA 的用字上拉多少，要真实模型 + 真实基线对比才量得出。逐 token 版本要等能导出 logits 的后端。
- **没有界面**：没有训练按钮、适配器状态页或删除入口；`adapters/<personaId>/` 目前请自己删除。
- **真实数据是另一半阻塞**：开发会话不碰 `mirrai_live`；数据条件见 `pnpm adapter plan`（TA 的文本行 ≥ 1000；也能看出能不能切出训练对）。硬件本机够，缺的是「下载模型 + 训练」的批准。
