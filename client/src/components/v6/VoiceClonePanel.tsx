import { useRef, useState } from "react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/ConfirmDialog";

/**
 * The persona's cloned voice (B7.7).
 *
 * Three steps, in the order the server enforces them: pick reference
 * clips and confirm the right to use them; choose the cloud voice or wait
 * for the local model; then decide whether the clone speaks at all — and
 * only when the persona's voice-notes switch is on. A preview is included
 * because "trust me, it sounds like them" is not something the UI should
 * ask for.
 */
export default function VoiceClonePanel(props: { personaId: number; name: string }) {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const fileInput = useRef<HTMLInputElement>(null);

  const status = trpc.voiceClone.status.useQuery({ personaId: props.personaId });
  const candidates = trpc.voiceClone.candidates.useQuery({ personaId: props.personaId });
  const downloadStatus = trpc.voiceClone.modelDownloadStatus.useQuery(undefined, {
    refetchInterval: (query) =>
      query.state.data?.state === "downloading" ? 2_000 : false,
  });

  const [selected, setSelected] = useState<number[]>([]);
  const [consent, setConsent] = useState(false);
  const [uploadKey, setUploadKey] = useState<string | null>(null);
  const [uploadTranscript, setUploadTranscript] = useState("");
  const [cloudVoiceId, setCloudVoiceId] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const refresh = () => {
    void utils.voiceClone.status.invalidate();
    void utils.voiceClone.candidates.invalidate();
  };

  const saveReference = trpc.voiceClone.saveReference.useMutation({
    onSuccess: () => {
      toast.success(t("voiceClone.savedReference"));
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const setExternal = trpc.voiceClone.setExternalVoice.useMutation({
    onSuccess: () => {
      toast.success(t("voiceClone.savedCloudVoice"));
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const setMode = trpc.voiceClone.setMode.useMutation({
    onSuccess: () => refresh(),
    onError: (error) => toast.error(error.message),
  });
  const preview = trpc.voiceClone.preview.useMutation({
    onSuccess: (result) => setPreviewUrl(result.audioUrl),
    onError: (error) => toast.error(error.message),
  });
  const upload = trpc.voiceClone.uploadReference.useMutation({
    onSuccess: (result) => {
      setUploadKey(result.uploadKey);
      toast.success(t("voiceClone.savedUpload"));
    },
    onError: (error) => toast.error(error.message),
  });
  const startDownload = trpc.voiceClone.downloadModel.useMutation({
    onSuccess: () => toast.success(t("voiceClone.downloadStarted")),
    onError: (error) => toast.error(error.message),
  });
  const confirm = useConfirm();
  const cloneCloud = trpc.voiceClone.cloneCloud.useMutation({
    onSuccess: (result) => {
      toast.success(t("voiceClone.clonedOk", { voiceId: result.voiceId }));
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = trpc.voiceClone.delete.useMutation({
    onSuccess: () => {
      setSelected([]);
      setUploadKey(null);
      setPreviewUrl(null);
      toast.success(t("voiceClone.deleted"));
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  const data = status.data;
  const consentVersion = data?.consentVersion ?? 1;

  const toggleCandidate = (mediaId: number, checked: boolean) => {
    setSelected((current) => {
      if (!checked) return current.filter((id) => id !== mediaId);
      if (current.length >= 3) {
        toast.error(t("voiceClone.tooManyClips"));
        return current;
      }
      return [...current, mediaId];
    });
  };

  const onPickFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.slice(result.indexOf(",") + 1) : result;
      upload.mutate({
        personaId: props.personaId,
        base64,
        mime: file.type || "audio/wav",
        fileName: file.name,
        ...(uploadTranscript.trim() ? { transcript: uploadTranscript.trim() } : {}),
      });
    };
    reader.readAsDataURL(file);
  };

  const saveRefs = () => {
    if (!consent) {
      toast.error(t("voiceClone.consentRequired"));
      return;
    }
    if (uploadKey) {
      saveReference.mutate({
        personaId: props.personaId,
        uploadKey,
        ...(uploadTranscript.trim() ? { uploadTranscript: uploadTranscript.trim() } : {}),
        consentVersion,
      });
      return;
    }
    if (selected.length === 0) {
      toast.error(t("voiceClone.pickClips"));
      return;
    }
    saveReference.mutate({
      personaId: props.personaId,
      mediaIds: selected,
      consentVersion,
    });
  };

  return (
    <div className="rounded-xl border border-border/70 bg-muted/30 p-4 space-y-4">
      <div>
        <p className="text-sm font-medium">{t("voiceClone.title", { name: props.name })}</p>
        <p className="text-xs text-muted-foreground leading-relaxed mt-1">
          {t("voiceClone.desc")}
        </p>
      </div>

      {/* Step 1: reference clips. */}
      <div className="space-y-2">
        <p className="text-xs font-medium">{t("voiceClone.stepReference")}</p>
        <div className="max-h-56 overflow-y-auto rounded-lg border border-border/60 bg-background/60">
          {(candidates.data ?? []).length === 0 && (
            <p className="p-3 text-xs text-muted-foreground">{t("voiceClone.noClips")}</p>
          )}
          {(candidates.data ?? []).map((row) => (
            <label
              key={row.mediaId}
              className="flex items-start gap-2 border-b border-border/40 p-2 last:border-b-0"
            >
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.includes(row.mediaId)}
                onChange={(event) => toggleCandidate(row.mediaId, event.target.checked)}
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <audio controls preload="none" src={row.url} className="h-8 w-full" />
                <span className="block text-[11px] text-muted-foreground">
                  {Math.round(row.durationSec)}s · {row.transcript ?? t("voiceClone.noTranscript")}
                  {row.quality.ok ? "" : ` · ${row.quality.reasons.join(", ")}`}
                </span>
              </span>
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/wav"
            className="hidden"
            aria-label={t("voiceClone.upload")}
            onChange={(event) => onPickFile(event.target.files?.[0] ?? null)}
          />
          <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
            {t("voiceClone.upload")}
          </Button>
          {uploadKey && <span className="text-[11px] text-muted-foreground">{t("voiceClone.uploadReady")}</span>}
        </div>
        {(uploadKey || selected.length > 0) && (
          <div className="space-y-1.5">
            {uploadKey && (
              <Input
                value={uploadTranscript}
                aria-label={t("voiceClone.uploadTranscript")}
                placeholder={t("voiceClone.uploadTranscript")}
                onChange={(event) => setUploadTranscript(event.target.value)}
              />
            )}
            <label className="flex items-start gap-2 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                className="mt-1"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              <span>{t("voiceClone.consent")}</span>
            </label>
            <Button type="button" size="sm" disabled={saveReference.isPending} onClick={saveRefs}>
              {t("voiceClone.saveReference")}
            </Button>
          </div>
        )}
      </div>

      {/* Step 2: the engine. */}
      <div className="space-y-2">
        <p className="text-xs font-medium">{t("voiceClone.stepEngine")}</p>

        <div className="rounded-lg border border-border/60 bg-background/60 p-2.5 space-y-1.5">
          <p className="text-xs">{t("voiceClone.localTitle")}</p>
          <p className="text-[11px] text-muted-foreground">
            {t("voiceClone.localRuntime", { ok: data?.local.runtime ? "✓" : "✗" })}
            {" · "}
            {t("voiceClone.localModel", { ok: data?.local.modelDownloaded ? "✓" : "✗" })}
            {typeof data?.local.modelBytes === "number" && data.local.modelBytes > 0
              ? ` · ${(data.local.modelBytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
              : ""}
          </p>
          {!data?.local.modelDownloaded && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={startDownload.isPending || downloadStatus.data?.state === "downloading"}
              onClick={() => startDownload.mutate()}
            >
              {downloadStatus.data?.state === "downloading"
                ? t("voiceClone.downloading")
                : t("voiceClone.downloadModel")}
            </Button>
          )}
          {downloadStatus.data?.state === "failed" && downloadStatus.data.error && (
            <p className="text-[11px] text-destructive">{downloadStatus.data.error}</p>
          )}
        </div>

        <div className="rounded-lg border border-border/60 bg-background/60 p-2.5 space-y-1.5">
          <p className="text-xs">{t("voiceClone.cloudTitle")}</p>
          <p className="text-[11px] text-muted-foreground">
            {data?.cloud.configured
              ? t("voiceClone.cloudKeyReady")
              : t("voiceClone.cloudKeyMissing")}
          </p>
          <div className="flex gap-2">
            <Input
              value={cloudVoiceId}
              aria-label="MiniMax voice_id"
              placeholder="MiniMax voice_id"
              onChange={(event) => setCloudVoiceId(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={setExternal.isPending || !cloudVoiceId.trim() || !consent}
              onClick={() =>
                setExternal.mutate({
                  personaId: props.personaId,
                  voiceId: cloudVoiceId.trim(),
                  consentVersion,
                })
              }
            >
              {t("voiceClone.saveCloudVoice")}
            </Button>
          </div>
          {data?.cloud.voiceIdSet && (
            <p className="text-[11px] text-muted-foreground">{t("voiceClone.cloudVoiceSaved")}</p>
          )}
          {(selected.length > 0 || uploadKey) && data?.cloud.configured && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={cloneCloud.isPending || !consent}
              onClick={async () => {
                const ok = await confirm({
                  title: t("voiceClone.cloneCostConfirmTitle"),
                  description: t("voiceClone.cloneCostConfirm"),
                  confirmLabel: t("voiceClone.cloneCostConfirmLabel"),
                });
                if (!ok) return;
                cloneCloud.mutate({
                  personaId: props.personaId,
                  ...(uploadKey
                    ? { uploadKey, ...(uploadTranscript.trim() ? { uploadTranscript: uploadTranscript.trim() } : {}) }
                    : { mediaIds: selected }),
                  consentVersion,
                  confirmCost: true,
                });
              }}
            >
              {cloneCloud.isPending ? t("voiceClone.cloning") : t("voiceClone.cloneForMe")}
            </Button>
          )}
        </div>
      </div>

      {/* Step 3: does it speak? */}
      <div className="space-y-2">
        <p className="text-xs font-medium">{t("voiceClone.stepMode")}</p>
        <div className="flex flex-wrap gap-2">
          {(["off", "local", "cloud"] as const).map((mode) => (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant={data?.mode === mode ? "default" : "outline"}
              disabled={setMode.isPending || (mode !== "off" && !consent)}
              onClick={() =>
                setMode.mutate({
                  personaId: props.personaId,
                  mode,
                  ...(mode !== "off" ? { consentVersion } : {}),
                })
              }
            >
              {t(`voiceClone.mode.${mode}`)}
            </Button>
          ))}
        </div>
        {!data?.voiceNotesOn && (
          <p className="text-[11px] text-muted-foreground">{t("voiceClone.voiceNotesOff")}</p>
        )}
        {data?.effectiveReason && (
          <p className="text-[11px] text-muted-foreground">{t("voiceClone.notEffective")}</p>
        )}
      </div>

      {/* Preview and delete. */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-56"
          value={previewText}
          aria-label={t("voiceClone.previewPlaceholder")}
          placeholder={t("voiceClone.previewPlaceholder")}
          onChange={(event) => setPreviewText(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={preview.isPending || !previewText.trim() || data?.mode === "off"}
          onClick={() => preview.mutate({ personaId: props.personaId, text: previewText.trim() })}
        >
          {t("voiceClone.preview")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => remove.mutate({ personaId: props.personaId })}
        >
          {t("voiceClone.delete")}
        </Button>
      </div>
      {previewUrl && <audio controls src={previewUrl} className="w-full" />}

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        {t("voiceClone.footer")}
      </p>
    </div>
  );
}
