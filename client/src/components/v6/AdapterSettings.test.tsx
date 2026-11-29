// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate } from "@/i18n";

/**
 * The local-adapter settings panel (B9.1).
 *
 * The panel is the user-facing side of three machine states: what the machine
 * has, which model is downloaded, which persona has an adapter. These cases
 * pin the three-state explanation, the model download confirmation and the
 * region switch; the backend commands are mocked.
 */

const setRegion = vi.fn();
const downloadModel = vi.fn();
const deleteModel = vi.fn();
const approveTraining = vi.fn();
const startTraining = vi.fn();

const statusData = {
  platform: "win32-x64",
  recommendedEngine: "peft",
  hardware: {
    platform: "win32-x64",
    arch: "x64",
    cpu: "Intel Core i7",
    totalMemoryMb: 32768,
    gpus: [{ vendor: "nvidia", name: "NVIDIA GeForce RTX 4070", memoryMb: 12282, driverVersion: "566.03", cudaVersion: "12.7" }],
    accelerator: "nvidia-cuda",
    recommendedEngine: "peft",
  },
  runtime: { root: "C:\\Mirrai\\adapter-runtime", python: "C:\\Mirrai\\adapter-runtime\\python\\python.exe", packages: {}, builtAt: null },
  environment: { pythonVersion: "Python 3.12.10", pythonPath: "C:\\Mirrai\\adapter-runtime\\python\\python.exe", modules: { torch: true }, missing: [] },
  acceleration: null,
  accelerationPlan: {
    vendor: "nvidia",
    installable: true,
    reason: "ok",
    region: "cn",
    downloadMb: 2600,
    driverMinimum: null,
    label: { zh: "NVIDIA CUDA（cu126）", en: "NVIDIA CUDA (cu126)" },
    detail: { zh: "会下载 CUDA 版 PyTorch 到独立的加速目录。", en: "Downloads the CUDA build into a separate layer." },
    command: null,
    targetDirectory: null,
  },
  region: { chosen: "cn", stored: null },
  diskFreeMb: 200_000,
  models: [
    {
      id: "qwen3-1.7b",
      repo: "Qwen/Qwen3-1.7B",
      revision: "70d244cc86ccca08cf5af4e1e306ecf908b1ad5e",
      license: "Apache-2.0",
      approxDownloadMb: 4080,
      paramsB: 1.7,
      contextTokens: 40960,
      minRamMb: 8192,
      minVramMb: 6144,
      recommendedVramMb: 8192,
      recommendedFor: "cpu",
      training: { batchSize: 1, maxSeqLength: 1536, gradientCheckpointing: true },
      label: { zh: "Qwen3-1.7B（8 GB 显存 / CPU 用）", en: "Qwen3-1.7B (8 GB VRAM / CPU)" },
      note: { zh: "约 4.08 GB，8 GB 显存可以训练。", en: "About 4.08 GB; trains on 8 GB VRAM." },
      huggingFaceUrl: "https://huggingface.co/Qwen/Qwen3-1.7B",
      mirrorUrls: {
        hfMirror: "https://hf-mirror.com/Qwen/Qwen3-1.7B",
        modelScope: "https://modelscope.cn/models/Qwen/Qwen3-1.7B",
      },
      downloaded: true,
      recommended: false,
      fitsHardware: true,
    },
    {
      id: "qwen3-4b-instruct-2507",
      repo: "Qwen/Qwen3-4B-Instruct-2507",
      revision: "cdbee75f17c01a7cc42f958dc650907174af0554",
      license: "Apache-2.0",
      approxDownloadMb: 8061,
      paramsB: 4,
      contextTokens: 262144,
      minRamMb: 16384,
      recommendedVramMb: 12288,
      recommendedFor: "gpu",
      label: { zh: "Qwen3-4B-Instruct-2507（固定模型）", en: "Qwen3-4B-Instruct-2507 (pinned)" },
      note: { zh: "约 8.06 GB，推荐 12 GB 以上显存。", en: "About 8.06 GB; 12 GB+ VRAM recommended." },
      huggingFaceUrl: "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507",
      mirrorUrls: {
        hfMirror: "https://hf-mirror.com/Qwen/Qwen3-4B-Instruct-2507",
        modelScope: "https://modelscope.cn/models/Qwen/Qwen3-4B-Instruct-2507",
      },
      downloaded: true,
      recommended: true,
      fitsHardware: true,
    },
  ],
  recommendedModelId: "qwen3-4b-instruct-2507",
  jobs: [],
};

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      adapter: {
        status: { invalidate: vi.fn() },
        personaStatus: { invalidate: vi.fn() },
      },
    }),
    adapter: {
      status: { useQuery: () => ({ data: statusData, isError: false, refetch: vi.fn() }) },
      personaStatus: { useQuery: () => ({ data: { state: "not-trained", manifest: null, server: { state: "stopped" } } }) },
      setRegion: { useMutation: () => ({ mutate: setRegion, isPending: false }) },
      downloadModel: { useMutation: () => ({ mutate: downloadModel, isPending: false }) },
      deleteModel: { useMutation: () => ({ mutate: deleteModel, isPending: false }) },
      approveTraining: { useMutation: () => ({ mutateAsync: approveTraining, isPending: false }) },
      startTraining: { useMutation: () => ({ mutateAsync: startTraining, isPending: false }) },
      startServer: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      cancelJob: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      approveAcceleration: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      installAcceleration: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      removeAcceleration: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
    persona: {
      list: { useQuery: () => ({ data: [{ id: 5, name: "小满" }] }) },
    },
  },
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("wouter", () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock("@/contexts/LocaleContext", () => ({
  useLocale: () => ({
    t: (key: any, params?: any) => translate("zh", key, params),
    locale: "zh",
    localeName: "中文",
    setLocale: () => {},
  }),
}));

import AdapterSettings from "./AdapterSettings";

describe("AdapterSettings", () => {
  it("explains the three states and shows the machine", () => {
    render(<AdapterSettings />);
    expect(screen.getByText("本地适配器")).toBeInTheDocument();
    expect(screen.getByText(/三步/)).toBeInTheDocument();
    expect(screen.getByText(/NVIDIA GeForce RTX 4070/)).toBeInTheDocument();
    expect(screen.getByText("模型已就绪")).toBeInTheDocument();
    expect(screen.getAllByText(/Qwen3-4B-Instruct-2507/).length).toBeGreaterThan(0);
  });

  it("switches the download route", async () => {
    const user = userEvent.setup();
    render(<AdapterSettings />);
    await user.click(screen.getByRole("button", { name: "海外官方源" }));
    expect(setRegion).toHaveBeenCalledWith({ region: "global" });
  });

  it("asks whether to download the pinned model, then starts on confirmation", async () => {
    const user = userEvent.setup();
    const model = statusData.models[1] as Record<string, unknown>;
    model.downloaded = false;
    render(<AdapterSettings />);
    // The dialog opens by itself because the panel has no model.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("下载本地模型？")).toBeInTheDocument();
    expect(screen.getAllByText(/Qwen3-4B-Instruct-2507/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/hf-mirror\.com/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "下载模型" }));
    expect(downloadModel).toHaveBeenCalledWith({ modelId: "qwen3-4b-instruct-2507" });
    model.downloaded = true;
  });

  it("asks before starting the GPU install", async () => {
    const user = userEvent.setup();
    render(<AdapterSettings />);
    const button = screen.getByRole("button", { name: /安装显卡加速/ });
    await user.click(button);
    expect(screen.getByText(/装进独立目录/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument();
  });
});
