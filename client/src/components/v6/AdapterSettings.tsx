import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ModelDownloadDialog, { type AdapterModelInfo, type ModelDownloadJobView } from "./ModelDownloadDialog";

/**
 * The local-adapter settings panel (B9.1).
 *
 * Three states, in the order a user meets them:
 *
 *  1. download the pinned Qwen3-4B model (the release does not ship the 8 GB
 *     of weights; the dialog asks first and shows a progress bar);
 *  2. train this persona's adapter on it (explicit confirmation each time);
 *  3. enable it in the persona settings ("let the local adapter contribute
 *     tone only").
 *
 * The machine card explains what the packaged runtime found, offers the
 * optional GPU build when there is one, and lets the user pick the download
 * region (mainland mirrors or the official hosts). Every heavy step runs as a
 * job and is polled; nothing blocks this page.
 */

type JobView = ModelDownloadJobView & {
  kind: "model-download" | "training" | "acceleration";
  title: string;
  createdAt: string;
  updatedAt: string;
  result?: Record<string, unknown>;
};

type StatusModel = AdapterModelInfo & {
  downloaded: boolean;
  recommended: boolean;
};

function percentLabel(job: JobView): string {
  if (job.progress.percent === null) return job.progress.phase;
  return `${job.progress.phase} · ${job.progress.percent}%`;
}

function isRunning(job: JobView): boolean {
  return job.status === "queued" || job.status === "running";
}

function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  const value = percent ?? 0;
  return (
    <div
      className="h-2 w-full overflow-hidden rounded bg-muted"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={label}
    >
      <div className="h-full bg-primary transition-all" style={{ width: `${value}%` }} />
    </div>
  );
}

export default function AdapterSettings() {
  const { t, locale } = useLocale();
  const utils = trpc.useUtils();
  const [personaId, setPersonaId] = useState<string>("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [autoPrompted, setAutoPrompted] = useState(false);
  const [confirmingTraining, setConfirmingTraining] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const trainingRef = useRef<HTMLDivElement | null>(null);

  const status = trpc.adapter.status.useQuery(undefined, {
    refetchInterval: (query) => {
      const jobs: JobView[] = (query.state.data?.jobs as JobView[] | undefined) ?? [];
      return jobs.some(isRunning) ? 2_000 : 15_000;
    },
  });
  const personas = trpc.persona.list.useQuery();
  const selectedPersona = personaId ? Number(personaId) : null;
  const personaStatus = trpc.adapter.personaStatus.useQuery(
    { personaId: selectedPersona ?? 1 },
    { enabled: selectedPersona !== null },
  );

  const refresh = () => {
    void utils.adapter.status.invalidate();
    void utils.adapter.personaStatus.invalidate();
  };
  const onError = (error: { message: string }) => toast.error(error.message);

  const setRegion = trpc.adapter.setRegion.useMutation({ onSuccess: refresh, onError });
  const downloadModel = trpc.adapter.downloadModel.useMutation({ onSuccess: refresh, onError });
  const deleteModel = trpc.adapter.deleteModel.useMutation({
    onSuccess: () => { setConfirmingDelete(false); toast.success(t("settings.adapter.deleteDone")); refresh(); },
    onError,
  });
  const approveTraining = trpc.adapter.approveTraining.useMutation({ onError });
  const startTraining = trpc.adapter.startTraining.useMutation({ onSuccess: refresh, onError });
  const cancelJob = trpc.adapter.cancelJob.useMutation({ onSuccess: refresh, onError });
  const startServer = trpc.adapter.startServer.useMutation({ onSuccess: refresh, onError });
  const approveAcceleration = trpc.adapter.approveAcceleration.useMutation({ onError });
  const installAcceleration = trpc.adapter.installAcceleration.useMutation({ onSuccess: refresh, onError });
  const removeAcceleration = trpc.adapter.removeAcceleration.useMutation({ onSuccess: refresh, onError });

  const data = status.data;
  const jobs: JobView[] = (data?.jobs as JobView[] | undefined) ?? [];
  const models: StatusModel[] = (data?.models as StatusModel[] | undefined) ?? [];
  const model: StatusModel | undefined = models.find((entry) => entry.recommended) ?? models[0];
  const downloadJob = model
    ? jobs.find((job) => job.kind === "model-download" && job.title === `download:${model.id}`)
    : undefined;
  const trainingJob = jobs.find((job) => job.kind === "training" && isRunning(job));
  const accelerationJob = jobs.find((job) => job.kind === "acceleration" && isRunning(job));
  const plan = data?.accelerationPlan;
  const installed = data?.acceleration;

  // Ask once when the panel opens without the model. The user can say "not
  // now"; the model card keeps the download button.
  useEffect(() => {
    if (!autoPrompted && data && model && !model.downloaded) {
      setAutoPrompted(true);
      setDialogOpen(true);
    }
  }, [autoPrompted, data, model]);

  // A finished download closes the "need model" state and keeps the dialog
  // open on its "done" screen; dismissing it is the user's choice.
  const downloaded = model?.downloaded === true;
  const diskTooSmall = Boolean(model && data?.diskFreeMb != null && data.diskFreeMb < model.approxDownloadMb + 1_024);
  const sourceUrl = model
    ? (data?.region.chosen === "cn" ? model.mirrorUrls.hfMirror : model.huggingFaceUrl)
    : null;

  async function confirmTraining() {
    if (!selectedPersona || !model) return;
    await approveTraining.mutateAsync({ personaId: selectedPersona, modelId: model.id });
    await startTraining.mutateAsync({ personaId: selectedPersona, modelId: model.id });
    toast.success(t("settings.adapter.trainingStarted"));
    setConfirmingTraining(false);
    refresh();
  }

  function openTraining() {
    setDialogOpen(false);
    setConfirmingTraining(true);
    requestAnimationFrame(() => trainingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <div className="space-y-4">
      <section className="surface p-5 sm:p-6">
        <h2 className="font-serif text-lg">{t("settings.adapter.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{t("settings.adapter.note")}</p>
        <p className="mt-3 rounded-md bg-muted/60 p-3 text-xs leading-relaxed text-muted-foreground">
          {t("settings.adapter.stateMachine")}
        </p>
      </section>

      <section className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.machineTitle")}</h3>
        <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
          <div><span className="text-muted-foreground">{t("settings.adapter.platform")}: </span>{data?.platform ?? "—"}</div>
          <div><span className="text-muted-foreground">{t("settings.adapter.engine")}: </span>{data?.recommendedEngine ?? "—"}</div>
          <div className="sm:col-span-2">
            <span className="text-muted-foreground">{t("settings.adapter.hardware")}: </span>
            {data ? `${data.hardware.cpu} · ${Math.round(data.hardware.totalMemoryMb / 1024)} GB · ${data.hardware.gpus.map((gpu) => gpu.name).join(" / ") || t("settings.adapter.noGpu")}` : "—"}
          </div>
          <div className="sm:col-span-2">
            <span className="text-muted-foreground">{t("settings.adapter.runtime")}: </span>
            {data?.runtime
              ? t("settings.adapter.runtimeReady", { path: data.runtime.root })
              : t("settings.adapter.runtimeMissing")}
          </div>
          <div className="sm:col-span-2">
            <span className="text-muted-foreground">{t("settings.adapter.python")}: </span>
            {data?.environment.pythonVersion ?? t("settings.adapter.pythonMissing")}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <span className="self-center text-xs text-muted-foreground">{t("settings.adapter.regionLabel")}:</span>
          <Button
            size="sm"
            variant={data?.region.chosen === "cn" ? "default" : "outline"}
            className="rounded-md"
            disabled={setRegion.isPending}
            onClick={() => setRegion.mutate({ region: "cn" })}
          >
            {t("settings.adapter.regionCn")}
          </Button>
          <Button
            size="sm"
            variant={data?.region.chosen === "global" ? "default" : "outline"}
            className="rounded-md"
            disabled={setRegion.isPending}
            onClick={() => setRegion.mutate({ region: "global" })}
          >
            {t("settings.adapter.regionGlobal")}
          </Button>
        </div>
        <p className="mt-2 text-[0.6875rem] leading-relaxed text-muted-foreground">
          {t("settings.adapter.regionNote")}
        </p>
      </section>

      <section className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.modelsTitle")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t("settings.adapter.modelsNote")}</p>
        <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted-foreground">{t("settings.adapter.modelAutoTier")}</p>
        {model ? (
          <div className="mt-3 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-sm font-medium">{locale === "en" ? model.label.en : model.label.zh}</span>
              {downloaded ? (
                <span className="text-[0.6875rem] text-muted-foreground">{t("settings.adapter.modelReady")}</span>
              ) : null}
            </div>
            <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted-foreground">
              {locale === "en" ? model.note.en : model.note.zh}
            </p>
            <div className="mt-2 grid grid-cols-1 gap-1 text-[0.6875rem] leading-relaxed text-muted-foreground sm:grid-cols-2">
              <div>
                <span className="text-muted-foreground">{t("settings.adapter.modelRepo")}: </span>
                <a href={model.huggingFaceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  {model.repo}
                </a>
              </div>
              <div>
                <span className="text-muted-foreground">{t("settings.adapter.modelSource")}: </span>
                {sourceUrl ? (
                  <a href={sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                    {data?.region.chosen === "cn" ? "hf-mirror.com" : "huggingface.co"}
                  </a>
                ) : "—"}
              </div>
              <div>
                <span className="text-muted-foreground">{t("settings.adapter.modelLicense")}: </span>{model.license}
              </div>
              <div>
                <span className="text-muted-foreground">{t("settings.adapter.modelSizeLabel")}: </span>
                {t("settings.adapter.modelSizeValue", { mb: model.approxDownloadMb })}
              </div>
            </div>

            {downloadJob && isRunning(downloadJob) ? (
              <div className="mt-3 space-y-1" role="status" aria-live="polite">
                <ProgressBar percent={downloadJob.progress.percent} label={t("settings.adapter.modelProgress")} />
                <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-muted-foreground">
                  <span>{downloadJob.progress.detail ?? percentLabel(downloadJob)}</span>
                  <Button size="sm" variant="ghost" className="h-7 rounded-md" onClick={() => cancelJob.mutate({ id: downloadJob.id })}>
                    {t("settings.adapter.cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {downloaded ? (
                  confirmingDelete ? (
                    <>
                      <span className="text-xs text-muted-foreground">{t("settings.adapter.deleteConfirm")}</span>
                      <Button size="sm" variant="outline" className="rounded-md text-destructive" disabled={deleteModel.isPending}
                        onClick={() => model && deleteModel.mutate({ modelId: model.id })}>
                        {t("settings.adapter.deleteModel")}
                      </Button>
                      <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirmingDelete(false)}>
                        {t("common.cancel")}
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" className="rounded-md text-muted-foreground" onClick={() => setConfirmingDelete(true)}>
                      {t("settings.adapter.deleteModel")}
                    </Button>
                  )
                ) : (
                  <Button size="sm" variant="outline" className="rounded-md" onClick={() => setDialogOpen(true)} disabled={diskTooSmall}>
                    {t("settings.adapter.modelStart")}（{t("settings.adapter.modelSizeValue", { mb: model.approxDownloadMb })}）
                  </Button>
                )}
                {downloadJob && (downloadJob.status === "failed" || downloadJob.status === "cancelled") ? (
                  <Button size="sm" variant="outline" className="rounded-md" onClick={() => setDialogOpen(true)}>
                    {t("settings.adapter.modelRetry")}
                  </Button>
                ) : null}
              </div>
            )}
            {diskTooSmall ? (
              <p className="mt-2 text-[0.6875rem] text-destructive">{t("settings.adapter.modelDiskTooSmall")}</p>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.gpuTitle")}</h3>
        <p className="mt-2 text-xs leading-relaxed">{plan ? (locale === "en" ? plan.detail.en : plan.detail.zh) : t("settings.adapter.gpuUnavailable")}</p>
        {plan?.label ? <p className="mt-1 text-xs font-medium">{locale === "en" ? plan.label.en : plan.label.zh}</p> : null}
        {installed ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("settings.adapter.gpuInstalled", { version: installed.torchVersion })}
            </span>
            <Button size="sm" variant="outline" className="rounded-md" disabled={removeAcceleration.isPending}
              onClick={() => removeAcceleration.mutate()}>
              {t("settings.adapter.gpuRemove")}
            </Button>
          </div>
        ) : plan?.installable ? (
          <div className="mt-3">
            <GpuInstallControl
              downloadMb={plan.downloadMb ?? 0}
              busy={approveAcceleration.isPending || installAcceleration.isPending}
              running={accelerationJob}
              onConfirm={async () => {
                await approveAcceleration.mutateAsync();
                await installAcceleration.mutateAsync();
              }}
              onCancelJob={() => accelerationJob && cancelJob.mutate({ id: accelerationJob.id })}
            />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{t("settings.adapter.cpuFallback")}</p>
        )}
        {plan?.driverMinimum ? (
          <p className="mt-2 text-[0.6875rem] text-muted-foreground">
            {t("settings.adapter.driverNote", { driver: plan.driverMinimum })}
          </p>
        ) : null}
      </section>

      <section ref={trainingRef} className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.trainTitle")}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("settings.adapter.trainNote")}</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs text-muted-foreground" htmlFor="adapter-persona">{t("settings.adapter.personaLabel")}</label>
            <Select value={personaId} onValueChange={setPersonaId}>
              <SelectTrigger id="adapter-persona" className="h-9 rounded-md text-sm">
                <SelectValue placeholder={t("settings.adapter.personaPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {(personas.data ?? []).map((persona: { id: number; name: string }) => (
                  <SelectItem key={persona.id} value={String(persona.id)}>{persona.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <span className="text-xs text-muted-foreground">{t("settings.adapter.modelLabel")}</span>
            <div className="flex h-9 items-center rounded-md border border-input px-3 text-sm">
              {model ? (locale === "en" ? model.label.en : model.label.zh) : "—"}
            </div>
          </div>
        </div>
        {personaStatus.data ? (
          <div className="mt-3 space-y-1">
            <p className="text-xs text-muted-foreground">
              {personaStatus.data.state === "trained"
                ? t("settings.adapter.trainedState", { model: personaStatus.data.manifest?.baseModel ?? "" })
                : t("settings.adapter.untrainedState")}
            </p>
            {personaStatus.data.state === "trained" ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  {personaStatus.data.server?.state === "running"
                    ? t("settings.adapter.serverRunning")
                    : personaStatus.data.server?.state === "starting"
                      ? t("settings.adapter.serverStarting")
                      : personaStatus.data.server?.state === "failed"
                        ? t("settings.adapter.serverFailed")
                        : t("settings.adapter.serverStopped")}
                </span>
                {personaStatus.data.server?.state !== "running" ? (
                  <Button size="sm" variant="outline" className="rounded-md"
                    disabled={startServer.isPending}
                    onClick={() => selectedPersona && startServer.mutate({ personaId: selectedPersona })}>
                    {t("settings.adapter.startServer")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {trainingJob && (selectedPersona === null || trainingJob.title.startsWith(`train:${selectedPersona}:`)) ? (
          <div className="mt-3 space-y-1" role="status" aria-live="polite">
            <ProgressBar percent={trainingJob.progress.percent} label={percentLabel(trainingJob)} />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{percentLabel(trainingJob)}{trainingJob.progress.detail ? ` · ${trainingJob.progress.detail}` : ""}</span>
              <Button size="sm" variant="ghost" className="h-7 rounded-md" onClick={() => cancelJob.mutate({ id: trainingJob.id })}>
                {t("settings.adapter.cancel")}
              </Button>
            </div>
          </div>
        ) : confirmingTraining ? (
          <div className="mt-3 space-y-2 rounded-md bg-muted/60 p-3">
            <p className="text-xs leading-relaxed">{t("settings.adapter.trainConfirm")}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="rounded-md" disabled={!selectedPersona || !downloaded || approveTraining.isPending || startTraining.isPending}
                onClick={() => void confirmTraining()}>
                {t("settings.adapter.confirm")}
              </Button>
              <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirmingTraining(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <Button size="sm" className="mt-3 rounded-md"
            disabled={!selectedPersona || trainingJob !== undefined}
            onClick={() => {
              if (!downloaded) {
                setDialogOpen(true);
                return;
              }
              setConfirmingTraining(true);
            }}>
            {t("settings.adapter.startTraining")}
          </Button>
        )}
        <p className="mt-3 text-[0.6875rem] leading-relaxed text-muted-foreground">
          {t("settings.adapter.enableNote")}
          {selectedPersona ? (
            <Link href={`/persona/${selectedPersona}/edit`} className="ml-1 underline underline-offset-2">
              {t("settings.adapter.enableLink")}
            </Link>
          ) : null}
        </p>
      </section>

      <section className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.jobsTitle")}</h3>
        {jobs.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">{t("settings.adapter.noJobs")}</p>
        ) : (
          <div className="mt-3 space-y-2">
            {jobs.slice(0, 6).map((job) => (
              <div key={job.id} className="rounded-md border border-border p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{labelForJob(job, t)}</span>
                  <span className="text-muted-foreground">{job.status}</span>
                </div>
                <div className="mt-1 text-muted-foreground">
                  {percentLabel(job)}
                  {job.progress.detail ? ` · ${job.progress.detail}` : ""}
                </div>
                {job.error ? <div className="mt-1 text-destructive">{job.error}</div> : null}
                {isRunning(job) ? (
                  <Button size="sm" variant="ghost" className="mt-1 rounded-md" onClick={() => cancelJob.mutate({ id: job.id })}>
                    {t("settings.adapter.cancel")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      {model ? (
        <ModelDownloadDialog
          open={dialogOpen}
          model={model}
          region={data?.region.chosen ?? "global"}
          diskFreeMb={data?.diskFreeMb ?? null}
          job={downloadJob}
          busy={downloadModel.isPending}
          onStart={() => downloadModel.mutate({ modelId: model.id })}
          onCancelJob={(jobId) => cancelJob.mutate({ id: jobId })}
          onClose={() => setDialogOpen(false)}
          onTrain={openTraining}
        />
      ) : null}
    </div>
  );
}

/** The small confirmation flow for the optional GPU build. */
function GpuInstallControl(props: {
  downloadMb: number;
  busy: boolean;
  running: JobView | undefined;
  onConfirm: () => Promise<void>;
  onCancelJob: () => void;
}) {
  const { t } = useLocale();
  const [confirming, setConfirming] = useState(false);
  if (props.running) {
    return (
      <div className="space-y-1" role="status" aria-live="polite">
        <ProgressBar percent={props.running.progress.percent} label={percentLabel(props.running)} />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{percentLabel(props.running)}</span>
          <Button size="sm" variant="ghost" className="rounded-md" onClick={props.onCancelJob}>
            {t("settings.adapter.cancel")}
          </Button>
        </div>
      </div>
    );
  }
  if (!confirming) {
    return (
      <Button size="sm" variant="outline" className="rounded-md" onClick={() => setConfirming(true)}>
        {t("settings.adapter.gpuInstall", { mb: props.downloadMb })}
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{t("settings.adapter.gpuConfirm", { mb: props.downloadMb })}</span>
      <Button size="sm" className="rounded-md" disabled={props.busy} onClick={() => void props.onConfirm()}>
        {t("settings.adapter.confirm")}
      </Button>
      <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirming(false)}>
        {t("common.cancel")}
      </Button>
    </div>
  );
}

function labelForJob(job: JobView, t: (key: any, params?: any) => string): string {
  if (job.kind === "model-download") {
    const id = job.title.replace(/^download:/, "");
    return t("settings.adapter.jobDownload", { model: id });
  }
  if (job.kind === "training") {
    const [, personaId] = job.title.split(":");
    return t("settings.adapter.jobTraining", { persona: personaId ?? "?" });
  }
  return t("settings.adapter.jobAcceleration");
}
