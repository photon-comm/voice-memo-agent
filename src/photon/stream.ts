import { io, type ManagerOptions, type SocketOptions } from "socket.io-client";
import type { CursorStore } from "../cursor.ts";
import { RetryableError } from "../errors.ts";
import type { Logger } from "../log.ts";

/** The event contract this agent reads. Sent again on every subscribe. */
export const EVENTS_API_VERSION = "2026-07-01";

export interface PhotonEvent {
  id?: string;
  type?: string;
  data?: { object?: unknown; projectId?: string };
  [key: string]: unknown;
}

export interface DeliveryMeta {
  seq?: number;
  replyExpected?: boolean;
}

export type EventHandler = (event: PhotonEvent, meta: DeliveryMeta) => Promise<void>;

interface StreamError {
  code?: string;
  message?: string;
  fatal?: boolean;
  retryable?: boolean;
  retryAfterMs?: number;
}

interface SubscribeAck {
  ok?: boolean;
  startSeq?: unknown;
  apiVersion?: string;
  connectionId?: string;
  error?: StreamError;
}

/** The part of a socket.io-client Socket this stream uses. */
export interface SocketLike {
  readonly active: boolean;
  connect(): unknown;
  disconnect(): unknown;
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeAllListeners(): unknown;
  timeout(ms: number): { emit(event: string, ...args: unknown[]): unknown };
}

export type ConnectFn = (uri: string, options: Partial<ManagerOptions & SocketOptions>) => SocketLike;

export interface EventStreamOptions {
  origin: string;
  projectId: string;
  apiKey: string;
  cursor: CursorStore;
  handle: EventHandler;
  log: Logger;
  connect?: ConnectFn;
  subscribeTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** How often an event whose handler throws an unexpected error is tried before it is skipped. */
  maxUnexpectedAttempts?: number;
  /** Deliveries waiting in memory before the stream reconnects to shed them. */
  maxPending?: number;
  random?: () => number;
}

const defaultConnect: ConnectFn = (uri, options) => io(uri, options) as unknown as SocketLike;

/**
 * Reads a project's events from Photon's Socket.IO stream and hands them to
 * one handler, one at a time, in delivery order.
 *
 * It follows Photon's cursor rules: subscribe on every connect with the last
 * handled cursor, save a cursor only after its handler succeeds, and when a
 * handler fails, drop the deliveries queued behind it and subscribe again from
 * the saved cursor so the failed event arrives again.
 */
export class PhotonEventStream {
  readonly #options: Required<Omit<EventStreamOptions, "connect">> & { connect: ConnectFn };
  #socket: SocketLike | undefined;
  #generation = 0;
  #subscribed = false;
  #stopped = false;
  #pending = 0;
  #queue: Promise<void> = Promise.resolve();
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #connectFailures = 0;
  readonly #attempts = new Map<number, number>();

  constructor(options: EventStreamOptions) {
    this.#options = {
      connect: defaultConnect,
      subscribeTimeoutMs: 10_000,
      retryBaseMs: 2000,
      retryMaxMs: 60_000,
      maxUnexpectedAttempts: 3,
      maxPending: 128,
      random: Math.random,
      ...options,
    };
  }

  isSubscribed(): boolean {
    return this.#subscribed;
  }

  async start(): Promise<void> {
    const { cursor, log, origin, projectId, apiKey } = this.#options;
    const saved = await cursor.load();
    log.info("event stream starting", { cursor: saved, apiVersion: EVENTS_API_VERSION });
    const socket = this.#options.connect(origin, {
      path: `/v1/projects/${encodeURIComponent(projectId)}/events/ws`,
      addTrailingSlash: false,
      transports: ["websocket"],
      extraHeaders: { Authorization: `Bearer ${apiKey}` },
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30_000,
    });
    this.#socket = socket;
    socket.on("connect", () => this.#onConnect());
    socket.on("delivery", (event: PhotonEvent, meta: DeliveryMeta) => this.#onDelivery(event, meta));
    socket.on("delivery_error", (error: StreamError) => this.#onDeliveryError(error));
    socket.on("connect_error", (error: Error) => this.#onConnectError(error));
    socket.on("disconnect", (reason: string) => this.#onDisconnect(reason));
    socket.connect();
  }

  /** Stops reading and waits for the event in progress, up to timeoutMs. */
  async stop(timeoutMs = 20_000): Promise<boolean> {
    this.#stopped = true;
    this.#subscribed = false;
    clearTimeout(this.#reconnectTimer);
    this.#socket?.disconnect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([
      this.#queue.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    this.#socket?.removeAllListeners();
    return finished;
  }

  #backoff(attempt: number): number {
    const { retryBaseMs, retryMaxMs, random } = this.#options;
    const exponential = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.max(0, attempt - 1));
    return Math.round(exponential * (0.8 + 0.4 * random()));
  }

  #restart(delayMs: number, reason: string): void {
    if (this.#stopped || !this.#socket) {
      return;
    }
    this.#generation += 1;
    this.#subscribed = false;
    clearTimeout(this.#reconnectTimer);
    this.#options.log.warn("event stream reconnecting", { reason, inMs: delayMs });
    const socket = this.#socket;
    socket.disconnect();
    this.#reconnectTimer = setTimeout(() => {
      if (!this.#stopped) {
        socket.connect();
      }
    }, delayMs);
  }

  #onConnect(): void {
    if (this.#stopped || !this.#socket) {
      return;
    }
    this.#generation += 1;
    const generation = this.#generation;
    const { cursor, log, subscribeTimeoutMs } = this.#options;
    const startSeq = cursor.current();
    this.#socket
      .timeout(subscribeTimeoutMs)
      .emit(
        "subscribe",
        { startSeq, apiVersion: EVENTS_API_VERSION },
        (error: unknown, ack: SubscribeAck | undefined) => {
          if (generation !== this.#generation || this.#stopped) {
            return;
          }
          if (error) {
            this.#connectFailures += 1;
            this.#restart(this.#backoff(this.#connectFailures), "subscribe timed out");
            return;
          }
          if (!ack?.ok) {
            this.#onSubscribeRefused(ack?.error);
            return;
          }
          this.#connectFailures = 0;
          this.#subscribed = true;
          const acknowledged = typeof ack.startSeq === "number" ? ack.startSeq : 0;
          if (startSeq === 0 && acknowledged > 0) {
            this.#queue = this.#queue
              .then(() => cursor.save(acknowledged))
              .catch((saveError: unknown) => {
                log.error("could not save the initial cursor", { error: saveError });
              });
          }
          log.info("event stream subscribed", {
            from: startSeq,
            acknowledged,
            apiVersion: ack.apiVersion,
            connectionId: ack.connectionId,
          });
        },
      );
  }

  #onSubscribeRefused(error: StreamError | undefined): void {
    this.#connectFailures += 1;
    const code = error?.code ?? "unknown";
    if (typeof error?.retryAfterMs === "number" && error.retryAfterMs >= 0) {
      this.#restart(error.retryAfterMs, `subscribe refused (${code})`);
      return;
    }
    if (error?.retryable === false) {
      this.#options.log.error(
        "subscribe refused and not retryable; check the project ID, the API key and the API version",
        {
          code,
          detail: error.message,
        },
      );
      this.#restart(this.#options.retryMaxMs, `subscribe refused (${code})`);
      return;
    }
    this.#restart(this.#backoff(this.#connectFailures), `subscribe refused (${code})`);
  }

  #onDelivery(event: PhotonEvent, meta: DeliveryMeta): void {
    if (this.#stopped) {
      return;
    }
    const generation = this.#generation;
    this.#pending += 1;
    if (this.#pending > this.#options.maxPending) {
      this.#pending -= 1;
      this.#restart(this.#options.retryBaseMs, "too many deliveries waiting");
      return;
    }
    this.#queue = this.#queue
      .then(() => this.#process(generation, event ?? {}, meta ?? {}))
      .catch((error: unknown) => {
        this.#options.log.error("event stream step failed", { error });
        if (generation === this.#generation) {
          this.#restart(this.#backoff(1), "event stream step failed");
        }
      })
      .finally(() => {
        this.#pending -= 1;
      });
  }

  async #process(generation: number, event: PhotonEvent, meta: DeliveryMeta): Promise<void> {
    if (generation !== this.#generation || this.#stopped) {
      return;
    }
    const { cursor, handle, log, maxUnexpectedAttempts } = this.#options;
    const seq = typeof meta.seq === "number" && Number.isSafeInteger(meta.seq) ? meta.seq : undefined;
    if (seq !== undefined && seq <= cursor.current()) {
      log.debug("skipping an event already handled", { seq, eventId: event.id });
      return;
    }
    try {
      await handle(event, meta);
    } catch (error) {
      const key = seq ?? -1;
      const attempt = (this.#attempts.get(key) ?? 0) + 1;
      this.#attempts.set(key, attempt);
      if (error instanceof RetryableError) {
        log.warn("event failed; it will be delivered again", { seq, eventId: event.id, attempt, error });
        this.#restart(this.#backoff(attempt), "retrying a failed event");
        return;
      }
      if (attempt < maxUnexpectedAttempts) {
        log.error("event failed unexpectedly; it will be delivered again", {
          seq,
          eventId: event.id,
          attempt,
          error,
        });
        this.#restart(this.#backoff(attempt), "retrying a failed event");
        return;
      }
      log.error("event failed too many times; skipping it", { seq, eventId: event.id, attempt, error });
    }
    if (seq === undefined) {
      log.warn("delivery carried no cursor", { eventId: event.id });
      return;
    }
    await cursor.save(seq);
    this.#attempts.delete(seq);
    this.#attempts.delete(-1);
  }

  #onDeliveryError(error: StreamError): void {
    const { log } = this.#options;
    log.warn("event stream error", {
      code: error?.code,
      detail: error?.message,
      fatal: error?.fatal,
      retryable: error?.retryable,
    });
    if (error?.fatal && typeof error.retryAfterMs === "number" && error.retryAfterMs >= 0) {
      this.#restart(error.retryAfterMs, `server asked to wait (${error.code ?? "unknown"})`);
    }
  }

  #onConnectError(error: Error): void {
    if (this.#stopped || !this.#socket) {
      return;
    }
    this.#connectFailures += 1;
    this.#options.log.warn("event stream could not connect", {
      detail: error?.message,
      attempt: this.#connectFailures,
    });
    if (!this.#socket.active) {
      this.#restart(this.#backoff(this.#connectFailures), "connection refused");
    }
  }

  #onDisconnect(reason: string): void {
    this.#generation += 1;
    this.#subscribed = false;
    if (this.#stopped) {
      return;
    }
    this.#options.log.info("event stream disconnected", { reason });
    if (reason === "io server disconnect") {
      this.#connectFailures += 1;
      this.#restart(this.#backoff(this.#connectFailures), "server closed the connection");
    }
  }
}
