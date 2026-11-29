/**
 * Where the adapter downloads come from (B9.1).
 *
 * The machine may be in mainland China or anywhere else, and the download
 * sources differ a lot: PyPI, the PyTorch CUDA wheel index and Hugging Face
 * all have slow or blocked routes from the mainland. The user is asked once
 * (`region` in the settings), the choice is stored next to the other adapter
 * state, and every installer uses these lists — with a fallback chain, so a
 * dead mirror does not strand the setup.
 *
 * Pure: no network call and no file write happens here.
 */
import type { AdapterRegion } from "./state";

export type { AdapterRegion };

export interface AdapterMirrors {
  region: AdapterRegion;
  /** The PEP 503 index for the ordinary Python packages. */
  pypiIndexes: string[];
  /** The Hugging Face endpoint the model downloader talks to. */
  huggingFaceEndpoint: string;
  /** The CUDA build of PyTorch, chosen from the driver's CUDA version. */
  cudaTag: "cu126" | "cu128" | "cu130";
  /** The PyTorch wheel indexes for that CUDA build, best first. */
  pytorchIndexes: string[];
}

/** The PyPI mirrors, in the order they are tried. */
export const PYPI_INDEXES: Record<AdapterRegion, string[]> = {
  cn: [
    "https://mirrors.aliyun.com/pypi/simple/",
    "https://pypi.tuna.tsinghua.edu.cn/simple/",
    "https://pypi.sjtu.edu.cn/simple/",
  ],
  global: ["https://pypi.org/simple"],
};

/** The Hugging Face endpoint per region. */
export const HUGGING_FACE_ENDPOINTS: Record<AdapterRegion, string> = {
  cn: "https://hf-mirror.com",
  global: "https://huggingface.co",
};

/**
 * The CUDA build to install for the driver's CUDA version.
 *
 * The wheel has to be built for no newer CUDA than the driver supports;
 * `cu126` is the safe floor because the widest set of drivers understands it
 * and torch 2.9.1 ships a Windows `cp312` wheel for it. Newer drivers get the
 * newer build, which is a little faster.
 */
export function cudaBuildForVersion(cudaVersion: string | null | undefined): "cu126" | "cu128" | "cu130" {
  const match = /^([0-9]+)\.([0-9]+)/.exec((cudaVersion ?? "").trim());
  if (!match) return "cu126";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major > 12 || (major === 12 && minor >= 11)) return "cu130";
  if (major === 12 && minor >= 8) return "cu128";
  return "cu126";
}

/** The PyTorch CUDA wheel indexes, best first, per region. */
export function pytorchWheelIndexes(region: AdapterRegion, tag: string): string[] {
  const global = `https://download.pytorch.org/whl/${tag}`;
  if (region === "global") return [global];
  return [
    `https://mirrors.aliyun.com/pytorch-wheels/${tag}/`,
    `https://mirror.sjtu.edu.cn/pytorch-wheels/${tag}/`,
    // A mainland machine may still reach the official host; it is the last
    // try rather than the first.
    global,
  ];
}

/** Everything an installer needs for the current region and machine. */
export function adapterMirrors(
  region: AdapterRegion,
  options: { cudaVersion?: string | null } = {},
): AdapterMirrors {
  const cudaTag = cudaBuildForVersion(options.cudaVersion);
  return {
    region,
    pypiIndexes: PYPI_INDEXES[region],
    huggingFaceEndpoint: HUGGING_FACE_ENDPOINTS[region],
    cudaTag,
    pytorchIndexes: pytorchWheelIndexes(region, cudaTag),
  };
}

/**
 * A guess for the first-run question, from the time zone.
 *
 * Only mainland time zones map to the mainland mirrors; Hong Kong, Taiwan and
 * everywhere else keep the official endpoints. The user can always change it.
 */
export function guessRegionFromTimeZone(timeZone: string | undefined): AdapterRegion | null {
  if (!timeZone) return null;
  const zones = new Set(
    timeZone
      .split(",")
      .map((zone) => zone.trim())
      .filter(Boolean),
  );
  const mainland = [
    "Asia/Shanghai",
    "Asia/Chongqing",
    "Asia/Harbin",
    "Asia/Urumqi",
    "Asia/Kashgar",
    "Asia/Beijing",
  ];
  return mainland.some((zone) => zones.has(zone)) ? "cn" : "global";
}

/** The exact PyTorch wheel version the installer pins for the CUDA route. */
export const PYTORCH_CUDA_VERSION = "2.9.1";

/** The Python the adapter runtime is built with (cp312 wheels exist). */
export const ADAPTER_RUNTIME_PYTHON = "3.12";

/**
 * The official AMD "PyTorch on Windows" wheels.
 *
 * AMD publishes these per ROCm release; the sizes are multiple GB and the
 * driver version is not optional. Only the Radeon/Ryzen cards AMD lists work,
 * which is why the app keeps the CPU runtime as the fallback. Source: AMD's
 * "PyTorch via PIP installation" page for ROCm on Radeon/Ryzen.
 */
export const AMD_ROCM_WINDOWS_RELEASE = "7.2.1";
export const AMD_ROCM_WINDOWS_TORCH_VERSION = "2.9.1+rocm7.2.1";
export const AMD_ROCM_WINDOWS_MIN_DRIVER = "26.2.2";
export const AMD_ROCM_WINDOWS_PYTHON = "3.12";

export interface AmdRocmWheels {
  release: string;
  python: string;
  minDriver: string;
  /** The ROCm SDK wheels, then the torch/torchaudio/torchvision wheels. */
  sdkWheels: string[];
  torchWheels: string[];
}

function amdWheel(release: string, name: string): string {
  return `https://repo.radeon.com/rocm/windows/rocm-rel-${release}/${name}`;
}

/** The AMD ROCm Windows wheel URLs for one release. */
export function amdRocmWindowsWheels(release = AMD_ROCM_WINDOWS_RELEASE): AmdRocmWheels {
  const base = `rocm-rel-${release}`;
  return {
    release,
    python: AMD_ROCM_WINDOWS_PYTHON,
    minDriver: AMD_ROCM_WINDOWS_MIN_DRIVER,
    sdkWheels: [
      amdWheel(release, `rocm_sdk_core-${release}-py3-none-win_amd64.whl`),
      amdWheel(release, `rocm_sdk_devel-${release}-py3-none-win_amd64.whl`),
      amdWheel(release, `rocm_sdk_libraries_custom-${release}-py3-none-win_amd64.whl`),
      `https://repo.radeon.com/rocm/windows/${base}/rocm-${release}.tar.gz`,
    ],
    torchWheels: [
      amdWheel(release, `torch-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl`),
      amdWheel(release, `torchaudio-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl`),
      amdWheel(release, `torchvision-0.24.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl`),
    ],
  };
}
