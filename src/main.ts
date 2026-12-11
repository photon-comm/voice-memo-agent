import { join } from "node:path";
import { Photon } from "@photon-ai/api";
import { VoiceMemoAgent } from "./agent.ts";
import { createAllowlist } from "./allowlist.ts";
import { FfmpegAudio } from "./audio.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { FileCursorStore } from "./cursor.ts";
import { FileHistoryStore, noHistory } from "./history.ts";
import { OpenRouterModel } from "./llm.ts";
import { createLogger, type Logger } from "./log.ts";
import { PhotonEventStream } from "./photon/stream.ts";
import { ElevenLabsProvider } from "./speech/elevenlabs.ts";
import { FishAudioProvider } from "./speech/fish.ts";
import type { SpeechProvider } from "./speech/provider.ts";

function createSpeech(config: Config): SpeechProvider {
  if (config.speech.provider === "elevenlabs") {
    return new ElevenLabsProvider(config.speech.elevenLabs);
  }
  return new FishAudioProvider(config.speech.fish);
}

async function run(config: Config, log: Logger): Promise<void> {
  const allowlist = createAllowlist(config.allowedUsers);
  if (allowlist.everyone) {
    log.warn("ALLOWED_USERS is *: the agent answers anyone who messages the line, and you pay for every reply");
  } else if (allowlist.size === 0) {
    log.warn("the allowlist is empty, so the agent answers no one; set ALLOWED_USERS to your phone number");
  } else {
    log.info("allowlist loaded", { handles: allowlist.size });
  }

  const audio = new FfmpegAudio({ ffmpegPath: config.ffmpegPath });
  log.info("ffmpeg ready", { version: await audio.verify() });

  const photon = new Photon({
    baseUrl: config.apiUrl,
    headers: { Authorization: `Bearer ${config.apiKey}` },
  });
  const speech = createSpeech(config);
  const agent = new VoiceMemoAgent({
    projectId: config.projectId,
    photon: photon.projects,
    allowlist,
    speech,
    audio,
    model: new OpenRouterModel({
      apiKey: config.openRouter.apiKey,
      model: config.openRouter.model,
      reasoningEffort: config.openRouter.reasoningEffort,
      maxTokens: 1024,
      title: "Voice Memo Agent",
    }),
    history:
      config.historyExchanges > 0
        ? new FileHistoryStore(join(config.dataDir, "history"), config.historyExchanges)
        : noHistory,
    log,
    replyMaxChars: config.replyMaxChars,
    ownerInstructions: config.instructions,
  });

  const stream = new PhotonEventStream({
    origin: config.apiUrl,
    projectId: config.projectId,
    apiKey: config.apiKey,
    cursor: new FileCursorStore(join(config.dataDir, "photon-cursor.json"), config.projectId, log),
    log,
    handle: async (event, meta) => {
      const outcome = await agent.handle(event);
      if (outcome !== "ignored") {
        log.debug("event handled", { seq: meta.seq, eventId: event.id, outcome });
      }
    },
  });

  log.info("voice memo agent starting", {
    project: config.projectId,
    api: config.apiUrl,
    speech: speech.name,
    model: config.openRouter.model,
  });
  await stream.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) {
      return;
    }
    stopping = true;
    log.info("stopping", { signal });
    const finished = await stream.stop(25_000);
    if (!finished) {
      log.warn("stopped before the reply in progress finished; it is answered again on the next start");
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

const bootLog = createLogger({ level: (process.env.LOG_LEVEL?.toLowerCase() as "info") ?? "info" });
let config: Config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    bootLog.error(error.message);
    process.exit(1);
  }
  throw error;
}
const log = createLogger({ level: config.logLevel });
run(config, log).catch((error: unknown) => {
  log.error("the agent stopped", { error });
  process.exit(1);
});
