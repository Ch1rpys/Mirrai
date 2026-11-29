import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adapterPlatform,
  adapterRuntimeSearchPaths,
  binaryNames,
  commandBasename,
  defaultSystemPython,
  findBinaryOnPath,
  isPythonCommand,
  recommendedAdapterEngine,
  venvPythonPath,
} from "./platform";

/**
 * The platform facts (B9.1).
 *
 * The bug this file exists for: every path and command name used to be the
 * macOS one, so a Windows build would have looked for
 * `~/.mirrai-adapter/bin/python3`, `llama-finetune` without `.exe`, and would
 * have defaulted Windows to the MLX engine. These are pure checks; no
 * Windows machine is needed to verify the mapping.
 */

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mirrai-platform-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("adapterPlatform", () => {
  it("names the release targets, not the Node spellings", () => {
    expect(adapterPlatform("darwin", "arm64")).toBe("darwin-arm64");
    expect(adapterPlatform("darwin", "x64")).toBe("darwin-x64");
    expect(adapterPlatform("win32", "x64")).toBe("win32-x64");
    expect(adapterPlatform("win32", "arm64")).toBe("win32-arm64");
    expect(adapterPlatform("linux", "x64")).toBe("linux-x64");
    expect(adapterPlatform("linux", "arm64")).toBe("linux-arm64");
    expect(adapterPlatform("freebsd", "x64")).toBe("unknown");
  });
});

describe("recommendedAdapterEngine", () => {
  it("uses MLX only on Apple Silicon", () => {
    expect(recommendedAdapterEngine("darwin", "arm64")).toBe("mlx");
    // Every other target uses the PEFT runtime the release carries.
    expect(recommendedAdapterEngine("win32", "x64")).toBe("peft");
    expect(recommendedAdapterEngine("linux", "x64")).toBe("peft");
    expect(recommendedAdapterEngine("darwin", "x64")).toBe("peft");
    expect(recommendedAdapterEngine("win32", "arm64")).toBe("peft");
  });
});

describe("the Python spellings", () => {
  it("is python on Windows and python3 elsewhere", () => {
    expect(defaultSystemPython("win32")).toBe("python");
    expect(defaultSystemPython("darwin")).toBe("python3");
    expect(defaultSystemPython("linux")).toBe("python3");
  });

  it("puts the documented venv where the platform says", () => {
    expect(venvPythonPath({ platform: "win32", home: "/Users/me" }))
      .toBe(path.join("/Users/me", ".mirrai-adapter", "Scripts", "python.exe"));
    expect(venvPythonPath({ platform: "darwin", home: "/Users/me" }))
      .toBe(path.join("/Users/me", ".mirrai-adapter", "bin", "python3"));
    expect(venvPythonPath({ platform: "linux", home: "/home/me" }))
      .toBe(path.join("/home/me", ".mirrai-adapter", "bin", "python3"));
  });
});

describe("finding binaries", () => {
  it("looks for the Windows extensions on a Windows build", () => {
    expect(binaryNames("llama-server", "win32")).toEqual([
      "llama-server",
      "llama-server.exe",
      "llama-server.cmd",
      "llama-server.bat",
    ]);
    expect(binaryNames("llama-server", "darwin")).toEqual(["llama-server"]);
    // A name that already carries its extension is not extended again.
    expect(binaryNames("python.exe", "win32")).toEqual(["python.exe"]);
  });

  it("finds a .exe on PATH without asking the OS", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "python.exe"), "");
    const found = findBinaryOnPath("python", {
      platform: "win32",
      pathValue: `${path.join(dir, "missing")}${path.delimiter}${dir}`,
    });
    expect(found).toBe(path.join(dir, "python.exe"));
    // A directory with no python of any spelling is not a hit.
    const empty = tempDir();
    expect(findBinaryOnPath("python", { platform: "win32", pathValue: empty })).toBeNull();
  });

  it("compares command names without the Windows extension or case", () => {
    expect(commandBasename("C:\\tools\\PYTHON.EXE", "win32")).toBe("python");
    expect(commandBasename("C:\\tools\\llama-finetune.exe", "win32")).toBe("llama-finetune");
    expect(commandBasename("/usr/bin/python3", "darwin")).toBe("python3");
    expect(commandBasename("/usr/bin/Python3", "darwin")).toBe("Python3");
    expect(isPythonCommand("python.exe", "win32")).toBe(true);
    expect(isPythonCommand("py", "win32")).toBe(true);
    expect(isPythonCommand("python3", "darwin")).toBe(true);
    expect(isPythonCommand("llama-finetune", "linux")).toBe(false);
  });
});

describe("the runtime search paths", () => {
  it("prefers the launcher's variable and de-duplicates the rest", () => {
    const cwd = "/app";
    const paths = adapterRuntimeSearchPaths({
      env: { MIRRAI_ADAPTER_RUNTIME: "/custom/runtime" },
      cwd,
      appRoot: cwd,
      execPath: "/app/node/node",
      dataRoot: "/data",
    });
    expect(paths[0]).toBe(path.resolve("/custom/runtime"));
    expect(paths).toContain(path.resolve(path.join(cwd, "adapter-runtime")));
    expect(paths).toContain(path.resolve(path.join("/app/node", "..", "adapter-runtime")));
    expect(paths).toContain(path.resolve(path.join("/data", "adapter-runtime")));
    // appRoot and cwd are the same here, so the directory appears once.
    expect(paths.filter((entry) => entry === path.resolve(path.join(cwd, "adapter-runtime")))).toHaveLength(1);
    // A relative env value is resolved against the cwd, never used as-is.
    expect(adapterRuntimeSearchPaths({ env: { MIRRAI_ADAPTER_RUNTIME: "rt" }, cwd })[0])
      .toBe(path.resolve("rt"));
  });
});
