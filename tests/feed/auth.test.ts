// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { HighFeed } from '../../src/feed/feed.js';
import { HighFeedAuthError, HighFeedError } from '../../src/feed/errors.js';
import { type FeedTestServer, startFeedServer } from './server.js';

let server: FeedTestServer | undefined;
let feed: HighFeed | undefined;

afterEach(async () => {
  await feed?.close();
  await server?.close();
  server = undefined;
  feed = undefined;
});

describe('auth is a gate', () => {
  it('refuses to subscribe before connect() has resolved', async () => {
    server = await startFeedServer({ authDelayMs: 50 });
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    const connecting = feed.connect();
    await expect(feed.subscribeQuotes(['NSE@15563'])).rejects.toThrow(/not connected/i);
    await connecting;
  });

  it('sends the access token first, in the library\'s normal user mode', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    await feed.connect();
    await feed.subscribeQuotes(['NSE@15563']);

    const socket = server.sockets[0]!;
    expect(socket.requests[0]).toMatchObject({ type: 'cn', token: 'tok', userMode: 'N' });
    expect(socket.userAgent).toMatch(/high/i);
  });

  it('throws HighFeedAuthError on a rejected token and never retries', async () => {
    server = await startFeedServer({ auth: 'reject' });
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    let reconnecting = false;
    feed.on('reconnecting', () => {
      reconnecting = true;
    });

    const error = await feed.connect().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HighFeedAuthError);
    expect(error).toMatchObject({ stCode: 11001, msg: 'failed' });

    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(server.sockets).toHaveLength(1);
    expect(reconnecting).toBe(false);
  });

  it('does not retry a token rejected while reconnecting', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    const errors: Error[] = [];
    // Held subscriptions are what make reusing this feed unsafe.
    feed.on('error', (e) => errors.push(e));
    await feed.connect();
    await feed.subscribeQuotes(['NSE@1']);

    server.options.auth = 'reject';
    server.sockets[0]!.terminate();
    await new Promise((resolve) => setTimeout(resolve, 2000));

    expect(server.sockets).toHaveLength(2);
    expect(errors.filter((e) => e instanceof HighFeedAuthError)).toHaveLength(1);

    server.options.auth = 'ok';
    await expect(feed.connect()).rejects.toThrow(/cannot be reused/);
    expect(server.sockets).toHaveLength(2);
  });

  it('gives up on a server that never answers the auth request', async () => {
    server = await startFeedServer({ auth: 'silent' });
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl, timeoutMs: 200 });
    await expect(feed.connect()).rejects.toThrow(/did not answer/);
  });

  it('reports a socket that cannot be opened, and a malformed URL', async () => {
    server = await startFeedServer();
    const url = server.wsBaseUrl;
    await server.close();
    server = undefined;

    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: url });
    await expect(feed.connect()).rejects.toThrow(/Failed to open the datafeed socket/);
    await expect(new HighFeed({ accessToken: 'tok', wsBaseUrl: 'not a url' }).connect()).rejects.toThrow(HighFeedError);
  });
});
