import { afterEach, describe, expect, it, vi } from "vitest";

import {
  cloneVoice,
  deleteVoice,
  getVoiceList,
  MINIMAX_ALLOWED_HOSTS,
  MINIMAX_DEFAULT_BASE_URL,
  MINIMAX_TIMEOUTS_MS,
  MINIMAX_TTS_MODEL_DEFAULT,
  MinimaxVoiceError,
  resolveMinimaxBaseUrl,
  synthesize,
  uploadVoiceReference,
  type MinimaxVoiceErrorCode,
} from "./minimax";

/**
 * The MiniMax cloud client (B7.7).
 *
 * fetch is injected everywhere, so these tests describe the wire
 * protocol: the URL, the headers, the body fields, the envelope handling
 * and the error mapping. Nothing here reaches the network, sleeps or
 * needs a real key.
 */

const API_KEY = "mm-test-key-0123456789";
const VOICE_ID = "mirrai_voice_1";
const BASE_URL = MINIMAX_DEFAULT_BASE_URL;

/** The body of a successful t2a_v2 answer: "hi" in hex, and a trace id. */
const AUDIO_HEX = Buffer.from("hi audio").toString("hex");

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain" } });
}

/**
 * A stand-in for fetch that records each call and answers with `handler`.
 *
 * The answer is built per call, so a test can send the same response
 * shape twice without a consumed body getting in the way.
 */
function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const request = init ?? {};
    calls.push({ url, init: request });
    return handler(url, request);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function lastCall(calls: CapturedCall[]): CapturedCall {
  const call = calls.at(-1);
  if (!call) throw new Error("the client made no request");
  return call;
}

function headersOf(call: CapturedCall): Record<string, string> {
  return call.init.headers as Record<string, string>;
}

function bodyOf(call: CapturedCall): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

/** A successful envelope with no payload; for clone and delete. */
function okResponse(): Response {
  return jsonResponse({ base_resp: { status_code: 0, status_msg: "success" } });
}

/** Runs a call that must fail, and returns the typed error it threw. */
async function failure(run: Promise<unknown>): Promise<MinimaxVoiceError> {
  try {
    await run;
  } catch (error) {
    return error as MinimaxVoiceError;
  }
  throw new Error("expected the call to fail");
}

/**
 * Runs a function that must throw synchronously, and returns what it threw.
 *
 * `resolveMinimaxBaseUrl` is a guard, not a request: the caller gets the
 * typed error before anything is awaited.
 */
function throwsSync(run: () => unknown): MinimaxVoiceError {
  try {
    run();
  } catch (error) {
    return error as MinimaxVoiceError;
  }
  throw new Error("expected the call to throw");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("resolveMinimaxBaseUrl", () => {
  it("defaults to the documented address", () => {
    expect(resolveMinimaxBaseUrl()).toBe("https://api.minimaxi.com/v1");
    expect(resolveMinimaxBaseUrl(null)).toBe("https://api.minimaxi.com/v1");
    expect(resolveMinimaxBaseUrl("   ")).toBe("https://api.minimaxi.com/v1");
  });

  it("accepts every official host over https and drops the trailing slash", () => {
    for (const host of MINIMAX_ALLOWED_HOSTS) {
      expect(resolveMinimaxBaseUrl(`https://${host}/v1`)).toBe(`https://${host}/v1`);
      expect(resolveMinimaxBaseUrl(`https://${host}/v1/`)).toBe(`https://${host}/v1`);
      expect(resolveMinimaxBaseUrl(`  https://${host}/v1  `)).toBe(`https://${host}/v1`);
    }
  });

  it("puts the version path back when the user typed only the host", () => {
    expect(resolveMinimaxBaseUrl("https://api.minimax.chat")).toBe(
      "https://api.minimax.chat/v1",
    );
    expect(resolveMinimaxBaseUrl("https://api.minimax.io/")).toBe("https://api.minimax.io/v1");
  });

  it("keeps the version the user saved", () => {
    expect(resolveMinimaxBaseUrl("https://api.minimaxi.com/v2")).toBe(
      "https://api.minimaxi.com/v2",
    );
  });

  it("refuses plain http", async () => {
    const error = throwsSync(() => resolveMinimaxBaseUrl("http://api.minimaxi.com/v1"));
    expect(error).toBeInstanceOf(MinimaxVoiceError);
    expect(error.code).toBe("base-url-invalid");
  });

  it("refuses a host that is not on the list", async () => {
    const rejected = [
      "https://evil.example.com/v1",
      "https://api.minimaxi.com.evil.example/v1",
      "https://notapi.minimax.io/v1",
      "https://127.0.0.1/v1",
      "https://api.minimaxi.com@evil.example/v1",
    ];
    for (const raw of rejected) {
      const error = throwsSync(() => resolveMinimaxBaseUrl(raw));
      expect(error.code, raw).toBe("base-url-invalid");
    }
  });

  it("refuses a URL with credentials, a query, a fragment or a custom port", async () => {
    const rejected = [
      "https://user:pass@api.minimaxi.com/v1",
      "https://api.minimaxi.com/v1?key=abc",
      "https://api.minimaxi.com/v1#fragment",
      "https://api.minimaxi.com:8443/v1",
    ];
    for (const raw of rejected) {
      const error = throwsSync(() => resolveMinimaxBaseUrl(raw));
      expect(error.code, raw).toBe("base-url-invalid");
    }
  });

  it("refuses something that is not an absolute https URL", async () => {
    for (const raw of ["api.minimaxi.com/v1", "not a url", "//api.minimaxi.com/v1"]) {
      const error = throwsSync(() => resolveMinimaxBaseUrl(raw));
      expect(error.code, raw).toBe("base-url-invalid");
    }
  });
});

describe("getVoiceList", () => {
  it("posts the documented body and returns the cloned voice ids", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        voice_cloning: [
          { voice_id: "voice_one" },
          { voice_id: "  voice_two  " },
          { voice_id: 7 },
          { name: "no id here" },
        ],
        base_resp: { status_code: 0, status_msg: "success" },
      }),
    );

    const result = await getVoiceList({ apiKey: API_KEY, fetchImpl });

    expect(result).toEqual({ voiceIds: ["voice_one", "voice_two"] });
    const call = lastCall(calls);
    expect(call.url).toBe(`${BASE_URL}/get_voice`);
    expect(call.init.method).toBe("POST");
    expect(headersOf(call).Authorization).toBe(`Bearer ${API_KEY}`);
    expect(headersOf(call)["Content-Type"]).toBe("application/json");
    expect(bodyOf(call)).toEqual({ voice_type: "all" });
    expect(call.url).not.toContain(API_KEY);
    expect(String(call.init.body)).not.toContain(API_KEY);
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts a list nested under data", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        data: { voice_cloning: [{ voice_id: "nested_voice" }] },
        base_resp: { status_code: 0 },
      }),
    );

    await expect(getVoiceList({ apiKey: API_KEY, fetchImpl })).resolves.toEqual({
      voiceIds: ["nested_voice"],
    });
  });

  it("returns an empty list for an account with no cloned voices", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ voice_cloning: [], base_resp: { status_code: 0 } }),
    );

    await expect(getVoiceList({ apiKey: API_KEY, fetchImpl })).resolves.toEqual({ voiceIds: [] });
  });

  it("fails when the response carries no voice list", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({ base_resp: { status_code: 0 } }));

    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error.code).toBe("server");
  });

  it("fails when the body is not JSON", async () => {
    const { fetchImpl } = fakeFetch(() => textResponse("<html>gateway</html>"));

    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error.code).toBe("server");
  });

  it("uses the account's saved base URL", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ voice_cloning: [], base_resp: { status_code: 0 } }),
    );

    await getVoiceList({ apiKey: API_KEY, baseUrl: "https://api.minimax.io/v1", fetchImpl });
    expect(lastCall(calls).url).toBe("https://api.minimax.io/v1/get_voice");
  });
});

describe("uploadVoiceReference", () => {
  const AUDIO = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00]);

  it("uploads the clip as multipart with the voice_clone purpose", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ file: { file_id: 123456 }, base_resp: { status_code: 0 } }),
    );

    const result = await uploadVoiceReference({
      apiKey: API_KEY,
      audio: AUDIO,
      mime: "audio/mpeg",
      fileName: "reference.mp3",
      fetchImpl,
    });

    expect(result).toEqual({ fileId: 123456 });
    const call = lastCall(calls);
    expect(call.url).toBe(`${BASE_URL}/files/upload`);
    expect(call.init.method).toBe("POST");
    expect(call.init.body).toBeInstanceOf(FormData);

    const form = call.init.body as FormData;
    expect(form.get("purpose")).toBe("voice_clone");
    const file = form.get("file");
    expect(file).toBeInstanceOf(File);
    const uploaded = file as File;
    expect(uploaded.name).toBe("reference.mp3");
    expect(uploaded.type).toBe("audio/mpeg");
    expect(Buffer.from(await uploaded.arrayBuffer()).equals(AUDIO)).toBe(true);

    expect(headersOf(call).Authorization).toBe(`Bearer ${API_KEY}`);
    // The runtime adds the multipart boundary; the client must not set it.
    expect(headersOf(call)["Content-Type"]).toBeUndefined();
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts a top-level file_id", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ file_id: 42, base_resp: { status_code: 0 } }),
    );

    await expect(
      uploadVoiceReference({
        apiKey: API_KEY,
        audio: AUDIO,
        mime: "audio/wav",
        fileName: "reference.wav",
        fetchImpl,
      }),
    ).resolves.toEqual({ fileId: 42 });
  });

  it("fails when no usable upload id comes back", async () => {
    for (const answer of [
      { base_resp: { status_code: 0 } },
      { file: { file_id: "123" }, base_resp: { status_code: 0 } },
      { file: { file_id: 0 }, base_resp: { status_code: 0 } },
    ]) {
      const { fetchImpl } = fakeFetch(() => jsonResponse(answer));
      const error = await failure(
        uploadVoiceReference({
          apiKey: API_KEY,
          audio: AUDIO,
          mime: "audio/mpeg",
          fileName: "reference.mp3",
          fetchImpl,
        }),
      );
      expect(error.code).toBe("server");
    }
  });
});

describe("cloneVoice", () => {
  it("posts the clone request and reports empty success", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    const result = await cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl });

    expect(result).toEqual({});
    const call = lastCall(calls);
    expect(call.url).toBe(`${BASE_URL}/voice_clone`);
    expect(call.init.method).toBe("POST");
    expect(bodyOf(call)).toEqual({ voice_id: VOICE_ID, file_id: 99 });
    expect(bodyOf(call)).not.toHaveProperty("clone_prompt");
    expect(headersOf(call).Authorization).toBe(`Bearer ${API_KEY}`);
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends the optional prompt upload id", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    await cloneVoice({
      apiKey: API_KEY,
      voiceId: VOICE_ID,
      fileId: 99,
      promptFileId: 55,
      fetchImpl,
    });

    expect(bodyOf(lastCall(calls))).toEqual({
      voice_id: VOICE_ID,
      file_id: 99,
      clone_prompt: { prompt_audio: 55 },
    });
  });

  it("requires MiniMax's success envelope, not just a 200", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({}));

    const error = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
    );
    expect(error.code).toBe("server");
  });

  it("maps a clone failure to clone-failed", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ base_resp: { status_code: 2037, status_msg: "voice clone failed" } }),
    );

    const error = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
    );
    expect(error.code).toBe("clone-failed");
  });

  it("refuses a bad voice id or upload id before calling out", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    const badVoice = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: "bad id", fileId: 99, fetchImpl }),
    );
    expect(badVoice.code).toBe("voice-id-invalid");

    const badFile = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: Number.NaN, fetchImpl }),
    );
    expect(badFile.code).toBe("clone-failed");

    expect(calls).toHaveLength(0);
  });
});

describe("synthesize", () => {
  it("sends the documented body and decodes the hex audio", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({
        data: { audio: AUDIO_HEX },
        trace_id: "trace-1",
        base_resp: { status_code: 0, status_msg: "success" },
      }),
    );

    const result = await synthesize({
      apiKey: API_KEY,
      text: "你好，今天过得怎么样？",
      voiceId: VOICE_ID,
      fetchImpl,
    });

    expect(result.audio.equals(Buffer.from("hi audio"))).toBe(true);
    expect(result.traceId).toBe("trace-1");

    const call = lastCall(calls);
    expect(call.url).toBe(`${BASE_URL}/t2a_v2`);
    expect(bodyOf(call)).toEqual({
      model: MINIMAX_TTS_MODEL_DEFAULT,
      text: "你好，今天过得怎么样？",
      stream: false,
      voice_setting: { voice_id: VOICE_ID, speed: 1, vol: 1, pitch: 0 },
      audio_setting: { format: "mp3", sample_rate: 32000, bitrate: 128000 },
    });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.url).not.toContain(API_KEY);
  });

  it("takes the model from the operator's environment when the caller has none", async () => {
    vi.stubEnv("VOICE_CLONE_MINIMAX_MODEL", "speech-2.5-turbo");
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } }),
    );

    await synthesize({ apiKey: API_KEY, text: "hello", voiceId: VOICE_ID, fetchImpl });
    expect(bodyOf(lastCall(calls)).model).toBe("speech-2.5-turbo");
  });

  it("lets the caller's model override the environment", async () => {
    vi.stubEnv("VOICE_CLONE_MINIMAX_MODEL", "speech-2.5-turbo");
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } }),
    );

    await synthesize({
      apiKey: API_KEY,
      text: "hello",
      voiceId: VOICE_ID,
      model: "speech-2.6-hd",
      fetchImpl,
    });
    expect(bodyOf(lastCall(calls)).model).toBe("speech-2.6-hd");
  });

  it("clamps the speed to 0.5–2 and defaults to 1", async () => {
    const cases: Array<{ speed?: number; expected: number }> = [
      { speed: undefined, expected: 1 },
      { speed: 3, expected: 2 },
      { speed: 2, expected: 2 },
      { speed: 1.4, expected: 1.4 },
      { speed: 0.25, expected: 0.5 },
      { speed: 0.5, expected: 0.5 },
    ];
    for (const testCase of cases) {
      const { calls, fetchImpl } = fakeFetch(() =>
        jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } }),
      );
      await synthesize({
        apiKey: API_KEY,
        text: "hello",
        voiceId: VOICE_ID,
        speed: testCase.speed,
        fetchImpl,
      });
      const voiceSetting = bodyOf(lastCall(calls)).voice_setting as Record<string, unknown>;
      expect(voiceSetting.speed, String(testCase.speed)).toBe(testCase.expected);
    }
  });

  it("returns no trace id when MiniMax does not send one", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } }),
    );

    const result = await synthesize({ apiKey: API_KEY, text: "hello", voiceId: VOICE_ID, fetchImpl });
    expect(result.traceId).toBeUndefined();
  });

  it("refuses audio that is missing or not valid hex", async () => {
    for (const answer of [
      { base_resp: { status_code: 0 } },
      { data: {}, base_resp: { status_code: 0 } },
      { data: { audio: "" }, base_resp: { status_code: 0 } },
      { data: { audio: "zz" }, base_resp: { status_code: 0 } },
      { data: { audio: "abc" }, base_resp: { status_code: 0 } },
    ]) {
      const { fetchImpl } = fakeFetch(() => jsonResponse(answer));
      const error = await failure(
        synthesize({ apiKey: API_KEY, text: "hello", voiceId: VOICE_ID, fetchImpl }),
      );
      expect(error.code).toBe("audio-invalid");
    }
  });

  it("refuses a malformed voice id before calling out", async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } }),
    );

    const error = await failure(
      synthesize({ apiKey: API_KEY, text: "hello", voiceId: "bad id", fetchImpl }),
    );
    expect(error.code).toBe("voice-id-invalid");
    expect(calls).toHaveLength(0);
  });
});

describe("deleteVoice", () => {
  it("posts the documented delete body and reports empty success", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    const result = await deleteVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fetchImpl });

    expect(result).toEqual({});
    const call = lastCall(calls);
    expect(call.url).toBe(`${BASE_URL}/delete_voice`);
    expect(bodyOf(call)).toEqual({ voice_type: "voice_cloning", voice_id: VOICE_ID });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("requires MiniMax's success envelope, not just a 200", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({}));

    const error = await failure(deleteVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fetchImpl }));
    expect(error.code).toBe("server");
  });
});

describe("error mapping", () => {
  it("maps 401 and 403 to key-invalid", async () => {
    for (const status of [401, 403]) {
      const { fetchImpl } = fakeFetch(() => textResponse("denied", status));
      const error = await failure(
        cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
      );
      expect(error.code, String(status)).toBe("key-invalid");
      expect(error.status).toBe(status);
      expect(error.message).not.toContain(API_KEY);
    }
  });

  it("maps 429 to rate-limit", async () => {
    const { fetchImpl } = fakeFetch(() => textResponse("slow down", 429));
    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error.code).toBe("rate-limit");
    expect(error.status).toBe(429);
  });

  it("maps 5xx to server", async () => {
    for (const status of [500, 502]) {
      const { fetchImpl } = fakeFetch(() => textResponse("upstream down", status));
      const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
      expect(error.code, String(status)).toBe("server");
      expect(error.status).toBe(status);
      expect(error.message).toContain(String(status));
    }
  });

  it("maps any other refusal to server", async () => {
    const { fetchImpl } = fakeFetch(() => jsonResponse({}, 400));
    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error.code).toBe("server");
    expect(error.status).toBe(400);
  });

  it("prefers a known base_resp code over the HTTP status", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse(
        { base_resp: { status_code: 2013, status_msg: "voice id not exist" } },
        400,
      ),
    );
    const error = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
    );
    expect(error.code).toBe("voice-not-found");
    expect(error.status).toBe(400);
  });

  const baseRespCases: Array<{
    name: string;
    code: number;
    message: string;
    expected: MinimaxVoiceErrorCode;
  }> = [
    { name: "an account/key error", code: 1004, message: "invalid api key", expected: "key-invalid" },
    { name: "an empty balance", code: 1008, message: "insufficient balance", expected: "quota" },
    { name: "a rate limit", code: 1013, message: "rate limit", expected: "rate-limit" },
    {
      name: "a missing voice",
      code: 2013,
      message: "voice id not exist",
      expected: "voice-not-found",
    },
    {
      name: "an invalid voice id",
      code: 2013,
      message: "invalid voice id",
      expected: "voice-id-invalid",
    },
    { name: "a clone failure (2037)", code: 2037, message: "clone failed", expected: "clone-failed" },
    {
      name: "a clone failure (2038)",
      code: 2038,
      message: "voice clone failed",
      expected: "clone-failed",
    },
  ];

  for (const testCase of baseRespCases) {
    it(`maps ${testCase.name}`, async () => {
      const { fetchImpl } = fakeFetch(() =>
        jsonResponse({
          base_resp: { status_code: testCase.code, status_msg: testCase.message },
        }),
      );
      const error = await failure(
        cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
      );
      expect(error.code).toBe(testCase.expected);
      expect(error.message).not.toContain(API_KEY);
    });
  }

  const fallbackCases: Array<{ message: string; expected: MinimaxVoiceErrorCode }> = [
    { message: "insufficient balance, please recharge", expected: "quota" },
    { message: "rate limit exceeded", expected: "rate-limit" },
    { message: "api key is invalid", expected: "key-invalid" },
    { message: "clone voice failed", expected: "clone-failed" },
    { message: "delete voice failed", expected: "delete-failed" },
    { message: "voice id not found", expected: "voice-not-found" },
    { message: "invalid voice id", expected: "voice-id-invalid" },
  ];

  for (const testCase of fallbackCases) {
    it(`falls back to the message for an unknown code: ${testCase.message}`, async () => {
      const { fetchImpl } = fakeFetch(() =>
        jsonResponse({ base_resp: { status_code: 9999, status_msg: testCase.message } }),
      );
      const error = await failure(
        cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
      );
      expect(error.code).toBe(testCase.expected);
    });
  }

  it("keeps an unrecognised base_resp a server error that quotes the code", async () => {
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ base_resp: { status_code: 9999, status_msg: "something odd" } }),
    );
    const error = await failure(
      cloneVoice({ apiKey: API_KEY, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
    );
    expect(error.code).toBe("server");
    expect(error.message).toContain("9999");
  });

  it("maps a thrown fetch to a network failure", async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error).toBeInstanceOf(MinimaxVoiceError);
    expect(error.code).toBe("network");
  });

  it("maps a timed-out request to a network failure", async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const error = await failure(getVoiceList({ apiKey: API_KEY, fetchImpl }));
    expect(error.code).toBe("network");
    expect(error.message).toContain("timed out");
  });
});

describe("the key and the base URL", () => {
  it("refuses an empty key before sending anything", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    for (const apiKey of ["", "   "]) {
      const error = await failure(
        synthesize({ apiKey, text: "hello", voiceId: VOICE_ID, fetchImpl }),
      );
      expect(error.code).toBe("key-missing");
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses a key that cannot be put on a header", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());
    const error = await failure(
      synthesize({ apiKey: "key\nInjected: yes", text: "hello", voiceId: VOICE_ID, fetchImpl }),
    );
    expect(error.code).toBe("key-invalid");
    expect(calls).toHaveLength(0);
  });

  it("never echoes the key in a service message", async () => {
    const secret = "sk-super-secret-key";
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({
        base_resp: { status_code: 1004, status_msg: `the api key ${secret} is invalid` },
      }),
    );
    const error = await failure(
      cloneVoice({ apiKey: secret, voiceId: VOICE_ID, fileId: 99, fetchImpl }),
    );
    expect(error.code).toBe("key-invalid");
    expect(error.message).not.toContain(secret);
    expect(error.message).toContain("[redacted]");
  });

  it("refuses a base URL off the official hosts before sending the key", async () => {
    const { calls, fetchImpl } = fakeFetch(() => okResponse());

    for (const baseUrl of ["http://api.minimaxi.com/v1", "https://evil.example.com/v1"]) {
      const error = await failure(
        synthesize({ apiKey: API_KEY, baseUrl, text: "hello", voiceId: VOICE_ID, fetchImpl }),
      );
      expect(error.code, baseUrl).toBe("base-url-invalid");
    }
    expect(calls).toHaveLength(0);
  });
});

describe("timeouts", () => {
  it("bounds every call with its documented default", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    await getVoiceList({ apiKey: API_KEY, fetchImpl: fakeFetch(() => jsonResponse({ data: { voice_cloning: [] }, base_resp: { status_code: 0 } })).fetchImpl });
    await uploadVoiceReference({
      apiKey: API_KEY,
      audio: Buffer.from([0x01]),
      mime: "audio/mpeg",
      fileName: "reference.mp3",
      fetchImpl: fakeFetch(() => jsonResponse({ file: { file_id: 1 }, base_resp: { status_code: 0 } })).fetchImpl,
    });
    await cloneVoice({
      apiKey: API_KEY,
      voiceId: VOICE_ID,
      fileId: 99,
      fetchImpl: fakeFetch(() => okResponse()).fetchImpl,
    });
    await synthesize({
      apiKey: API_KEY,
      text: "hello",
      voiceId: VOICE_ID,
      fetchImpl: fakeFetch(() => jsonResponse({ data: { audio: AUDIO_HEX }, base_resp: { status_code: 0 } })).fetchImpl,
    });
    await deleteVoice({
      apiKey: API_KEY,
      voiceId: VOICE_ID,
      fetchImpl: fakeFetch(() => okResponse()).fetchImpl,
    });

    expect(timeoutSpy.mock.calls.map(([ms]) => ms)).toEqual([
      MINIMAX_TIMEOUTS_MS.metadata,
      MINIMAX_TIMEOUTS_MS.upload,
      MINIMAX_TIMEOUTS_MS.clone,
      MINIMAX_TIMEOUTS_MS.t2a,
      MINIMAX_TIMEOUTS_MS.metadata,
    ]);
    expect(MINIMAX_TIMEOUTS_MS.t2a).toBe(60_000);
    expect(MINIMAX_TIMEOUTS_MS.clone).toBe(180_000);
    expect(MINIMAX_TIMEOUTS_MS.upload).toBe(120_000);
  });

  it("lets a caller shorten a timeout", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const { fetchImpl } = fakeFetch(() =>
      jsonResponse({ data: { voice_cloning: [] }, base_resp: { status_code: 0 } }),
    );

    await getVoiceList({ apiKey: API_KEY, timeoutMs: 1234.9, fetchImpl });
    expect(timeoutSpy).toHaveBeenCalledWith(1234);
  });
});
