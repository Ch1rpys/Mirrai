import { useMemo } from "react";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";

/**
 * The "download the pinned model?" dialog (B9.1).
 *
 * The release does not ship the 8 GB model, so the first time someone opens
 * the local-adapter panel (or asks to train without the model) this dialog
 * asks: which model, how big, where it comes from, how much disk is left, and
 * what licence it is under. Nothing downloads until the user presses download.
 * The same component then turns into the progress view: a progress bar with
 * bytes, percent, speed and ETA, cancellation, and a retry after a failure.
 * When the job finishes it offers to continue to training.
 */

export interface AdapterModelInfo {
  id: string;
  repo: string;
  revision: string;
  license: string;
  approxDownloadMb: number;
  paramsB: number;
  contextTokens: number;
  minRamMb: number;
  recommendedVramMb: number | null;
  label: { zh: string; en: string };
  note: { zh: string; en: string };
  huggingFaceUrl: string;
  mirrorUrls: { hfMirror: string; modelScope: string };
}

export interface ModelDownloadJobView {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress: { phase: string; percent: number | null; detail: string | null };
  logs: string[];
  error?: string;
}

export interface ModelDownloadDialogProps {
  open: boolean;
  model: AdapterModelInfo;
  region: "cn" | "global";
  diskFreeMb: number | null;
  job: ModelDownloadJobView | undefined;
  busy: boolean;
  onStart: () => void;
  onCancelJob: (jobId: string) => void;
  onClose: () => void;
  onTrain: () => void;
}

export default function ModelDownloadDialog(props: ModelDownloadDialogProps) {
  const { t, locale } = useLocale();
  const model = props.model;
  const text = locale === "en" ? model.label.en : model.label.zh;
  const note = locale === "en" ? model.note.en : model.note.zh;
  const source = props.region === "cn" ? model.mirrorUrls.hfMirror : model.huggingFaceUrl;
  const sourceLabel = props.region === "cn" ? t("settings.adapter.modelSourceMirror") : t("settings.adapter.modelSourceOfficial");
  const diskTooSmall = props.diskFreeMb !== null && props.diskFreeMb < model.approxDownloadMb + 1_024;
  const running = props.job && (props.job.status === "running" || props.job.status === "queued");
  const succeeded = props.job?.status === "succeeded";
  const failed = props.job?.status === "failed";
  const cancelled = props.job?.status === "cancelled";
  const percent = props.job?.progress.percent;
  const barValue = useMemo(() => (typeof percent === "number" ? percent : 0), [percent]);

  if (!props.open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !running) props.onClose();
      }}
    >
      <div
        className="w-full max-w-lg rounded-lg bg-background p-5 shadow-xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="adapter-model-dialog-title"
      >
        <h3 id="adapter-model-dialog-title" className="font-serif text-lg">
          {succeeded ? t("settings.adapter.modelDoneTitle") : t("settings.adapter.modelDialogTitle")}
        </h3>

        {succeeded ? (
          <>
            <p className="mt-2 text-sm leading-relaxed">{t("settings.adapter.modelDoneBody")}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="outline" className="rounded-md" onClick={props.onClose}>
                {t("settings.adapter.modelLater")}
              </Button>
              <Button size="sm" className="rounded-md" onClick={props.onTrain}>
                {t("settings.adapter.modelGoTrain")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed">{t("settings.adapter.modelDialogBody")}</p>

            <div className="mt-3 space-y-1.5 rounded-md bg-muted/60 p-3 text-xs leading-relaxed">
              <div><span className="text-muted-foreground">{t("settings.adapter.modelName")}: </span>{text}</div>
              <div><span className="text-muted-foreground">{t("settings.adapter.modelRepo")}: </span>
                <a href={model.huggingFaceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{model.repo}</a>
              </div>
              <div><span className="text-muted-foreground">{t("settings.adapter.modelSizeLabel")}: </span>
                {t("settings.adapter.modelSizeValue", { mb: model.approxDownloadMb })}
              </div>
              <div><span className="text-muted-foreground">{t("settings.adapter.modelParams")}: </span>
                {model.paramsB}B · {Intl.NumberFormat(locale === "en" ? "en" : "zh").format(model.contextTokens)} token
              </div>
              <div><span className="text-muted-foreground">{t("settings.adapter.modelLicense")}: </span>{model.license}</div>
              <div><span className="text-muted-foreground">{t("settings.adapter.modelSource")}: </span>
                {sourceLabel}
                {props.region === "cn" ? ` · ${t("settings.adapter.modelSourceThirdParty")}` : null}
                {" "}
                <a href={source} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  {props.region === "cn" ? "hf-mirror.com" : "huggingface.co"}
                </a>
              </div>
              <div>
                <span className="text-muted-foreground">{t("settings.adapter.modelDisk")}: </span>
                {props.diskFreeMb === null
                  ? t("settings.adapter.modelDiskUnknown")
                  : t("settings.adapter.modelDiskValue", {
                      free: Math.round(props.diskFreeMb / 1024),
                      need: Math.round(model.approxDownloadMb / 1024),
                    })}
              </div>
              <p className="text-muted-foreground">{note}</p>
            </div>

            {running ? (
              <div className="mt-4 space-y-2" role="status" aria-live="polite">
                <div
                  className="h-2 w-full overflow-hidden rounded bg-muted"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={barValue}
                  aria-label={t("settings.adapter.modelProgress")}
                >
                  <div className="h-full bg-primary transition-all" style={{ width: `${barValue}%` }} />
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{props.job!.progress.phase}</span>
                  <span>{percent === null || percent === undefined ? "" : `${percent}%`}</span>
                </div>
                {props.job!.progress.detail ? (
                  <div className="text-xs text-muted-foreground">{props.job!.progress.detail}</div>
                ) : null}
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" className="rounded-md" onClick={() => props.onCancelJob(props.job!.id)}>
                    {t("settings.adapter.cancel")}
                  </Button>
                </div>
              </div>
            ) : null}

            {failed ? (
              <p className="mt-3 text-xs leading-relaxed text-destructive" role="alert">
                {props.job!.error ?? t("settings.adapter.modelFailed")}
              </p>
            ) : null}
            {cancelled ? (
              <p className="mt-3 text-xs text-muted-foreground">{t("settings.adapter.modelCancelled")}</p>
            ) : null}

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="outline" className="rounded-md" disabled={running} onClick={props.onClose}>
                {t("settings.adapter.modelLater")}
              </Button>
              <Button
                size="sm"
                className="rounded-md"
                disabled={props.busy || running || diskTooSmall}
                onClick={props.onStart}
              >
                {failed || cancelled ? t("settings.adapter.modelRetry") : t("settings.adapter.modelStart")}
              </Button>
            </div>
            {diskTooSmall ? (
              <p className="mt-2 text-right text-xs text-destructive">{t("settings.adapter.modelDiskTooSmall")}</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
