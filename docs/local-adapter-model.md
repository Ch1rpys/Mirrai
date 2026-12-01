# 本地适配器用哪个模型（B9.1 设计稿，2026-11-29）

## 1. 决定：固定两个硬件档，按机器自动选

不再让用户挑模型，而是按显存自动选一个**固定档**（每个档只有一个 revision、一个许可证、固定地址）；**训练和推理都走 4-bit QLoRA**（NF4，CPU 和 GPU 都一样）：

| 档位 | 模型 | revision | 许可证 | 下载体积 | 参数量 / 上下文 | 给谁 |
|---|---|---|---|---|---|---|
| 小档 | `Qwen/Qwen3-1.7B` | `70d244cc86ccca08cf5af4e1e306ecf908b1ad5e` | Apache-2.0 | 约 4.08 GB | 1.7B / 40,960 | 小于 8 GB 显存的 NVIDIA、纯 CPU、AMD（显存读不准）、Intel |
| 大档 | `Qwen/Qwen3-4B-Instruct-2507` | `cdbee75f17c01a7cc42f958dc650907174af0554` | Apache-2.0 | 约 8.06 GB | 4B / 262,144 | **8 GB 以上显存的 NVIDIA**、Apple Silicon ≥ 16 GB 统一内存 |

**自动选择规则**（`server/adapter/model-registry.ts` 的 `recommendedAdapterModel`）：

- NVIDIA：读 `nvidia-smi` 的显存；≥ 8 GB → 4B（4-bit 权重约 2.3 GB，batch1/seq512），否则 1.7B；
- Apple Silicon：统一内存 ≥ 16 GB → 4B（MLX 4-bit），否则 1.7B；
- AMD：Windows 驱动报告的显存经常被截到 4 GB，且 bitsandbytes 的 ROCm Windows 4-bit 路径未验证 → 一律 1.7B；
- CPU / Intel：一律 1.7B（4-bit CPU 训练由 bitsandbytes 的 CPU 后端支持，但速度是小时到天级）。

大档在装不下的机器上不会被推荐；`startTraining` 也会拒绝（防止旧客户端或手改请求在 8 GB 卡上启动 4B 训练）。

**为什么不是 Qwen3.5 / 3.8**：它们是 `Qwen3_5ForConditionalGeneration` 多模态模型，现有文本-only 的 PEFT 训练脚本、macOS MLX 路线和自带 `serve_peft.py` 都不支持；换名字不等于换架构。**为什么不是 14B**：训练脚本是全精度 LoRA（不是 4-bit QLoRA），14B fp16 训练要 ~40 GB 显存；4B 是 16 GB 卡能落地、风格适配质量也够的选择。

**官方地址与镜像**（写进注册表，UI 直接显示）：

- 1.7B：https://huggingface.co/Qwen/Qwen3-1.7B ；https://hf-mirror.com/Qwen/Qwen3-1.7B ；https://modelscope.cn/models/Qwen/Qwen3-1.7B
- 4B：https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507 ；https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507 ；https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507

不打包权重：发布包带运行时（Python/torch/脚本），模型按硬件选一个、用户确认后下载。

## 2. 显存 / 内存估算（4-bit QLoRA，未实测）

假设：基座权重冻结并以 **4-bit NF4（双重量化）**存放，LoRA 参数 bf16/fp32，启用 gradient checkpointing，PyTorch SDPA / MLX 量化内核；CPU 走 bitsandbytes 的 CPU 后端。值为**估算区间**，真实值受 CUDA/ROCm 版本、分配器、Windows WDDM 预留影响；Windows 上可用显存通常比标称少 0.7–1 GB。

| 模型 | 场景 | 4-bit 权重 | 估算 | 结论 |
|---|---|---|---|---|
| **1.7B** | GPU 训练 batch 1 × seq 1536 | 约 1.0 GB | 约 4–5 GB 显存 | 6–8 GB 卡可用 |
| | GPU 训练 batch 2 × seq 2048 | 约 1.0 GB | 约 6–8 GB | 8 GB 卡紧，不默认 |
| | CPU 训练 | 约 1.0 GB | 约 4–6 GB 内存 | 能跑，很慢（小时到天级） |
| | 4-bit 推理 | 约 1.0 GB | 约 2–3 GB（2k–4k 上下文） | 8 GB 卡轻松 |
| **4B** | GPU 训练 batch 1 × seq 512（大档默认） | 约 2.3 GB | 约 5–6.5 GB 显存 | 8 GB 卡可用但很紧（Windows 更紧） |
| | GPU 训练 batch 1 × seq 1024 | 约 2.3 GB | 约 6.5–8 GB | 8 GB 有 OOM 风险；16 GB 稳 |
| | CPU 训练 | 约 2.3 GB | 约 8–12 GB 内存 | 内存能塞，但要跑几天 |
| | 4-bit 推理 | 约 2.3 GB | 约 4–5 GB（2k–4k 上下文） | 8 GB 卡可用 |

**结论**：8 GB NVIDIA 显卡可以用 **4B QLoRA**（训练 batch1/seq512，推理 4-bit 很轻松）；8 GB 以下、AMD、Intel 和纯 CPU 用 **1.7B QLoRA**。CPU 训练能跑但速度是小时到天级，界面会提示。所有数字仍是估算，没有在真实 8 GB/16 GB/CPU 机器上实测。

**可选优化（本次没做）**：更激进的 seq 长度/梯度累积、4-bit 推理缓存（KV cache 4-bit）、或把 4B CPU 训练列为可选项；这些等真机数字再定。

## 3. 下载与询问流程（设计）

```
用户进入 设置 → 本地适配器
   │
   ├─ 已下载（model.json 通过校验）──→ 显示「Qwen3-4B · 已下载 8.0 GB」+ 训练区
   │
   └─ 未下载
        └─ 自动弹出「需要下载模型」对话框（不自动开始下载）
             模型：Qwen3-4B-Instruct-2507
             来源：根据下载线路显示 huggingface.co 或 hf-mirror.com（含链接）
             体积：约 8.06 GB；磁盘剩余：xx GB（不足则禁用下载按钮）
             许可证：Apache-2.0（可点开完整地址）
             [先不下载]  [下载模型]
                   │
                   ├─ 取消 → 关闭对话框，面板保留「下载模型」按钮，可稍后再点
                   └─ 确认 → 创建后台 job，对话框变成进度视图
                          ├─ 总进度条：已下载 / 总字节 / 百分比
                          ├─ 当前文件、下载速度、预计剩余时间
                          ├─ [取消]（保留 .part，下次续传）
                          ├─ 网络中断 → 自动重试/换端点，失败给「重试」
                          └─ 完成 → 校验 LFS SHA-256、写 model.json
                                → 对话框显示「下载完成，可以训练了」
                                → [去训练] 关闭并滚动/聚焦训练区
```

**自动询问的触发点**（按优先级）：

1. 打开「设置 → 本地适配器」且没有完整模型时，自动弹一次；用户选「先不下载」后本次进入不再自动弹（同一会话记住）。
2. 用户点「开始训练」但模型没下载时，弹同一个对话框；下载完成后对话框提供「继续训练」。
3. 在分身设置打开「让本地适配器只参考语气」时，如果没有训练好的适配器，提示先去本地适配器页；那一页如果没有模型会按第 1 条弹窗。

**不会发生的事**：不点确认不会下载；不做「静默下载」；不在聊天回复路径上等待下载；不加遥测。

## 4. 进度条与状态

- 进度数据来自服务端 job（`server/adapter/jobs.ts`）的 `progress`：`percent`（按字节）、`detail`（`4.2 of 8.1 GB · 12.3 MB/s · 约 5 分钟`）、`file`、`bytesDone`、`totalBytes`、`speedBytesPerSecond`、`etaSeconds`。
- 前端每 2 秒轮询运行中的 job；进度条用 `role="progressbar"` + `aria-valuenow`，数值与文本同时显示（不依赖颜色）。
- 后台继续：对话框可以关闭，面板任务列表继续显示进度；应用重启后 job 快照显示为「已中断」，按钮提供续传（`.part` 仍在）。
- 失败状态：显示错误原因（网络/磁盘/SHA-256/404），提供「重试」（同端点）与「换线路重试」（切 region 后重试）。

## 5. 下载源与镜像

| region | 列表/元数据端点 | 文件地址 | 备注 |
|---|---|---|---|
| `global` | `https://huggingface.co` | 同域 `/Qwen/Qwen3-4B-Instruct-2507/resolve/<revision>/<file>` | 海外默认 |
| `cn` | `https://hf-mirror.com` | 同域 resolve 路径；失败自动回退官方 | 大陆默认；社区镜像，界面注明「第三方镜像」 |
| 手动备用 | ModelScope `https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507` | 浏览器手动下载 | 目前下载器只实现 HF 协议；ModelScope 作为链接给出，后续可加原生支持 |

首次打开按系统时区猜 region（大陆时区 → cn），用户可切换；构建运行时用的 `--mirror` 只影响构建机，和用户下载线路无关。

## 6. 存储与校验

- 位置：`<数据根>/models/qwen3-4b-instruct-2507/`；`model.json` 记录 repo、revision、端点、每个文件的字节数与 sha256、下载时间。
- 断点续传：每个文件 `.part` + HTTP `Range`；换端点可继续（同一 revision 同内容）。
- 完整性：文件大小必须等于 API 给出的 size；LFS 文件用 LFS `sha256` 校验；全部通过才写 `model.json`。已有完整文件二次进入不重下。
- 删除：面板提供「删除模型」（删除目录 + 不影响已训练适配器；适配器保留但加载会失败，界面会说明）。

## 7. 接口与状态文件（不新增数据库迁移）

- 无 schema 迁移：模型状态在 `model.json`，region/approval 在 `<数据根>/adapter/*.json`，job 快照在 `<数据根>/adapter/jobs/`。
- `adapter.status` 增加：固定模型元数据（含官方/镜像 URL）、`downloaded`、`diskFreeMb`、正在运行的下载 job。
- 复用 `adapter.downloadModel`（单模型，参数可省略 modelId 或固定校验）；`adapter.cancelJob` 取消。
- 训练固定用该模型：`startTraining` 不需要模型选择，读注册表里的固定 id；`approveTraining` 同样。

## 8. 验证边界

- 本次能做：注册表/下载器/进度/UI 的单测与 fixture；`hf-mirror` 与 `huggingface.co` 的 URL 可达性手工探测（2026-11-29 实测 hf-mirror API 返回同 revision 的 8.06 GB 文件列表，resolve 会 308 到官方）；progress/ETA 计算测试。
- 设计时不能做、后来已被 §9 的本机实测覆盖：1.7B / 4B 的真实下载、4-bit 转换、QLoRA 训练与本地推理都跑过。仍未验：大陆网络实际速度、断网 / 限速下的重试、真实浏览器进度条观感、Windows 实机、真实 GPU 训练。
- 模型效果（训练后是否更像 TA）仍然要真实训练和真人盲测，不在本设计内。

## 9. 本机端到端实测（2026-11-29，macOS Apple Silicon）

用户要求「在本机上用 1.7B 小模型完整走一遍」。这台机器：Apple Silicon（M5 Max / 128 GB 统一内存），MLX 路线，1.7B 档；下载、4-bit 转换、QLoRA 训练、本地服务与一次推理都实际跑了，产物留在 `~/mirrai-adapter-e2e/`（约 5 GB）。

| 步骤 | 实测 |
|---|---|
| 下载 | 用应用自带的 Node 下载器从 `huggingface.co` 拉固定 revision 的 1.7B：**4.08 GB / 9 个文件 / 217.3 s（约 19 MB/s）**，`model.json` 校验通过 |
| 转 4-bit MLX | `mlx_lm convert -q --q-bits 4`：**1.3 s**，输出 **0.98 GB（4.501 bits/weight）**，峰值 RSS **3.18 GB**；再次运行命中缓存（0 s） |
| QLoRA 训练 | 64 条**合成**对话、8 步、8 层 LoRA、batch 1、seq 256：**8.4 s（第二次热缓存 1.5 s）**，峰值 RSS **1.37 GB**，可训练参数 **2.490M / 1720.575M（0.145%）**，train loss 7.984、val loss 11.308→6.550，产出适配器 **19.9 MB** |
| 本地服务 | `mlx_lm.server` 启动（含 4-bit 模型 + 适配器）：Python 进程 RSS **约 1.28–1.31 GB**；请求 30–60 token 用时 **0.17–0.33 s** |
| 应用链路 | `mlx_lm.server` 上：`LocalAdapterProvider.invoke()` 返回「我在呢，有什么可以帮你的吗？」；`adapterVoiceSectionForTurn()` 生成带 material 围栏的语气示例（如「在。」） |

**这次实测发现并修掉的问题**：Qwen3 的 chat template 默认开启 thinking；用几十个 token 的预算请求时，服务器把 reasoning 放进 `reasoning` 字段、`content` 为 null，应用的 OpenAI 解析拿到空回复。修法：4-bit MLX 转换后把 `chat_template.jinja`（或旧格式 `tokenizer_config.json`）的模板固定 `enable_thinking = false`；PEFT 训练/推理脚本也显式传 `enable_thinking=False`。修后同一请求返回正常 content。另外 `server-manager` 的健康检查原先打 `/v1/health`（PEFT 是根 `/health`，MLX 没有 `/health`），已改成先试根 `/health`、再试 `/v1/models`。

**边界**：这是 1.7B + MLX + 合成数据的冒烟，不是真实记录、不是质量评估；没有跑 4B、CPU、CUDA、ROCm 的 4-bit 训练/推理；没有走设置页/数据库的完整 UI 链路。真实显存（GPU）与量化质量损失仍需在对应硬件上测。**2026-11-29 的真实语料版（1.7B ×3、4B ×1、四种配置、盲测）见 §10。**

## 10. 真实数据上的 1.7B / 4B 实测（2026-11-29）

数据与测量方法见 [本地适配器文档五点五节](local-adapter.md)：三份受控语料经应用自己的导入/留出/导出/训练链路，在 M5 Max 上用 MLX 路线真实训练；强模型是真实 MiniMax-M3.1-Flash；盲测裁判也是 MiniMax 模型（不是人）。

### 10.1 两个档位的真实数字

| 项 | Qwen3-1.7B | Qwen3-4B-Instruct-2507 |
|---|---|---|
| revision | `70d244cc86ccca08cf5af4e1e306ecf908b1ad5e` | `cdbee75f17c01a7cc42f958dc650907174af0554` |
| 下载 | 4.08 GB（应用下载器，huggingface.co，217.3 s 早前实测） | 8.06 GB（ModelScope；本机到 HF CDN 只有约 60 KB/s，ModelScope 约 6.5 MB/s；三个权重分片按 HF LFS sha256 校验通过：`75311d91…` / `0b48adbb…` / `7dd39cc…`） |
| 转 4-bit MLX | 934 MB / 4.501 bits/weight | 2.1 GB / 4.501 bits/weight，1.6 s（`model.safetensors` sha256 `2a73c6c2…`；1.7B 的为 `c36f6f1e…`） |
| 训练（阿哲数据、400 iters、16 层、rank 8、batch 2、seq 2048） | wall 38.2 s、峰值 RSS 1.369 GB、适配器 19.95 MB、权重 sha256 `26440663…` | wall 66.2 s、峰值 RSS 2.669 GB、适配器 29.38 MB、权重 sha256 `924f1abc…` |
| 本地服务冷启动（spawn → `/v1/models` 可用） | 848 ms；首个短请求 554 ms | 894 ms；首个短请求 636 ms |
| 整条回复延迟（12 条提示均值，含提示词处理与生成） | 158 ms | 242 ms |
| 浅融合（3 条候选 + 重排）均值 | 358 ms | 467 ms |

### 10.2 质量对比：4B 没有比 1.7B 更好

同一套阿哲 12 条留出提示、同一盲测协议（12 对/格）：

- 两个档位都明显强于「强模型单独」：整条回复 vs 强模型都是 **11:1**，融合 vs 强模型都是 **11:1**。
- **4B vs 1.7B 直接对比：整条回复 1.7B 胜 7:5，融合 6:6**；fp 距离 4B 0.081/0.073 对 1.7B 0.054/0.031（1.7B 更近）。
- 语气参考模式的提示（4B 生成）在 4B 那一轮里 vs 强模型是 8:4（1.7B 是 6:6），但这是 12 对的小差异，不能当作结论。

所以在这份数据、这个训练预算（400 iters、rank 8）下，**「4B 固定档更高质量」没有测出来**：它更慢、更占内存，风格贴合度略差。固定档位仍按显存选 4B 的理由是「更长上下文与更复杂内容上的余量」，那不在这次 12 条短句测量的覆盖范围内；如果后续在真实记录上重复出现「4B 不更好」，应当把 Apple Silicon ≥16 GB 的默认档改回 1.7B。

### 10.3 仍然没验的

- Windows/Linux（PEFT + bitsandbytes 4-bit）与 AMD ROCm：一次都没跑过；`train_peft.py` / `serve_peft.py` 只有 `py_compile` 与单测。
- 纯 CPU 训练：没有跑过。
- 量化质量损失（4-bit vs fp16/bf16 的输出差异）：没有单独测。
- 真实显存（GPU）：没有 GPU 机器，表里的 GPU 数字仍是估算。
- 真人判断：这一轮的裁判是模型。
