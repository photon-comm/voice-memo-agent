import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULTS, loadConfig, normalizeApiUrl } from "../src/config.ts";

const base = {
  PHOTON_PROJECT_ID: "pho_prj_01aaaaaaaaaaaaaaaaaaaaaaaa",
  PHOTON_API_KEY: "test-photon-key",
  OPENROUTER_API_KEY: "test-openrouter-key",
  FISH_API_KEY: "test-fish-key",
  ALLOWED_USERS: "+14155550123",
};

function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.problems;
    }
    throw error;
  }
  return [];
}

describe("loadConfig", () => {
  it("applies the documented defaults", () => {
    const config = loadConfig(base);
    expect(config.apiUrl).toBe("https://api.photon.codes");
    expect(config.speech).toEqual({
      provider: "fish",
      fish: { apiKey: "test-fish-key", ttsModel: "s3-pro", asrModel: "transcribe-2-pro", voiceId: undefined },
    });
    expect(config.openRouter).toEqual({
      apiKey: "test-openrouter-key",
      model: DEFAULTS.openRouterModel,
      reasoningEffort: "none",
    });
    expect(config.replyMaxChars).toBe(400);
    expect(config.historyExchanges).toBe(6);
    expect(config.dataDir).toBe("./data");
    expect(config.allowedUsers).toEqual(["+14155550123"]);
  });

  it("merges the Photon owner binding with ALLOWED_USERS", () => {
    const config = loadConfig({ ...base, PHOTON_ALLOWED_USERS: '["+14155550999"]' });
    expect(config.allowedUsers).toEqual(["+14155550999", "+14155550123"]);
  });

  it("lists every missing required value at once", () => {
    expect(problems({})).toEqual([
      expect.stringContaining("PHOTON_PROJECT_ID is required"),
      expect.stringContaining("PHOTON_API_KEY is required"),
      expect.stringContaining("OPENROUTER_API_KEY is required"),
      expect.stringContaining("FISH_API_KEY is required"),
    ]);
  });

  it("asks for the ElevenLabs key, not the Fish key, when ElevenLabs is chosen", () => {
    const env = { ...base, FISH_API_KEY: undefined, SPEECH_PROVIDER: "elevenlabs" };
    expect(problems(env)).toEqual([expect.stringContaining("ELEVENLABS_API_KEY is required")]);
    const config = loadConfig({ ...env, ELEVENLABS_API_KEY: "test-eleven-key" });
    expect(config.speech).toEqual({
      provider: "elevenlabs",
      elevenLabs: {
        apiKey: "test-eleven-key",
        voiceId: "JBFqnCBsd6RMkjVDRZzb",
        ttsModel: "eleven_multilingual_v2",
        sttModel: "scribe_v3",
      },
    });
  });

  it("rejects values it cannot use", () => {
    expect(
      problems({
        ...base,
        PHOTON_PROJECT_ID: "prj_123",
        PHOTON_API_URL: "ftp://example.com",
        SPEECH_PROVIDER: "polly",
        REPLY_MAX_CHARS: "ten",
        HISTORY_EXCHANGES: "-1",
        LOG_LEVEL: "loud",
        ALLOWED_USERS: "[oops",
      }),
    ).toEqual([
      expect.stringContaining("PHOTON_PROJECT_ID does not look like"),
      expect.stringContaining("PHOTON_API_URL must be an http(s) URL"),
      expect.stringContaining("ALLOWED_USERS"),
      expect.stringContaining("SPEECH_PROVIDER must be"),
      expect.stringContaining("LOG_LEVEL must be"),
      expect.stringContaining("REPLY_MAX_CHARS must be a whole number"),
      expect.stringContaining("HISTORY_EXCHANGES must be a whole number"),
    ]);
  });

  it("omits the reasoning effort when set to default", () => {
    expect(loadConfig({ ...base, OPENROUTER_REASONING_EFFORT: "default" }).openRouter.reasoningEffort).toBeUndefined();
  });
});

describe("normalizeApiUrl", () => {
  it("accepts the origin with or without /v1 and a trailing slash", () => {
    expect(normalizeApiUrl("https://api.photon.codes/")).toBe("https://api.photon.codes");
    expect(normalizeApiUrl("https://api.photon.codes/v1")).toBe("https://api.photon.codes");
    expect(normalizeApiUrl("http://localhost:8080")).toBe("http://localhost:8080");
  });
});
