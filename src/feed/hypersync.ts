// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * One connection on the vendored HyperSync library. This is the only module
 * that talks to it: the environment it runs in (socket, console, timers,
 * clock) is assembled here.
 */

import createHsLib from 'hypersync:hslibo';
import { WebSocket } from 'ws';

export interface VendorHandlers {
  readonly onOpen: () => void;
  /** JSON text decoded by the library. */
  readonly onText: (json: string) => void;
  readonly onSystemMessage: (name: string, json: string, code: number) => void;
  /** Any inbound frame, including ones the library consumes itself. */
  readonly onActivity: () => void;
  readonly onSocketError: (error: Error) => void;
  readonly onClose: (code: number, reason: string) => void;
}

export interface VendorSession {
  /** Hands a JSON request to the library. `false` when it refused to send it. */
  send(request: object): boolean;
  isOpen(): boolean;
  /** Stops the library refusing requests on its own per-connection count. */
  liftConnectionLimit(): void;
  /** Closes the socket and resolves once it is closed. */
  close(): Promise<void>;
  /** Drops the socket without a closing handshake. */
  terminate(): void;
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

/**
 * The library formats feed timestamps with the host's local-time getters.
 * Inside it, those read IST, so the strings do not depend on the machine's
 * time zone.
 */
class IstDate extends Date {
  private ist(): Date {
    return new Date(this.getTime() + IST_OFFSET_MS);
  }
  override getFullYear(): number { return this.ist().getUTCFullYear(); }
  override getMonth(): number { return this.ist().getUTCMonth(); }
  override getDate(): number { return this.ist().getUTCDate(); }
  override getHours(): number { return this.ist().getUTCHours(); }
  override getMinutes(): number { return this.ist().getUTCMinutes(); }
  override getSeconds(): number { return this.ist().getUTCSeconds(); }
}

export function openVendorSession(
  url: string,
  options: { userAgent: string; handshakeTimeoutMs: number },
  handlers: VendorHandlers,
): VendorSession {
  let socket: WebSocket | undefined;
  let refusals = 0;
  const timers = new Set<NodeJS.Timeout>();

  class FeedSocket extends WebSocket {
    constructor(address: string) {
      super(address, undefined, {
        headers: { 'user-agent': options.userAgent },
        handshakeTimeout: options.handshakeTimeoutMs,
      });
      socket = this;
      this.on('message', () => handlers.onActivity());
      this.on('error', (error) => handlers.onSocketError(error));
      this.on('close', (code, reason) => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        handlers.onClose(code, reason.toString('utf8'));
      });
    }
  }

  // The library prints request frames, the access token among them, when it
  // refuses one, so nothing it writes is kept or forwarded. `error` calls are
  // counted only, to notice a refused request.
  const silent = () => {};
  const vendorConsole = {
    log: silent, info: silent, warn: silent, debug: silent, trace: silent,
    error: () => { refusals += 1; },
  };

  // Unref'd and tracked: the library's heartbeat must not hold the process open.
  const tracked =
    (schedule: typeof setTimeout | typeof setInterval) =>
    (callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const timer = schedule(callback, ms, ...args);
      timer.unref();
      timers.add(timer);
      return timer;
    };

  const library = createHsLib({
    WebSocket: FeedSocket,
    console: vendorConsole,
    Date: IstDate,
    setTimeout: tracked(setTimeout),
    clearTimeout,
    setInterval: tracked(setInterval),
    clearInterval,
  });
  const client = library.HSWebSocket.getInstance();

  client.onOpen = handlers.onOpen;
  client.onClose = null;
  client.onError = null;
  client.onMessage = handlers.onText;
  client.onHsMessage = handlers.onSystemMessage;
  client.connect(url);

  return {
    send(request) {
      const before = refusals;
      client.send(JSON.stringify(request));
      return refusals === before;
    },
    isOpen: () => socket?.readyState === WebSocket.OPEN,
    // The library counts quote, depth and index topics separately, so one scrip
    // can count more than once, and it assumes 500 when the server declares no
    // limit. `HighFeed` enforces the limit by scrip key instead. The server's
    // declaration overwrites this setting, so call it after authenticating.
    liftConnectionLimit() {
      library.HSConfig.MAX_SCRIPS_PER_CONN = Number.POSITIVE_INFINITY;
    },
    close() {
      const current = socket;
      if (!current || current.readyState === WebSocket.CLOSED) return Promise.resolve();
      return new Promise<void>((resolve) => {
        current.once('close', () => resolve());
        if (current.readyState === WebSocket.OPEN) client.close();
        else if (current.readyState === WebSocket.CONNECTING) current.terminate();
      });
    },
    terminate: () => socket?.terminate(),
  };
}
