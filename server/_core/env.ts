import { existsSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

export const INSECURE_JWT_PLACEHOLDERS = new Set([
  "dev-secret-change-me",
  "your-secret-key-change-me",
]);

export function resolveJwtSecret(): string {
  const raw = process.env.JWT_SECRET;
  const secret = raw?.trim() ?? "";
  if (secret) {
    if (process.env.NODE_ENV === "production") {
      if (INSECURE_JWT_PLACEHOLDERS.has(secret)) {
        throw new Error(
          "JWT_SECRET must not be a known placeholder in production. Generate a strong key with: " +
            'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
        );
      }
      if (secret.length < 16) {
        throw new Error(
          "JWT_SECRET is too short for production use (minimum 16 characters required)."
        );
      }
    }
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "JWT_SECRET is required in production. Generate one with: " +
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    );
  }
  console.warn(
    "[env] JWT_SECRET is not set — falling back to an insecure development-only secret. This must never be used in production."
  );
  return "dev-secret-change-me";
}

/**
 * The database URL, checked.
 *
 * The connection is lazy: `drizzle(url)` does not open it, so a URL
 * that is wrong in any way is not noticed until the first query — and
 * the first query is usually a read that returns nothing. The app then
 * behaves as though the user had no personas and no messages, which is
 * indistinguishable from the data being gone.
 *
 * So the shape is checked when the environment is read, and a URL that
 * cannot be right is named plainly.
 */
function resolveDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? "";
  if (!raw.trim()) return "";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      "DATABASE_URL is not a URL. It should look like: " +
        "postgresql://user:password@host:5432/database",
    );
  }
  const postgres = ["postgres:", "postgresql:"];
  if (!postgres.includes(parsed.protocol)) {
    throw new Error(
      `DATABASE_URL must be a PostgreSQL URL, not "${parsed.protocol}". It should look like: ` +
        "postgresql://user:password@host:5432/database",
    );
  }
  if (!parsed.hostname) {
    throw new Error(
      "DATABASE_URL has no host. It should look like: " +
        "postgresql://user:password@host:5432/database",
    );
  }
  return raw;
}

function parseOriginList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        return new URL(entry).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

/**
 * Parses a list of addresses.
 *
 * Used for the proxy list: an entry may be a single address or a range
 * in the `a.b.c.d/len` form.
 */
function parseAddressList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Resolves the skill-engine directory.
 *
 * The configured path is relative to the server's working directory, which is
 * correct for source runs but breaks when the server is started from another
 * directory (packaged desktop builds, systemd units). Falling back to the
 * package root keeps the Python bridge working in both cases.
 */
/**
 * The places the skill engine is looked for.
 *
 * The first one that exists is the one that is used.
 */
export function skillEngineDirs(configured = process.env.SKILL_ENGINE_DIR ?? "./skill-engine"): string[] {
  if (path.isAbsolute(configured)) return [configured];
  return [
    // The working directory, for a server started from the repository root.
    path.resolve(process.cwd(), configured),
    // dist/index.js -> package root is two levels up; server/_core/env.ts -> three.
    path.resolve(fileURLToPath(import.meta.url), "..", "..", "..", configured),
    /**
     * Beside the bundle.
     *
     * The Docker image and the desktop bundle both put the skill engine
     * beside the bundle's own folder: `<app>/skill-engine`. The path
     * above is two levels up from the bundle — which is *above* the
     * app — so it was found only because the server happened to be
     * started from that folder.
     *
     * A systemd unit, or a `docker run -w`, would have found no skill
     * engine at all: the collectors would have been spawned in a
     * directory that did not exist, and the distillation would have
     * failed with "Prompt not found".
     */
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", configured),
  ];
}

function resolveSkillEngineDir(): string {
  for (const dir of skillEngineDirs()) {
    if (existsSync(dir)) return dir;
  }
  return path.resolve(process.cwd(), process.env.SKILL_ENGINE_DIR ?? "./skill-engine");
}

/**
 * The version the app reports itself as.
 *
 * It used to be written out by hand — "1.0.0" — while `package.json`
 * said "1.3.0" and the installer said "1.3.0". So the WeChat channel
 * told Tencent "Mirrai/1.0.0" on every release, and the two desktop
 * builds disagreed about which release they were.
 *
 * The package file is the one place the version is written down, so
 * it is read from there. The environment still wins, so an operator
 * can say otherwise.
 */
function resolveAppVersion(): string {
  const configured = process.env.APP_VERSION?.trim();
  if (configured) return configured;

  // dist/index.js -> the package root is one level up; the source is
  // two.
  const candidates = [
    path.resolve(fileURLToPath(import.meta.url), "..", "..", "package.json"),
    path.resolve(fileURLToPath(import.meta.url), "..", "..", "..", "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const parsed = JSON.parse(readFileSync(candidate, "utf-8")) as { version?: string };
      if (parsed.version) return parsed.version;
    } catch {
      // The next candidate.
    }
  }
  return "0.0.0";
}

export const ENV = {
  cookieSecret: resolveJwtSecret(),
  databaseUrl: resolveDatabaseUrl(),
  isProduction: process.env.NODE_ENV === "production",
  /** Optional third-party map tiles (C2.8). Empty means no basemap. */
  mapTileUrl: process.env.MAP_TILE_URL ?? "",

  defaultLlmProvider: process.env.DEFAULT_LLM_PROVIDER ?? "openai",

  /**
   * How the system prompt is laid out.
   *
   * `classic` keeps the current order. `cache` puts the stable prefix
   * first so Claude can cache it. The prompt builder reads the env on
   * every call, so a test can switch layouts without reloading this
   * module.
   */
  promptLayout: (process.env.PROMPT_LAYOUT === "cache" ? "cache" : "classic") as
    | "classic"
    | "cache",

  // 情绪判定引擎：llm（默认，由模型阅读对话判断）/ heuristic（纯关键词规则，零额外调用）
  emotionEngine: (process.env.EMOTION_ENGINE ?? "llm") as "llm" | "heuristic",

  openaiApiKey: process.env.OPENAI_API_KEY ?? "",
  openaiBaseUrl: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
  openaiModel: process.env.OPENAI_MODEL ?? "gpt-4o",
  openaiSystemMessage: process.env.OPENAI_SYSTEM_MESSAGE ?? "",

  atlasApiKey: process.env.ATLASCLOUD_API_KEY ?? "",
  atlasBaseUrl: process.env.ATLAS_BASE_URL ?? "https://api.atlascloud.ai/v1",
  atlasModel: process.env.ATLAS_MODEL ?? "google/gemini-3-flash-preview",

  cheaperInferenceApiKey: process.env.CHEAPER_INFERENCE_API_KEY ?? "",
  cheaperInferenceBaseUrl: process.env.CHEAPER_INFERENCE_BASE_URL ?? "https://api.cheaperinference.com/v1",
  cheaperInferenceModel: process.env.CHEAPER_INFERENCE_MODEL ?? "gpt-5.4-mini",

  deepseekApiKey: process.env.DEEPSEEK_API_KEY ?? "",
  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/v1",
  deepseekModel: process.env.DEEPSEEK_MODEL ?? "deepseek-chat",

  groqApiKey: process.env.GROQ_API_KEY ?? "",
  groqBaseUrl: process.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1",
  groqModel: process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",

  mistralApiKey: process.env.MISTRAL_API_KEY ?? "",
  mistralBaseUrl: process.env.MISTRAL_BASE_URL ?? "https://api.mistral.ai/v1",
  mistralModel: process.env.MISTRAL_MODEL ?? "mistral-large-latest",

  kimiApiKey: process.env.KIMI_API_KEY ?? "",
  kimiBaseUrl: process.env.KIMI_BASE_URL ?? "https://api.moonshot.cn/v1",
  kimiModel: process.env.KIMI_MODEL ?? "moonshot-v1-8k",

  claudeApiKey: process.env.CLAUDE_API_KEY ?? "",
  claudeModel: process.env.CLAUDE_MODEL ?? "claude-sonnet-4-6",
  claudeBaseUrl: process.env.CLAUDE_BASE_URL ?? "https://api.anthropic.com",

  ollamaUrl: process.env.OLLAMA_URL ?? "http://localhost:11434",
  ollamaModel: process.env.OLLAMA_MODEL ?? "llama3",
  /** Local embedding model for B2.3. Empty falls back to bge-m3. */
  ollamaEmbedModel: process.env.OLLAMA_EMBED_MODEL ?? "bge-m3",

  difyApiKey: process.env.DIFY_API_KEY ?? "",
  difyUrl: process.env.DIFY_URL ?? "",

  xunfeiAppId: process.env.XUNFEI_APP_ID ?? "",
  xunfeiApiKey: process.env.XUNFEI_API_KEY ?? "",
  xunfeiApiSecret: process.env.XUNFEI_API_SECRET ?? "",
  xunfeiModelVersion: process.env.XUNFEI_MODEL_VERSION ?? "v3.5",

  tongyiUrl: process.env.TONGYI_URL ?? "",
  tongyiModel: process.env.TONGYI_MODEL ?? "qwen-turbo",
  tongyiApiKey: process.env.TONGYI_API_KEY ?? "",

  doubaoApiKey: process.env.DOUBAO_API_KEY ?? "",
  doubaoBaseUrl: process.env.DOUBAO_BASE_URL ?? "",
  doubaoModel: process.env.DOUBAO_MODEL ?? "",

  _302aiApiKey: process.env._302AI_API_KEY ?? "",

  wechatEnabled: process.env.WECHAT_ENABLED === "true",
  // 微信官方 ClawBot 通道（腾讯 iLink 协议）
  wechatBotType: process.env.WECHAT_BOT_TYPE ?? "3",
  wechatIlinkBaseUrl: process.env.WECHAT_ILINK_BASE_URL ?? "https://ilinkai.weixin.qq.com",
  wechatIlinkCdnUrl: process.env.WECHAT_ILINK_CDN_URL ?? "https://novac2c.cdn.weixin.qq.com/c2c",
  wechatIlinkAppId: process.env.WECHAT_ILINK_APP_ID ?? "bot",
  wechatRouteTag: process.env.WECHAT_ROUTE_TAG ?? "",

  /** Application version, reported to the iLink backend as channel_version. */
  appVersion: resolveAppVersion(),

  pythonPath: process.env.PYTHON_PATH ?? "python3",
  skillEngineDir: resolveSkillEngineDir(),

  uploadDir: process.env.UPLOAD_DIR ?? "./uploads",

  /**
   * The proxies whose `X-Forwarded-For` header may be believed.
   *
   * Empty by default: a header that anybody can set is not evidence of
   * anything, and believing it makes the rate limits — the only defence
   * against credential stuffing — a matter of sending one more header.
   *
   * An operator who puts the app behind nginx sets this to the proxy's
   * address (`127.0.0.1`, or the Docker network's), and the header is
   * read again.
   */
  trustedProxies: parseAddressList(process.env.TRUSTED_PROXIES),

  /**
   * Extra origins allowed to make mutating requests. The app's own origin is
   * always allowed; this list exists for deployments that intentionally embed
   * Mirrai from another host.
   */
  allowedOrigins: parseOriginList(process.env.ALLOWED_ORIGINS),

  /**
   * Cookie SameSite policy. "lax" by default so a cross-site form post cannot
   * carry the session. "none" is only honoured when explicitly requested — it
   * requires HTTPS and is only safe together with the Origin check.
   */
  cookieSameSite: (process.env.COOKIE_SAMESITE ?? "lax").toLowerCase() as
    | "lax"
    | "none"
    | "strict",

  /**
   * What the first start does when the database has no users.
   *
   * "ask" (the default) sends the operator to the first-run page, which
   * asks whether to create a local administrator or restore a backup into
   * the empty instance. "auto" keeps the old zero-config behaviour: the
   * administrator is created at boot and its credentials are written next
   * to the data. "manual" never creates an account — the operator
   * registers through the interface.
   */
  bootstrapAdmin: (process.env.MIRRAI_BOOTSTRAP_ADMIN ?? "ask").toLowerCase() as
    | "ask"
    | "auto"
    | "manual",

  /**
   * Where the first-run admin credentials are written. Defaults to a file next
   * to the uploads directory.
   */
  dataRoot: process.env.MIRRAI_DATA_ROOT ?? "",

  /** Optional override for the crisis-support resource list. */
  safetyResourcesFile: process.env.SAFETY_RESOURCES_FILE ?? "",

  /** Quiet hours for proactive reminders, as "HH:MM-HH:MM". */
  reminderQuietHours: process.env.REMINDER_QUIET_HOURS ?? "23:00-08:00",

  /**
   * Whether the OpenAI-compatible endpoint answers at all (C9.2).
   *
   * On by default, but with no keys created it is unusable — the endpoint
   * is switched off by having no credentials, and this switch is a second
   * lock for an operator who wants it gone completely.
   */
  openaiCompatEnabled: (process.env.OPENAI_COMPAT_ENABLED ?? "true").toLowerCase() !== "false",

  /**
   * The QQ official bot channel's fallback credentials (C9.1).
   *
   * The settings page is the normal place; these exist for a headless
   * install. They only apply when the settings page has no credentials
   * for the channel, so a value saved in the interface always wins.
   */
  qqBotAppId: process.env.QQ_BOT_APP_ID ?? "",
  qqBotAppSecret: process.env.QQ_BOT_APP_SECRET ?? "",
  qqBotToken: process.env.QQ_BOT_TOKEN ?? "",

  /**
   * Apple Push Notification service credentials (C8.8).
   *
   * Empty means the native iOS push is off: no token is minted, nothing
   * is sent, and the settings page says so. `apnsPrivateKey` is the
   * contents of the `.p8` key (a literal `\\n` is accepted and turned
   * into a newline); `apnsKeyPath` is the alternative — a path to the
   * file on this machine. The bundle id goes in `apnsTopic`.
   */
  apnsKeyId: process.env.APNS_KEY_ID ?? "",
  apnsTeamId: process.env.APNS_TEAM_ID ?? "",
  apnsTopic: process.env.APNS_TOPIC ?? "",
  apnsPrivateKey: process.env.APNS_PRIVATE_KEY ?? "",
  apnsKeyPath: process.env.APNS_KEY_PATH ?? "",
  apnsEnvironment: (process.env.APNS_ENVIRONMENT ?? "production").toLowerCase() === "sandbox"
    ? "sandbox" as const
    : "production" as const,

  /**
   * Firebase Cloud Messaging credentials for the Android shell (C8.8).
   *
   * The values come from a Firebase service account JSON file; empty
   * means native Android push is off. The private key may contain a
   * literal `\\n`, which is turned into a newline when used.
   */
  fcmProjectId: process.env.FCM_PROJECT_ID ?? "",
  fcmClientEmail: process.env.FCM_CLIENT_EMAIL ?? "",
  fcmPrivateKey: process.env.FCM_PRIVATE_KEY ?? "",

  /**
   * Whether the read-aloud button may be used.
   *
   * The default voice is Microsoft's *online* Edge read-aloud service,
   * which streams the text of the reply to Microsoft; the other engines
   * are local. The interface says which one is configured, and the whole
   * feature can be switched off here.
   */
  ttsEnabled: (process.env.TTS_ENABLED ?? "true").toLowerCase() !== "false",
};
