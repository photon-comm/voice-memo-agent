import { type FetchFn, readAudio, vendorFetch } from "../http.ts";
import { type AudioClip, cleanTranscript, type SpeechProvider } from "./provider.ts";

export interface ElevenLabsOptions {
  apiKey: string;
  voiceId: string;
  ttsModel: string;
  sttModel: string;
  baseUrl?: string;
  fetch?: FetchFn;
  timeoutMs?: number;
}

/**
 * ElevenLabs: POST /v1/text-to-speech/{voice_id} and POST /v1/speech-to-text
 * (https://elevenlabs.io/docs/api-reference). The key needs the
 * text_to_speech and speech_to_text permissions.
 */
export class ElevenLabsProvider implements SpeechProvider {
  readonly name = "elevenlabs" as const;
  readonly #options: ElevenLabsOptions;
  readonly #baseUrl: string;

  constructor(options: ElevenLabsOptions) {
    this.#options = options;
    this.#baseUrl = (options.baseUrl ?? "https://api.elevenlabs.io").replace(/\/+$/, "");
  }

  async synthesize(text: string): Promise<AudioClip> {
    const { apiKey, voiceId, ttsModel } = this.#options;
    const url = `${this.#baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
    const response = await vendorFetch({
      vendor: "ElevenLabs",
      url,
      timeoutMs: this.#options.timeoutMs ?? 60_000,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      init: {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: ttsModel }),
      },
    });
    return { data: await readAudio(response, "ElevenLabs"), contentType: "audio/mpeg", filename: "speech.mp3" };
  }

  async transcribe(audio: AudioClip): Promise<string> {
    const form = new FormData();
    form.append("model_id", this.#options.sttModel);
    form.append("file", new Blob([audio.data], { type: audio.contentType }), audio.filename);
    form.append("tag_audio_events", "false");
    form.append("diarize", "false");
    const response = await vendorFetch({
      vendor: "ElevenLabs",
      url: `${this.#baseUrl}/v1/speech-to-text`,
      timeoutMs: this.#options.timeoutMs ?? 120_000,
      ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
      init: { method: "POST", headers: { "xi-api-key": this.#options.apiKey }, body: form },
    });
    const result = (await response.json()) as { text?: unknown };
    return typeof result.text === "string" ? cleanTranscript(result.text) : "";
  }
}
