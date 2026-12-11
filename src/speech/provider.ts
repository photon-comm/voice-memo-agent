export type SpeechProviderName = "fish" | "elevenlabs";

export interface AudioClip {
  data: Uint8Array;
  /** Media type, such as audio/wav. */
  contentType: string;
  filename: string;
}

/** One vendor's text-to-speech and speech-to-text. */
export interface SpeechProvider {
  readonly name: SpeechProviderName;
  /** Speaks text and returns the audio the vendor produced (MP3). */
  synthesize(text: string): Promise<AudioClip>;
  /** Transcribes a recording and returns the text, which may be empty when nothing was said. */
  transcribe(audio: AudioClip): Promise<string>;
}

const SPEAKER_MARKER = /<\|speaker:\d+\|>/g;

export function cleanTranscript(text: string): string {
  return text.replace(SPEAKER_MARKER, " ").replace(/\s+/g, " ").trim();
}
