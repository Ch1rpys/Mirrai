import { useMemo, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { useLocale } from "@/contexts/LocaleContext";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * The local-adapter settings panel (B9.1).
 *
 * Three states, in the order a user meets them:
 *
 *  1. download a local model (the release does not ship the weights);
 *  2. train this persona's adapter on it (explicit confirmation each time);
 *  3. enable it for the persona in the persona settings ("let the local
 *     adapter contribute tone only").
 *
 * The machine card explains what the packaged runtime found, offers the
 * optional GPU build when there is one, and lets the user pick the download
 * region (mainland mirrors or the official hosts). Every heavy step runs as
 * a job and is polled; nothing blocks this page.
 */

/** The server's copy pairs carry zh/en; traditional readers see the zh text. */
function pickLocalized(text: { zh: string; en: string }, locale: string): string {
  return locale === "en" ? text.en : text.zh;
}

type JobView = {
  id: string;
  kind: "model-download" | "training" | "acceleration";
  title: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  progress: { phase: string; percent: number | null; detail: string | null };
  logs: string[];
  error?: string;
};

function percentLabel(job: JobView): string {
  if (job.progress.percent === null) return job.progress.phase;
  return `${job.progress.phase} · ${job.progress.percent}%`;
}

function isRunning(job: JobView): boolean {
  return job.status === "queued" || job.status === "running";
}

export default function AdapterSettings() {
  const { t, locale } = useLocale();
  const utils = trpc.useUtils();
  const [personaId, setPersonaId] = useState<string>("");
  const [modelId, setModelId] = useState<string>("");
  const [confirming, setConfirming] = useState<"training" | "acceleration" | "download" | null>(null);
  const [pendingModel, setPendingModel] = useState<string>("");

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
  const approveTraining = trpc.adapter.approveTraining.useMutation({ onError });
  const startTraining = trpc.adapter.startTraining.useMutation({ onSuccess: refresh, onError });
  const cancelJob = trpc.adapter.cancelJob.useMutation({ onSuccess: refresh, onError });
  const startServer = trpc.adapter.startServer.useMutation({ onSuccess: refresh, onError });
  const approveAcceleration = trpc.adapter.approveAcceleration.useMutation({ onError });
  const installAcceleration = trpc.adapter.installAcceleration.useMutation({ onSuccess: refresh, onError });
  const removeAcceleration = trpc.adapter.removeAcceleration.useMutation({ onSuccess: refresh, onError });

  const data = status.data;
  const jobs: JobView[] = (data?.jobs as JobView[] | undefined) ?? [];
  const downloadedModels = useMemo(
    () => (data?.models ?? []).filter((model) => model.downloaded),
    [data?.models],
  );
  const selectedModel = modelId || downloadedModels[0]?.id || "";
  const trainingJob = jobs.find((job) => job.kind === "training" && isRunning(job));
  const accelerationJob = jobs.find((job) => job.kind === "acceleration" && isRunning(job));
  const downloadJobFor = (id: string) =>
    jobs.find((job) => job.kind === "model-download" && isRunning(job) && job.title === `download:${id}`);

  async function confirmTraining() {
    if (!selectedPersona || !selectedModel) return;
    const approval = await approveTraining.mutateAsync({ personaId: selectedPersona, modelId: selectedModel });
    await startTraining.mutateAsync({ personaId: selectedPersona, modelId: selectedModel });
    toast.success(t("settings.adapter.trainingStarted"));
    setConfirming(null);
    void approval;
  }

  const plan = data?.accelerationPlan;
  const installed = data?.acceleration;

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
          <span className="text-xs text-muted-foreground self-center">{t("settings.adapter.regionLabel")}:</span>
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
        <h3 className="text-sm font-medium">{t("settings.adapter.gpuTitle")}</h3>
        <p className="mt-2 text-xs leading-relaxed">{plan ? pickLocalized(plan.detail, locale) : t("settings.adapter.gpuUnavailable")}</p>
        {plan?.label ? <p className="mt-1 text-xs font-medium">{pickLocalized(plan.label, locale)}</p> : null}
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
            {confirming === "acceleration" ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {t("settings.adapter.gpuConfirm", { mb: plan.downloadMb ?? 0 })}
                </span>
                <Button size="sm" className="rounded-md" disabled={approveAcceleration.isPending || installAcceleration.isPending}
                  onClick={async () => {
                    await approveAcceleration.mutateAsync();
                    await installAcceleration.mutateAsync();
                    setConfirming(null);
                  }}>
                  {t("settings.adapter.confirm")}
                </Button>
                <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirming(null)}>
                  {t("common.cancel")}
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" className="rounded-md" disabled={accelerationJob !== undefined}
                onClick={() => setConfirming("acceleration")}>
                {t("settings.adapter.gpuInstall", { mb: plan.downloadMb ?? 0 })}
              </Button>
            )}
            {accelerationJob ? (
              <div className="mt-2 text-xs text-muted-foreground" role="status">
                {percentLabel(accelerationJob)}
                {accelerationJob.progress.detail ? ` · ${accelerationJob.progress.detail}` : ""}
                <Button size="sm" variant="ghost" className="ml-2 rounded-md" onClick={() => cancelJob.mutate({ id: accelerationJob.id })}>
                  {t("settings.adapter.cancel")}
                </Button>
              </div>
            ) : null}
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

      <section className="surface p-5 sm:p-6">
        <h3 className="text-sm font-medium">{t("settings.adapter.modelsTitle")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t("settings.adapter.modelsNote")}</p>
        <div className="mt-3 space-y-3">
          {(data?.models ?? []).map((model) => {
            const job = downloadJobFor(model.id);
            return (
              <div key={model.id} className="rounded-md border border-border p-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-sm font-medium">{t("settings.adapter.modelSize", { model: pickLocalized(model.label, locale), mb: model.approxDownloadMb })}</span>
                  {model.recommended ? <span className="text-[0.6875rem] text-muted-foreground">{t("settings.adapter.recommended")}</span> : null}
                  {model.downloaded ? <span className="text-[0.6875rem] text-muted-foreground">{t("settings.adapter.downloaded")}</span> : null}
                </div>
                <p className="mt-1 text-[0.6875rem] leading-relaxed text-muted-foreground">{pickLocalized(model.note, locale)} · {model.license}</p>
                {model.downloaded ? null : job ? (
                  <div className="mt-2 text-xs text-muted-foreground" role="status">
                    {percentLabel(job)}
                    {job.progress.detail ? ` · ${job.progress.detail}` : ""}
                    <Button size="sm" variant="ghost" className="ml-2 rounded-md" onClick={() => cancelJob.mutate({ id: job.id })}>
                      {t("settings.adapter.cancel")}
                    </Button>
                  </div>
                ) : confirming === "download" && pendingModel === model.id ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">{t("settings.adapter.downloadConfirm", { mb: model.approxDownloadMb })}</span>
                    <Button size="sm" className="rounded-md" disabled={downloadModel.isPending}
                      onClick={() => { downloadModel.mutate({ modelId: model.id }); setConfirming(null); }}>
                      {t("settings.adapter.confirm")}
                    </Button>
                    <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirming(null)}>
                      {t("common.cancel")}
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" className="mt-2 rounded-md"
                    onClick={() => { setPendingModel(model.id); setConfirming("download"); }}>
                    {t("settings.adapter.download", { mb: model.approxDownloadMb })}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="surface p-5 sm:p-6">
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
            <label className="text-xs text-muted-foreground" htmlFor="adapter-model">{t("settings.adapter.modelLabel")}</label>
            <Select value={selectedModel} onValueChange={setModelId} disabled={downloadedModels.length === 0}>
              <SelectTrigger id="adapter-model" className="h-9 rounded-md text-sm">
                <SelectValue placeholder={t("settings.adapter.modelPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {downloadedModels.map((model) => (
                  <SelectItem key={model.id} value={model.id}>{pickLocalized(model.label, locale)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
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
        {confirmedTrainingFor(trainingJob, selectedPersona) ? (
          <div className="mt-3 text-xs text-muted-foreground" role="status">
            {percentLabel(trainingJob!)}
            {trainingJob!.progress.detail ? ` · ${trainingJob!.progress.detail}` : ""}
            <Button size="sm" variant="ghost" className="ml-2 rounded-md" onClick={() => cancelJob.mutate({ id: trainingJob!.id })}>
              {t("settings.adapter.cancel")}
            </Button>
          </div>
        ) : confirming === "training" ? (
          <div className="mt-3 space-y-2 rounded-md bg-muted/60 p-3">
            <p className="text-xs leading-relaxed">{t("settings.adapter.trainConfirm")}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="rounded-md" disabled={!selectedPersona || !selectedModel || approveTraining.isPending || startTraining.isPending}
                onClick={() => void confirmTraining()}>
                {t("settings.adapter.confirm")}
              </Button>
              <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setConfirming(null)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <Button size="sm" className="mt-3 rounded-md"
            disabled={!selectedPersona || !selectedModel || trainingJob !== undefined}
            onClick={() => setConfirming("training")}>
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

function confirmedTrainingFor(job: JobView | undefined, personaId: number | null): boolean {
  if (!job || personaId === null) return false;
  return job.title.startsWith(`train:${personaId}:`);
}
