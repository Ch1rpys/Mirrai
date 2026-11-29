# 本地适配器用哪个模型（B9.1 设计稿，2026-11-29）

## 1. 决定：固定两个硬件档，按机器自动选

不再让用户挑模型，而是按显存自动选一个**固定档**（每个档只有一个 revision、一个许可证、固定地址）：

| 档位 | 模型 | revision | 许可证 | 下载体积 | 参数量 / 上下文 | 给谁 |
|---|---|---|---|---|---|---|
| 小档 | `Qwen/Qwen3-1.7B` | `70d244cc86ccca08cf5af4e1e306ecf908b1ad5e` | Apache-2.0 | 约 4.08 GB | 1.7B / 40,960 | **8 GB 显存**的显卡、纯 CPU、AMD（显存读不准）、Intel |
| 大档 | `Qwen/Qwen3-4B-Instruct-2507` | `cdbee75f17c01a7cc42f958dc650907174af0554` | Apache-2.0 | 约 8.06 GB | 4B / 262,144 | **16 GB 以上显存**、Apple Silicon ≥ 24 GB 统一内存 |

**自动选择规则**（`server/adapter/model-registry.ts` 的 `recommendedAdapterModel`）：

- NVIDIA：读 `nvidia-smi` 的显存；≥ 16 GB → 4B，否则 1.7B；
- Apple Silicon：统一内存 ≥ 24 GB → 4B，否则 1.7B；
- AMD：Windows 驱动报告的显存经常被截到 4 GB，不可信 → 一律 1.7B（至少保证能训练）；
- CPU / Intel：一律 1.7B（4B 在 CPU 上能塞进内存，但要跑几天，不作为推荐）。

大档在装不下的机器上不会被推荐；`startTraining` 也会拒绝（防止旧客户端或手改请求在 8 GB 卡上启动 4B 训练）。

**为什么不是 Qwen3.5 / 3.8**：它们是 `Qwen3_5ForConditionalGeneration` 多模态模型，现有文本-only 的 PEFT 训练脚本、macOS MLX 路线和自带 `serve_peft.py` 都不支持；换名字不等于换架构。**为什么不是 14B**：训练脚本是全精度 LoRA（不是 4-bit QLoRA），14B fp16 训练要 ~40 GB 显存；4B 是 16 GB 卡能落地、风格适配质量也够的选择。

**官方地址与镜像**（写进注册表，UI 直接显示）：

- 1.7B：https://huggingface.co/Qwen/Qwen3-1.7B ；https://hf-mirror.com/Qwen/Qwen3-1.7B ；https://modelscope.cn/models/Qwen/Qwen3-1.7B
- 4B：https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507 ；https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507 ；https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507

不打包权重：发布包带运行时（Python/torch/脚本），模型按硬件选一个、用户确认后下载。

## 2. 显存 / 内存估算（全精度 LoRA，未实测）

假设：基座权重 bf16 且冻结；LoRA 参数 + AdamW；启用 gradient checkpointing；PyTorch SDPA（高效注意力）；不含 4-bit 量化。值为**估算区间**，真实值受 CUDA/ROCm 版本、分配器、Windows WDDM 驱动预留影响；Windows 上可用显存通常比标称少 0.7–1 GB。

| 模型 | 场景 | 显存/内存估算 | 结论 |
|---|---|---|---|
| **1.7B**（权重约 3.4 GB） | batch 1 × seq 1024 | 约 5.0–5.8 GB 显存 | 8 GB 卡稳 |
| | batch 1 × seq 1536（小档默认） | 约 5.5–6.5 GB 显存 | 8 GB 卡可用，推荐 |
| | batch 2 × seq 2048 | 约 7.5–8.5 GB | 8 GB 卡有 OOM 风险，不默认 |
| | 纯 CPU 训练 | 约 6–8 GB 内存 | 能跑，速度是小时到天级 |
| | 推理 | 约 4–5 GB 显存/内存 | 8 GB 卡轻松 |
| **4B**（权重约 7.4–8.0 GB） | batch 1 × seq 512 | 约 9.5–11 GB 显存 | 8 GB 卡**不可能**；12 GB 勉强但风险高 |
| | batch 1 × seq 1024（大档默认） | 约 10–12 GB 显存 | 16 GB 卡可用，Windows 上别贴边 |
| | batch 2 × seq 2048 | 约 14–17 GB 显存 | 16 GB 可能紧，24 GB 稳 |
| | 纯 CPU 训练 | 约 16–20 GB 内存 | 内存能塞，但要几天，不推荐 |
| | 推理 | 约 9–10 GB | 8 GB 卡放不下 |

**8 GB 显卡用户的结论**：只能用 **Qwen3-1.7B**，batch 1、seq 1536；4B 的权重本身就把 8 GB 占满，训练一定 OOM。**纯 CPU 用户**：只能用 1.7B，可以训练但很慢；建议先用小记录量试，或直接用云端模型、不训练本地适配器。

**可选优化（本次没做）**：4-bit QLoRA 会把 4B 权重降到约 2.2–2.5 GB，8 GB 卡理论能训练，但需要 bitsandbytes（Windows CUDA / ROCm 支持情况复杂）、量化后的 PEFT 保存/加载与推理链路也要改；这是下一版的事，不是改个参数。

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
- 不能做（记未验证）：真实下载 8 GB、大陆网络实际速度、断网/限速下的重试、真实浏览器进度条观感、Windows 实机。
- 模型效果（训练后是否更像 TA）仍然要真实训练和真人盲测，不在本设计内。
