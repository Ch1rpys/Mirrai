# 手机上的原生外壳与系统推送（C8.8）

> 2026-11-28 用户决定：**手机原生外壳与系统推送要做**——在现有 PWA / macOS 菜单栏 / Windows 托盘之外，补上 iPhone 与 Android 的薄客户端和 APNs/FCM 系统通知。本机没有苹果/谷歌开发者账号、没有签名、没有 HTTPS 域名，也**没有真机**，所以这一阶段的交付是：**外壳源码 + 服务端推送代码 + 文档 + 测试**，状态 🟡。**真实构建、签名、安装与收到推送都没有验证过**，下面写清哪些没验、该谁验。

## 一、现在仓库里有什么

| 部分 | 在哪 | 状态 |
|---|---|---|
| PWA：分享进来、快捷入口 | `client/public/manifest.webmanifest`、`client/public/sw.js`、`client/src/pages/ShareInbox.tsx` | ✅ 网页侧可验（真机分享未验；**iOS 的 Safari 不支持 Web Share Target**，iPhone 上要从「文件」App 选文件，导入向导会提示） |
| macOS 菜单栏外壳 | `scripts/macos/MirraiMenu.swift`、`scripts/build-macos-app.sh` | ✅ 本机编译过，实际菜单/快捷键见未验证清单 |
| Windows 托盘启动器 | `scripts/windows/launcher/MainForm.cs` | 🟡 本机可用 `-p:EnableWindowsTargeting=true` 交叉编译，未在 Windows 上运行 |
| **iPhone 外壳（源码）** | `mobile/ios/`（WKWebView + APNs） | 🟡 未构建、未签名、未上真机 |
| **Android 外壳（源码）** | `mobile/android/`（WebView + Firebase Messaging） | 🟡 未构建、未签名、未上真机 |
| **服务端系统推送** | `server/_core/native-push.ts`、`server/_core/push.ts`、`server/routers-v6/push.ts`、表 `native_push_devices` | ✅ 机器验收（假 APNs/FCM 对端），真实投递未验 |
| 设置页 | 设置 → 数据 → 通知：显示 APNs/FCM 是否配置、已登记的手机、每台手机的预览开关与移除 | ✅ 组件测试 |
| 出站清单 | `native-push-apns`、`native-push-fcm` 两条，默认关 | ✅ `docs/egress.md` 与代码一致 |

## 二、手机外壳是什么

一个**薄客户端**：不跑数据库、不跑模型、不存对话，只是一个全屏 WebView，加载**用户自己的** Mirrai 服务器地址（`https://…`）。它多做两件事：

1. 把手机的系统推送令牌交给网页（通过下面的桥），网页再登记到自己的服务器；
2. 收到通知时显示，点开后打开 `服务器地址 + /chat/<分身 id>`。

**必须 HTTPS。** iOS 的 App Transport Security 默认只允许 HTTPS；Android 的 manifest 写了 `android:usesCleartextTraffic="false"`。本机开发可以用自签证书或内网 HTTPS，但真机要走可信证书；没有 HTTPS 服务器时外壳只能加载空白/报错，推送也登记不上。

## 三、桥的约定（网页 ↔ 外壳）

| 方向 | Android | iOS |
|---|---|---|
| 网页问外壳要令牌 | `window.MirraiNative.getPushToken()`（同步返回，可能为空） | `window.webkit.messageHandlers.mirraiNative.postMessage({ type: "registerPush" })` |
| 外壳把令牌交给网页 | 调用 `window.mirraiNativeOnToken(token, "android")` | 调用 `window.mirraiNativeOnToken(token, "ios")` |
| 平台名 | `window.MirraiNative.platform()` → `"android"` | 回调的第二个参数 `"ios"` |

网页侧只在检测到上面任一入口时才注册（`client/src/lib/native-shell.ts`）；普通浏览器里什么也不做。令牌形状在两边都按同一条规则校验（16–4096 个字符，字母/数字/`_ : . -`），不合规的不发。

## 四、服务端推送怎么工作

1. `pushToUser` 先把同一事件发给这个账号登记的浏览器订阅，再交给 `sendNativePushToUser`；**手机这一路不依赖浏览器订阅**——只有手机壳、从没在网页里开过浏览器推送的账号也会收到（`366d6318` 之前这里提前返回，手机一条都收不到）。没有 APNs/FCM 凭据时手机这段在读取设备前就返回，不连苹果/谷歌。
2. 服务端查 `native_push_devices`（这个账号登记的手机），按平台分别发：
   - **iOS → APNs**：HTTP/2 `POST /3/device/<token>`，头里是 `apns-topic`（bundle id）、`apns-push-type: alert`、Bearer 提供者令牌；令牌是用 APNs Key（.p8）经 `ES256` 签的 JWT，缓存 45 分钟。
   - **Android → FCM**：先用服务账号 JWT（`RS256`）向 `oauth2.googleapis.com` 换访问令牌（缓存 50 分钟），再 `POST fcm.googleapis.com/v1/projects/<id>/messages:send`。
3. **默认通知不带名字、不带正文**：标题固定 `Mirrai`，正文是「有一条新消息」（按登记时手机的语言）。只有在设置里为这台手机打开预览，才会带分身名和正文前 40 个字——和网页推送的预览规则一样。
4. 投递失败：APNs 410 / BadDeviceToken、FCM 404 / UNREGISTERED 视为令牌已死，直接删掉这一行；其他失败只累加 `failCount` 并写日志（不打印令牌）。一个设备失败不影响其他设备，也**不会**让消息本身失败。
5. 没有配置 APNs/FCM 时整条路径是 no-op，服务器不会连苹果或谷歌；设置页会写「未配置」。

**登记表**：`native_push_devices`（`drizzle/0088_native_push_devices.sql`）：`userId`、`platform`、`token`（唯一）、`locale`、`showPreview`、`userAgent`、`failCount`、`lastSuccessAt`。令牌是这个安装的身份：同一台手机换账号登录时，行会转到新账号，不会把旧账号的通知推过去。**预览开关属于做出选择的账号**：同一账号每次启动重登记（不带预览字段）会保留用户的选择；换账号时预览重置为关，新账号默认只看到「有一条新消息」，不能继承旧账号的「显示名字和内容」。删账号会带走这些行（`deleteUserAccount` 有覆盖测试）。

## 五、数据会经过哪里（出站）

| 出站 | 发什么 | 什么时候 |
|---|---|---|
| `native-push-apns` | 一条系统通知：默认只有种类、分身编号、打开对话的地址和「有一条新消息」；开预览才有分身名与正文前 40 字。提供者令牌在请求头里 | 运营方配了 APNs、账号登记了 iPhone、有主动开口/回信/提醒要送 |
| `native-push-fcm` | 服务账号断言换访问令牌；同样的通知内容 | 同上，Android |

两条都默认关，关法写在 `docs/egress.md`：清空 `APNS_*` / `FCM_*`，或在设置里移除手机。对话正文本身仍然只在用户自己的数据库里；推送只是一句「去看看吧」的信号。

## 六、怎么配（需要账号，本机没做）

### 0. 先有 HTTPS

手机要能访问 `https://<你的服务器>`：域名 + 有效证书（反向代理终止 TLS 也行），端口对手机可达。**不满足这一条，后面都不用做。**

### 1. iOS（需要 Apple Developer Program，约 ¥688/年）

1. Apple Developer → Certificates, IDs & Profiles → 建一个 App ID（bundle id，例如 `com.yourname.mirraishell`），开启 Push Notifications 能力。
2. Keys → 建一个 APNs Key（.p8），记下 **Key ID** 与 **Team ID**，只允许下载一次。
3. 服务器环境变量：`APNS_KEY_ID`、`APNS_TEAM_ID`、`APNS_TOPIC`（= bundle id）、`APNS_PRIVATE_KEY`（.p8 内容，换行写成 `\n`）或 `APNS_KEY_PATH`（指向 .p8 文件）、`APNS_ENVIRONMENT`（Xcode 直连真机的开发签名用 `sandbox`，TestFlight/上架用 `production`）。
4. 打开 `mobile/ios/project.yml`：把 `PRODUCT_BUNDLE_IDENTIFIER` 改成上一步的 bundle id；打开 `mobile/ios/MirraiShell/Info.plist`，把 `MirraiServerURL` 改成你的 HTTPS 地址。
5. 用 Xcode 打开（`xcodegen generate` 生成工程后打开，或按 `mobile/README.md` 手建工程），选自己的 Team 签名，连真机运行。第一次启动会请求通知权限；允许之后，令牌会经网页登记到服务器。
6. 回到网页设置 → 数据 → 通知，应能看到这台 iPhone；点「发一条试试」验证（**只要这台手机已经登记，按钮就会出现，不要求浏览器推送也打开**）。本机**没有验过这一步**。

### 2. Android（需要 Google Play 开发者账号才上架；只装到自己手机上不需要）

1. Firebase 控制台建项目、加 Android 应用（包名例如 `com.example.mirraishell`），下载 `google-services.json` 放到 `mobile/android/app/`（**不要提交**，仓库 `.gitignore` 已挡）。
2. Firebase 项目设置 → 服务账号 → 生成新的私钥（JSON），把 `project_id`、`client_email`、`private_key` 填到服务器环境变量 `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY`（`private_key` 里的换行写成 `\n`）。
3. 改 `mobile/android/app/src/main/res/values/strings.xml` 的 `server_url` 为你的 HTTPS 地址；要改包名就同时改 `applicationId` 与 `google-services.json` 对应项。
4. 用 Android Studio 构建并签名（debug 或 release）。Android 13+ 首次启动会请求通知权限（`POST_NOTIFICATIONS`）。允许后回到网页设置 → 数据 → 通知，应能看到这台手机，并可以点「发一条试试」看锁屏（这台手机登记后按钮就会出现，**不要求浏览器推送也打开**）。
5. 本机**没有构建、没有真机验证过**。

## 七、没验的（要看这一段）

- **真实构建与签名**：iPhone 需要 Xcode + Apple 账号；Android 需要 Android SDK + 签名。本机只有源码，**两个外壳都没有编译过**。
- **真实推送**：没有 APNs Key、没有 FCM 服务账号、没有真机，所以「装到手机上收到一条通知」一次都没发生过。服务端只在假 APNs/FCM 对端上验过请求形状、JWT 签名、令牌失效清理和「一个设备失败不影响别人」。
- **HTTPS 真机链路**：没有在真机上验证证书、反向代理、端口可达性。
- **iPhone 的 APNs 环境**：开发签名走 `api.sandbox.push.apple.com`，上架/TestFlight 走 `api.push.apple.com`；两者没有真实 Key 可切。
- **后台/前台行为**：应用在前台时通知如何呈现、点开通知的深链、Android 通知渠道的观感，都只在代码里，没有真机。
- **平台的限额与审核**：APNs/FCM 的速率限制、Firebase 免费额度、App Store / Google Play 审核，本机不验。
- **iOS 通知扩展**：没有做 Notification Service Extension（图片/自定义展示）；通知只显示文字。
- **真实数据**：默认不带内容的通知在锁屏上到底长什么样、会不会泄露「有消息」这个事实，由你决定是否接受。

验的顺序：先 HTTPS → 再 iOS/Android 各冒烟一次（设置页能看到手机、能收到「有一条新消息」）→ 再验预览开关与死令牌清理。验完把结果写回 `docs/exec-v6-progress.md` 的未验证清单；在那之前 C8.8 保持 🟡。

**本机已经验到哪一步**（实现会话 2026-11-28 亲手跑）：`xcrun --sdk iphoneos swiftc -typecheck -target arm64-apple-ios16.0` 对两个 Swift 源文件退出码 0（用的是 Xcode 自带 iPhoneOS SDK，只做类型检查，**没有生成 Xcode 工程、没有签名、没有装到真机**）；两个 iOS plist 过 `plutil -lint`；Android 的 manifest、strings、themes、drawable 过 `xmllint --noout`；`server/mobile-shell.test.ts` 6 项结构检查通过。本机**没有 gradle 与 Android SDK 构建工具链，也没有 xcodegen**，所以两个工程都没构建过。

## 八、和「数据不出本机」的关系

这是一个**用户自己决定**的取舍：系统推送必须经过苹果（APNs）或谷歌（FCM）中转，这是 iOS/Android 的规则，不是实现的选择。Mirrai 做的限制是：

- 默认通知里没有名字、没有正文，只有「有一条新消息」；
- 预览要用户自己为每台手机单独打开；
- 推送链路只在运营方配置了凭据、用户登记了手机、并且真的有一条要送达的消息时才发生；两条出站都默认关、写在出站清单里；
- 对话、记录、记忆仍然只存在用户自己的服务器上，不经过推送服务；
- 外壳里没有分析/统计 SDK，只有系统框架与 Firebase Messaging（Android 推送所必需）。
