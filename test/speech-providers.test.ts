import { describe, expect, it, vi } from "vitest";
import { RetryableError, VendorHttpError } from "../src/errors.ts";
import { ElevenLabsProvider } from "../src/speech/elevenlabs.ts";
import { FishAudioProvider } from "../src/speech/fish.ts";

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]);
const WAV = { data: new Uint8Array([0x52, 0x49, 0x46, 0x46]), contentType: "audio/wav", filename: "voice-message.wav" };

type Call = { url: string; init: RequestInit };

function fetchReturning(...responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) {
      throw new Error("unexpected request");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const headersOf = (call: Call | undefined) => new Headers(call?.init.headers);
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

describe("FishAudioProvider", () => {
  const options = { apiKey: "test-fish-key", ttsModel: "s3-pro", asrModel: "transcribe-2-pro" };

  it("asks /v1/tts for 44.1 kHz MP3 with the model in the model header", async () => {
    const { fetch, calls } = fetchReturning(new Response(MP3, { headers: { "content-type": "audio/mpeg" } }));
    const fish = new FishAudioProvider({ ...options, voiceId: "voice-123", fetch });
    const clip = await fish.synthesize("Hello there.");
    expect(clip).toEqual({ data: MP3, contentType: "audio/mpeg", filename: "speech.mp3" });
    expect(calls[0]?.url).toBe("https://api.fish.audio/v1/tts");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = headersOf(calls[0]);
    expect(headers.get("authorization")).toBe("Bearer test-fish-key");
    expect(headers.get("model")).toBe("s3-pro");
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      text: "Hello there.",
      reference_id: "voice-123",
      format: "mp3",
      sample_rate: 44_100,
      mp3_bitrate: 128,
      normalize: true,
      latency: "normal",
    });
  });

  it("leaves out reference_id to use Fish Audio's default voice", async () => {
    const { fetch, calls } = fetchReturning(new Response(MP3));
    await new FishAudioProvider({ ...options, fetch }).synthesize("Hi");
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty("reference_id");
  });

  it("sends the recording to /v1/asr as multipart and cleans the transcript", async () => {
    const { fetch, calls } = fetchReturning(
      json({ text: "<|speaker:0|>Hello hello, can you hear me?", duration: 1.7 }),
    );
    const text = await new FishAudioProvider({ ...options, fetch }).transcribe(WAV);
    expect(text).toBe("Hello hello, can you hear me?");
    expect(calls[0]?.url).toBe("https://api.fish.audio/v1/asr");
    expect(headersOf(calls[0]).get("model")).toBe("transcribe-2-pro");
    const form = calls[0]?.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const audio = form.get("audio") as File;
    expect(audio.name).toBe("voice-message.wav");
    expect(audio.type).toBe("audio/wav");
    expect(form.get("ignore_timestamps")).toBe("true");
    expect(form.get("diarize")).toBe("false");
    expect(form.get("tag_audio_events")).toBe("false");
  });

  it("reports Fish Audio's error message without retrying a client error", async () => {
    const { fetch, calls } = fetchReturning(json({ status: 402, message: "Insufficient balance" }, 402));
    const error = await new FishAudioProvider({ ...options, fetch }).synthesize("Hi").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VendorHttpError);
    expect((error as VendorHttpError).status).toBe(402);
    expect((error as VendorHttpError).message).toBe("Fish Audio returned HTTP 402: Insufficient balance");
    expect(calls).toHaveLength(1);
  });

  it("tries once more on a 503 or a network error", async () => {
    const first = fetchReturning(json({ status: 503, message: "busy" }, 503), new Response(MP3));
    await expect(new FishAudioProvider({ ...options, fetch: first.fetch }).synthesize("Hi")).resolves.toMatchObject({
      data: MP3,
    });
    expect(first.calls).toHaveLength(2);

    const second = fetchReturning(new TypeError("fetch failed"), new TypeError("fetch failed"));
    await expect(new FishAudioProvider({ ...options, fetch: second.fetch }).synthesize("Hi")).rejects.toBeInstanceOf(
      RetryableError,
    );
  }, 10_000);

  it("rejects an empty audio response", async () => {
    const { fetch } = fetchReturning(new Response(new Uint8Array()));
    await expect(new FishAudioProvider({ ...options, fetch }).synthesize("Hi")).rejects.toThrow(/no audio/);
  });
});

describe("ElevenLabsProvider", () => {
  const options = {
    apiKey: "test-eleven-key",
    voiceId: "JBFqnCBsd6RMkjVDRZzb",
    ttsModel: "eleven_multilingual_v2",
    sttModel: "scribe_v3",
  };

  it("calls /v1/text-to-speech/{voice_id} for 44.1 kHz MP3", async () => {
    const { fetch, calls } = fetchReturning(new Response(MP3, { headers: { "content-type": "audio/mpeg" } }));
    const clip = await new ElevenLabsProvider({ ...options, fetch }).synthesize("Hello there.");
    expect(clip.data).toEqual(MP3);
    expect(calls[0]?.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128",
    );
    expect(headersOf(calls[0]).get("xi-api-key")).toBe("test-eleven-key");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      text: "Hello there.",
      model_id: "eleven_multilingual_v2",
    });
  });

  it("sends the recording to /v1/speech-to-text with the model ID", async () => {
    const { fetch, calls } = fetchReturning(
      json({ language_code: "eng", text: "Hello hello, can you hear me?", words: [] }),
    );
    await expect(new ElevenLabsProvider({ ...options, fetch }).transcribe(WAV)).resolves.toBe(
      "Hello hello, can you hear me?",
    );
    expect(calls[0]?.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    const form = calls[0]?.init.body as FormData;
    expect(form.get("model_id")).toBe("scribe_v3");
    expect((form.get("file") as File).name).toBe("voice-message.wav");
  });

  it("surfaces a missing key permission", async () => {
    const body = {
      detail: {
        type: "authentication_error",
        code: "unauthorized",
        status: "missing_permissions",
        message: "The API key you used is missing the permission text_to_speech to execute this operation.",
      },
    };
    const { fetch } = fetchReturning(json(body, 401));
    await expect(new ElevenLabsProvider({ ...options, fetch }).synthesize("Hi")).rejects.toThrow(
      "ElevenLabs returned HTTP 401: The API key you used is missing the permission text_to_speech",
    );
  });
});
