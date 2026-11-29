/**
 * The streaming training runner (B9.1).
 *
 * `runAdapterTraining` is synchronous by default (spawnSync), which is right
 * for the CLI but hides progress from the settings page and cannot be
 * cancelled. This runner spawns the same command, forwards the output as it
 * comes (the PEFT script prints JSON lines with step/loss), and kills the
 * child when the job is cancelled.
 */
import { spawn } from "node:child_process";
import type { TrainingRunResult, TrainingRunner } from "./train";

export const TRAINING_KILL_GRACE_MS = 2_000;

export function createStreamingTrainingRunner(): TrainingRunner {
  return {
    run(command, args, options): Promise<TrainingRunResult> {
      return new Promise((resolve) => {
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (code: number) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearTimeout(killTimer);
          options.signal?.removeEventListener("abort", onAbort);
          resolve({ code, stdout, stderr });
        };
        const timer = setTimeout(() => {
          options.onOutput?.("stderr", "The training timed out and was stopped.");
          child.kill();
        }, options.timeoutMs);
        // Give the Python process a moment to write its summary and exit.
        const killTimer: NodeJS.Timeout = setTimeout(() => undefined, 0);
        clearTimeout(killTimer);
        const onAbort = () => {
          options.onOutput?.("stderr", "Cancellation requested; stopping the training process.");
          child.kill();
          const force = setTimeout(() => child.kill("SIGKILL"), TRAINING_KILL_GRACE_MS);
          force.unref?.();
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        child.stdout?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stdout = `${stdout}${text}`.slice(-20_000);
          options.onOutput?.("stdout", text);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stderr = `${stderr}${text}`.slice(-20_000);
          options.onOutput?.("stderr", text);
        });
        child.on("error", (error) => {
          stderr += error.message;
          finish(1);
        });
        child.on("close", (code) => finish(typeof code === "number" ? code : 1));
      });
    },
  };
}
