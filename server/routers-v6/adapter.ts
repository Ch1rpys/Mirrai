/**
 * The local-adapter settings API (B9.1).
 *
 * The settings page needs five things: the machine report (platform, GPU,
 * bundled runtime), the download region, the model catalogue with download
 * state, background jobs (download/training/GPU install) and the explicit
 * approvals before a training run or a GPU install. Everything heavy runs as
 * a job; the routes only validate, write the approval, and start it.
 *
 * Nothing here downloads or trains synchronously: a slow route would time out
 * and the page could not show progress.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { statfs } from "node:fs/promises";
import { rmSync } from "node:fs";
import { getPersonaById } from "../db";
import { resolveDataRoot } from "../bootstrap/bootstrap";
import { adapterStatus } from "../adapter/manifest";
import { detectTrainingEnvironment } from "../adapter/dependencies";
import { adapterPlatform, recommendedAdapterEngine } from "../adapter/platform";
import { resolveAdapterRuntime } from "../adapter/runtime";
import { detectHardware, type HardwareReport } from "../adapter/hardware";
import { planAcceleration, readAccelerationState, removeAcceleration, installAcceleration } from "../adapter/acceleration";
import { ADAPTER_MODELS, adapterModelById, adapterModelDirectory, modelFitsHardware, readDownloadedModel, recommendedAdapterModel } from "../adapter/model-registry";
import { downloadAdapterModel } from "../adapter/model-download";
import { adapterJobs } from "../adapter/jobs";
import { writeAdapterApproval, writeAdapterRegion, readAdapterRegion, type AdapterRegion } from "../adapter/state";
import { guessRegionFromTimeZone } from "../adapter/mirrors";
import { trainAdapterForPersona } from "../adapter/training-service";
import { adapterServerStatus, startAdapterServer, stopAdapterServer } from "../adapter/server-manager";
import { buildPeftTrainingConfig } from "../adapter/training-config";

const modelIdSchema = z.string().min(1).max(80).regex(/^[a-z0-9.-]+$/);

/** The machine report spawns two commands; cache it briefly. */
let hardwareCache: { at: number; report: HardwareReport } | null = null;
const HARDWARE_CACHE_MS = 60_000;

function hostHardware(): HardwareReport {
  const now = Date.now();
  if (hardwareCache && now - hardwareCache.at < HARDWARE_CACHE_MS) return hardwareCache.report;
  const report = detectHardware();
  hardwareCache = { at: now, report };
  return report;
}

/** The environment probe imports torch; do not do it on every poll. */
let environmentCache: { at: number; value: ReturnType<typeof detectTrainingEnvironment> } | null = null;
const ENVIRONMENT_CACHE_MS = 30_000;

function hostEnvironment(): ReturnType<typeof detectTrainingEnvironment> {
  const now = Date.now();
  if (environmentCache && now - environmentCache.at < ENVIRONMENT_CACHE_MS) return environmentCache.value;
  const value = detectTrainingEnvironment();
  environmentCache = { at: now, value };
  return value;
}

function defaultRegion(): AdapterRegion {
  const stored = readAdapterRegion();
  if (stored) return stored.region;
  return guessRegionFromTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "global";
}

/** Resets the two caches after the runtime or the GPU state changed. */
function invalidateMachineCaches(): void {
  hardwareCache = null;
  environmentCache = null;
}

export const adapterRouter = router({
  /** Everything the local-adapter settings page shows above the jobs. */
  status: protectedProcedure.query(async () => {
    const hardware = hostHardware();
    const runtime = resolveAdapterRuntime();
    const environment = hostEnvironment();
    const acceleration = readAccelerationState();
    const region = readAdapterRegion();
    const chosen = region?.region ?? defaultRegion();
    let diskFreeMb: number | null = null;
    try {
      const info = await statfs(resolveDataRoot());
      diskFreeMb = Math.round((info.bavail * info.bsize) / (1024 * 1024));
    } catch {
      diskFreeMb = null;
    }
    return {
      platform: adapterPlatform(),
      recommendedEngine: recommendedAdapterEngine(),
      hardware,
      runtime: runtime
        ? {
            root: runtime.root,
            python: runtime.python,
            packages: runtime.manifest.packages ?? {},
            builtAt: runtime.manifest.builtAt ?? null,
          }
        : null,
      environment: {
        pythonVersion: environment.pythonVersion,
        pythonPath: environment.pythonPath ?? null,
        modules: environment.modules,
        missing: environment.missing,
      },
      acceleration,
      accelerationPlan: planAcceleration({ hardware, runtime, region: chosen }),
      region: { chosen, stored: region },
      diskFreeMb,
      recommendedModelId: recommendedAdapterModel(hardware).id,
      models: ADAPTER_MODELS.map((model) => ({
        ...model,
        downloaded: readDownloadedModel(model.id) !== null,
        recommended: recommendedAdapterModel(hardware).id === model.id,
        fitsHardware: modelFitsHardware(model, hardware),
      })),
      jobs: adapterJobs.list(10),
    };
  }),

  setRegion: protectedProcedure
    .input(z.object({ region: z.enum(["cn", "global"]) }))
    .mutation(({ input }) => writeAdapterRegion(input.region)),

  /** The adapter of one persona, for the per-persona panel. */
  personaStatus: protectedProcedure
    .input(z.object({ personaId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      const status = adapterStatus(input.personaId);
      return {
        personaId: input.personaId,
        state: status.state,
        manifest: status.state === "trained" ? status.manifest : null,
        server: adapterServerStatus(input.personaId),
        jobs: adapterJobs.list(20).filter((job) => {
          const result = job.result as Record<string, unknown> | undefined;
          return result?.personaId === input.personaId || job.title.startsWith(`train:${input.personaId}:`);
        }),
      };
    }),

  downloadModel: protectedProcedure
    .input(z.object({ modelId: modelIdSchema }))
    .mutation(({ input }) => {
      const model = adapterModelById(input.modelId);
      if (!model) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown local model." });
      const existing = adapterJobs.list(30).find(
        (job) => job.kind === "model-download" && job.status === "running"
          && (job.result as Record<string, unknown> | undefined)?.modelId === model.id,
      );
      if (existing) return existing;
      const region = defaultRegion();
      return adapterJobs.start("model-download", `download:${model.id}`, async (reporter, signal) => {
        reporter.progress({ phase: "model files", percent: 0, detail: model.repo });
        const manifest = await downloadAdapterModel(model, {
          region,
          signal,
          onProgress: (progress) => {
            const speed = progress.speedBytesPerSecond > 0
              ? `${(progress.speedBytesPerSecond / 1e6).toFixed(1)} MB/s`
              : null;
            const eta = progress.etaSeconds !== null
              ? `${Math.max(1, Math.ceil(progress.etaSeconds / 60))} min left`
              : null;
            reporter.progress({
              phase: `model files (${progress.file})`,
              percent: progress.percent,
              detail: [
                `${(progress.bytesDone / 1e9).toFixed(1)} / ${(progress.totalBytes / 1e9).toFixed(1)} GB`,
                speed,
                eta,
              ].filter(Boolean).join(" · "),
            });
          },
        });
        invalidateMachineCaches();
        return { modelId: model.id, files: manifest.files.length, revision: manifest.revision };
      });
    }),

  deleteModel: protectedProcedure
    .input(z.object({ modelId: modelIdSchema }))
    .mutation(({ input }) => {
      const model = adapterModelById(input.modelId);
      if (!model) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown local model." });
      rmSync(adapterModelDirectory(model.id), { recursive: true, force: true });
      invalidateMachineCaches();
      return { deleted: true, modelId: model.id };
    }),

  approveTraining: protectedProcedure
    .input(z.object({ personaId: z.number().int().positive(), modelId: modelIdSchema, engine: z.enum(["mlx", "peft"]).optional() }))
    .mutation(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      if (!adapterModelById(input.modelId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown local model." });
      if (!readDownloadedModel(input.modelId)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The model is not downloaded yet." });
      }
      const engine = input.engine ?? recommendedAdapterEngine();
      writeAdapterApproval({ action: "training", engine, modelId: input.modelId });
      return { approved: true, engine, modelId: input.modelId };
    }),

  startTraining: protectedProcedure
    .input(z.object({ personaId: z.number().int().positive(), modelId: modelIdSchema }))
    .mutation(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      const model = adapterModelById(input.modelId);
      if (!model) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown local model." });
      if (!modelFitsHardware(model, hostHardware())) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${model.label.en} needs more memory than this machine was detected with; use the recommended smaller model.`,
        });
      }
      const running = adapterJobs.list(30).find(
        (job) => job.kind === "training" && job.status === "running",
      );
      if (running) return running;
      return adapterJobs.start("training", `train:${input.personaId}:${model.id}`, async (reporter, signal) => {
        const outcome = await trainAdapterForPersona({
          personaId: input.personaId,
          userId: ctx.user.id,
          modelId: model.id,
          reporter,
          signal,
        });
        invalidateMachineCaches();
        reporter.log(`[Training] adapter written to ${outcome.manifestPath}`);
        return {
          personaId: input.personaId,
          modelId: model.id,
          engine: outcome.engine,
          examples: outcome.examples,
          steps: outcome.steps,
          manifestPath: outcome.manifestPath,
        };
      });
    }),

  startServer: protectedProcedure
    .input(z.object({ personaId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const persona = await getPersonaById(input.personaId, ctx.user.id);
      if (!persona) throw new TRPCError({ code: "NOT_FOUND" });
      return startAdapterServer(input.personaId);
    }),

  stopServer: protectedProcedure.mutation(() => {
    stopAdapterServer();
    return { state: "stopped" as const };
  }),

  cancelJob: protectedProcedure
    .input(z.object({ id: z.string().min(1).max(80) }))
    .mutation(({ input }) => adapterJobs.cancel(input.id)),

  planAcceleration: protectedProcedure.query(() => {
    const hardware = hostHardware();
    const runtime = resolveAdapterRuntime();
    return planAcceleration({ hardware, runtime, region: defaultRegion() });
  }),

  approveAcceleration: protectedProcedure.mutation(() => {
    const plan = planAcceleration({
      hardware: hostHardware(),
      runtime: resolveAdapterRuntime(),
      region: defaultRegion(),
    });
    if (!plan.installable) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `GPU acceleration is not available: ${plan.reason}` });
    }
    writeAdapterApproval({
      action: "acceleration",
      accelerator: plan.vendor === "amd" ? "amd-rocm" : "nvidia-cuda",
    });
    return { approved: true, vendor: plan.vendor };
  }),

  installAcceleration: protectedProcedure.mutation(() => {
    const hardware = hostHardware();
    const runtime = resolveAdapterRuntime();
    const region = defaultRegion();
    const plan = planAcceleration({ hardware, runtime, region });
    if (!plan.installable || !runtime) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `GPU acceleration is not available: ${plan.reason}` });
    }
    return adapterJobs.start("acceleration", `install:${plan.vendor}`, async (reporter, signal) => {
      reporter.progress({ phase: "installing the GPU build", percent: null, detail: plan.label.en });
      const state = await installAcceleration(plan, runtime, {
        signal,
        onLog: (line) => reporter.log(line),
      });
      invalidateMachineCaches();
      reporter.progress({ phase: "verified", percent: 100, detail: `torch ${state.torchVersion}` });
      return { vendor: state.vendor, torchVersion: state.torchVersion };
    });
  }),

  removeAcceleration: protectedProcedure.mutation(() => {
    removeAcceleration(resolveAdapterRuntime());
    invalidateMachineCaches();
    return { removed: true };
  }),

  /** The PEFT config a plan would write; used by the confirmation dialog. */
  trainingPreview: protectedProcedure
    .input(z.object({ personaId: z.number().int().positive(), modelId: modelIdSchema }))
    .query(({ input }) => {
      const model = adapterModelById(input.modelId);
      if (!model) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown local model." });
      const engine = recommendedAdapterEngine();
      const config = engine === "peft"
        ? buildPeftTrainingConfig({
            engine,
            baseModel: `<downloaded ${model.id}>`,
            datasetDir: "<adapter-work>",
            adapterDir: "<adapter-work>/adapter",
            estimate: { steps: 0, batchSize: 2 },
          })
        : null;
      return { personaId: input.personaId, modelId: model.id, engine, config };
    }),
});
