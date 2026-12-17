// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * The vendored HyperSync library as `scripts/hypersync-loader.mjs` exposes it.
 * Only the members the SDK uses are typed.
 */
declare module 'hypersync:hslibo' {
  export interface HsWebSocketClient {
    onOpen: (() => void) | null;
    onClose: (() => void) | null;
    onError: (() => void) | null;
    /** JSON text: acknowledgements, ticks and client messages. */
    onMessage: ((json: string) => void) | null;
    /** Exchange-wide system messages: market status, exchange notices. */
    onHsMessage: ((name: string, json: string, code: number) => void) | null;
    connect(url: string): void;
    /** Takes a JSON request. Refusals are reported on `console.error`, never thrown. */
    send(json: string): void;
    close(): void;
  }

  export default function createHsLib(env: Record<string, unknown>): {
    HSWebSocket: { getInstance(): HsWebSocketClient };
    /** The library's settings, per copy. */
    HSConfig: { MAX_SCRIPS_PER_CONN: number };
  };
}
