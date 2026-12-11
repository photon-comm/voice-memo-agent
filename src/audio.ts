import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Demuxers ffmpeg may use on audio this agent receives or generates. */
const INPUT_FORMATS = [
  "caf",
  "mov",
  "mp4",
  "m4a",
  "3gp",
  "ogg",
  "wav",
  "mp3",
  "flac",
  "aac",
  "matroska",
  "webm",
  "amr",
];
const MAX_STDERR = 4000;

export class AudioConversionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AudioConversionError";
  }
}

export interface AudioConverter {
  /** Encodes speech as an iMessage-ready voice memo: AAC-LC in an M4A file, 44.1 kHz mono. */
  toVoiceMemo(input: Uint8Array): Promise<Uint8Array>;
  /** Decodes a received recording (such as Opus in CAF) to 16 kHz mono WAV for speech-to-text. */
  toSpeechInput(input: Uint8Array): Promise<Uint8Array>;
}

export interface FfmpegOptions {
  ffmpegPath?: string;
  timeoutMs?: number;
  /** Audio past this length is cut off. */
  maxSeconds?: number;
  bitrateKbps?: number;
}

/**
 * Runs ffmpeg on temporary files. Input is limited to known audio demuxers
 * and the local file protocol, so a crafted file cannot make ffmpeg open a
 * playlist, another file or a URL.
 */
export class FfmpegAudio implements AudioConverter {
  readonly #ffmpeg: string;
  readonly #timeoutMs: number;
  readonly #maxSeconds: number;
  readonly #bitrate: number;

  constructor(options: FfmpegOptions = {}) {
    this.#ffmpeg = options.ffmpegPath ?? "ffmpeg";
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#maxSeconds = options.maxSeconds ?? 600;
    this.#bitrate = options.bitrateKbps ?? 64;
  }

  toVoiceMemo(input: Uint8Array): Promise<Uint8Array> {
    return this.#convert(input, "voice.m4a", [
      "-map",
      "0:a:0",
      "-map_metadata",
      "-1",
      "-ac",
      "1",
      "-ar",
      "44100",
      "-c:a",
      "aac",
      "-b:a",
      `${this.#bitrate}k`,
      "-movflags",
      "+faststart",
      "-f",
      "ipod",
    ]);
  }

  toSpeechInput(input: Uint8Array): Promise<Uint8Array> {
    return this.#convert(input, "speech.wav", [
      "-map",
      "0:a:0",
      "-map_metadata",
      "-1",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      "-f",
      "wav",
    ]);
  }

  /** Checks that ffmpeg runs and can encode AAC. */
  async verify(): Promise<string> {
    const { stdout } = await this.#run(["-hide_banner", "-version"]);
    const encoders = await this.#run(["-hide_banner", "-encoders"]);
    if (!/\baac\b/.test(encoders.stdout)) {
      throw new AudioConversionError("This ffmpeg build has no AAC encoder.");
    }
    return stdout.split("\n")[0] ?? "ffmpeg";
  }

  async #convert(input: Uint8Array, outputName: string, outputArgs: string[]): Promise<Uint8Array> {
    if (input.byteLength === 0) {
      throw new AudioConversionError("No audio to convert.");
    }
    const directory = await mkdtemp(join(tmpdir(), "voice-memo-"));
    const inputPath = join(directory, "input");
    const outputPath = join(directory, outputName);
    try {
      await writeFile(inputPath, input, { mode: 0o600 });
      await this.#run([
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        INPUT_FORMATS.join(","),
        "-i",
        inputPath,
        "-t",
        String(this.#maxSeconds),
        "-vn",
        "-sn",
        "-dn",
        ...outputArgs,
        "-y",
        outputPath,
      ]);
      const output = await readFile(outputPath);
      if (output.byteLength === 0) {
        throw new AudioConversionError("ffmpeg wrote an empty file.");
      }
      return new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  #run(args: string[]): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(this.#ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        reject(new AudioConversionError("Could not start ffmpeg.", { cause: error }));
        return;
      }
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR) {
          stderr += chunk.toString();
        }
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
      }, this.#timeoutMs);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new AudioConversionError(`Could not run ffmpeg: ${error.message}`, { cause: error }));
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ stdout, stderr });
          return;
        }
        const reason = signal ? `was stopped by ${signal}` : `exited with code ${code}`;
        const detail = stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 500);
        reject(new AudioConversionError(`ffmpeg ${reason}${detail ? `: ${detail}` : ""}`));
      });
    });
  }
}
