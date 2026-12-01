/**
 * The closed inventory of outbound connections.
 *
 * "Data stays on this machine" is a promise the settings page has to
 * be able to show. Every place the app talks to the network is listed
 * here; the document, the guard test and the data-management panel all
 * read this array.
 */
export type EgressSide = "server" | "client";

export interface EgressCopy {
  zh: string;
  en: string;
}

export interface EgressItem {
  id: string;
  side: EgressSide;
  destination: EgressCopy;
  payload: EgressCopy;
  when: EgressCopy;
  defaultOn: boolean;
  offHow: EgressCopy;
}

export const EGRESS_ITEMS: EgressItem[] = [
  {
    id: "map-tiles",
    side: "client",
    destination: {
      zh: "运营方设置的 MAP_TILE_URL 指向的地图瓦片服务器（默认没有）",
      en: "The map tile server set by the operator in MAP_TILE_URL (none by default)",
    },
    payload: {
      zh: "正在看的那一片地图的图片请求。不发送记录内容；只有瓦片坐标",
      en: "The image requests for the part of the map being viewed. No record content is sent; only the tile coordinates",
    },
    when: {
      zh: "用户在「去过的地方」里打开「加载地图底图」之后",
      en: "After the user turns on the basemap in Places",
    },
    defaultOn: false,
    offHow: {
      zh: "不打开地图底图；运营方不设 MAP_TILE_URL 时这个开关根本不出现",
      en: "Leave the basemap off; without MAP_TILE_URL the switch does not appear at all",
    },
  },
  {
    id: "llm-openai-compatible",
    side: "server",
    destination: {
      zh: "用户配置的 OpenAI 兼容地址（默认 api.openai.com，也可填自建或第三方）",
      en: "The OpenAI-compatible URL the user configured (api.openai.com by default, or a self-hosted / third-party host)",
    },
    payload: {
      zh: "对话的系统提示词、历史和当前一句；导入截图时，截图图片本身也走这里；密钥在 Authorization 头里",
      en: "The system prompt, the history and the current turn; screenshot imports also send the image itself; the API key in the Authorization header",
    },
    when: {
      zh: "分身回复、蒸馏、评测、截图识别，以及任何走这个 provider 的模型调用",
      en: "A reply, a distillation, an evaluation, a screenshot import, or any other call that uses this provider",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里不配这个 provider，或删掉密钥",
      en: "Leave this provider unconfigured in Settings, or remove its key",
    },
  },
  {
    id: "stt-openai-compatible",
    side: "server",
    destination: {
      zh: "同一套 OpenAI 兼容地址的 /audio/transcriptions",
      en: "The same OpenAI-compatible host, at /audio/transcriptions",
    },
    payload: {
      zh: "语音文件的字节，以及转写模型名",
      en: "The bytes of the voice file, and the transcription model name",
    },
    when: {
      zh: "用户转写一条语音消息时",
      en: "When the user transcribes a voice message",
    },
    defaultOn: false,
    offHow: {
      zh: "不配 OpenAI 兼容 provider，或不去转写语音",
      en: "Leave the OpenAI-compatible provider unconfigured, or do not transcribe voice notes",
    },
  },
  {
    id: "stt-local-http",
    side: "server",
    destination: {
      zh: "你自己起的语音识别服务（STT_HTTP_URL，默认必须是本机或局域网地址）",
      en: "The speech-to-text service you run yourself (STT_HTTP_URL; on this machine or the LAN by default)",
    },
    payload: {
      zh: "语音文件的字节。导入记录里的录音只走本机引擎，不会发到别处",
      en: "The bytes of the recording. Voice notes in an imported record only ever go to a local engine",
    },
    when: {
      zh: "STT_ENGINE=http 时转写一条语音，或转写导入记录里的语音条",
      en: "With STT_ENGINE=http: a voice message, or a voice note in an imported record",
    },
    defaultOn: false,
    offHow: {
      zh: "不设 STT_ENGINE=http，或把它设成 off；也可以停掉那个服务",
      en: "Leave STT_ENGINE at provider, set it to off, or stop the service",
    },
  },
  {
    id: "adapter-model-download",
    side: "server",
    destination: {
      zh: "Hugging Face 官方，或用户在中国大陆线路下选择的镜像 hf-mirror.com",
      en: "Hugging Face, or hf-mirror.com when the user chose the mainland route",
    },
    payload: {
      zh: "本地 instruct 模型的权重与配置文件（只下载，不上传）；不含任何记录内容",
      en: "The local instruct model's weights and config files (download only, nothing uploaded); no record content",
    },
    when: {
      zh: "用户在设置 → 本地适配器里点「下载模型」并确认之后",
      en: "After the user confirms a model download in Settings → Local adapter",
    },
    defaultOn: false,
    offHow: {
      zh: "不下载模型，继续用云端模型；发布包不自带权重",
      en: "Do not download a model and keep using the cloud model; the release does not ship weights",
    },
  },
  {
    id: "adapter-gpu-install",
    side: "server",
    destination: {
      zh: "PyPI 或中国大陆 PyPI 镜像、PyTorch CUDA 轮子源（download.pytorch.org 或 mirrors.aliyun.com/pytorch-wheels）；AMD 走 AMD 官方 repo.radeon.com",
      en: "PyPI or its mainland mirrors and the PyTorch CUDA wheel index (download.pytorch.org or mirrors.aliyun.com/pytorch-wheels); AMD uses AMD's repo.radeon.com",
    },
    payload: {
      zh: "只下载 CUDA/ROCm 版 PyTorch 与 ROCm SDK 包，不发送任何对话或记录数据",
      en: "Only the CUDA/ROCm PyTorch and ROCm SDK packages are downloaded; no chat or record data is sent",
    },
    when: {
      zh: "用户在设置 → 本地适配器里确认安装「显卡加速」之后",
      en: "After the user confirms the GPU acceleration install in Settings → Local adapter",
    },
    defaultOn: false,
    offHow: {
      zh: "不安装，继续用随包的 CPU 运行时",
      en: "Do not install it and keep the bundled CPU runtime",
    },
  },
  {
    id: "adapter-local",
    side: "server",
    destination: {
      zh: "本机自己起的本地推理服务（MIRRAI_ADAPTER_SERVER_URL，默认 http://127.0.0.1:8080/v1；只接受本机地址）",
      en: "The local inference service you run yourself (MIRRAI_ADAPTER_SERVER_URL; http://127.0.0.1:8080/v1 by default; loopback only)",
    },
    payload: {
      zh: "最近几条文字消息（语气参考模式）或整段对话（替换模式），以及适配器目录路径（请求里的 adapters 字段）；图片不会发给本地模型。不联网、数据不出这台机器",
      en: "The last few text messages (voice-reference mode) or the whole conversation (replace mode), plus the adapter directory path (the request's adapters field); pictures are never sent to the local model. No internet, nothing leaves this machine",
    },
    when: {
      zh: "用户在设置里为这个分身打开「让本地适配器只参考语气」（推荐），或打开替换模式 MIRRAI_ADAPTER_INFERENCE=on，并且这个分身有已训练的适配器时",
      en: "With the persona's 'let the local adapter contribute tone only' switch on (recommended), or with replace mode MIRRAI_ADAPTER_INFERENCE=on, when a persona with a trained adapter replies",
    },
    defaultOn: false,
    offHow: {
      zh: "不设 MIRRAI_ADAPTER_INFERENCE=on（默认关），或不启动本地推理服务",
      en: "Leave MIRRAI_ADAPTER_INFERENCE unset (off by default), or do not start the local service",
    },
  },
  {
    id: "llm-claude",
    side: "server",
    destination: {
      zh: "用户配置的 Anthropic 地址（默认 api.anthropic.com）",
      en: "The Anthropic URL the user configured (api.anthropic.com by default)",
    },
    payload: {
      zh: "对话内容；密钥在 x-api-key 头里",
      en: "The conversation; the API key in the x-api-key header",
    },
    when: {
      zh: "这个分身被设成走 Claude 时",
      en: "When this persona is set to use Claude",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里不配 Claude，或改用别的 provider",
      en: "Leave Claude unconfigured, or pick another provider",
    },
  },
  {
    id: "ollama-embed",
    side: "server",
    destination: {
      zh: "本机 Ollama 的 /api/embed 和状态查询 /api/tags（地址来自 OLLAMA_URL，通常是 http://127.0.0.1:11434）",
      en: "This machine's Ollama at /api/embed and the /api/tags status query (OLLAMA_URL, usually http://127.0.0.1:11434)",
    },
    payload: {
      zh: "要检索的那一句、每一轮 TA 回复之前用户那一轮的原文，以及每条用户消息（语义危机识别只发这一句）；状态查询只读模型列表。连本机时数据不出这台机器",
      en: "The query, the user burst that came before each of their turns, and each user message on its own (the semantic crisis check sends only that line); the status query only reads the model list. A local URL does not leave this machine",
    },
    when: {
      zh: "本机 Ollama 装着嵌入模型时：测量画像之后给记录建向量、检索示范时、每轮收到用户消息时判一次语义危机；设置页显示语义检索状态时",
      en: "When local Ollama has an embedding model: after measuring the style profile, when retrieving exemplars, once per received message for the semantic crisis check, and when Settings shows the semantic search status",
    },
    defaultOn: false,
    offHow: {
      zh: "停掉 Ollama，或不装嵌入模型（OLLAMA_EMBED_MODEL）",
      en: "Stop Ollama, or do not install the embedding model (OLLAMA_EMBED_MODEL)",
    },
  },
  {
    id: "llm-ollama",
    side: "server",
    destination: {
      zh: "用户配置的 Ollama 地址（通常是本机 http://127.0.0.1:11434）",
      en: "The Ollama URL the user configured (usually http://127.0.0.1:11434 on this machine)",
    },
    payload: {
      zh: "对话内容。连本机时数据不出这台机器",
      en: "The conversation. A local URL does not leave this machine",
    },
    when: {
      zh: "这个分身被设成走 Ollama 时",
      en: "When this persona is set to use Ollama",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里不配 Ollama",
      en: "Leave Ollama unconfigured in Settings",
    },
  },
  {
    id: "llm-dify",
    side: "server",
    destination: {
      zh: "用户配置的 Dify 地址",
      en: "The Dify URL the user configured",
    },
    payload: {
      zh: "当前一句用户消息；密钥在请求里",
      en: "The latest user message; the API key in the request",
    },
    when: {
      zh: "这个分身被设成走 Dify 时",
      en: "When this persona is set to use Dify",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里不配 Dify",
      en: "Leave Dify unconfigured in Settings",
    },
  },
  {
    id: "llm-xunfei",
    side: "server",
    destination: {
      zh: "讯飞星火 wss://spark-api.xf-yun.com",
      en: "iFlytek Spark at wss://spark-api.xf-yun.com",
    },
    payload: {
      zh: "对话内容；鉴权写在 WebSocket URL 里",
      en: "The conversation; the credentials are in the WebSocket URL",
    },
    when: {
      zh: "这个分身被设成走讯飞时",
      en: "When this persona is set to use iFlytek",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里不配讯飞密钥",
      en: "Leave the iFlytek keys unconfigured in Settings",
    },
  },
  {
    id: "tts-edge",
    side: "server",
    destination: {
      zh: "微软 Edge 在线朗读（edge-tts 包连到 Microsoft 的语音服务）",
      en: "Microsoft Edge online read-aloud (the edge-tts package talks to Microsoft speech)",
    },
    payload: {
      zh: "要读出来的那段文字，以及所选的声音名",
      en: "The text to be read, and the chosen voice id",
    },
    when: {
      zh: "用户点朗读，TTS_ENABLED 未关，且 TTS_ENGINE 是 edge 时（其他引擎在本机合成）",
      en: "When the user asks for speech, TTS_ENABLED is not off, and TTS_ENGINE is edge (the other engines synthesise on this machine)",
    },
    defaultOn: true,
    offHow: {
      zh: "环境变量 TTS_ENABLED=false",
      en: "Set TTS_ENABLED=false in the environment",
    },
  },
  {
    id: "minimax-voice-tts",
    side: "server",
    destination: {
      zh: "用户自己的 MiniMax 语音合成接口（api.minimaxi.com，用户自填 Key）",
      en: "The user's own MiniMax speech synthesis endpoint (api.minimaxi.com, with a key the user provides)",
    },
    payload: {
      zh: "要合成的文字与所选音色 voice_id，不发送参考录音",
      en: "The text to synthesise and the chosen voice_id; the reference recording is not sent",
    },
    when: {
      zh: "用户在“声音复刻”里选择云端 voice_id 并让分身发语音条时",
      en: "When the user picks a cloud voice_id under voice cloning and has the persona send a voice message",
    },
    defaultOn: false,
    offHow: {
      zh: "不填 Key / 关闭复刻模式 / 用本机模型",
      en: "Leave the key empty / turn clone mode off / use the local model",
    },
  },
  {
    id: "minimax-voice-clone",
    side: "server",
    destination: {
      zh: "用户自己的 MiniMax 语音合成接口（api.minimaxi.com，用户自填 Key）",
      en: "The user's own MiniMax speech synthesis endpoint (api.minimaxi.com, with a key the user provides)",
    },
    payload: {
      zh: "参考录音文件字节（仅在用户点击“让 Mirrai 帮我复刻”时）",
      en: "The bytes of the reference recording (only when the user presses “let Mirrai clone it for me”)",
    },
    when: {
      zh: "用户明确点击便利复刻并确认费用时",
      en: "When the user explicitly presses the convenient clone and confirms the cost",
    },
    defaultOn: false,
    offHow: {
      zh: "不用便利复刻，改为在 MiniMax 控制台自行复刻后只填 voice_id",
      en: "Do not use the convenient clone; clone it in the MiniMax console and enter only the voice_id",
    },
  },
  {
    id: "channel-wechat-ilink",
    side: "server",
    destination: {
      zh: "微信 iLink https://ilinkai.weixin.qq.com（会话里也可能被重定向到别的微信主机）",
      en: "WeChat iLink at https://ilinkai.weixin.qq.com (a session may be redirected to another WeChat host)",
    },
    payload: {
      zh: "登录、收发消息所需的协议字段；不含分身的系统提示词",
      en: "The protocol fields needed to sign in and to send or receive messages; not the persona's system prompt",
    },
    when: {
      zh: "用户在通道里启用微信并完成登录之后",
      en: "After the user turns the WeChat channel on and signs in",
    },
    defaultOn: false,
    offHow: {
      zh: "设置 → 通道里停掉微信",
      en: "Stop the WeChat channel under Settings → Channels",
    },
  },
  {
    id: "channel-feishu",
    side: "server",
    destination: {
      zh: "飞书开放平台（@larksuiteoapi/node-sdk，含 WebSocket 长连接）",
      en: "Feishu Open Platform via @larksuiteoapi/node-sdk, including a long-lived WebSocket",
    },
    payload: {
      zh: "应用凭证，以及这个通道上收发的消息正文",
      en: "The app credentials, and the text of messages this channel sends or receives",
    },
    when: {
      zh: "用户在通道里启用飞书并填入应用凭证之后",
      en: "After the user turns the Feishu channel on and enters the app credentials",
    },
    defaultOn: false,
    offHow: {
      zh: "设置 → 通道里停掉飞书",
      en: "Stop the Feishu channel under Settings → Channels",
    },
  },
  {
    id: "collector-feishu",
    side: "server",
    destination: {
      zh: "飞书开放平台（子进程 feishu_auto_collector.py）",
      en: "Feishu Open Platform (subprocess feishu_auto_collector.py)",
    },
    payload: {
      zh: "应用凭证，以及要采集的会话范围",
      en: "The app credentials, and which chats to collect",
    },
    when: {
      zh: "用户主动跑飞书采集器时",
      en: "When the user runs the Feishu collector",
    },
    defaultOn: false,
    offHow: {
      zh: "不要跑采集器；凭证留空它也不会发请求",
      en: "Do not run the collector; with no credentials it sends nothing",
    },
  },
  {
    id: "collector-dingtalk",
    side: "server",
    destination: {
      zh: "钉钉开放平台（子进程 dingtalk_auto_collector.py）",
      en: "DingTalk Open Platform (subprocess dingtalk_auto_collector.py)",
    },
    payload: {
      zh: "应用凭证，以及要采集的会话范围",
      en: "The app credentials, and which chats to collect",
    },
    when: {
      zh: "用户主动跑钉钉采集器时",
      en: "When the user runs the DingTalk collector",
    },
    defaultOn: false,
    offHow: {
      zh: "不要跑采集器",
      en: "Do not run the collector",
    },
  },
  {
    id: "collector-slack",
    side: "server",
    destination: {
      zh: "Slack Web API（子进程 slack_auto_collector.py）",
      en: "Slack Web API (subprocess slack_auto_collector.py)",
    },
    payload: {
      zh: "访问令牌，以及要采集的频道范围",
      en: "The access token, and which channels to collect",
    },
    when: {
      zh: "用户主动跑 Slack 采集器时",
      en: "When the user runs the Slack collector",
    },
    defaultOn: false,
    offHow: {
      zh: "不要跑采集器",
      en: "Do not run the collector",
    },
  },
  {
    id: "collector-email",
    side: "server",
    destination: {
      zh: "不联网：子进程 email_parser.py 只解析本机上的邮件导出文件",
      en: "No network: subprocess email_parser.py only parses a mail export on this machine",
    },
    payload: {
      zh: "不发送。读的是用户选定的本地文件",
      en: "Nothing is sent. It reads a local file the user chose",
    },
    when: {
      zh: "用户导入一份邮件导出时",
      en: "When the user imports a mail export",
    },
    defaultOn: false,
    offHow: {
      zh: "不要跑这个采集器",
      en: "Do not run this collector",
    },
  },
  {
    id: "collector-wechat-export",
    side: "server",
    destination: {
      zh: "不联网：子进程 feishu_parser.py 只解析本机上的微信导出文件",
      en: "No network: subprocess feishu_parser.py only parses a WeChat export on this machine",
    },
    payload: {
      zh: "不发送。读的是用户选定的本地文件",
      en: "Nothing is sent. It reads a local file the user chose",
    },
    when: {
      zh: "用户导入一份微信导出时",
      en: "When the user imports a WeChat export",
    },
    defaultOn: false,
    offHow: {
      zh: "不要跑这个采集器",
      en: "Do not run this collector",
    },
  },
  {
    id: "push-browser",
    side: "server",
    destination: {
      zh: "浏览器厂商的推送服务（地址由浏览器在订阅时给出，例如 fcm.googleapis.com 或 push.services.mozilla.com）",
      en: "The browser vendor's push service (the address comes from the browser at subscribe time, for example fcm.googleapis.com or push.services.mozilla.com)",
    },
    payload: {
      zh: "加密后的通知负载。默认只有种类、分身编号和打开对话的地址，不含名字和内容",
      en: "An encrypted notification. By default it carries only the kind, the persona id and the chat URL, not the name or the text",
    },
    when: {
      zh: "用户打开了「应用关着的时候也提醒我」，并且有一条主动开口、回信或提醒要送到网页时",
      en: "When the user has asked to be notified while the app is closed, and a first message, a letter or a reminder is delivered on the web",
    },
    defaultOn: false,
    offHow: {
      zh: "设置里关掉「应用关着的时候也提醒我」，或在系统里取消通知权限",
      en: "Turn off “notify me while the app is closed” in Settings, or revoke the notification permission",
    },
  },
  {
    id: "ldr-geocoding",
    side: "server",
    destination: {
      zh: "Open-Meteo 的地理编码接口 geocoding-api.open-meteo.com",
      en: "Open-Meteo's geocoding API at geocoding-api.open-meteo.com",
    },
    payload: {
      zh: "用户在「查找城市」里输入的那几个字。不发送分身、记录或用户标识",
      en: "The words the user typed into the city search. No persona, record or user identifier is sent",
    },
    when: {
      zh: "用户点了「查找」按钮时，一次点击一次请求",
      en: "When the user presses Search — one request per click",
    },
    defaultOn: false,
    offHow: {
      zh: "不点「查找」；或环境变量 WEATHER_ENABLED=false 把整个入口关掉",
      en: "Do not press Search; or set WEATHER_ENABLED=false to remove the whole section",
    },
  },
  {
    id: "ldr-weather",
    side: "server",
    destination: {
      zh: "Open-Meteo 的天气接口 api.open-meteo.com",
      en: "Open-Meteo's forecast API at api.open-meteo.com",
    },
    payload: {
      zh: "四舍五入到小数点后两位的经纬度。不带城市名、记录内容或用户标识",
      en: "A latitude and longitude rounded to two decimals. No city name, record content or user identifier",
    },
    when: {
      zh: "用户打开「显示 TA 那边的天气」之后，最多每 30 分钟一次",
      en: "After the user turns on “show the weather there”, at most once every thirty minutes",
    },
    defaultOn: false,
    offHow: {
      zh: "关掉「显示 TA 那边的天气」；或环境变量 WEATHER_ENABLED=false",
      en: "Turn off “show the weather there”; or set WEATHER_ENABLED=false",
    },
  },
  {
    id: "backup-webdav",
    side: "server",
    destination: {
      zh: "用户自己填的 WebDAV 服务器",
      en: "The WebDAV server the user filled in",
    },
    payload: {
      zh: "加密后的备份文件本身，以及它的文件名。Basic 认证的用户名和密码在请求头里",
      en: "The encrypted backup file itself and its file name. The basic-auth username and password are in the request header",
    },
    when: {
      zh: "用户打开了定时备份、目标是 WebDAV，并且到了那天",
      en: "The user turned on scheduled backups with a WebDAV destination, and the day came",
    },
    defaultOn: false,
    offHow: {
      zh: "关掉定时备份，或把目标改成本机的一个文件夹",
      en: "Turn the scheduled backup off, or point it at a folder on this machine",
    },
  },
  {
    id: "backup-s3",
    side: "server",
    destination: {
      zh: "用户自己填的 S3 兼容存储端点",
      en: "The S3-compatible storage endpoint the user filled in",
    },
    payload: {
      zh: "加密后的备份文件本身，以及对象名。SigV4 签名的请求头和访问密钥标识在请求里，密钥本身不外发",
      en: "The encrypted backup file itself and its object key. The SigV4 headers and the access-key id travel with the request; the secret key does not leave",
    },
    when: {
      zh: "用户打开了定时备份、目标是 S3 兼容存储，并且到了那天",
      en: "The user turned on scheduled backups with an S3-compatible destination, and the day came",
    },
    defaultOn: false,
    offHow: {
      zh: "关掉定时备份，或把目标改成本机的一个文件夹",
      en: "Turn the scheduled backup off, or point it at a folder on this machine",
    },
  },
  {
    id: "letter-email",
    side: "server",
    destination: {
      zh: "用户自己填的 SMTP 邮件服务器",
      en: "The SMTP mail server the user filled in",
    },
    payload: {
      zh: "分身回信的全文，以及收件地址（用户自己的邮箱）。不带记录、不带图片、不带追踪像素",
      en: "The full text of the reply and the recipient address (the user's own inbox). No records, no images, no tracking pixel",
    },
    when: {
      zh: "用户为这个分身打开「回信也发到我的邮箱」，并且一封信被回信时",
      en: "When the user turned on “send replies to my email” for the persona, and a letter is answered",
    },
    defaultOn: false,
    offHow: {
      zh: "关掉「回信也发到我的邮箱」，或清掉设置里的邮件服务器",
      en: "Turn off “send replies to my email”, or clear the mail server in Settings",
    },
  },
  {
    id: "native-push-apns",
    side: "server",
    destination: {
      zh: "苹果推送通知服务 APNs（生产 api.push.apple.com；用开发签名时是 api.sandbox.push.apple.com）",
      en: "Apple Push Notification service (api.push.apple.com in production, api.sandbox.push.apple.com for development signing)",
    },
    payload: {
      zh: "一条系统通知：默认只有「Mirrai」和「有一条新消息」、通知种类、分身编号与打开对话的地址；设备打开预览后才有分身名与正文前 40 个字。APNs 提供者令牌在请求头里",
      en: "One system notification: by default only “Mirrai”, “there is a new message”, the kind, the persona id and the address of the conversation; with a per-device preview the persona name and the first 40 characters. The APNs provider token is in the request header",
    },
    when: {
      zh: "运营方配置了 APNs 凭据，账号登记了 iPhone，并且有一条主动开口、回信或提醒要送到手机时",
      en: "When the operator configured APNs, the account registered an iPhone, and there is a proactive line, letter reply or reminder to deliver",
    },
    defaultOn: false,
    offHow: {
      zh: "清空 APNS_* 环境变量；或在设置里删掉这台手机",
      en: "Clear the APNS_* environment variables, or remove the phone in Settings",
    },
  },
  {
    id: "native-push-fcm",
    side: "server",
    destination: {
      zh: "谷歌 Firebase Cloud Messaging（oauth2.googleapis.com 换访问令牌，fcm.googleapis.com 发送）",
      en: "Google Firebase Cloud Messaging (oauth2.googleapis.com for the access token, fcm.googleapis.com to send)",
    },
    payload: {
      zh: "服务账号断言换访问令牌；一条系统通知：默认只有「Mirrai」和「有一条新消息」、通知种类、分身编号与打开对话的地址，设备打开预览后才有分身名与正文前 40 个字",
      en: "The service-account assertion for an access token, and one system notification: by default only “Mirrai”, “there is a new message”, the kind, the persona id and the address of the conversation; with a per-device preview the persona name and the first 40 characters",
    },
    when: {
      zh: "运营方配置了 FCM 凭据，账号登记了 Android 手机，并且有一条主动开口、回信或提醒要送到手机时",
      en: "When the operator configured FCM, the account registered an Android phone, and there is a proactive line, letter reply or reminder to deliver",
    },
    defaultOn: false,
    offHow: {
      zh: "清空 FCM_* 环境变量；或在设置里删掉这台手机",
      en: "Clear the FCM_* environment variables, or remove the phone in Settings",
    },
  },
  {
    id: "channel-telegram",
    side: "server",
    destination: {
      zh: "Telegram Bot API（api.telegram.org）",
      en: "The Telegram Bot API (api.telegram.org)",
    },
    payload: {
      zh: "长轮询的更新请求（没有内容）；发出的回复文本；机器人 token 在 URL 路径里",
      en: "The long-poll update requests (no content); the replies being sent; the bot token in the URL path",
    },
    when: {
      zh: "用户自己启动 Telegram 通道之后，持续发生",
      en: "Continuously, after the user starts the Telegram channel",
    },
    defaultOn: false,
    offHow: {
      zh: "在设置里停止这个通道，或清掉它的机器人 token",
      en: "Stop the channel in Settings, or remove its bot token",
    },
  },
  {
    id: "channel-discord",
    side: "server",
    destination: {
      zh: "Discord Gateway（wss://gateway.discord.gg）与 Discord REST API（discord.com/api）",
      en: "The Discord Gateway (wss://gateway.discord.gg) and the Discord REST API (discord.com/api)",
    },
    payload: {
      zh: "Gateway 的长连接（心跳与事件）；收到和发出的私信文本；机器人 token 在 Authorization 头与 identify 负载里",
      en: "The Gateway connection (heartbeats and events); the direct messages received and sent; the bot token in the Authorization header and the identify payload",
    },
    when: {
      zh: "用户自己启动 Discord 通道之后，持续发生",
      en: "Continuously, after the user starts the Discord channel",
    },
    defaultOn: false,
    offHow: {
      zh: "在设置里停止这个通道，或清掉它的机器人 token",
      en: "Stop the channel in Settings, or remove its bot token",
    },
  },
  {
    id: "channel-qq",
    side: "server",
    destination: {
      zh: "QQ 开放平台（api.bot.qq.com：/gateway、/app/getAppAccessToken 与 /v2/users 消息接口）",
      en: "The QQ Open Platform (api.bot.qq.com: /gateway, /app/getAppAccessToken and the /v2/users message API)",
    },
    payload: {
      zh: "获取 access_token 的请求（AppID 与 AppSecret）；WebSocket 长连接（心跳与事件）；收到的和发出的单聊文本；access_token 在 Authorization 头与鉴权负载里",
      en: "The access-token request (AppID and AppSecret); the WebSocket long connection (heartbeats and events); the direct messages received and sent; the access_token in the Authorization header and the identify payload",
    },
    when: {
      zh: "用户自己启动 QQ 通道之后，持续发生",
      en: "Continuously, after the user starts the QQ channel",
    },
    defaultOn: false,
    offHow: {
      zh: "在设置里停止这个通道，或清除它的凭据",
      en: "Stop the channel in Settings, or clear its credentials",
    },
  },
  {
    id: "channel-matrix",
    side: "server",
    destination: {
      zh: "用户自己填的 Matrix homeserver",
      en: "The Matrix homeserver the user entered",
    },
    payload: {
      zh: "/sync 长轮询与发出的 m.room.message；私信文本；访问令牌在 Authorization 头里",
      en: "The /sync long poll and the m.room.message sends; the direct message text; the access token in the Authorization header",
    },
    when: {
      zh: "用户自己启动 Matrix 通道之后，持续发生",
      en: "Continuously, after the user starts the Matrix channel",
    },
    defaultOn: false,
    offHow: {
      zh: "在设置里停止这个通道，或清掉它的访问令牌",
      en: "Stop the channel in Settings, or remove its access token",
    },
  },
];
