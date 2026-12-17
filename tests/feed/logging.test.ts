// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from 'vitest';
import { HighFeed } from '../../src/feed/feed.js';
import { openVendorSession } from '../../src/feed/hypersync.js';
import type { LogSink } from '../../src/logger.js';
import { type FeedTestServer, startFeedServer, waitUntil } from './server.js';

let server: FeedTestServer | undefined;
let feed: HighFeed | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await feed?.close();
  await server?.close();
  server = undefined;
  feed = undefined;
});

const SECRET_TOKEN = 'super-secret-access-token-xyz';
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;

const spyOnConsole = () => CONSOLE_METHODS.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));

describe('credentials never reach the log', () => {
  it('never logs the access token, and prints nothing by itself', async () => {
    server = await startFeedServer();
    const lines: string[] = [];
    const record = (message: string, detail?: unknown) => {
      lines.push(detail === undefined ? message : `${message} ${JSON.stringify(detail)}`);
    };
    const sink: LogSink = { error: record, warn: record, info: record, debug: record };
    const console_ = spyOnConsole();

    feed = new HighFeed({ accessToken: SECRET_TOKEN, wsBaseUrl: server.wsBaseUrl, logLevel: 'debug', logSink: sink });
    await feed.connect();
    await feed.subscribeQuotes(['NSE@15563']);
    server.sockets[0]!.snapshot('sf|nse_cm|15563', { ltp: 1 });
    await new Promise((resolve) => feed!.once('quote', resolve));
    await feed.close();

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(SECRET_TOKEN);
    for (const spy of console_) expect(spy).not.toHaveBeenCalled();
  });

  it('swallows what the library prints when it refuses a request, which includes the request', async () => {
    server = await startFeedServer();
    const console_ = spyOnConsole();
    let opened = false;
    const session = openVendorSession(
      server.wsBaseUrl,
      { userAgent: 'test', handshakeTimeoutMs: 1000 },
      {
        onOpen: () => { opened = true; },
        onText: () => {}, onSystemMessage: () => {}, onActivity: () => {}, onSocketError: () => {}, onClose: () => {},
      },
    );
    await waitUntil(() => opened);

    expect(session.send({ type: 'nonsense', sessionid: SECRET_TOKEN })).toBe(false);
    for (const spy of console_) expect(spy).not.toHaveBeenCalled();
    await session.close();
  });
});
