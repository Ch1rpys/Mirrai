/**
 * The reasoning stream is not the answer.
 *
 * Reasoning models (MiniMax-M3.1-Flash, the o-series) write a hidden
 * `reasoning_content` stream before the visible answer, and those tokens are
 * billed as completion tokens. Against a real MiniMax-M3.1-Flash this app
 * streamed the model's English chain of thought to the user as the persona's
 * reply, and a turn whose `max_tokens` ran out during the reasoning stored
 * the monologue as the message with the actual answer (the number "12")
 * discarded.
 *
 * So: `stream()` yields `content` deltas only, `invoke()` reads only
 * `content`, and an empty `content` stays empty — the caller's existing
 * silence/failure path handles it. `OPENAI_REASONING_EFFORT` is forwarded as
 * `reasoning_effort` when set (the operator-level way to tame a reasoning
 * model), and a provider configuration's `extraBody` still wins over it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAIProvider } from "./openai";

const fetchMock = vi.fn();
const ORIGINAL_EFFORT = process.env.OPENAI_REASONING_EFFORT;

beforeEach(() => {
  delete process.env.OPENAI_REASONING_EFFORT;
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  if (ORIGINAL_EFFORT === undefined) delete process.env.OPENAI_REASONING_EFFORT;
  else process.env.OPENAI_REASONING_EFFORT = ORIGINAL_EFFORT;
});

const messages = [{ role: "user" as const, content: "5加7等于多少？只回答数字。" }];

function openai(): OpenAIProvider {
  return new OpenAIProvider("OpenAI", "sk-test", "https://example.invalid/v1", "gpt-4o");
}

function requestBody(): Record<string, any> {
  const init = fetchMock.mock.calls[0]?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}") as Record<string, any>;
}

/** A chat-completion answer, for the non-streaming path. */
function jsonResponse(answer: unknown): Response {
  return new Response(JSON.stringify(answer), { status: 200 });
}

/** An SSE response built from whole frames, for the streaming path. */
function sseResponse(frames: unknown[]): Response {
  const encoder = new TextEncoder();
  const text = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
    "data: [DONE]\n\n";
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function chunk(delta: Record<string, unknown>, finish: string | null = null): unknown {
  return {
    choices: [{ index: 0, delta, finish_reason: finish }],
    object: "chat.completion.chunk",
  };
}

async function collect(provider: OpenAIProvider): Promise<string> {
  let text = "";
  for await (const piece of provider.stream(messages)) text += piece.text;
  return text;
}

describe("reasoning_content is never the answer", () => {
  it("streams only the content deltas, skipping the reasoning stream before them", async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        chunk({ role: "assistant" }),
        chunk({ reasoning_content: "We need answer only" }),
        chunk({ reasoning_content: " number. " }),
        chunk({ content: "12" }),
        chunk({}, "stop"),
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    const text = await collect(openai());
    expect(text).toBe("12");
    expect(text).not.toContain("We need");
  });

  it("emits nothing when the budget ran out inside the reasoning", async () => {
    fetchMock.mockResolvedValue(
      sseResponse([
        chunk({ reasoning_content: "We need answer only number. 5+7=12. Need no extra." }),
        chunk({}, "length"),
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(await collect(openai())).toBe("");
  });

  it("does not fall back to reasoning_content when invoke gets empty content", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        choices: [{
          finish_reason: "length",
          message: {
            role: "assistant",
            content: null,
            reasoning_content: "We need answer only number. 5+7=12. Need no extra.",
          },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 23 },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = openai();
    expect(await provider.invoke(messages)).toBe("");
    // The provider's own token counts are still recorded.
    expect(provider.lastUsage).toEqual({ promptTokens: 10, completionTokens: 23 });
  });

  it("still reads tool calls when content is null", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        choices: [{
          message: {
            content: null,
            reasoning_content: "I should call the weather tool.",
            tool_calls: [{
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: "{\"city\":\"Shanghai\"}" },
            }],
          },
        }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const provider = openai();
    expect(await provider.invoke(messages)).toBe("");
    expect(provider.lastToolCalls).toEqual([{
      id: "call_1",
      name: "get_weather",
      arguments: "{\"city\":\"Shanghai\"}",
    }]);
  });
});

describe("OPENAI_REASONING_EFFORT", () => {
  it("is absent from the request body when the environment does not set it", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: "12" } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await openai().invoke(messages);
    expect(requestBody().reasoning_effort).toBeUndefined();
  });

  it("is sent as reasoning_effort when the environment sets it", async () => {
    process.env.OPENAI_REASONING_EFFORT = "low";
    fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: "12" } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await openai().invoke(messages);
    expect(requestBody().reasoning_effort).toBe("low");
  });

  it("is sent on the streaming request as well", async () => {
    process.env.OPENAI_REASONING_EFFORT = "low";
    fetchMock.mockResolvedValue(sseResponse([chunk({ content: "12" }, "stop")]));
    vi.stubGlobal("fetch", fetchMock);

    expect(await collect(openai())).toBe("12");
    expect(requestBody().reasoning_effort).toBe("low");
  });

  it("is not sent when the environment value is only whitespace", async () => {
    process.env.OPENAI_REASONING_EFFORT = "   ";
    fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: "12" } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await openai().invoke(messages);
    expect(requestBody().reasoning_effort).toBeUndefined();
  });

  it("is overridden by a provider configuration's extraBody", async () => {
    process.env.OPENAI_REASONING_EFFORT = "low";
    fetchMock.mockResolvedValue(jsonResponse({ choices: [{ message: { content: "12" } }] }));
    vi.stubGlobal("fetch", fetchMock);

    await openai().invoke(messages, { extraBody: { reasoning_effort: "high" } });
    expect(requestBody().reasoning_effort).toBe("high");
  });
});
