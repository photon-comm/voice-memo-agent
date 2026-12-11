import { describe, expect, it, vi } from "vitest";
import { VendorHttpError } from "../src/errors.ts";
import { OpenRouterModel } from "../src/llm.ts";

function fetchReturning(response: Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response;
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const completion = (choice: Record<string, unknown>) =>
  new Response(JSON.stringify({ id: "gen-1", choices: [choice] }), { headers: { "content-type": "application/json" } });

const options = { apiKey: "test-openrouter-key", model: "anthropic/claude-haiku-5.5", maxTokens: 1024 };

describe("OpenRouterModel", () => {
  it("posts the conversation to chat completions and returns the reply", async () => {
    const { fetch, calls } = fetchReturning(
      completion({ finish_reason: "stop", message: { role: "assistant", content: " Sure thing. " } }),
    );
    const model = new OpenRouterModel({ ...options, reasoningEffort: "none", title: "Voice Memo Agent", fetch });
    const messages = [
      { role: "system" as const, content: "Be brief." },
      { role: "user" as const, content: "Hi" },
    ];
    await expect(model.reply(messages)).resolves.toBe("Sure thing.");
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer test-openrouter-key");
    expect(headers.get("x-openrouter-title")).toBe("Voice Memo Agent");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "anthropic/claude-haiku-5.5",
      messages,
      max_completion_tokens: 1024,
      reasoning: { effort: "none" },
    });
  });

  it("leaves reasoning to the model when no effort is set", async () => {
    const { fetch, calls } = fetchReturning(completion({ message: { content: "Ok" } }));
    await new OpenRouterModel({ ...options, fetch }).reply([{ role: "user", content: "Hi" }]);
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty("reasoning");
  });

  it("reads content sent as parts", async () => {
    const { fetch } = fetchReturning(completion({ message: { content: [{ type: "text", text: "Hello" }] } }));
    await expect(new OpenRouterModel({ ...options, fetch }).reply([{ role: "user", content: "Hi" }])).resolves.toBe(
      "Hello",
    );
  });

  it("treats an error inside a 200 response as a failure", async () => {
    const { fetch } = fetchReturning(
      completion({ finish_reason: "error", error: { code: 502, message: "provider down" }, message: { content: "" } }),
    );
    await expect(new OpenRouterModel({ ...options, fetch }).reply([{ role: "user", content: "Hi" }])).rejects.toThrow(
      "provider down",
    );
  });

  it("treats an empty reply as a failure", async () => {
    const { fetch } = fetchReturning(completion({ finish_reason: "length", message: { content: null } }));
    await expect(
      new OpenRouterModel({ ...options, fetch }).reply([{ role: "user", content: "Hi" }]),
    ).rejects.toBeInstanceOf(VendorHttpError);
  });

  it("reports OpenRouter's error message", async () => {
    const { fetch } = fetchReturning(
      new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), { status: 402 }),
    );
    await expect(new OpenRouterModel({ ...options, fetch }).reply([{ role: "user", content: "Hi" }])).rejects.toThrow(
      "OpenRouter returned HTTP 402: Insufficient credits",
    );
  });
});
