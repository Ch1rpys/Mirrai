import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  adapterDirectory,
  adapterManifestPath,
  adapterStatus,
  describeArtifacts,
  fileSha256,
  readAdapterManifest,
  sha256,
  writeAdapterManifest,
} from "./manifest";
import type { AdapterManifest } from "./types";

/**
 * The adapter manifest (B9.1).
 *
 * Weights live under the data root, not in the repository or the database.
 * The manifest is checked both ways: a file that is missing, corrupt or
 * belongs to another persona must read as "no adapter", and a manifest whose
 * weights no longer match their hashes must not count as trained.
 */

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mirrai-adapter-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function manifest(root: string, personaId = 7): AdapterManifest {
  const directory = adapterDirectory(personaId, root);
  mkdirSync(directory, { recursive: true });
  const weights = path.join(directory, "adapters.safetensors");
  writeFileSync(weights, "fake weights");
  const artifact = describeArtifacts(adapterDirectory(personaId, root), ["adapters.safetensors"]);
  return {
    version: 1,
    personaId,
    engine: "mlx",
    baseModel: "local-instruct",
    datasetSha256: sha256("{}"),
    examples: 12,
    preferences: 2,
    artifacts: artifact,
    trainedAt: "2026-11-28T00:00:00.000Z",
  };
}

describe("paths", () => {
  it("puts one persona's adapter under its numeric directory", () => {
    const root = tempRoot();
    expect(adapterDirectory(7, root)).toBe(path.join(root, "adapters", "7"));
    expect(adapterManifestPath(7, root)).toMatch(/adapters[/\\]7[/\\]adapter\.json$/);
  });

  it("refuses a persona id that is not a positive integer", () => {
    expect(() => adapterDirectory(0)).toThrow();
    expect(() => adapterDirectory(-1)).toThrow();
    expect(() => adapterDirectory(1.5)).toThrow();
    expect(() => adapterDirectory(Number.NaN)).toThrow();
  });
});

describe("the manifest", () => {
  it("round-trips with hashed weights", () => {
    const root = tempRoot();
    const written = manifest(root);
    const file = writeAdapterManifest(written, root);
    expect(readAdapterManifest(7, root)).toEqual(written);
    expect(fileSha256(file)).toMatch(/^[0-9a-f]{64}$/);
    expect(adapterStatus(7, root).state).toBe("trained");
  });

  it("reads as no adapter when the weights are gone or changed", () => {
    const root = tempRoot();
    const written = manifest(root);
    writeAdapterManifest(written, root);
    const weightsFile = path.join(adapterDirectory(7, root), "adapters.safetensors");

    writeFileSync(weightsFile, "tampered");
    expect(readAdapterManifest(7, root)).toBeNull();
    expect(adapterStatus(7, root).state).toBe("invalid");
  });

  it("reads as no adapter for another persona, a broken file or a bad version", () => {
    const root = tempRoot();
    const written = manifest(root);
    writeAdapterManifest(written, root);
    // Move the manifest to another persona's directory: the id inside no
    // longer matches the directory.
    const otherDir = adapterDirectory(8, root);
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(
      path.join(otherDir, "adapter.json"),
      readFileSync(path.join(adapterDirectory(7, root), "adapter.json")),
    );
    expect(readAdapterManifest(8, root)).toBeNull();

    writeFileSync(path.join(adapterDirectory(7, root), "adapter.json"), "{not json");
    expect(readAdapterManifest(7, root)).toBeNull();
    writeFileSync(path.join(adapterDirectory(7, root), "adapter.json"), JSON.stringify({ ...written, version: 2 }));
    expect(readAdapterManifest(7, root)).toBeNull();
    expect(adapterStatus(7, root).state).toBe("invalid");
  });

  it("never accepts an artifact name that escapes the directory", () => {
    const root = tempRoot();
    const written = manifest(root);
    writeFileSync(path.join(adapterDirectory(7, root), "adapter.json"), JSON.stringify({
      ...written,
      artifacts: [{ name: "../escape.bin", sha256: sha256("x"), bytes: 1 }],
    }));
    expect(readAdapterManifest(7, root)).toBeNull();
    expect(() => writeAdapterManifest({
      ...written,
      artifacts: [{ name: "../escape.bin", sha256: sha256("x"), bytes: 1 }],
    }, root)).toThrow();
  });

  it("refuses to describe an artifact the training did not write", () => {
    const root = tempRoot();
    expect(() => describeArtifacts(adapterDirectory(7, root), ["missing.safetensors"])).toThrow();
  });

  it("is untrained when there is no manifest", () => {
    expect(adapterStatus(9, tempRoot())).toEqual({ state: "not-trained" });
  });
});
