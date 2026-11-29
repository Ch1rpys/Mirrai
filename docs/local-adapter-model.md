# 本地适配器用哪个模型（B9.1 设计稿，2026-11-29）

## 1. 决定：固定一个模型

**`Qwen/Qwen3-4B-Instruct-2507`**，所有用户在「设置 → 本地适配器」里下载的都是它，不再让用户在模型列表里挑。

| 项 | 值 |
|---|---|
| Hugging Face | `Qwen/Qwen3-4B-Instruct-2507` |
| 固定 revision | `cdbee75f17c01a7cc42f958dc650907174af0554` |
| 参数 / 架构 | 约 4B；`Qwen3ForCausalLM`（纯文本因果 LM） |
| 许可证 | Apache-2.0 |
| 下载体积 | 约 8.06 GB（3 个 safetensors 分片 + tokenizer/config） |
| 上下文 | 262,144 token（训练只取需要的长度） |
| 官方地址 | https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507 |
| 大陆镜像（默认） | https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507 |
| 大陆镜像（备用） | ModelScope 同名页面：https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507 （目前只作为手动备用，见 §5） |

**为什么是这个：**

- **不是 Qwen2.5**：用户指出 2.5 太老；Qwen3 系列（1.7B/4B/8B/14B）是纯文本 `Qwen3ForCausalLM`，现有的 HF PEFT 训练脚本和 macOS 的 mlx-lm 都能直接加载，训练/推理链路不需要改架构。
- **不是 Qwen3.5 / 3.8**：它们是 `Qwen3_5ForConditionalGeneration` 多模态模型（pipeline 是 image-text-to-text），现有文本-only 的 PEFT 脚本、MLX 路线和 bundled `serve_peft.py` 都不支持这个架构；要用它得另写多模态加载/训练/服务，属于下一版的事，不是把模型名一换就行。
- **不是 14B**：我们的训练脚本是全精度 LoRA（不是 4-bit QLoRA），14B fp16 训练需要约 40 GB 以上显存；4B 在 12–16 GB 显存的机器上才有现实可能。4B 的风格适配质量对「语气参考」这一个用途已经足够。
- **不是 1.7B**：4B 的指令跟随和中文表达明显更好，而下载体积 8 GB 对「可选功能」还能接受；比 8B 省一半时间和显存。
- **不打包权重**：模型权重不进安装包（+8 GB 不现实，且许可证允许再分发但没必要），用户点确认后从固定地址下载。

## 2. 硬件要求（写进界面提示）

| 场景 | 要求 | 体验 |
|---|---|---|
| 下载 + 仅训练上下文很小 | 磁盘 ≥ 12 GB 空闲；RAM ≥ 8 GB | 能下、能加载 |
| 训练（推荐） | NVIDIA/AMD 显卡，显存 ≥ 12 GB；或 Apple Silicon 统一内存 ≥ 24 GB | 可跑，时长取决于记录量 |
| 纯 CPU 训练 | RAM ≥ 16 GB | 能跑但很慢（小时到天级），界面明确警告「建议先插电、睡觉前跑」 |
| 磁盘不足 | 下载前服务端检查数据根所在分区空闲空间 | 直接拒绝并提示需要多少 GB |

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
