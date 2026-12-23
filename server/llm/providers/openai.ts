import type {
  LLMMessage,
  LLMOptions,
  LLMProvider,
  LLMContentPart,
  LLMToolCall,
} from "../types";
import { getTextContent } from "../types";
import { parseSSEData } from "../sse";
import { stripForbiddenExtraBody } from "../extra-body";

function toOpenAIContent(content: string | LLMContentPart[]): any {
  if (typeof content === "string") return content;
  return content.map(p => {
    if (p.type === "text") return { type: "text", text: p.text };
    return { type: "image_url", image_url: { url: p.url } };
  });
}

/**
 * The OpenAI tool definitions (C9.4).
 *
 * The function wrapper is OpenAI's, not ours: `parameters` is the JSON
 * Schema the caller built.
 */
function toOpenAITools(options?: LLMOptions): unknown[] | undefined {
  if (!options?.tools || options.tools.length === 0) return undefined;
  return options.tools.map(tool => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/** OpenAI's three shapes of `tool_choice` (C9.4). */
function toOpenAIToolChoice(options?: LLMOptions): unknown {
  const choice = options?.toolChoice;
  if (!choice) return undefined;
  if (choice === "auto" || choice === "none") return choice;
  return { type: "function", function: { name: choice.name } };
}

/**
 * Whether an OpenAI model expects `max_completion_tokens` instead of
 * `max_tokens` (o-series reasoning models, GPT-4.1+, GPT-5+).
 *
 * Scoped to OpenAI itself (`name === "OpenAI"` or `api.openai.com`) so
 * third-party OpenAI-compatible endpoints keep sending `max_tokens` unless
 * they explicitly ask for `max_completion_tokens`.
 */
function usesMaxCompletionTokens(providerName: string, baseUrl: string, model: string): boolean {
  const isOpenAI =
    providerName === "OpenAI" || /(?:^|\/\/|\.)openai\.com(?:\/|$)/i.test(baseUrl);
  if (!isOpenAI) return false;
  return /^(?:o[134](?:-|$)|gpt-4\.1(?:-|$)|gpt-5(?:-|$))/i.test(model.trim());
}

function isMaxTokensUnsupportedError(status: number, errText: string): boolean {
  if (status !== 400) return false;
  const lower = errText.toLowerCase();
  return lower.includes("max_tokens") && lower.includes("max_completion_tokens");
}

export class OpenAIProvider implements LLMProvider {
  constructor(
    public name: string,
    private apiKey: string,
    public readonly baseUrl: string,
    private model: string,
    private systemMessage?: string,
    public readonly maxAttempts = 3,
  ) {}

  capabilities = {
    streaming: true,
    vision: true,
    tools: true,
    jsonMode: true,
  };

  get modelName(): string {
    return this.model;
  }

  /** The usage the provider reported on the last call (C8.9). */
  lastUsage: { promptTokens: number; completionTokens: number } | null = null;

  isConfigured(): boolean {
    // A key on its own is not enough. A provider with no base URL calls
    // "/chat/completions", which is not a URL, and one with no model is
    // refused by the API — and both used to report themselves as ready.
    return !!this.apiKey && !!this.baseUrl && !!this.model;
  }

  /**
   * The tool calls the provider reported on the last call (C9.4).
   *
   * `invoke` returns the words; the calls are read from here by
   * `invokeWithTools`, the same way the token counts are read from
   * `lastUsage`.
   */
  lastToolCalls: LLMToolCall[] | null = null;

  private buildMessages(messages: LLMMessage[]): LLMMessage[] {
    return this.systemMessage
      ? [{ role: "system" as const, content: this.systemMessage }, ...messages]
      : messages;
  }

  /**
   * Turns the shared message shapes into the OpenAI wire shapes (C9.4).
   *
   * A tool result is a `role: "tool"` message carrying the id it
   * answers; an assistant message that asked for tools carries them
   * back. Everything else is what it always was.
   */
  private wireMessages(messages: LLMMessage[]) {
    return this.buildMessages(messages).map(m => {
      if (m.role === "tool") {
        return {
          role: "tool",
          tool_call_id: m.toolCallId,
          content: getTextContent(m.content),
        };
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        const text = getTextContent(m.content);
        return {
          role: "assistant",
          content: text ? text : null,
          tool_calls: m.toolCalls.map(call => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments },
          })),
        };
      }
      return { role: m.role, content: toOpenAIContent(m.content) };
    });
  }

  private buildBody(
    messages: LLMMessage[],
    options: LLMOptions | undefined,
    stream: boolean,
    useMaxCompletionTokens: boolean,
  ) {
    const maxTokens = options?.maxTokens ?? 4096;
    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.wireMessages(messages),
      ...(useMaxCompletionTokens
        ? { max_completion_tokens: maxTokens }
        : { max_tokens: maxTokens }),
      temperature: options?.temperature ?? 0.7,
    };
    if (options?.topP != null) body.top_p = options.topP;
    if (options?.presencePenalty != null) body.presence_penalty = options.presencePenalty;
    if (options?.frequencyPenalty != null) body.frequency_penalty = options.frequencyPenalty;
    if (options?.stop && options.stop.length > 0) body.stop = options.stop;
    const tools = toOpenAITools(options);
    if (tools) body.tools = tools;
    const toolChoice = toOpenAIToolChoice(options);
    if (toolChoice !== undefined) body.tool_choice = toolChoice;
    if (options?.responseFormat === "json") {
      body.response_format = { type: "json_object" };
    }
    if (stream) body.stream = true;
    /**
     * How hard a reasoning model may think before it writes the answer.
     *
     * Reasoning models (MiniMax-M3.x and the o-series) put a hidden
     * `reasoning_content` stream before the visible answer, and those
     * tokens are billed as completion tokens — a small `max_tokens`
     * budget can be spent entirely on them, leaving `content` empty.
     * MiniMax's own recommendation is to keep the effort low on bulk and
     * structured calls, so an operator can set it once here instead of
     * on every call site. Unset means "do not send the field at all".
     *
     * It is assigned before `extraBody` on purpose: a field typed into a
     * provider configuration is the more specific intent and wins.
     */
    const reasoningEffort = process.env.OPENAI_REASONING_EFFORT?.trim();
    if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    if (options?.extraBody) {
      Object.assign(body, stripForbiddenExtraBody(options.extraBody));
    }
    /**
     * The sampler's token ban (B9.3).
     *
     * It sits after `extraBody` on purpose: the bias is a layer with a
     * measured reason, and a field typed by hand must not silently win
     * over it. The caller only sets it for an endpoint where the token
     * ids are known to mean what OpenAI means.
     */
    if (options?.logitBias && Object.keys(options.logitBias).length > 0) {
      body.logit_bias = options.logitBias;
    }
    return JSON.stringify(body);
  }

  /**
   * Turns a recording into words.
   *
   * The OpenAI-compatible speech-to-text endpoint: the file goes up,
   * the text comes back. It is the only honest way to hear a voice
   * message — the chat model cannot, and asking it to guess produced
   * words the user never said.
   */
  async transcribe(audio: Buffer, filename: string): Promise<string> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)]), filename);
    form.append("model", process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1");
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `The speech-to-text service answered ${response.status}: ${body.slice(0, 300)}`,
      );
    }
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw) as { text?: string };
      return (parsed.text ?? "").trim();
    } catch {
      // Some servers answer with the plain text.
      return raw.trim();
    }
  }

  private async postChat(
    url: string,
    messages: LLMMessage[],
    options: LLMOptions | undefined,
    stream: boolean,
  ): Promise<Response> {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.apiKey}`,
    };
    const sentMaxCompletionTokens = usesMaxCompletionTokens(this.name, this.baseUrl, this.model);
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: this.buildBody(messages, options, stream, sentMaxCompletionTokens),
      signal: options?.signal,
    });
    if (response.ok) return response;

    const err = await response.text();
    if (!sentMaxCompletionTokens && isMaxTokensUnsupportedError(response.status, err)) {
      const retry = await fetch(url, {
        method: "POST",
        headers,
        body: this.buildBody(messages, options, stream, true),
        signal: options?.signal,
      });
      if (retry.ok) return retry;
      const retryErr = await retry.text();
      throw new Error(`[${this.name}] LLM error ${retry.status}: ${retryErr}`);
    }
    throw new Error(`[${this.name}] LLM error ${response.status}: ${err}`);
  }

  async invoke(messages: LLMMessage[], options?: LLMOptions): Promise<string> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    // A failed call must not leave the previous call's tools behind.
    this.lastToolCalls = null;
    const response = await this.postChat(url, messages, options, false);

    const data = await response.json();
    /**
     * What the response says it used (C8.9).
     *
     * OpenAI-compatible servers report `usage` on a non-streaming call.
     * A server that leaves it out is estimated locally, and the row says
     * so.
     */
    const usage = data?.usage;
    if (
      usage &&
      typeof usage.prompt_tokens === "number" &&
      typeof usage.completion_tokens === "number"
    ) {
      this.lastUsage = {
        promptTokens: usage.prompt_tokens,
        completionTokens: usage.completion_tokens,
      };
    } else {
      this.lastUsage = null;
    }
    const message = data.choices?.[0]?.message;
    /**
     * What the model asked for, if anything (C9.4).
     *
     * A tool-call reply usually has no `content` at all, so the calls
     * are read before the text: an empty string plus a call is a
     * question, not an empty answer.
     */
    const rawCalls = message?.tool_calls;
    if (Array.isArray(rawCalls)) {
      const calls: LLMToolCall[] = rawCalls.flatMap((call: any) => {
        const name = call?.function?.name;
        if (typeof name !== "string" || !name) return [];
        const args = call?.function?.arguments;
        return [{
          id: typeof call?.id === "string" && call.id ? call.id : `call_${name}`,
          name,
          arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}),
        }];
      });
      this.lastToolCalls = calls.length > 0 ? calls : null;
    } else {
      this.lastToolCalls = null;
    }
    /**
     * Only `content` is the answer.
     *
     * A reasoning model streams its private chain of thought in
     * `reasoning_content` before the visible answer. Surfacing that as
     * the reply put English internal monologue in front of the user —
     * and, when `max_tokens` ran out during the reasoning, the
     * monologue was stored as the persona's message with the real
     * answer discarded. If `content` is empty, the reply is empty; the
     * caller already has an empty/silence path.
     */
    const text = message?.content ?? "";
    return typeof text === "string" ? text : "";
  }

  async *stream(messages: LLMMessage[], options?: LLMOptions): AsyncGenerator<{ text: string }> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.lastToolCalls = null;
    const response = await this.postChat(url, messages, options, true);

    for await (const payload of parseSSEData(response)) {
      if (payload === "[DONE]") return;
      try {
        const parsed = JSON.parse(payload);
        const choice = parsed?.choices?.[0]?.delta;
        /**
         * Only `content` is streamed to the user.
         *
         * The reasoning stream arrives first and is not the answer: a
         * reasoning model writes `reasoning_content` deltas before any
         * `content`, and yielding both to the caller showed the user
         * the model thinking out loud (and, when the budget ran out,
         * nothing else arrived). The caller's delta text is what the
         * interface and the stored message are built from, so it must
         * carry the answer only.
         */
        const delta = choice?.content;
        if (typeof delta === "string" && delta) yield { text: delta };
      } catch {
        // Skip frames that are not JSON (keep-alives, for instance).
      }
    }
  }
}
