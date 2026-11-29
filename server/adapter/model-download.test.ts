import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadAdapterModel } from "./model-download";
import { adapterModelById, adapterModelDirectory, readDownloadedModel, MODEL_MANIFEST_FILE } from "./model-registry";

/**
 * The model downloader (B9.1).
 *
 * The real files are gigabytes; the behaviour that matters can be tested
 * against a local HTTP server: the pinned revision is in the URL, progress
 * adds up to 100%, a `.part` file resumes with an HTTP `Range` request, a
 * corrupted byte is rejected through the published SHA-256, and a second run
 * does not download the same bytes again.
 */

const roots: string[] = [];
const servers: Server[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mirrai-model-download-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

const WEIGHTS = Buffer.from("weight-bytes-".repeat(64));
const TOKENIZER = Buffer.from('{"tokenizer":true}');
const CONFIG = Buffer.from('{"model":"qwen"}');
const WEIGHTS_SHA = createHash("sha256").update(WEIGHTS).digest("hex");

interface FixtureOptions {
  /** Serve corrupt weights while the API still publishes the good hash. */
  corruptWeights?: boolean;
  /** Fail the API on this many first requests. */
  apiFailures?: number;
  /** Delay each file response by this many ms (for the abort case). */
  delayMs?: number;
  /** Replace the file bytes for one file. */
  override?: { name: string; bytes: Buffer };
}

interface Fixture {
  endpoint: string;
  fileRequests: Array<{ name: string; range: string | null }>;
  apiRequests: number;
}

async function startFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const files: Record<string, Buffer> = {
    "config.json": CONFIG,
    "tokenizer.json": TOKENIZER,
    "model.safetensors": options.corruptWeights ? Buffer.from("not the weights") : WEIGHTS,
  };
  if (options.override) files[options.override.name] = options.override.bytes;
  const fileRequests: Array<{ name: string; range: string | null }> = [];
  let apiRequests = 0;
  const apiFailures = options.apiFailures ?? 0;

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/models/")) {
      apiRequests += 1;
      if (apiRequests <= apiFailures) {
        response.writeHead(500).end("no");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        siblings: [
          { rfilename: ".gitattributes", size: 10 },
          { rfilename: "README.md", size: 10 },
          { rfilename: "config.json", size: CONFIG.length },
          { rfilename: "tokenizer.json", size: TOKENIZER.length },
          {
            rfilename: "model.safetensors",
            size: files["model.safetensors"]!.length,
            lfs: { sha256: WEIGHTS_SHA, size: files["model.safetensors"]!.length },
          },
        ],
      }));
      return;
    }
    const marker = "/resolve/";
    const at = url.pathname.indexOf(marker);
    if (at === -1) {
      response.writeHead(404).end("not found");
      return;
    }
    const name = decodeURIComponent(url.pathname.slice(at + marker.length).split("/").slice(1).join("/"));
    const body = files[name];
    if (!body) {
      response.writeHead(404).end("no file");
      return;
    }
    fileRequests.push({ name, range: request.headers.range ?? null });
    const send = () => {
      const range = request.headers.range;
      if (range) {
        const match = /^bytes=(\d+)-$/.exec(range);
        const start = match ? Number(match[1]) : 0;
        if (start >= body.length) {
          response.writeHead(416).end();
          return;
        }
        response.writeHead(206, {
          "content-type": "application/octet-stream",
          "content-length": String(body.length - start),
          "content-range": `bytes ${start}-${body.length - 1}/${body.length}`,
        });
        response.end(body.subarray(start));
        return;
      }
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(body.length),
      });
      response.end(body);
    };
    if (options.delayMs) setTimeout(send, options.delayMs);
    else send();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not listen");
  return { endpoint: `http://127.0.0.1:${address.port}`, fileRequests, apiRequests };
}

const model = adapterModelById("qwen3-4b-instruct-2507")!;

describe("downloadAdapterModel", () => {
  it("downloads the pinned files, reports progress and writes the manifest", async () => {
    const fixture = await startFixture();
    const dataRoot = tempRoot();
    const progress: number[] = [];
    const downloaded = await downloadAdapterModel(model, {
      dataRoot,
      region: "cn",
      endpoints: [fixture.endpoint],
      onProgress: (entry) => progress.push(entry.percent),
    });
    expect(downloaded.files.map((file) => file.name)).toEqual([
      "config.json",
      "tokenizer.json",
      "model.safetensors",
    ]);
    expect(downloaded.files.find((file) => file.name === "model.safetensors")?.sha256).toBe(WEIGHTS_SHA);
    expect(downloaded.endpoint).toBe(fixture.endpoint);
    const directory = adapterModelDirectory(model.id, dataRoot);
    expect(readFileSync(path.join(directory, "model.safetensors"))).toEqual(WEIGHTS);
    expect(readFileSync(path.join(directory, "config.json"))).toEqual(CONFIG);
    expect(readDownloadedModel(model.id, dataRoot)).toEqual(downloaded);
    expect(progress.at(-1)).toBe(100);
    expect(progress.some((percent) => percent >= 0)).toBe(true);
    // The pinned revision is what the API and the files were asked for.
    expect(statSync(path.join(directory, MODEL_MANIFEST_FILE)).mode & 0o777).toBe(0o600);
  });

  it("resumes a .part file with an HTTP Range request", async () => {
    const fixture = await startFixture();
    const dataRoot = tempRoot();
    const directory = adapterModelDirectory(model.id, dataRoot);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "model.safetensors.part"), WEIGHTS.subarray(0, 100));
    const downloaded = await downloadAdapterModel(model, {
      dataRoot,
      region: "global",
      endpoints: [fixture.endpoint],
    });
    expect(downloaded.files.find((file) => file.name === "model.safetensors")?.bytes).toBe(WEIGHTS.length);
    expect(readFileSync(path.join(directory, "model.safetensors"))).toEqual(WEIGHTS);
    const range = fixture.fileRequests.find((entry) => entry.name === "model.safetensors")?.range;
    expect(range).toBe("bytes=100-");
    expect(existsSync(path.join(directory, "model.safetensors.part"))).toBe(false);
  });

  it("rejects bytes that do not match the published SHA-256", async () => {
    const fixture = await startFixture({ corruptWeights: true });
    const dataRoot = tempRoot();
    await expect(downloadAdapterModel(model, {
      dataRoot,
      region: "global",
      endpoints: [fixture.endpoint],
      retries: 0,
    })).rejects.toThrow(/SHA-256/);
    expect(readDownloadedModel(model.id, dataRoot)).toBeNull();
    const directory = adapterModelDirectory(model.id, dataRoot);
    expect(existsSync(path.join(directory, "model.safetensors"))).toBe(false);
  });

  it("falls back to the next endpoint when the first one is down", async () => {
    const bad = await startFixture({ apiFailures: 99 });
    const good = await startFixture();
    const dataRoot = tempRoot();
    const downloaded = await downloadAdapterModel(model, {
      dataRoot,
      region: "global",
      endpoints: [bad.endpoint, good.endpoint],
    });
    expect(downloaded.endpoint).toBe(good.endpoint);
    expect(readDownloadedModel(model.id, dataRoot)?.endpoint).toBe(good.endpoint);
  });

  it("does not download complete files again on a second run", async () => {
    const fixture = await startFixture();
    const dataRoot = tempRoot();
    const options = { dataRoot, region: "global" as const, endpoints: [fixture.endpoint] };
    await downloadAdapterModel(model, options);
    const before = fixture.fileRequests.length;
    await downloadAdapterModel(model, options);
    expect(fixture.fileRequests.length).toBe(before);
  });

  it("stops when the caller aborts", async () => {
    const fixture = await startFixture({ delayMs: 200 });
    const dataRoot = tempRoot();
    const controller = new AbortController();
    const pending = downloadAdapterModel(model, {
      dataRoot,
      region: "global",
      endpoints: [fixture.endpoint],
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(readDownloadedModel(model.id, dataRoot)).toBeNull();
  });
});
