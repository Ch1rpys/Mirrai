import { describe, expect, it } from "vitest";
import {
  ADAPTER_APPROVAL_ENV,
  ADAPTER_APPROVAL_VALUE,
  ADAPTER_PYTHON_ENV,
  ADAPTER_TRAINING_DEPENDENCIES,
  dependenciesForEngine,
  detectTrainingEnvironment,
  engineReady,
  isTrainingApproved,
  resolvePythonInterpreter,
} from "./dependencies";

/**
 * The dependency list the user has to approve (B9.1).
 *
 * The app must not import or install any of these; what is tested here is
 * that the list is complete enough to approve, that the probe only reports
 * what a machine has, and that the approval is an explicit word rather than
 * the absence of a flag.
 */

const ALL_MODULES: Record<string, boolean> = {
  "mlx-lm": true,
  mlx: true,
  transformers: true,
  peft: true,
  accelerate: true,
  safetensors: true,
  datasets: false,
  torch: true,
};
const ALL_BINARIES = { "llama-finetune": true };

const probe = {
  pythonPath: () => "/probe/python3",
  pythonVersion: () => "Python 3.12.4",
  moduleAvailable: (name: string) => ALL_MODULES[name] ?? ALL_MODULES[name.replace("_", "-")] ?? false,
  binaryAvailable: (name: string) => ALL_BINARIES[name as keyof typeof ALL_BINARIES] ?? false,
};

describe("the dependency list", () => {
  it("names every package with its purpose and licence in both languages", () => {
    expect(ADAPTER_TRAINING_DEPENDENCIES.length).toBeGreaterThanOrEqual(6);
    for (const dependency of ADAPTER_TRAINING_DEPENDENCIES) {
      expect(dependency.name.length).toBeGreaterThan(0);
      expect(dependency.purpose.zh.length).toBeGreaterThan(0);
      expect(dependency.purpose.en.length).toBeGreaterThan(0);
      expect(dependency.license.zh.length).toBeGreaterThan(0);
      expect(dependency.license.en.length).toBeGreaterThan(0);
      expect(["python-module", "binary"]).toContain(dependency.kind);
    }
    const names = ADAPTER_TRAINING_DEPENDENCIES.map((dependency) => dependency.name);
    expect(names).toContain("mlx-lm");
    expect(names).toContain("transformers");
    expect(names).toContain("llama.cpp");
  });

  it("splits the Apple Silicon, PEFT and legacy llama.cpp routes", () => {
    const mlx = dependenciesForEngine("mlx").map((dependency) => dependency.name);
    expect(mlx).toEqual(["mlx-lm", "mlx", "transformers"]);
    const peft = dependenciesForEngine("peft").map((dependency) => dependency.name);
    expect(peft).toEqual(["transformers", "peft", "accelerate", "safetensors", "torch"]);
    const llama = dependenciesForEngine("llama.cpp").map((dependency) => dependency.name);
    expect(llama).toEqual(["transformers", "peft", "torch", "llama.cpp"]);
  });
});

describe("the environment probe", () => {
  it("reports what the injected probe found", () => {
    const report = detectTrainingEnvironment(probe);
    expect(report.pythonPath).toBe("/probe/python3");
    expect(report.pythonVersion).toBe("Python 3.12.4");
    expect(report.modules["mlx-lm"]).toBe(true);
    expect(report.modules.datasets).toBe(false);
    expect(report.binaries["llama-finetune"]).toBe(true);
    expect(report.ready).toBe(true);
    expect(report.missing).toEqual(["datasets"]);
  });

  it("is not ready without Python, or without both routes", () => {
    expect(detectTrainingEnvironment({ ...probe, pythonVersion: () => null }).ready).toBe(false);
    const noMlx = detectTrainingEnvironment({
      ...probe,
      moduleAvailable: (name) => ALL_MODULES[name.replace("_", "-")] === true && name !== "mlx_lm",
    });
    // llama.cpp route is still complete, so the machine is ready anyway.
    expect(noMlx.ready).toBe(true);

    const nothing = detectTrainingEnvironment({
      pythonPath: () => "/nonexistent/python",
      pythonVersion: () => null,
      moduleAvailable: () => false,
      binaryAvailable: () => false,
    });
    expect(nothing.ready).toBe(false);
  });

  it("checks readiness per engine, not for the union of both", () => {
    const mlxOnly = detectTrainingEnvironment({
      pythonVersion: () => "Python 3.12.4",
      moduleAvailable: (name) => name === "mlx_lm" || name === "mlx" || name === "transformers",
      binaryAvailable: () => false,
    });
    expect(engineReady(mlxOnly, "mlx")).toBe(true);
    expect(engineReady(mlxOnly, "peft")).toBe(false);
    expect(engineReady(mlxOnly, "llama.cpp")).toBe(false);
    expect(mlxOnly.ready).toBe(true);

    const peftOnly = detectTrainingEnvironment({
      pythonVersion: () => "Python 3.12.4",
      moduleAvailable: (name) => name === "transformers" || name === "peft" || name === "torch",
      binaryAvailable: () => false,
    });
    expect(engineReady(peftOnly, "peft")).toBe(true);
    expect(engineReady(peftOnly, "llama.cpp")).toBe(false);
    expect(peftOnly.ready).toBe(true);
  });
});

describe("the approval", () => {
  it("needs the exact word, not just an environment variable", () => {
    expect(isTrainingApproved({})).toBe(false);
    expect(isTrainingApproved({ [ADAPTER_APPROVAL_ENV]: "" })).toBe(false);
    expect(isTrainingApproved({ [ADAPTER_APPROVAL_ENV]: "no" })).toBe(false);
    expect(isTrainingApproved({ [ADAPTER_APPROVAL_ENV]: " YES " })).toBe(true);
    expect(ADAPTER_APPROVAL_VALUE).toBe("yes");
  });
});

describe("the interpreter", () => {
  it("prefers the explicit environment variable", () => {
    expect(resolvePythonInterpreter({
      env: { [ADAPTER_PYTHON_ENV]: "/explicit/python" },
      venvPython: "/venv/python",
      exists: () => true,
    })).toBe("/explicit/python");
  });

  it("falls back to the documented venv when it exists", () => {
    expect(resolvePythonInterpreter({
      env: {},
      venvPython: "/venv/python",
      exists: (file) => file === "/venv/python",
    })).toBe("/venv/python");
  });

  it("falls back to python3 on PATH when there is no venv", () => {
    expect(resolvePythonInterpreter({ env: {}, venvPython: "/missing/python", exists: () => false }))
      .toBe("python3");
  });
});
