# QQ 官方机器人通道（C9.1）

Mirrai 可以让分身住在 QQ 上：在 QQ 开放平台创建一个官方机器人，用 **WebSocket 长连接** 收消息、发回复。长连接是应用主动连出去，所以**不需要公网 IP、域名、HTTPS 证书或回调地址**，和 Telegram / Discord / Matrix 三条通道一样适合放在自己的机器上。

> **状态**：🟡 已实现，协议按官方文档核对、用 mock 协议对端覆盖了绑定、重连、发送失败等行为；**真实 QQ 机器人账号没有验过**（本机没有账号）。填好凭据之后的第一次真实收发、绑定与重连需要你亲自验一次，步骤见文末。

## 一、在 QQ 开放平台创建机器人

1. 打开 [QQ 开放平台](https://q.qq.com/)（登录后进机器人管理端），完成主体认证并创建一个机器人。
2. 进入这个机器人的管理端，在「开发设置」里找到 **AppID** 与 **AppSecret**。这两个值就是 Mirrai 需要的。
   - 同一页还会显示一个 **Token**。开放平台的「启动接入」文档已经写明 **Token 鉴权已废弃**，改为用 AppID + AppSecret 换 Access Token；Mirrai 的设置页仍然有 Token 这一格（方便你记录旧机器人上的值），但它**不参与当前鉴权**，可以留空。
3. 在「事件订阅与回调地址」里把接收方式选成 **WebSocket**（不要选 Webhook）。改完立即生效。
   - 选 WebSocket 之后，不必配置回调 URL，也不需要域名或证书。
4. 让机器人能和你说话：
   - 你自己的管理员账号可以直接测试，不需要额外的沙箱配置（官方 FAQ：「使用管理员账号进入新版机器人管理端后，管理员账号可直接测试使用，无需沙箱环境」）。
   - 其他测试 QQ 号：在「开发设置 → 内部体验号码」里添加（最多 20 个），不受「服务范围」限制。
   - 个人主体的机器人不能公开给任意用户私聊；企业主体可以在「服务范围」里开放。详见 [QQ Bot 介绍与接入指南](https://bot.q.qq.com/wiki/) 第 5 节。
5. 在 QQ 里打开这个机器人的资料页，给它发一条消息（单聊）。

## 二、在 Mirrai 里填凭据

打开 **设置 → 通道 → 机器人通道 → QQ**，填：

| 字段 | 说明 |
|---|---|
| AppID | 必填。机器人管理端「开发设置」里的那串数字。 |
| AppSecret | 必填。和 AppID 一起换 Access Token。输入框是 `password`，保存后不再显示。 |
| Token | 可选。旧版机器人 Token（官方已标记废弃），保存但不用；可以留空。输入框是 `password`。 |
| 环境 | 正式 / 沙箱。新版管理端不需要沙箱；这个选项对应旧版频道机器人环境，见下文。 |
| 事件订阅 intents | 默认 `33554432`（即 `1 << 25`，`GROUP_AND_C2C_EVENT`，覆盖单聊 `C2C_MESSAGE_CREATE`）。机器人没有权限的 intents 会让平台直接关闭连接（错误码 4013 / 4014）。 |
| 命令前缀 | 默认 `/`。绑定口令用它，例如 `/bind 123456`。留空表示直接发 `bind 123456`。 |

点「保存凭据」，再点「启动」。启动后卡片上会显示一个**六位一次性口令**。

凭据是**加密后**存在本机数据库里的（`channel_states.credentialsEnc`，AES-256-GCM，密钥来自 `JWT_SECRET`）；接口只回一个打了码的 AppID，AppSecret / Token 不会回显。点「清除凭据」会停掉通道并回到「未配置」。

没有界面的部署可以用环境变量兜底（优先级低于设置页）：

```bash
QQ_BOT_APP_ID=
QQ_BOT_APP_SECRET=
QQ_BOT_TOKEN=
```

## 三、绑定自己的账号

机器人账号是公开的，谁都能给它发消息，所以**没有绑定的会话不会收到任何回复，也不会调用模型或写数据库**。

1. 在 Mirrai 的 QQ 卡片上抄下六位口令（例如 `123456`）。
2. 在 QQ 里给机器人发：`/bind 123456`（如果你改过命令前缀，用你自己的前缀）。
3. 绑定成功后机器人回一句「我是用聊天记录重建的数字分身，不是本人」。之后就可以正常聊天了；命令（`/使用`、`/分身列表`、`/毕业` 等）与网页端共用。
4. 口令绑好你的账号或连错三次后作废；重新启动通道不会换新口令（同一个口令继续有效直到上述两种情况之一）。

## 四、长连接为什么不需公网回调

连接方向是 **Mirrai → QQ 开放平台**：

1. `POST https://api.bot.qq.com/app/getAppAccessToken`，用 AppID + AppSecret 换 `access_token`（有效期 7200 秒，快过期时自动换）。
2. `GET https://api.bot.qq.com/gateway`（带 `Authorization: QQBot <access_token>`）拿网关地址，例如 `wss://api.bot.qq.com/websocket/`。
3. 连接网关：等 op 10 Hello（心跳周期）→ 发 op 2 鉴权（`QQBot <access_token>` + intents）→ 收 READY。断线重连时发 op 6 Resume 续上会话。
4. 收到 `C2C_MESSAGE_CREATE` 后，用 `POST https://api.bot.qq.com/v2/users/{user_openid}/messages` 被动回复（带原消息 `msg_id`；被动回复窗口 60 分钟、每条最多 4 次）。

所以机器上只要有出网权限就行，不需要开放入站端口。

## 五、沙箱与正式环境

- **新版管理端（当前）**：官方 FAQ 写明不需要沙箱环境——管理员账号可直接测试，其他测试号用「内部体验号码」。正式上线的差别在「服务范围」与主体认证（个人主体不能公开使用；企业主体可以公开）。
- **旧版频道机器人**：曾有一个独立的沙箱环境（`https://sandbox.api.sgroup.qq.com`），只收测试频道的事件。Mirrai 设置页的「环境」选择保留了这一项，选「沙箱」时网关与消息请求会发往旧沙箱地址，而换取 access_token 仍用生产域名 `api.bot.qq.com`（旧沙箱是否需要单独换 token，我们没有真实账号可核）；**这条旧路径没有在真实账号上验证过**，新机器人请选「正式环境」。
- 正式环境可以配置 **IP 白名单**（机器人管理端「开发设置」），配了之后只有白名单 IP 能连 WebSocket、调 OpenAPI。把 Mirrai 所在机器的出口 IP 加进去即可；白名单不影响沙箱（旧版）。
- 官方文档：[启动接入](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/getting-started.html)、[获取访问凭证](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/access-token.html)、[WebSocket 方式](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/websocket.html)、[事件订阅 Intents](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/payload.html)、[单聊消息事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html)、[发送单聊消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages.post.html)、[常见问题](https://bot.q.qq.com/wiki/bot_FAQ/)。

## 六、平台限制（会和不在的时候有关的）

- **被动回复窗口**：用户发来一条消息后 60 分钟内可以回复，每条最多 4 条回复（同一 `msg_id` 的 `msg_seq` 不能重复）。
- **主动消息**：没有原消息可回复时（例如「晚点回」「回信」这类延迟送达），发的是主动消息；平台有独立频控（单聊每用户每天 1000 条等），而且用户可以在机器人资料页关掉「允许主动发送」。发送失败会记在这个通道的 `lastError` 里，不影响网页端。
- **语音/图片**：这个通道目前只收发文字；语音条与图片（`attachments`）会被忽略，不会当作文本喂给分身。
- **群聊**：只处理单聊（C2C）。群里 @ 机器人的消息一律忽略——分身的群聊在网页端 `/group/:id` 里（C9.8）。
- **文本长度**：平台没有公开上限，超长的回复会被平台拒绝（错误码 40054007）。Mirrai 会按分身平时的长度生成，若被拒绝会在对话里显示发送失败提示。

## 七、还没验的

真实 QQ 机器人账号没有在开发机上跑过。要验的话：

1. 按上面第一、二节创建机器人、填好 AppID / AppSecret，保持「环境 = 正式」，启动通道。
2. 抄下六位口令，在 QQ 单聊里发 `/bind <口令>`，确认回「…数字分身…」；再发一句话，确认回复来自分身。
3. 断网 20 秒左右再恢复，或重启应用，确认通道自动重连、继续回话（绑定保存在 `channel_bindings`，不需要重绑）。
4. 把 AppSecret 改错再启动，确认设置页显示错误、进程不崩。
5. 发一条超长消息或图片，确认被忽略/提示，不出现假成功。

任何一步不对，把这个通道的 `lastError`（设置页会显示）和服务器日志里带 `[QQ]` 的行发出来即可——日志里不带凭据明文。
