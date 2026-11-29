import { describe, expect, it } from "vitest";
import {
  AMD_ROCM_WINDOWS_MIN_DRIVER,
  AMD_ROCM_WINDOWS_PYTHON,
  PYTORCH_CUDA_VERSION,
  adapterMirrors,
  amdRocmWindowsWheels,
  cudaBuildForVersion,
  guessRegionFromTimeZone,
  pytorchWheelIndexes,
} from "./mirrors";

/**
 * The download sources (B9.1).
 *
 * The mainland choice must actually change the endpoints (PyPI, the PyTorch
 * CUDA index and Hugging Face), the CUDA build must not be newer than the
 * driver, and the AMD wheels must be the official URLs AMD documents. No
 * network is touched here.
 */

describe("cudaBuildForVersion", () => {
  it("never picks a CUDA build newer than the driver", () => {
    expect(cudaBuildForVersion(null)).toBe("cu126");
    expect(cudaBuildForVersion("11.8")).toBe("cu126");
    expect(cudaBuildForVersion("12.4")).toBe("cu126");
    expect(cudaBuildForVersion("12.6")).toBe("cu126");
    expect(cudaBuildForVersion("12.7")).toBe("cu126");
    expect(cudaBuildForVersion("12.8")).toBe("cu128");
    expect(cudaBuildForVersion("12.10")).toBe("cu128");
    expect(cudaBuildForVersion("12.11")).toBe("cu130");
    expect(cudaBuildForVersion("13.0")).toBe("cu130");
    expect(cudaBuildForVersion("13.4.1")).toBe("cu130");
  });
});

describe("pytorchWheelIndexes", () => {
  it("tries the mainland mirrors first, the official host last", () => {
    expect(pytorchWheelIndexes("cn", "cu126")).toEqual([
      "https://mirrors.aliyun.com/pytorch-wheels/cu126/",
      "https://mirror.sjtu.edu.cn/pytorch-wheels/cu126/",
      "https://download.pytorch.org/whl/cu126",
    ]);
    expect(pytorchWheelIndexes("global", "cu128")).toEqual(["https://download.pytorch.org/whl/cu128"]);
  });
});

describe("adapterMirrors", () => {
  it("changes the endpoints with the region", () => {
    const cn = adapterMirrors("cn", { cudaVersion: "12.7" });
    expect(cn.huggingFaceEndpoint).toBe("https://hf-mirror.com");
    expect(cn.pypiIndexes[0]).toContain("aliyun");
    expect(cn.cudaTag).toBe("cu126");
    const global = adapterMirrors("global", { cudaVersion: "12.8" });
    expect(global.huggingFaceEndpoint).toBe("https://huggingface.co");
    expect(global.pypiIndexes).toEqual(["https://pypi.org/simple"]);
    expect(global.cudaTag).toBe("cu128");
  });

  it("guesses the region from the mainland time zones only", () => {
    expect(guessRegionFromTimeZone("Asia/Shanghai")).toBe("cn");
    expect(guessRegionFromTimeZone("Asia/Urumqi")).toBe("cn");
    expect(guessRegionFromTimeZone("Asia/Hong_Kong")).toBe("global");
    expect(guessRegionFromTimeZone("Europe/Berlin")).toBe("global");
    expect(guessRegionFromTimeZone(undefined)).toBeNull();
  });
});

describe("the AMD ROCm Windows wheels", () => {
  it("uses AMD's published wheel URLs and driver version", () => {
    const wheels = amdRocmWindowsWheels("7.2.1");
    expect(wheels.python).toBe(AMD_ROCM_WINDOWS_PYTHON);
    expect(wheels.minDriver).toBe(AMD_ROCM_WINDOWS_MIN_DRIVER);
    expect(wheels.sdkWheels[0]).toBe(
      "https://repo.radeon.com/rocm/windows/rocm-rel-7.2.1/rocm_sdk_core-7.2.1-py3-none-win_amd64.whl",
    );
    expect(wheels.torchWheels[0]).toContain("torch-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl");
    expect(wheels.torchWheels).toHaveLength(3);
  });

  it("pins the Python the wheels are built for", () => {
    expect(AMD_ROCM_WINDOWS_PYTHON).toBe("3.12");
    expect(PYTORCH_CUDA_VERSION).toMatch(/^2\./);
  });
});
