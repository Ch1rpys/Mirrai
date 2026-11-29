import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

/**
 * The bot channels of C9.1: Telegram, Discord, Matrix and QQ.
 *
 * A bot account is public — anybody who finds it can message it — so the
 * channel only answers a conversation that has been bound with the
 * one-time code shown here. The code and the "start" button are the whole
 * setup; the credentials are encrypted at rest by the server.
 *
 * QQ has its own form because the platform asks for more than a token:
 * an AppID, an AppSecret (the two values an access token is made from), a
 * legacy Token, an environment, the event-subscription intents and a
 * command prefix. The access token itself is never shown or asked for —
 * the server obtains it from the AppID and AppSecret.
 */
type BotChannel = "telegram" | "discord" | "matrix";

const CHANNELS: Array<{ id: BotChannel; label: string; needsHomeserver: boolean }> = [
  { id: "telegram", label: "Telegram", needsHomeserver: false },
  { id: "discord", label: "Discord", needsHomeserver: false },
  { id: "matrix", label: "Matrix", needsHomeserver: true },
];

const QQ_ENVIRONMENTS = ["production", "sandbox"] as const;
type QQEnvironment = (typeof QQ_ENVIRONMENTS)[number];

const QQ_INTENTS_DEFAULT = "33554432";

interface QQStatusDetail {
  configured?: boolean;
  environment?: string;
  intents?: number;
  commandPrefix?: string;
  appId?: string;
  hasLegacyToken?: boolean;
  bindCode?: string;
  bindNoteKey?: string;
  error?: string;
}

function BotChannelCard({ channel, label, needsHomeserver }: {
  channel: BotChannel;
  label: string;
  needsHomeserver: boolean;
}) {
  const { t } = useLocale();
  const [token, setToken] = useState("");
  const [homeserver, setHomeserver] = useState("");
  const [personaId, setPersonaId] = useState("");
  const status = trpc.channel.getStatus.useQuery({ channel });
  const personas = trpc.persona.list.useQuery();
  const channelDefault = trpc.channel.getChannelDefault.useQuery({ channel });

  const save = trpc.channel.setBotCredentials.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.saved"));
      setToken("");
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const start = trpc.channel.start.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.started"));
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const stop = trpc.channel.stop.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.stopped"));
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const setDefault = trpc.channel.setChannelDefault.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.personaSaved"));
      channelDefault.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const code = (status.data?.detail as { bindCode?: unknown } | null | undefined)?.bindCode;
  const bindCode = typeof code === "string" ? code : null;
  const connected = Boolean(status.data?.connected);
  const readyPersonas = (personas.data ?? []).filter(
    (persona) => persona.analysisStatus === "ready",
  );

  return (
    <section className="surface p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{label}</h3>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            {t("channelsBot.note")}
          </p>
        </div>
        <span className="text-xs text-muted-foreground whitespace-nowrap">
          {status.isError
            ? t("channelsBot.loadFailed")
            : connected
              ? t("channelsBot.running")
              : t("channelsBot.stopped")}
        </span>
      </div>

      <div className="space-y-2.5">
        {needsHomeserver && (
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-[9rem]">{t("channelsBot.homeserverLabel")}</span>
            <input
              value={homeserver}
              onChange={(event) => setHomeserver(event.target.value)}
              placeholder="matrix.example.org"
              className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
            />
          </label>
        )}
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">
            {needsHomeserver
              ? t("channelsBot.accessTokenLabel")
              : t("channelsBot.tokenLabel")}
          </span>
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={needsHomeserver ? "syt_…" : "123456:ABC…"}
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className="rounded-md px-4"
            disabled={!token.trim() || save.isPending}
            onClick={() => {
              const credentials: Record<string, string> = { accessToken: token.trim(), botToken: token.trim() };
              if (needsHomeserver) credentials.homeserverUrl = homeserver.trim();
              save.mutate({ channel, credentials });
            }}
          >
            {t("channelsBot.save")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="rounded-md bg-transparent"
            disabled={start.isPending}
            onClick={() => start.mutate({ channel })}
          >
            {t("channelsBot.start")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={stop.isPending}
            onClick={() => stop.mutate({ channel })}
          >
            {t("channelsBot.stop")}
          </Button>
        </div>

        {bindCode && (
          <div className="rounded-md border border-border/70 bg-muted/30 p-3 space-y-1.5" data-testid={`bind-code-${channel}`}>
            <p className="text-sm">
              {t("channelsBot.bindHeading", { channel: label, code: bindCode })}
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {t("channelsBot.bindNote")}
            </p>
          </div>
        )}

        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.personaLabel")}</span>
          <select
            aria-label={t("channelsBot.personaLabel")}
            value={personaId || String(channelDefault.data?.personaId ?? "")}
            onChange={(event) => {
              const next = event.target.value;
              setPersonaId(next);
              if (next) setDefault.mutate({ channel, personaId: Number(next) });
            }}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">—</option>
            {readyPersonas.map((persona) => (
              <option key={persona.id} value={persona.id}>{persona.name}</option>
            ))}
          </select>
        </label>
        {readyPersonas.length === 0 && (
          <p className="text-xs text-muted-foreground">{t("channelsBot.noPersonas")}</p>
        )}
      </div>
    </section>
  );
}

/**
 * The QQ form.
 *
 * The AppID and AppSecret are the pair the access token is made from, so
 * they are the two required fields. The portal Token is a deprecated
 * legacy value the platform still shows; it is saved when given and never
 * used for authentication. Environment, intents and the command prefix
 * are settings rather than constants: the platform's intents are granted
 * per bot, and a prefix other than "/" may be wanted.
 */
function QQChannelCard() {
  const { t } = useLocale();
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [token, setToken] = useState("");
  const [environment, setEnvironment] = useState<QQEnvironment | null>(null);
  const [intents, setIntents] = useState<string | null>(null);
  const [commandPrefix, setCommandPrefix] = useState<string | null>(null);
  const [personaId, setPersonaId] = useState("");

  const status = trpc.channel.getStatus.useQuery({ channel: "qq" });
  const personas = trpc.persona.list.useQuery();
  const channelDefault = trpc.channel.getChannelDefault.useQuery({ channel: "qq" });

  const detail = (status.data?.detail ?? null) as QQStatusDetail | null;
  const configured = Boolean(detail?.configured);
  const connected = Boolean(status.data?.connected);
  const bindCode = typeof detail?.bindCode === "string" ? detail.bindCode : null;
  const storedEnvironment: QQEnvironment = detail?.environment === "sandbox" ? "sandbox" : "production";
  const effectiveEnvironment = environment ?? storedEnvironment;
  const effectiveIntents = intents ?? String(detail?.intents ?? QQ_INTENTS_DEFAULT);
  const effectivePrefix = commandPrefix
    ?? (typeof detail?.commandPrefix === "string" ? detail.commandPrefix : "/");

  const save = trpc.channel.setBotCredentials.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.saved"));
      // The secret halves are never shown again, so the fields are
      // emptied rather than kept around.
      setAppId("");
      setAppSecret("");
      setToken("");
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const clear = trpc.channel.clearBotCredentials.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.cleared"));
      setEnvironment(null);
      setIntents(null);
      setCommandPrefix(null);
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const start = trpc.channel.start.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.started"));
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const stop = trpc.channel.stop.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.stopped"));
      status.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });
  const setDefault = trpc.channel.setChannelDefault.useMutation({
    onSuccess: () => {
      toast.success(t("channelsBot.personaSaved"));
      channelDefault.refetch();
    },
    onError: (error: any) => toast.error(error.message),
  });

  const readyPersonas = (personas.data ?? []).filter(
    (persona) => persona.analysisStatus === "ready",
  );
  const statusLabel = status.isError
    ? t("channelsBot.loadFailed")
    : connected
      ? t("channelsBot.running")
      : configured
        ? t("channelsBot.configured")
        : t("channelsBot.notConfigured");

  return (
    <section className="surface p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">QQ</h3>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            {t("channelsBot.qqNote")}
          </p>
        </div>
        <span className="text-xs text-muted-foreground whitespace-nowrap">{statusLabel}</span>
      </div>

      {/**
        * The server keeps the last connection failure on the channel row
        * (a refused AppID / AppSecret, a gateway close code). The card
        * used to declare that field and never render it, while the docs
        * asked the reader to check "the error shown on the settings
        * page" — so the failure was invisible. Show it as its own line.
        */}
      {detail?.error ? (
        <p
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive leading-relaxed"
          data-testid="qq-connection-error"
        >
          {detail.error}
        </p>
      ) : null}

      <div className="space-y-2.5">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqAppIdLabel")}</span>
          <input
            value={appId}
            onChange={(event) => setAppId(event.target.value)}
            placeholder={t("channelsBot.qqAppIdPlaceholder")}
            autoComplete="off"
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqAppSecretLabel")}</span>
          <input
            type="password"
            value={appSecret}
            onChange={(event) => setAppSecret(event.target.value)}
            placeholder={t("channelsBot.qqAppSecretPlaceholder")}
            autoComplete="new-password"
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqTokenLabel")}</span>
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={t("channelsBot.qqTokenPlaceholder")}
            autoComplete="new-password"
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqEnvironmentLabel")}</span>
          <select
            aria-label={t("channelsBot.qqEnvironmentLabel")}
            value={effectiveEnvironment}
            onChange={(event) => setEnvironment(event.target.value as QQEnvironment)}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            {QQ_ENVIRONMENTS.map((value) => (
              <option key={value} value={value}>
                {value === "production"
                  ? t("channelsBot.qqEnvironmentProduction")
                  : t("channelsBot.qqEnvironmentSandbox")}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {t("channelsBot.qqEnvironmentNote")}
        </p>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqIntentsLabel")}</span>
          <input
            inputMode="numeric"
            value={effectiveIntents}
            onChange={(event) => setIntents(event.target.value)}
            placeholder={QQ_INTENTS_DEFAULT}
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {t("channelsBot.qqIntentsNote")}
        </p>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.qqCommandPrefixLabel")}</span>
          <input
            value={effectivePrefix}
            onChange={(event) => setCommandPrefix(event.target.value)}
            placeholder="/"
            className="h-9 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-2 text-sm"
          />
        </label>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {t("channelsBot.qqCommandPrefixNote")}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className="rounded-md px-4"
            disabled={save.isPending}
            onClick={() => {
              // Only the fields the user actually filled go in: the server
              // merges them over the stored ones, so rotating one secret
              // does not mean retyping the others.
              const credentials: Record<string, string> = {
                environment: effectiveEnvironment,
                intents: effectiveIntents.trim() || QQ_INTENTS_DEFAULT,
                commandPrefix: effectivePrefix,
              };
              if (appId.trim()) credentials.appId = appId.trim();
              if (appSecret.trim()) credentials.appSecret = appSecret.trim();
              if (token.trim()) credentials.token = token.trim();
              save.mutate({ channel: "qq", credentials });
            }}
          >
            {t("channelsBot.save")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="rounded-md bg-transparent"
            disabled={!configured || start.isPending}
            onClick={() => start.mutate({ channel: "qq" })}
          >
            {t("channelsBot.start")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={stop.isPending}
            onClick={() => stop.mutate({ channel: "qq" })}
          >
            {t("channelsBot.stop")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!configured || clear.isPending}
            onClick={() => clear.mutate({ channel: "qq" })}
          >
            {t("channelsBot.clear")}
          </Button>
        </div>

        {bindCode && (
          <div
            className="rounded-md border border-border/70 bg-muted/30 p-3 space-y-1.5"
            data-testid="bind-code-qq"
          >
            <p className="text-sm">
              {t("channelsBot.bindHeadingRaw", {
                channel: "QQ",
                command: `${effectivePrefix}bind ${bindCode}`,
              })}
            </p>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {t("channelsBot.bindNote")}
            </p>
          </div>
        )}

        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-[9rem]">{t("channelsBot.personaLabel")}</span>
          <select
            aria-label={t("channelsBot.personaLabel")}
            value={personaId || String(channelDefault.data?.personaId ?? "")}
            onChange={(event) => {
              const next = event.target.value;
              setPersonaId(next);
              if (next) setDefault.mutate({ channel: "qq", personaId: Number(next) });
            }}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">—</option>
            {readyPersonas.map((persona) => (
              <option key={persona.id} value={persona.id}>{persona.name}</option>
            ))}
          </select>
        </label>
        {readyPersonas.length === 0 && (
          <p className="text-xs text-muted-foreground">{t("channelsBot.noPersonas")}</p>
        )}
      </div>
    </section>
  );
}

export default function BotChannels() {
  return (
    <div className="space-y-5">
      {CHANNELS.map((channel) => (
        <BotChannelCard key={channel.id} channel={channel.id} label={channel.label} needsHomeserver={channel.needsHomeserver} />
      ))}
      <QQChannelCard />
    </div>
  );
}
