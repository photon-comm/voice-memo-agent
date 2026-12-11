import { type FetchFn, readAudio, vendorFetch } from "../http.ts";
import { type AudioClip, cleanTranscript, type SpeechProvider } from "./provider.ts";

export interface FishAudioOptions {
  apiKey: string;
  /** Text-to-speech model, sent in the model header: s3-pro, or s3-pro-free on the free tier. */
  ttsModel: string;
  /** Speech-to-text model, sent in the model header. */
  asrModel: string;
  /** A Fish Audio voice model ID (reference_id). Unset uses Fish Audio's default voice. */
  voiceId?: string | undefined;
  baseUrl?: string;
  fetch?: FetchFn;
  timeoutMs?: number;
}

/** Fish Audio: POST /v1/tts and POST /v1/asr (https://docs.fish.audio). */
export class FishAudioProvider implements SpeechProvider {
  readonly name = "fish" as const;
  readonly #options: FishAudioOptions;
  readonly #baseUrl: string;

  constructor(options: FishAudioOptions) {
    this.#options = options;
    this.#baseUrl = (options.baseUrl ?? "https://api.fish.audio").replace(/\/+$/, "");
  }

  async synthesize(text: string): Promise<AudioClip> {
    const { apiKey, ttsModel, voiceId } = this.#options;
    const response = await vendorFetch({
      vendor: "Fish Audio",
      url: `${this.#baseUrl}/v1/tts`,
      timeoutMs: this.#options.timeoutMs ?? 60_000,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          model: ttsModel,
        },
        body: JSON.stringify({
          text,
          ...(voiceId ? { reference_id: voiceId } : {}),
          format: "mp3",
          sample_rate: 44_100,
          mp3_bitrate: 128,
          normalize: true,
          latency: "normal",
        }),
      },
    });
    return { data: await readAudio(response, "Fish Audio"), contentType: "audio/mpeg", filename: "speech.mp3" };
  }

  async transcribe(audio: AudioClip): Promise<string> {
    const form = new FormData();
    form.append("audio", new Blob([audio.data], { type: audio.contentType }), audio.filename);
    form.append("ignore_timestamps", "true");
    form.append("diarize", "false");
    form.append("tag_audio_events", "false");
    const response = await vendorFetch({
      vendor: "Fish Audio",
      url: `${this.#baseUrl}/v1/asr`,
      timeoutMs: this.#options.timeoutMs ?? 120_000,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      init: {
        method: "POST",
        headers: { Authorization: `Bearer ${this.#options.apiKey}`, model: this.#options.asrModel },
        body: form,
      },
    });
    const result = (await response.json()) as { text?: unknown };
    return typeof result.text === "string" ? cleanTranscript(result.text) : "";
  }
}
