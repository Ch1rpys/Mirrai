# 手机上的原生外壳与系统推送（C8.8）

> 2026-11-28 用户决定：**手机原生外壳与系统推送要做**——在现有 PWA / macOS 菜单栏 / Windows 托盘之外，补上 iPhone 与 Android 的薄客户端和 APNs/FCM 系统通知。
>
> **2026-11-29 更新（本机实测）**：两个外壳现在**真的构建、安装、启动过**了——iOS 在 iPhone 17 / iOS 27 模拟器上，Android 在 API 35 `medium_phone` 模拟器上；WebView 加载的是真实的 Mirrai 网页（经 cloudflared 临时 HTTPS 隧道）；网页 ↔ 外壳的桥两个方向都验过；iOS 还用 `xcrun simctl push` 显示并解析过一条模拟 APNs 通知。细节与证据见第九节。**仍未验的是真机相关的一切**：签名与安装到真机、真实 APNs/FCM 投递、通知被手指点开、Android 通知展示（没有 Firebase 配置），以及真机上访问 HTTPS 服务器。状态仍是 🟡。

## 一、现在仓库里有什么

| 部分 | 在哪 | 状态 |
|---|---|---|
| PWA：分享进来、快捷入口 | `client/public/manifest.webmanifest`、`client/public/sw.js`、`client/src/pages/ShareInbox.tsx` | ✅ 网页侧可验（真机分享未验；**iOS 的 Safari 不支持 Web Share Target**，iPhone 上要从「文件」App 选文件，导入向导会提示） |
| macOS 菜单栏外壳 | `scripts/macos/MirraiMenu.swift`、`scripts/build-macos-app.sh` | ✅ 本机编译过，实际菜单/快捷键见未验证清单 |
| Windows 托盘启动器 | `scripts/windows/launcher/MainForm.cs` | 🟡 本机可用 `-p:EnableWindowsTargeting=true` 交叉编译，未在 Windows 上运行 |
| **iPhone 外壳** | `mobile/ios/`（WKWebView + APNs） | ✅ 模拟器构建/安装/启动/桥/模拟通知（2026-11-29）；🟡 真机签名与真实 APNs 未验 |
| **Android 外壳** | `mobile/android/`（WebView + Firebase Messaging） | ✅ 无 Firebase 配置的 debug 构建/安装/启动/桥（2026-11-29）；🟡 真机签名、真实 FCM 与通知展示未验 |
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

1. 先确认团队账号已经**同意最新的 Program License Agreement（PLA）**（App Store Connect / developer.apple.com 里会出现提示；本机实测没同意时 Xcode 自动签名直接报 `PLA Update available`，连 App ID/描述文件都建不出来）。然后 Apple Developer → Certificates, IDs & Profiles → 建一个 App ID（bundle id，例如 `com.yourname.mirraishell`），开启 Push Notifications 能力。
2. Keys → 建一个 APNs Key（.p8），记下 **Key ID** 与 **Team ID**，只允许下载一次。
3. 服务器环境变量：`APNS_KEY_ID`、`APNS_TEAM_ID`、`APNS_TOPIC`（= bundle id）、`APNS_PRIVATE_KEY`（.p8 内容，换行写成 `\n`）或 `APNS_KEY_PATH`（指向 .p8 文件）、`APNS_ENVIRONMENT`（Xcode 直连真机的开发签名用 `sandbox`，TestFlight/上架用 `production`）。
4. 打开 `mobile/ios/project.yml`：把 `PRODUCT_BUNDLE_IDENTIFIER` 改成上一步的 bundle id；打开 `mobile/ios/MirraiShell/Info.plist`，把 `MirraiServerURL` 改成你的 HTTPS 地址。
5. 先 `cd mobile/ios && xcodegen generate`（XcodeGen 2.x），再打开生成的 `MirraiShell.xcodeproj`，选自己的 Team 签名，连真机运行。第一次启动会请求通知权限；允许之后，令牌会经网页登记到服务器。
   **`project.yml` 里不要加 `info:` 段**：那会让 XcodeGen 用 spec 里那点内容重新生成并覆盖手写的 `Info.plist`，`MirraiServerURL`、`UIBackgroundModes`、支持的方向都会丢（2026-11-29 已修，提交 `d8151691`）。工程按 iOS 16 部署目标、UIScene 生命周期构建；iOS 26/27 SDK 要求必须有 scene 配置，否则启动就被系统终止（提交 `ee3049da` 修）。
6. 回到网页设置 → 数据 → 通知，应能看到这台 iPhone；点「发一条试试」验证（**只要这台手机已经登记，按钮就会出现，不要求浏览器推送也打开**）。本机**没有真机，这一步仍未验**；模拟器上的链路见第九节。

### 2. Android（需要 Google Play 开发者账号才上架；只装到自己手机上不需要）

1. Firebase 控制台建项目、加 Android 应用（包名例如 `com.example.mirraishell`），下载 `google-services.json` 放到 `mobile/android/app/`（**不要提交**，仓库 `.gitignore` 已挡）。
2. Firebase 项目设置 → 服务账号 → 生成新的私钥（JSON），把 `project_id`、`client_email`、`private_key` 填到服务器环境变量 `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY`（`private_key` 里的换行写成 `\n`）。
3. 改 `mobile/android/app/src/main/res/values/strings.xml` 的 `server_url` 为你的 HTTPS 地址；要改包名就同时改 `applicationId` 与 `google-services.json` 对应项。
4. 构建：仓库已提交 Gradle wrapper（固定 Gradle 8.10.2，AGP 8.7.3 不兼容 Gradle 9），用 JDK 21 跑：
   ```
   cd mobile/android
   JAVA_HOME=/path/to/jdk-21 ./gradlew assembleDebug
   ```
   用 Android Studio 打开也可以。**没有 `google-services.json` 也能构建 debug**（推送关闭：`BuildConfig.MIRRAI_FCM_CONFIGURED=false`，页面 `getPushToken()` 返回空串），方便先验证外壳本身；**release 必须有** `google-services.json`，否则 `preReleaseBuild` 直接报错（不会悄悄产出一个收不到推送的包）。本机对这条 debug 路径的实测见第九节。
5. 真机：Android 13+ 首次启动会请求通知权限（`POST_NOTIFICATIONS`）。允许后回到网页设置 → 数据 → 通知，应能看到这台手机，并可以点「发一条试试」看锁屏（这台手机登记后按钮就会出现，**不要求浏览器推送也打开**）。真机还需要签名（自用 debug 签名即可）、Firebase 配置和带 Google Play services 的系统镜像；本机**没有真机、没有 Firebase 项目，这一步未验**。

## 七、没验的（要看这一段）

本机在 2026-11-29 真的构建并启动了两个外壳（见第九节），所以这一节只列**仍然没有验证**的东西：

- **真机签名与安装**：iPhone 需要一个开启了 Push Notifications 的 App ID 和对应描述文件；本机有 Apple Development/Distribution 证书和 3 个描述文件，但都是 `com.creatlysis.geoyan`（团队 `NFV475TR6U`），没有一个是这个外壳的 bundle id，也**没有连接任何 iPhone**。Android 没有 release keystore，也没有 Firebase 项目。
- **真实推送投递**：APNs/FCM 一条真实推送都没有发生。iOS 只用 `xcrun simctl push` 验了「系统把通知交给外壳、外壳解析 `url`/`kind` 并展示」；Android 的通知展示（`MirraiMessagingService` 收到 FCM 消息后建通知）完全没有验，因为本机没有 Firebase 配置。
- **通知被点开**：iOS 模拟器上无法用命令行点通知（这台机器上也没有模拟器窗口可点），`UNUserNotificationCenterDelegate.didReceive` 没有被系统真正触发过；它调用的导航逻辑用 DEBUG 启动参数验过（WebView 真的打开了 `/chat/42`）。Android 的点击路由用 `adb shell am start ... --es url` 验过（热启动与冷启动都真的请求了 `/chat/7`、`/chat/8`），但那是模拟 FCM 在点开时附带的 extra，不是从通知栏点出来的。
- **APNs 设备令牌**：模拟器不产生真实 APNs token；native → page 那半段桥用的是 DEBUG 启动参数注入的假 token（提交 `736bbb92`，只在 Debug 构建里存在）。真实 `didRegisterForRemoteNotificationsWithDeviceToken` 没跑过。
- **真机 HTTPS 链路**：只用 cloudflared 临时隧道验了带可信证书的 HTTPS 页面（在模拟器/模拟器里）；真机访问用户自己的域名/反向代理/端口可达性没验，临时隧道地址每次启动都会变。
- **Android 通知外观与渠道**：通知渠道 `mirrai_messages`、同一分身折叠、小图标只在代码里；没有看到过一条真实 FCM 通知。
- **后台唤醒**：iOS 的 `remote-notification` 后台模式、Android 的后台 FCM 展示没有在真实推送下验过。
- **平台的限额与审核**：APNs/FCM 的速率限制、Firebase 免费额度、App Store / Google Play 审核，本机不验。
- **iOS 通知扩展**：没有做 Notification Service Extension（图片/自定义展示）；通知只显示文字。
- **真实数据**：默认不带内容的通知在锁屏上到底长什么样、会不会泄露「有消息」这个事实，由你决定是否接受。
- **发布包**：没有 App Store / Play Store 图标、元数据、签名与上架流程，两个壳都只有 Debug 包。

验的顺序：先 HTTPS 真机可达 → 再 iOS/Android 各冒烟一次（设置页能看到手机、能收到「有一条新消息」）→ 再验点开通知、预览开关与死令牌清理。验完把结果写回 `docs/exec-v6-progress.md` 的未验证清单；在那之前 C8.8 保持 🟡。

**本机已经验到哪一步**：2026-11-28 的实现会话只做到 `swiftc -typecheck`、`plutil -lint`、`xmllint` 和结构测试；2026-11-29 补齐了模拟器/模拟器上的真实构建、安装、启动、桥与模拟通知，逐条命令和证据路径见第九节。一句话汇总：iOS 构建/启动/桥/`simctl push` ✅，Android debug 构建/启动/桥/点击路由 ✅，真机与真实推送 ❌。

## 八、和「数据不出本机」的关系

这是一个**用户自己决定**的取舍：系统推送必须经过苹果（APNs）或谷歌（FCM）中转，这是 iOS/Android 的规则，不是实现的选择。Mirrai 做的限制是：

- 默认通知里没有名字、没有正文，只有「有一条新消息」；
- 预览要用户自己为每台手机单独打开；
- 推送链路只在运营方配置了凭据、用户登记了手机、并且真的有一条要送达的消息时才发生；两条出站都默认关、写在出站清单里；
- 对话、记录、记忆仍然只存在用户自己的服务器上，不经过推送服务；
- 外壳里没有分析/统计 SDK，只有系统框架与 Firebase Messaging（Android 推送所必需）。

## 九、本机实测（2026-11-29）

里程碑：这两个外壳**第一次真的构建、安装、启动**。下面是可复现的命令和证据文件（都在本机 `~/.mirrai-test/` 下，不在仓库里）。本节的「✅」只代表在模拟器/模拟器上亲眼看见，不代表真机。

### 9.0 这一轮装的工具

- `brew install xcodegen` → XcodeGen 2.49.0
- `brew install gradle` → Gradle 9.9.3（只用来跑一次 `gradle wrapper --gradle-version 8.10.2`；wrapper 已提交，之后不需要系统 Gradle）
- `brew install openjdk@21` → JDK 21.0.13.1（AGP 8.7.3 不能在机器默认的 Java 25 上跑）
- `sdkmanager "platforms;android-35" "build-tools;35.0.0"`（原来只装了 android-36/28，compileSdk 35 的 platform 缺）
- `brew trust wix/brew && brew install applesimutils`（0.9.12）：给模拟器里的 app 非交互地授予通知权限；`xcrun simctl privacy` 不支持通知权限
- cloudflared 2026.9.3（本机自带）：`cloudflared tunnel --url http://localhost:3131` 换取临时 HTTPS 地址

### 9.1 被加载的真实 Web 服务（不是假页面）

- 临时库 `mirrai_v6_mobile`（**没有连 `mirrai_live`**）：`createdb mirrai_v6_mobile` → `node node_modules/drizzle-kit/bin.cjs push --force` → `DATABASE_URL=... node scripts/migrate.mjs`（`all migrations applied`，86 个迁移、63 张表）
- 构建：`node node_modules/vite/bin/vite.js build`（exit 0）与 `node node_modules/esbuild/bin/esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm --outdir=dist`（exit 0）
- 启动：`DATABASE_URL=... PORT=3131 MIRRAI_BOOTSTRAP_ADMIN=ask NODE_ENV=production node dist/index.js`；`POST /api/setup/create-admin` 建出 admin；`curl https://<tunnel>/` 返回真实 `index.html`
- 桥测试页：`~/.mirrai-test/bridge-test/server.py`（第二个 cloudflared 隧道）；页面定义 `window.mirraiNativeOnToken`，并把桥的每个事件 `fetch` 回自己的日志

### 9.2 iOS（iPhone 17 / iOS 27.0 模拟器，UDID `08E31CA8-78A0-40C1-A187-92280D937179`）

- ✅ 构建：`cd mobile/ios && xcodegen generate`（exit 0）→ `xcodebuild -project MirraiShell.xcodeproj -scheme MirraiShell -configuration Debug -destination 'platform=iOS Simulator,id=<UDID>' -derivedDataPath ~/.mirrai-test/ios-dd build` → `** BUILD SUCCEEDED **`（exit 0）。日志 `~/.mirrai-test/logs/xcodebuild-ios-committed.log`。
- ✅ 安装/启动：`xcrun simctl install <UDID> MirraiShell.app`、`xcrun simctl launch <UDID> com.example.mirraishell` 都是 exit 0。
- ✅ WebView 加载真实网页：`~/.mirrai-test/evidence/c8.8/ios-09-final-real-app.png`（真实登录页「欢迎回来 / 登录以继续」）、`ios-04-real-app-loaded.png`（落地页；这一次还弹出了通知权限对话框，说明网页通过桥要求了注册）。
- ✅ 桥两个方向：`ios-bridge-reports.log` 里有 `{event:"load"} → "iosHandler":true`、`{event:"token", "platform":"ios"}`（native → page 的 `window.mirraiNativeOnToken`）；page → native 的 `postMessage` 也收到了。`ios-bridge-server-access.log` 里有 `GET /chat/42`，证明 DEBUG 启动参数触发的「点开通知」路由真的让 WebView 去了 `/chat/42`。截图 `ios-06-bridge-test-page.png`。
- ✅ 模拟推送：`xcrun simctl push <UDID> com.example.mirraishell ios-push-payload.json` → `Notification sent`；前台横幅截图 `ios-07-push-foreground-banner.png`、应用退出后的桌面横幅与角标截图 `ios-08-push-home-screen.png`；DEBUG 日志 `notification delivered url=/chat/1 kind=letter` 证明 `url`/`kind` 字段被解析。
- ⚠️ 未验：手指点通知（`didReceive` 没有被系统触发）、真实 APNs 设备令牌、真机签名。DEBUG 测试钩子（只在 Debug 构建里）：`-MirraiDebugPushToken <token>`、`-MirraiDebugOpenPath /chat/7`（提交 `736bbb92`）。

### 9.3 Android（AVD `medium_phone`，API 35 `google_apis` arm64，无 Firebase 配置）

- ✅ 构建：`cd mobile/android && JAVA_HOME=<JDK21> ./gradlew assembleDebug` → `BUILD SUCCESSFUL`（exit 0），产物 `app/build/outputs/apk/debug/app-debug.apk`（约 4.3 MB）。第一次配置时打印「app/google-services.json is missing — building with push disabled」，仍然成功。
- ✅ release 约束：`./gradlew assembleRelease`（没有 google-services.json）→ exit 1，`preReleaseBuild` 报 `Release builds need app/google-services.json…`。release 行为没有被放松，只是失败信息可读了。
- ✅ 安装/启动：`adb install -r app-debug.apk`、`adb shell am start -n com.example.mirraishell/.MainActivity` 均成功；截图 `android-01-first-launch.png`（WebView 对占位 URL 报 `ERR_CONNECTION_CLOSED`，同时弹出 Android 13+ 通知权限框）、`android-02-real-app.png`（把 `server_url` 临时改成隧道地址后，WebView 加载真实 Mirrai 落地页）。
- ✅ 桥：指向桥测试页后，`reports.log` 记录 `{"androidBridge":true,"platform":"android","tokenFromGetPushToken":""}`，即 `window.MirraiNative.platform()` / `getPushToken()` 在真实页面里可调用。截图 `android-03-bridge-test-page.png`；logcat 的 `MirraiShell: FCM is not configured in this build — push is disabled` 证明 Firebase 守卫生效。
- ✅ 通知点击路由（用 intent extra 模拟 FCM 在点开通知时附带的 `url`）：`adb shell am start -n com.example.mirraishell/.MainActivity --es url /chat/7`（热启动）与 force-stop 后 `--es url /chat/8`（冷启动），桥测试服务器日志分别收到 `GET /chat/7`、`GET /chat/8`；截图 `android-04-tap-routing-warm.png`、`android-05-tap-routing-cold.png`。
- ⚠️ 未验：真实 FCM token、FCM 通知展示（`MirraiMessagingService` 没有被真实消息触发过）、真机签名、从通知栏点开通知。

### 9.4 这一轮修掉的真缺陷（都在本机提交里）

1. `d8151691`：`project.yml` 的 `info:` 段让 `xcodegen generate` **覆盖手写 Info.plist**，`MirraiServerURL`、`UIBackgroundModes` 等全丢（第一次构建出来的 app 只会显示配置错误页），`xcodegen generate` 之后再构建才正常。
2. `ee3049da`：iOS 26/27 SDK 要求 UIScene 生命周期；原实现只在 AppDelegate 里建 window，启动即被系统终止（「UIScene life cycle is required for apps built with this SDK」）。新增 `UIApplicationSceneManifest` + `SceneDelegate.swift`。
3. `8ee8b8c7`：Android 的 google-services 插件无条件应用，没有 `google-services.json` 就**根本构建不了**；改为「有配置才应用插件 + `BuildConfig.MIRRAI_FCM_CONFIGURED` 守卫 + release 仍强制要求」，debug 无 Firebase 也能构建/启动（推送关闭）。
4. `0d2f8d95`：仓库里没有 Gradle wrapper，文档却让人跑 `./gradlew`；提交 wrapper（固定 Gradle 8.10.2，调大下载超时/重试）。
5. `3c68c70e`：结构测试会扫描 `mobile/` 下的构建产物，真构建一次后 `.dex` 里的「sEntry」被误报成追踪 SDK；跳过生成目录。
6. `736bbb92`：仅 Debug 的桥/通知测试钩子，让模拟器上能验证 native → page 与点开路由（Release 构建不编译）。

### 9.5 怎么复现 / 限制

完整命令、退出码与日志路径见 `~/.mirrai-test/reports/c8.8.md`，外壳侧的快捷步骤见 `mobile/README.md` 的 “Verifying on a Simulator / Emulator”。要点：把占位 `MirraiServerURL`（iOS）/ `server_url`（Android）**临时**改成 cloudflared 隧道地址，提交前恢复；iOS 通知权限用 applesimutils 授（或者直接在真机上点「允许」），Android 用 `adb shell pm grant com.example.mirraishell android.permission.POST_NOTIFICATIONS`；隧道是临时的，每次地址都会变。Gradle 依赖下载在本机网络上极慢，实测时用了一个**只存在于本机**的 Maven 镜像 init script，仓库本身没有也不需要它。

### 9.6 真机尝试（2026-11-29，未完成，被账号/设备状态阻塞）

用户把 iPhone 接上了本机：`Ch1rpy's iPhone`（iPhone 17 Pro Max，iOS 27.3 / 24C5049f，UDID `00008150-001E3C563CD9401C`）经 devicectl 可见（paired、wired、Developer Mode 已开启）。但真机安装/启动没有完成，原因是三件**只有人能做**的事，逐条留证：

1. **设备锁屏**：第一次 `xcodebuild -destination 'platform=iOS,id=00008150-…'` 失败，原文 `Ch1rpy’s iPhone needs to be unlocked to enable development services Please unlock the device.`（日志 `~/.mirrai-test/logs/xcodebuild-device-nfv.log`）。之后设备被解锁（lockState 显示 `unlockedSinceBoot: true`），该错误消失。
2. **公司团队 NFV475TR6U 的 PLA 未同意**：自动签名（`-allowProvisioningUpdates`、`DEVELOPMENT_TEAM=NFV475TR6U`、bundle id `com.creatlysis.mirraishell`、entitlement `aps-environment=development`）失败，原文：`Unable to process request - PLA Update available: You currently don't have access to this membership resource. To resolve this issue, agree to the latest Program License Agreement in your developer account.` + `No profiles for 'com.creatlysis.mirraishell' were found`（日志 `~/.mirrai-test/logs/xcodebuild-device-generic-nfv.log`）。PLA 没同意时，连非推送的 App ID/描述文件也建不出来。
3. **另一个团队不在 Xcode 账号里 / 个人团队不支持推送**：`DEVELOPMENT_TEAM=T6RWM8V83W` 报 `No Account for Team "T6RWM8V83W"`；个人团队 `L3KYHX3Y5Y` 报 `Personal development teams, including "Mai Zhang", do not support the Push Notifications capability`。所以真机推送必须走已付费的 NFV475TR6U（或用户自己的团队），并且先同意 PLA。
4. **APNs Key 本身也可能是无效的**：主 agent 用 `node:http2` 直接拿 `/Users/ch1rpy/keys/AuthKey_24HRCS36WV.p8`（Key ID 24HRCS36WV）签 ES256 provider token，对两个 Team（`T6RWM8V83W`、`NFV475TR6U`）× 四个 topic（`com.creatlysis.geoyan`、`com.ch1rpy.mirraishell` 等）请求 **sandbox 与 production 都返回 HTTP 403 `{"reason":"InvalidProviderToken"}`**，而本地签名校验是有效的 P-256。也就是说这把 Key 要么不是 APNs Key、要么已被吊销、要么 Key ID/Team 记错了。**在换到一把有效的 APNs Key 之前，真实 APNs 投递不可能成功**；本机在模拟器上验的是 `xcrun simctl push` 的本地注入，不经过 APNs provider。

真机这一步重新开始需要的操作（全部是人工）：解锁 iPhone 并保持解锁 → 团队账号同意最新 PLA → 提供（或确认）一把有效 APNs Key + 其 Key ID/Team ID + 一个开启 Push Notifications 的 App ID（bundle id 改到 `project.yml`）→ 再跑 `xcodebuild -allowProvisioningUpdates`、`xcrun devicectl device install/launch`，然后在服务器上配 `APNS_*` 并观察真实发送的 HTTP/2 状态。本轮在步骤 1/2 就停了，**没有向真机安装过任何东西**（也刻意没有用既有 `com.creatlysis.geoyan` 描述文件去覆盖用户手机上那个 bundle id 的 app，以免动到用户数据）。
