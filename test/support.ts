import { ApiError } from "@photon-ai/api";
import { vi } from "vitest";
import type { PhotonProjects } from "../src/agent.ts";
import { createAllowlist } from "../src/allowlist.ts";
import type { AudioConverter } from "../src/audio.ts";
import type { HistoryStore, Turn } from "../src/history.ts";
import type { ChatMessage, ReplyModel } from "../src/llm.ts";
import type { Logger } from "../src/log.ts";
import type { PhotonEvent } from "../src/photon/stream.ts";
import type { AudioClip, SpeechProvider } from "../src/speech/provider.ts";

export const PROJECT_ID = "pho_prj_01aaaaaaaaaaaaaaaaaaaaaaaa";
export const AGENT_USER = "pho_usr_agent0000000000000000000";
export const OWNER_PHONE = "+14155550123";

export function messageEvent(
  overrides: {
    id?: string;
    content?: Record<string, unknown>;
    sentBy?: Record<string, unknown>;
    space?: Record<string, unknown>;
    receivedBy?: Record<string, unknown> | null;
    platform?: string;
    type?: string;
  } = {},
): PhotonEvent {
  const id = overrides.id ?? "pho_msg_inbound000000000000000001";
  return {
    id: `evt_${id}`,
    type: overrides.type ?? "message.received",
    data: {
      projectId: PROJECT_ID,
      object: {
        id,
        platform: overrides.platform ?? "imessage",
        status: "received",
        content: overrides.content ?? { type: "text", format: "plain", text: "What should I cook tonight?" },
        sentBy: overrides.sentBy ?? { id: "pho_usr_owner", kind: "human", handle: OWNER_PHONE },
        ...(overrides.receivedBy === null
          ? {}
          : { receivedBy: overrides.receivedBy ?? { id: AGENT_USER, kind: "agent", handle: "+16285550100" } }),
        space: overrides.space ?? { id: "pho_spc_direct", kind: "direct" },
      },
    },
  };
}

export function apiError(status: number, code?: string, headers: Record<string, string> = {}): ApiError {
  return new ApiError(code ?? `HTTP ${status}`, {
    status,
    headers: new Headers(headers),
    body: code ? { code, status } : {},
  });
}

export class MemoryHistory implements HistoryStore {
  readonly spaces = new Map<string, Turn[]>();

  load(spaceId: string): Promise<Turn[]> {
    return Promise.resolve([...(this.spaces.get(spaceId) ?? [])]);
  }

  append(spaceId: string, turns: Turn[]): Promise<void> {
    this.spaces.set(spaceId, [...(this.spaces.get(spaceId) ?? []), ...turns]);
    return Promise.resolve();
  }
}

export function fakes() {
  const photon = {
    sendMessage: vi.fn(async (_input: unknown, _options?: unknown) => ({ id: "pho_msg_reply" })),
    uploadAttachment: vi.fn(async (_input: { body: File }) => ({ id: "pho_att_voice" })),
    getAttachment: vi.fn(async (_input: unknown) => ({ contentType: "audio/x-caf", sizeBytes: 6911 })),
    downloadAttachment: vi.fn(
      async (_input: unknown) => new Blob([new Uint8Array([1, 2, 3])], { type: "audio/x-caf" }),
    ),
    getUser: vi.fn(async (_input: unknown) => ({ handle: OWNER_PHONE })),
  };
  const speech = {
    name: "fish" as const,
    synthesize: vi.fn(async (_text: string) => ({
      data: new Uint8Array([9, 9]),
      contentType: "audio/mpeg",
      filename: "speech.mp3",
    })),
    transcribe: vi.fn(async (_audio: AudioClip) => "Tell me a joke"),
  };
  const audio = {
    toVoiceMemo: vi.fn(async (_input: Uint8Array) => new Uint8Array([7, 7, 7])),
    toSpeechInput: vi.fn(async (_input: Uint8Array) => new Uint8Array([5, 5])),
  };
  const model = { reply: vi.fn(async (_messages: ChatMessage[]) => "How about a quick pasta with garlic and lemon?") };
  const log: Logger & { lines: Array<{ level: string; message: string }> } = {
    lines: [],
    debug(message) {
      this.lines.push({ level: "debug", message });
    },
    info(message) {
      this.lines.push({ level: "info", message });
    },
    warn(message) {
      this.lines.push({ level: "warn", message });
    },
    error(message) {
      this.lines.push({ level: "error", message });
    },
  };
  return {
    photon,
    speech,
    audio,
    model,
    log,
    history: new MemoryHistory(),
    allowlist: createAllowlist([OWNER_PHONE]),
    asProjects: () => photon as unknown as PhotonProjects,
    asSpeech: () => speech as SpeechProvider,
    asAudio: () => audio as AudioConverter,
    asModel: () => model as ReplyModel,
  };
}

/** The sendMessage calls that sent a reply (not the typing indicator). */
export function replies(photon: ReturnType<typeof fakes>["photon"]) {
  return photon.sendMessage.mock.calls
    .map(([input]) => input as { headers?: { idempotencyKey?: string }; body: { content: Record<string, unknown> } })
    .filter((input) => input.body.content.type !== "typing");
}
