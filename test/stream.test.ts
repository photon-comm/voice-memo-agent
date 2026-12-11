import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryCursorStore } from "../src/cursor.ts";
import { RetryableError } from "../src/errors.ts";
import { silentLogger } from "../src/log.ts";
import {
  type DeliveryMeta,
  EVENTS_API_VERSION,
  type PhotonEvent,
  PhotonEventStream,
  type SocketLike,
} from "../src/photon/stream.ts";

type Listener = (...args: never[]) => void;
type Ack = (error: unknown, result?: unknown) => void;

/** Stands in for socket.io-client: records subscribes and lets a test play the server. */
class FakeSocket implements SocketLike {
  active = true;
  connected = false;
  readonly listeners = new Map<string, Listener[]>();
  readonly subscribes: Array<{ payload: { startSeq: number; apiVersion: string }; ack: Ack; timeoutMs: number }> = [];
  connects = 0;
  disconnects = 0;
  options: Record<string, unknown> = {};
  uri = "";

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  removeAllListeners(): this {
    this.listeners.clear();
    return this;
  }

  connect(): this {
    this.connects += 1;
    this.connected = true;
    this.fire("connect");
    return this;
  }

  disconnect(): this {
    this.disconnects += 1;
    if (this.connected) {
      this.connected = false;
      this.fire("disconnect", "io client disconnect");
    }
    return this;
  }

  timeout(timeoutMs: number) {
    return {
      emit: (_event: string, payload: unknown, ack: unknown) => {
        this.subscribes.push({
          payload: payload as { startSeq: number; apiVersion: string },
          ack: ack as Ack,
          timeoutMs,
        });
      },
    };
  }

  fire(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as (...values: unknown[]) => void)(...args);
    }
  }

  /** Answers the latest subscribe. */
  accept(startSeq: number): void {
    this.subscribes.at(-1)?.ack(null, { ok: true, startSeq, apiVersion: EVENTS_API_VERSION, connectionId: "conn" });
  }

  deliver(seq: number, id = `evt_${seq}`): void {
    this.fire("delivery", { id, type: "message.received" } satisfies PhotonEvent, { seq } satisfies DeliveryMeta);
  }

  serverDisconnect(): void {
    this.connected = false;
    this.fire("disconnect", "io server disconnect");
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(options: { cursor?: number; handle?: (event: PhotonEvent) => Promise<void> } = {}) {
  const socket = new FakeSocket();
  const cursor = new MemoryCursorStore(options.cursor ?? 0);
  const handled: string[] = [];
  const handle = vi.fn(
    options.handle ??
      (async (event: PhotonEvent) => {
        handled.push(String(event.id));
      }),
  );
  const stream = new PhotonEventStream({
    origin: "https://api.example.test",
    projectId: "pho_prj_01aaaaaaaaaaaaaaaaaaaaaaaa",
    apiKey: "test-key",
    cursor,
    handle,
    log: silentLogger,
    random: () => 0.5,
    connect: (uri, socketOptions) => {
      socket.uri = uri;
      socket.options = socketOptions as Record<string, unknown>;
      return socket;
    },
  });
  return { socket, cursor, handle, handled, stream };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PhotonEventStream", () => {
  it("connects the way Photon's docs describe", async () => {
    const { socket, stream } = setup();
    await stream.start();
    expect(socket.uri).toBe("https://api.example.test");
    expect(socket.options).toMatchObject({
      path: "/v1/projects/pho_prj_01aaaaaaaaaaaaaaaaaaaaaaaa/events/ws",
      transports: ["websocket"],
      extraHeaders: { Authorization: "Bearer test-key" },
      autoConnect: false,
    });
    expect(socket.subscribes[0]?.payload).toEqual({ startSeq: 0, apiVersion: "2026-07-01" });
    expect(socket.subscribes[0]?.timeoutMs).toBe(10_000);
  });

  it("saves the acknowledged cursor as the first cursor", async () => {
    const { socket, cursor, stream } = setup();
    await stream.start();
    socket.accept(1287);
    await flush();
    expect(cursor.current()).toBe(1287);
    expect(stream.isSubscribed()).toBe(true);
  });

  it("resumes from a saved cursor and never replaces it with the acknowledged one", async () => {
    const { socket, cursor, stream } = setup({ cursor: 42 });
    await stream.start();
    expect(socket.subscribes[0]?.payload.startSeq).toBe(42);
    socket.accept(1287);
    await flush();
    expect(cursor.current()).toBe(42);
  });

  it("handles deliveries one at a time and saves each cursor after its handler succeeds", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const { socket, cursor, stream } = setup({
      cursor: 10,
      handle: async (event) => {
        order.push(`start ${event.id}`);
        if (event.id === "evt_11") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        order.push(`end ${event.id}`);
      },
    });
    await stream.start();
    socket.accept(10);
    socket.deliver(11);
    socket.deliver(12);
    await flush();
    expect(order).toEqual(["start evt_11"]);
    expect(cursor.current()).toBe(10);
    release();
    await flush();
    expect(order).toEqual(["start evt_11", "end evt_11", "start evt_12", "end evt_12"]);
    expect(cursor.saved).toEqual([11, 12]);
  });

  it("skips an event it already handled when it is delivered again", async () => {
    const { socket, handled, stream } = setup({ cursor: 20 });
    await stream.start();
    socket.accept(20);
    socket.deliver(19);
    socket.deliver(20);
    socket.deliver(21);
    await flush();
    expect(handled).toEqual(["evt_21"]);
  });

  it("keeps the cursor of a failed event, drops the deliveries behind it and resubscribes from the cursor", async () => {
    let failures = 1;
    const handled: string[] = [];
    const { socket, cursor, stream } = setup({
      cursor: 5,
      handle: async (event) => {
        if (event.id === "evt_6" && failures > 0) {
          failures -= 1;
          throw new RetryableError("Photon is unavailable");
        }
        handled.push(String(event.id));
      },
    });
    await stream.start();
    socket.accept(5);
    socket.deliver(6);
    socket.deliver(7);
    await flush();
    expect(handled).toEqual([]);
    expect(cursor.current()).toBe(5);
    expect(socket.connected).toBe(false);

    await vi.advanceTimersByTimeAsync(2000);
    expect(socket.connects).toBe(2);
    expect(socket.subscribes.at(-1)?.payload).toEqual({ startSeq: 5, apiVersion: "2026-07-01" });

    socket.accept(5);
    socket.deliver(6);
    socket.deliver(7);
    await flush();
    expect(handled).toEqual(["evt_6", "evt_7"]);
    expect(cursor.current()).toBe(7);
  });

  it("backs off longer after each retryable failure of the same event", async () => {
    const { socket, stream } = setup({
      cursor: 1,
      handle: async () => {
        throw new RetryableError("still down");
      },
    });
    await stream.start();
    for (const delay of [2000, 4000, 8000]) {
      socket.accept(1);
      socket.deliver(2);
      await flush();
      const connects = socket.connects;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(socket.connects).toBe(connects);
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.connects).toBe(connects + 1);
    }
  });

  it("skips an event after it fails unexpectedly three times", async () => {
    const { socket, cursor, handle, stream } = setup({
      cursor: 1,
      handle: async () => {
        throw new TypeError("bug");
      },
    });
    await stream.start();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      socket.accept(1);
      socket.deliver(2);
      await flush();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(handle).toHaveBeenCalledTimes(3);
    expect(cursor.current()).toBe(2);
  });

  it("waits as long as a refused subscribe asks before trying again", async () => {
    const { socket, stream } = setup({ cursor: 3 });
    await stream.start();
    socket.subscribes[0]?.ack(null, { ok: false, error: { code: "upstream_unavailable", retryAfterMs: 15_000 } });
    expect(socket.connected).toBe(false);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(socket.connects).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.connects).toBe(2);
    expect(socket.subscribes.at(-1)?.payload.startSeq).toBe(3);
  });

  it("reconnects when a subscribe is never acknowledged", async () => {
    const { socket, stream } = setup({ cursor: 3 });
    await stream.start();
    socket.subscribes[0]?.ack(new Error("operation has timed out"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(socket.connects).toBe(2);
  });

  it("reconnects after the server closes the connection, which Socket.IO does not do by itself", async () => {
    const { socket, stream } = setup({ cursor: 8 });
    await stream.start();
    socket.accept(8);
    socket.serverDisconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(socket.connects).toBe(2);
    expect(socket.subscribes.at(-1)?.payload.startSeq).toBe(8);
  });

  it("ignores deliveries queued before a disconnect", async () => {
    let release: () => void = () => undefined;
    const handled: string[] = [];
    const { socket, stream } = setup({
      cursor: 1,
      handle: async (event) => {
        if (event.id === "evt_2") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        handled.push(String(event.id));
      },
    });
    await stream.start();
    socket.accept(1);
    socket.deliver(2);
    socket.deliver(3);
    await flush();
    socket.fire("disconnect", "transport close");
    release();
    await flush();
    expect(handled).toEqual(["evt_2"]);
  });

  it("waits for the event in progress when it stops", async () => {
    let release: () => void = () => undefined;
    const { socket, cursor, stream } = setup({
      cursor: 1,
      handle: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    await stream.start();
    socket.accept(1);
    socket.deliver(2);
    await flush();
    const stopped = stream.stop(5000);
    release();
    await expect(stopped).resolves.toBe(true);
    expect(cursor.current()).toBe(2);
    expect(socket.connected).toBe(false);
  });
});
