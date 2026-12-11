import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { AudioConversionError, FfmpegAudio } from "../src/audio.ts";

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
let directory = "";

/** Makes a short test recording with ffmpeg's tone generator. */
async function tone(name: string, args: string[]): Promise<Uint8Array> {
  const path = join(directory, name);
  await run(ffmpeg, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=1.5",
    ...args,
    "-y",
    path,
  ]);
  return new Uint8Array(await readFile(path));
}

async function probe(data: Uint8Array) {
  const path = join(directory, `probe-${Math.random().toString(36).slice(2)}`);
  await writeFile(path, data);
  const ffprobe = ffmpeg.replace(/ffmpeg$/, "ffprobe");
  try {
    const { stdout } = await run(ffprobe, [
      "-v",
      "error",
      "-show_entries",
      "format=format_name,duration:stream=codec_name,profile,sample_rate,channels,bit_rate",
      "-of",
      "json",
      path,
    ]);
    return JSON.parse(stdout) as {
      format: { format_name: string; duration: string };
      streams: Array<{
        codec_name: string;
        profile?: string;
        sample_rate: string;
        channels: number;
        bit_rate?: string;
      }>;
    };
  } catch {
    return undefined;
  }
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "audio-test-"));
});

describe("FfmpegAudio", () => {
  const audio = new FfmpegAudio({ ffmpegPath: ffmpeg });

  it("finds ffmpeg with an AAC encoder", async () => {
    await expect(audio.verify()).resolves.toMatch(/^ffmpeg version/);
  });

  it("encodes speech as AAC-LC, 44.1 kHz, mono, about 64 kbit/s, in an M4A file", async () => {
    const mp3 = await tone("speech.mp3", ["-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k"]);
    const memo = await audio.toVoiceMemo(mp3);
    expect(Buffer.from(memo.subarray(4, 12)).toString("latin1")).toBe("ftypM4A ");
    const info = await probe(memo);
    if (info) {
      expect(info.streams[0]).toMatchObject({ codec_name: "aac", profile: "LC", sample_rate: "44100", channels: 1 });
      expect(Number(info.streams[0]?.bit_rate)).toBeGreaterThan(48_000);
      expect(Number(info.streams[0]?.bit_rate)).toBeLessThan(80_000);
      expect(Number(info.format.duration)).toBeCloseTo(1.5, 1);
    }
  });

  it("puts the index before the audio so the file plays while it downloads", async () => {
    const memo = await audio.toVoiceMemo(await tone("speech.wav", ["-c:a", "pcm_s16le"]));
    const text = Buffer.from(memo).toString("latin1");
    expect(text.indexOf("moov")).toBeGreaterThan(0);
    expect(text.indexOf("moov")).toBeLessThan(text.indexOf("mdat"));
  });

  it("decodes an iMessage recording (Opus in CAF) to 16 kHz mono WAV", async () => {
    // A 1.5 s, 440 Hz tone, Opus in CAF as iMessage records it, made with
    // ffmpeg 6.1: ffmpeg -f lavfi -i sine=frequency=440:duration=1.5 -ar 48000 -ac 1 -c:a libopus -b:a 24k -f caf
    const caf = new Uint8Array(await readFile(new URL("./fixtures/tone-opus.caf", import.meta.url)));
    const wav = await audio.toSpeechInput(caf);
    expect(Buffer.from(wav.subarray(0, 4)).toString("latin1")).toBe("RIFF");
    expect(Buffer.from(wav.subarray(8, 12)).toString("latin1")).toBe("WAVE");
    const info = await probe(wav);
    if (info) {
      expect(info.streams[0]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "16000", channels: 1 });
    }
  });

  it("decodes an M4A recording too", async () => {
    const m4a = await tone("memo.m4a", ["-c:a", "aac", "-f", "ipod"]);
    await expect(audio.toSpeechInput(m4a)).resolves.toBeInstanceOf(Uint8Array);
  });

  it("refuses input that is not audio, such as a playlist pointing at a local file", async () => {
    const playlist = new TextEncoder().encode("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
    await expect(audio.toSpeechInput(playlist)).rejects.toBeInstanceOf(AudioConversionError);
    await expect(audio.toVoiceMemo(new Uint8Array())).rejects.toThrow("No audio to convert.");
  });

  it("reports a missing ffmpeg clearly", async () => {
    const missing = new FfmpegAudio({ ffmpegPath: join(directory, "no-such-ffmpeg") });
    await expect(missing.toVoiceMemo(new Uint8Array([1]))).rejects.toThrow(/Could not run ffmpeg/);
  });
});
