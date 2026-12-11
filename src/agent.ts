import { ApiError, type Photon, TransportError } from "@photon-ai/api";
import { type Allowlist, maskHandle } from "./allowlist.ts";
import type { AudioConverter } from "./audio.ts";
import { RetryableError } from "./errors.ts";
import type { HistoryStore, Turn } from "./history.ts";
import type { ReplyModel } from "./llm.ts";
import type { Logger } from "./log.ts";
import type { PhotonEvent } from "./photon/stream.ts";
import { buildMessages, type Inbound, userContent } from "./prompt.ts";
import { capLength, clampInbound, toSpeakable } from "./speakable.ts";
import type { SpeechProvider } from "./speech/provider.ts";

export type PhotonProjects = Pick<
  Photon["projects"],
  "sendMessage" | "uploadAttachment" | "getAttachment" | "downloadAttachment" | "getUser"
>;

export const REPLIES = {
  unsupported:
    "I can listen to voice messages and read texts. Send me one of those and I'll answer with a voice message.",
  unheard: "I couldn't make out that voice message. Could you try again, or type it?",
  unavailable: "Sorry, I can't answer right now. Please try again in a minute.",
} as const;

/** Content types that need no answer: tapbacks, read receipts, typing and Space updates. */
const SILENT_TYPES = new Set([
  "reaction",
  "message.read",
  "message.delete",
  "typing",
  "space.typing.update",
  "space.background.update",
  "space.profile.share",
  "profile",
  "poll.vote",
]);

export type Outcome = "ignored" | "not-allowed" | "voice" | "text" | "duplicate" | "failed";

interface InboundMessage {
  id: string;
  platform: string;
  senderKind: string;
  senderId: string | undefined;
  senderHandle: string | undefined;
  agentId: string | undefined;
  spaceId: string;
  spaceKind: string | undefined;
  content: Record<string, unknown>;
}

type Extracted =
  | { kind: "text"; text: string }
  | { kind: "voice"; attachmentId: string; transcript: string | undefined }
  | { kind: "unsupported"; type: string }
  | { kind: "silent"; type: string };

export interface AgentOptions {
  projectId: string;
  photon: PhotonProjects;
  allowlist: Allowlist;
  speech: SpeechProvider;
  audio: AudioConverter;
  model: ReplyModel;
  history: HistoryStore;
  log: Logger;
  replyMaxChars: number;
  ownerInstructions?: string | undefined;
  maxInboundChars?: number;
  maxInboundAudioBytes?: number;
  now?: () => number;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

function readMessage(value: unknown): InboundMessage | undefined {
  const message = record(value);
  const sentBy = record(message?.sentBy);
  const space = record(message?.space);
  const content = record(message?.content);
  const id = text(message?.id);
  const spaceId = text(space?.id);
  if (!(message && sentBy && content && id && spaceId)) {
    return undefined;
  }
  return {
    id,
    platform: text(message.platform) ?? "",
    senderKind: text(sentBy.kind) ?? "",
    senderId: text(sentBy.id),
    senderHandle: text(sentBy.handle),
    agentId: text(record(message.receivedBy)?.id),
    spaceId,
    spaceKind: text(space?.kind),
    content,
  };
}

function voiceOf(part: Record<string, unknown>): Extracted | undefined {
  const attachmentId = text(part.attachmentId);
  if (!attachmentId) {
    return undefined;
  }
  const transcript = text(record(record(part.metadata)?.voice)?.transcript)?.trim();
  return { kind: "voice", attachmentId, transcript: transcript || undefined };
}

export function extractContent(content: Record<string, unknown>): Extracted {
  const type = text(content.type) ?? "unknown";
  if (type === "text") {
    return { kind: "text", text: text(content.text) ?? "" };
  }
  if (type === "voice") {
    return voiceOf(content) ?? { kind: "unsupported", type };
  }
  if (type === "group" && Array.isArray(content.parts)) {
    const parts = content.parts.map(record).filter((part) => part !== undefined);
    for (const part of parts) {
      if (part.type === "voice") {
        const voice = voiceOf(part);
        if (voice) {
          return voice;
        }
      }
    }
    const texts = parts.filter((part) => part.type === "text").map((part) => text(part.text) ?? "");
    if (texts.some((value) => value.trim() !== "")) {
      return { kind: "text", text: texts.join("\n") };
    }
    return { kind: "unsupported", type };
  }
  return SILENT_TYPES.has(type) ? { kind: "silent", type } : { kind: "unsupported", type };
}

function problemCode(error: ApiError): string | undefined {
  return text(record(error.body)?.code);
}

function isKeyReused(error: unknown): boolean {
  return error instanceof ApiError && error.status === 422 && problemCode(error) === "IDEMPOTENCY_KEY_REUSED";
}

function isTransient(error: unknown): boolean {
  if (error instanceof TransportError || error instanceof RetryableError) {
    return true;
  }
  if (error instanceof ApiError) {
    return (
      error.status === 408 ||
      error.status === 429 ||
      error.status >= 500 ||
      (error.status === 409 && problemCode(error) === "IDEMPOTENCY_REQUEST_IN_PROGRESS")
    );
  }
  return false;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Answers one person's iMessage with a voice message. Each handled event
 * either sends exactly one reply, keyed by the inbound message ID, or sends
 * nothing.
 */
export class VoiceMemoAgent {
  readonly #options: AgentOptions;
  readonly #maxInboundChars: number;
  readonly #maxInboundAudioBytes: number;
  readonly #now: () => number;

  constructor(options: AgentOptions) {
    this.#options = options;
    this.#maxInboundChars = options.maxInboundChars ?? 4000;
    this.#maxInboundAudioBytes = options.maxInboundAudioBytes ?? 25 * 1024 * 1024;
    this.#now = options.now ?? Date.now;
  }

  async handle(event: PhotonEvent): Promise<Outcome> {
    const { log, allowlist } = this.#options;
    if (event.type !== "message.received") {
      return "ignored";
    }
    const message = readMessage(event.data?.object);
    if (!message) {
      log.warn("skipping a message event it could not read", { eventId: event.id });
      return "ignored";
    }
    if (message.platform !== "imessage" || message.senderKind !== "human") {
      return "ignored";
    }
    const handle = message.senderHandle ?? (await this.#lookupHandle(message.senderId));
    if (!allowlist.allows(handle)) {
      log.info("ignored a message from a sender outside the allowlist", {
        messageId: message.id,
        sender: maskHandle(handle),
      });
      return "not-allowed";
    }
    if (message.spaceKind !== undefined && message.spaceKind !== "direct") {
      log.info("ignored a message outside a direct conversation", { messageId: message.id, space: message.spaceKind });
      return "ignored";
    }
    if (!message.agentId) {
      log.warn("ignored a message with no receiving agent", { messageId: message.id });
      return "ignored";
    }
    return this.#answer(message);
  }

  async #lookupHandle(userId: string | undefined): Promise<string | undefined> {
    if (!userId) {
      return undefined;
    }
    try {
      const user = await this.#options.photon.getUser({ path: { id: this.#options.projectId, userId } });
      return text((user as { handle?: unknown }).handle);
    } catch (error) {
      if (isTransient(error)) {
        throw new RetryableError("Could not look up the sender", { cause: error });
      }
      return undefined;
    }
  }

  async #answer(message: InboundMessage): Promise<Outcome> {
    const { log } = this.#options;
    const started = this.#now();
    const content = extractContent(message.content);
    if (content.kind === "silent") {
      return "ignored";
    }
    if (content.kind === "unsupported") {
      log.info("received content it cannot answer", { messageId: message.id, type: content.type });
      return this.#sendText(message, REPLIES.unsupported);
    }
    await this.#typing(message);

    let inbound: Inbound;
    if (content.kind === "text") {
      const clean = clampInbound(content.text, this.#maxInboundChars);
      if (clean === "") {
        return "ignored";
      }
      inbound = { text: clean, source: "text" };
    } else {
      const transcript = content.transcript ?? (await this.#transcribe(message, content.attachmentId));
      if (transcript === undefined) {
        return this.#sendText(message, REPLIES.unheard);
      }
      log.info("read a voice message", {
        messageId: message.id,
        transcript: content.transcript ? "from the sender's phone" : `speech-to-text (${this.#options.speech.name})`,
      });
      inbound = { text: clampInbound(transcript, this.#maxInboundChars), source: "voice" };
    }

    const reply = await this.#compose(message, inbound);
    if (reply === undefined) {
      return this.#sendText(message, REPLIES.unavailable);
    }
    const outcome = await this.#sendVoice(message, reply);
    if (outcome === "voice" || outcome === "text") {
      await this.#remember(message, [
        { role: "user", content: userContent(inbound) },
        { role: "assistant", content: reply },
      ]);
      log.info("answered", { messageId: message.id, as: outcome, chars: reply.length, ms: this.#now() - started });
    }
    return outcome;
  }

  async #typing(message: InboundMessage): Promise<void> {
    try {
      await this.#options.photon.sendMessage(
        {
          path: { id: this.#options.projectId },
          body: {
            spaceId: message.spaceId,
            senderId: message.agentId ?? "",
            content: { type: "typing", active: true },
          },
        },
        { signal: AbortSignal.timeout(5000) },
      );
    } catch (error) {
      this.#options.log.debug("could not show the typing indicator", { messageId: message.id, error });
    }
  }

  async #transcribe(message: InboundMessage, attachmentId: string): Promise<string | undefined> {
    const { photon, projectId, audio, speech, log } = this.#options;
    let recording: Uint8Array;
    try {
      const info = await photon.getAttachment({ path: { id: projectId, attachmentId } });
      if (info.sizeBytes > this.#maxInboundAudioBytes || !info.contentType.startsWith("audio/")) {
        log.warn("voice message attachment is too large or not audio", {
          messageId: message.id,
          contentType: info.contentType,
          sizeBytes: info.sizeBytes,
        });
        return undefined;
      }
      const blob = await photon.downloadAttachment({ path: { id: projectId, attachmentId } });
      recording = new Uint8Array(await blob.arrayBuffer());
    } catch (error) {
      if (isTransient(error)) {
        throw new RetryableError("Could not download the voice message", { cause: error });
      }
      log.warn("could not download the voice message", { messageId: message.id, error });
      return undefined;
    }
    try {
      const wav = await audio.toSpeechInput(recording);
      const transcript = await speech.transcribe({
        data: wav,
        contentType: "audio/wav",
        filename: "voice-message.wav",
      });
      return transcript.trim() === "" ? undefined : transcript;
    } catch (error) {
      log.warn("speech-to-text failed", { messageId: message.id, provider: speech.name, error });
      return undefined;
    }
  }

  async #compose(message: InboundMessage, inbound: Inbound): Promise<string | undefined> {
    const { history, model, log, replyMaxChars, ownerInstructions } = this.#options;
    let turns: Turn[] = [];
    try {
      turns = await history.load(message.spaceId);
    } catch (error) {
      log.warn("could not read the conversation history", { messageId: message.id, error });
    }
    try {
      const raw = await model.reply(
        buildMessages({ maxChars: replyMaxChars, ownerInstructions, history: turns, inbound }),
      );
      const reply = capLength(toSpeakable(raw), replyMaxChars);
      return reply === "" ? undefined : reply;
    } catch (error) {
      log.error("the model gave no reply", { messageId: message.id, error });
      return undefined;
    }
  }

  async #sendVoice(message: InboundMessage, reply: string): Promise<Outcome> {
    const { photon, projectId, audio, speech, log } = this.#options;
    try {
      const speechAudio = await speech.synthesize(reply);
      const memo = await audio.toVoiceMemo(speechAudio.data);
      const attachment = await photon.uploadAttachment({
        path: { id: projectId },
        body: new File([memo], "voice-message.m4a", { type: "audio/mp4" }),
      });
      await this.#send(message, { type: "voice", attachmentId: attachment.id });
      return "voice";
    } catch (error) {
      if (isKeyReused(error)) {
        log.info("this message was already answered", { messageId: message.id });
        return "duplicate";
      }
      log.warn("voice reply failed; answering in text", { messageId: message.id, provider: speech.name, error });
    }
    return this.#sendText(message, reply);
  }

  async #sendText(message: InboundMessage, reply: string): Promise<Outcome> {
    try {
      await this.#send(message, { type: "text", format: "plain", text: reply });
      return "text";
    } catch (error) {
      if (isKeyReused(error)) {
        this.#options.log.info("this message was already answered", { messageId: message.id });
        return "duplicate";
      }
      if (isTransient(error)) {
        throw new RetryableError("Could not send the reply", { cause: error });
      }
      this.#options.log.error("could not send the reply", { messageId: message.id, error });
      return "failed";
    }
  }

  async #send(
    message: InboundMessage,
    content: { type: "voice"; attachmentId: string } | { type: "text"; format: "plain"; text: string },
  ): Promise<void> {
    const { photon, projectId } = this.#options;
    const input = {
      path: { id: projectId },
      headers: { idempotencyKey: `reply:${message.id}` },
      body: { spaceId: message.spaceId, senderId: message.agentId ?? "", content },
    };
    for (let attempt = 1; ; attempt += 1) {
      try {
        await photon.sendMessage(input);
        return;
      } catch (error) {
        const notReady =
          error instanceof ApiError && error.status === 409 && problemCode(error) === "ATTACHMENT_NOT_READY";
        if (!notReady || attempt >= 3) {
          throw error;
        }
        const retryAfter = Number(error.headers.get("retry-after"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 5) * 1000 : 2000);
      }
    }
  }

  async #remember(message: InboundMessage, turns: Turn[]): Promise<void> {
    try {
      await this.#options.history.append(message.spaceId, turns);
    } catch (error) {
      this.#options.log.warn("could not save the conversation history", { messageId: message.id, error });
    }
  }
}
