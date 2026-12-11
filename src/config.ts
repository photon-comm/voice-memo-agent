import { parseHandleList } from "./allowlist.ts";
import { isLogLevel, type LogLevel } from "./log.ts";
import type { SpeechProviderName } from "./speech/provider.ts";

export const DEFAULTS = {
  apiUrl: "https://api.photon.codes",
  openRouterModel: "anthropic/claude-haiku-5.5",
  reasoningEffort: "none",
  speechProvider: "fish",
  fishTtsModel: "s3-pro",
  fishAsrModel: "transcribe-2-pro",
  elevenLabsVoiceId: "JBFqnCBsd6RMkjVDRZzb",
  elevenLabsTtsModel: "eleven_multilingual_v2",
  elevenLabsSttModel: "scribe_v3",
  replyMaxChars: 400,
  historyExchanges: 6,
  dataDir: "./data",
} as const;

export interface FishSettings {
  apiKey: string;
  ttsModel: string;
  asrModel: string;
  voiceId: string | undefined;
}

export interface ElevenLabsSettings {
  apiKey: string;
  voiceId: string;
  ttsModel: string;
  sttModel: string;
}

export interface Config {
  projectId: string;
  apiKey: string;
  apiUrl: string;
  /** From PHOTON_ALLOWED_USERS (Photon fills it with the owner's phone on a shared line) and ALLOWED_USERS. */
  allowedUsers: string[];
  openRouter: { apiKey: string; model: string; reasoningEffort: string | undefined };
  speech: { provider: "fish"; fish: FishSettings } | { provider: "elevenlabs"; elevenLabs: ElevenLabsSettings };
  replyMaxChars: number;
  historyExchanges: number;
  instructions: string | undefined;
  dataDir: string;
  logLevel: LogLevel;
  ffmpegPath: string;
}

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Configuration is incomplete:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

type Env = Record<string, string | undefined>;

const PROJECT_ID = /^pho_prj_[0-9a-z]{26}$/;

/** The API origin without a trailing slash or /v1, as Photon's photon.api.url binding writes it. */
export function normalizeApiUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("must be an http(s) URL");
  }
  return url.origin + url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** Reads the agent's settings from environment variables and lists every problem at once. */
export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const value = (name: string): string | undefined => {
    const raw = env[name]?.trim();
    return raw ? raw : undefined;
  };
  const required = (name: string, hint: string): string => {
    const found = value(name);
    if (!found) {
      problems.push(`${name} is required: ${hint}`);
    }
    return found ?? "";
  };
  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = value(name);
    if (raw === undefined) {
      return fallback;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
      return fallback;
    }
    return parsed;
  };

  const projectId = required("PHOTON_PROJECT_ID", "your Photon project ID (pho_prj_...)");
  if (projectId && !PROJECT_ID.test(projectId)) {
    problems.push("PHOTON_PROJECT_ID does not look like a Photon project ID (pho_prj_...)");
  }
  const apiKey = required("PHOTON_API_KEY", "a project API key with project:read and project:write");

  let apiUrl: string = DEFAULTS.apiUrl;
  const rawApiUrl = value("PHOTON_API_URL");
  if (rawApiUrl) {
    try {
      apiUrl = normalizeApiUrl(rawApiUrl);
    } catch (error) {
      problems.push(`PHOTON_API_URL ${(error as Error).message}`);
    }
  }

  const allowedUsers: string[] = [];
  for (const name of ["PHOTON_ALLOWED_USERS", "ALLOWED_USERS"]) {
    try {
      allowedUsers.push(...parseHandleList(env[name]));
    } catch (error) {
      problems.push(`${name}: ${(error as Error).message}`);
    }
  }

  const openRouterKey = required("OPENROUTER_API_KEY", "an OpenRouter API key (https://openrouter.ai/settings/keys)");
  const effort = value("OPENROUTER_REASONING_EFFORT") ?? DEFAULTS.reasoningEffort;

  const providerName = (value("SPEECH_PROVIDER") ?? DEFAULTS.speechProvider).toLowerCase();
  let speech: Config["speech"];
  if (providerName === "elevenlabs") {
    speech = {
      provider: "elevenlabs",
      elevenLabs: {
        apiKey: required(
          "ELEVENLABS_API_KEY",
          "an ElevenLabs API key with the text_to_speech and speech_to_text permissions",
        ),
        voiceId: value("ELEVENLABS_VOICE_ID") ?? DEFAULTS.elevenLabsVoiceId,
        ttsModel: value("ELEVENLABS_TTS_MODEL") ?? DEFAULTS.elevenLabsTtsModel,
        sttModel: value("ELEVENLABS_STT_MODEL") ?? DEFAULTS.elevenLabsSttModel,
      },
    };
  } else {
    if (providerName !== "fish") {
      problems.push(`SPEECH_PROVIDER must be "fish" or "elevenlabs", got "${providerName}"`);
    }
    speech = {
      provider: "fish",
      fish: {
        apiKey: required("FISH_API_KEY", "a Fish Audio API key (https://fish.audio/app/api-keys/)"),
        ttsModel: value("FISH_TTS_MODEL") ?? DEFAULTS.fishTtsModel,
        asrModel: value("FISH_ASR_MODEL") ?? DEFAULTS.fishAsrModel,
        voiceId: value("FISH_VOICE_ID"),
      },
    };
  }

  const logLevel = (value("LOG_LEVEL") ?? "info").toLowerCase();
  if (!isLogLevel(logLevel)) {
    problems.push(`LOG_LEVEL must be debug, info, warn or error, got "${logLevel}"`);
  }

  const config: Config = {
    projectId,
    apiKey,
    apiUrl,
    allowedUsers,
    openRouter: {
      apiKey: openRouterKey,
      model: value("OPENROUTER_MODEL") ?? DEFAULTS.openRouterModel,
      reasoningEffort: effort === "default" ? undefined : effort,
    },
    speech,
    replyMaxChars: integer("REPLY_MAX_CHARS", DEFAULTS.replyMaxChars, 50, 2000),
    historyExchanges: integer("HISTORY_EXCHANGES", DEFAULTS.historyExchanges, 0, 50),
    instructions: value("AGENT_INSTRUCTIONS"),
    dataDir: value("DATA_DIR") ?? DEFAULTS.dataDir,
    logLevel: isLogLevel(logLevel) ? logLevel : "info",
    ffmpegPath: value("FFMPEG_PATH") ?? "ffmpeg",
  };
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return config;
}

export function speechProviderName(config: Config): SpeechProviderName {
  return config.speech.provider;
}
