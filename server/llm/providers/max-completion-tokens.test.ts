import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIProvider } from "./openai";

const fetchMock = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const messages = [{ role: "user" as const, content: "在吗" }];

function requestBody(callIndex = 0): Record<string, unknown> {
  const init = fetchMock.mock.calls[callIndex]?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
}

describe("max_completion_tokens on OpenAI models (#35)", () => {
  it("sends max_completion_tokens directly for gpt-4.1 and gpt-4.1-mini on OpenAI", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "在" } }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAIProvider(
      "OpenAI",
      "sk-test",
      "https://api.openai.com/v1",
      "gpt-4.1-mini",
    );
    expect(await provider.invoke(messages, { maxTokens: 512 })).toBe("在");

    const body = requestBody(0);
    expect(body.max_completion_tokens).toBe(512);
    expect(body.max_tokens).toBeUndefined();
  });

  it("keeps max_tokens for third-party OpenAI-compatible providers", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "在" } }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAIProvider(
      "CheaperInference",
      "sk-test",
      "https://api.cheaperinference.com/v1",
      "gpt-5.4-mini",
    );
    await provider.invoke(messages);

    const body = requestBody(0);
    expect(body.max_tokens).toBe(4096);
    expect(body.max_completion_tokens).toBeUndefined();
  });

  it("retries with max_completion_tokens when a model rejects max_tokens with HTTP 400", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
              type: "invalid_request_error",
              param: "max_tokens",
              code: "unsupported_parameter",
            },
          }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: "好的" } }] }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAIProvider(
      "OpenAI",
      "sk-test",
      "https://example.invalid/v1",
      "custom-future-model",
    );
    expect(await provider.invoke(messages)).toBe("好的");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestBody(0).max_tokens).toBe(4096);
    expect(requestBody(1).max_completion_tokens).toBe(4096);
    expect(requestBody(1).max_tokens).toBeUndefined();
  });

  it("retries streaming requests with max_completion_tokens on HTTP 400", async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode("data: " + JSON.stringify({ choices: [{ delta: { content: "你好" } }] }) + "\n\n"),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAIProvider(
      "OpenAI",
      "sk-test",
      "https://example.invalid/v1",
      "custom-future-model",
    );
    let out = "";
    for await (const chunk of provider.stream(messages)) out += chunk.text;
    expect(out).toBe("你好");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestBody(1).max_completion_tokens).toBe(4096);
    expect(requestBody(1).max_tokens).toBeUndefined();
  });
});
