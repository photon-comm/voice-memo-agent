import { VendorHttpError } from "./errors.ts";
import { type FetchFn, vendorFetch } from "./http.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ReplyModel {
  reply(messages: ChatMessage[]): Promise<string>;
}

export interface OpenRouterOptions {
  apiKey: string;
  model: string;
  maxTokens: number;
  /** Reasoning effort to request, such as "none"; undefined leaves the model's default. */
  reasoningEffort?: string | undefined;
  baseUrl?: string;
  fetch?: FetchFn;
  timeoutMs?: number;
  title?: string;
}

interface ChatCompletion {
  choices?: Array<{
    finish_reason?: string | null;
    error?: { code?: unknown; message?: unknown };
    message?: { content?: unknown };
  }>;
}

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
      .join("");
  }
  return "";
}

/** OpenRouter's OpenAI-compatible chat completions API (https://openrouter.ai/docs). */
export class OpenRouterModel implements ReplyModel {
  readonly #options: OpenRouterOptions;
  readonly #baseUrl: string;

  constructor(options: OpenRouterOptions) {
    this.#options = options;
    this.#baseUrl = (options.baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
  }

  async reply(messages: ChatMessage[]): Promise<string> {
    const { apiKey, model, maxTokens, reasoningEffort, title } = this.#options;
    const response = await vendorFetch({
      vendor: "OpenRouter",
      url: `${this.#baseUrl}/chat/completions`,
      timeoutMs: this.#options.timeoutMs ?? 60_000,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          ...(title ? { "X-OpenRouter-Title": title } : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          max_completion_tokens: maxTokens,
          ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
        }),
      },
    });
    const completion = (await response.json()) as ChatCompletion;
    const choice = completion.choices?.[0];
    if (choice?.error || choice?.finish_reason === "error") {
      const message = typeof choice.error?.message === "string" ? choice.error.message : "generation failed";
      throw new VendorHttpError("OpenRouter", response.status, message);
    }
    const text = textOf(choice?.message?.content).trim();
    if (text === "") {
      throw new VendorHttpError(
        "OpenRouter",
        response.status,
        `empty reply (finish_reason ${choice?.finish_reason ?? "none"})`,
      );
    }
    return text;
  }
}
