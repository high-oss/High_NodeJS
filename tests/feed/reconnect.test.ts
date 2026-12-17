// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeedChannel } from '../../src/feed/channels.js';
import { HighFeed } from '../../src/feed/feed.js';
import type { QuoteTickEvent } from '../../src/feed/models.js';
import { type FeedTestServer, startFeedServer, waitUntil } from './server.js';

let server: FeedTestServer | undefined;
let feed: HighFeed | undefined;

afterEach(async () => {
  await feed?.close();
  await server?.close();
  server = undefined;
  feed = undefined;
});

describe('reconnect on transport failure', () => {
  it('re-authenticates, restores channel modes and every subscription, then reports connected', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    const events: string[] = [];
    feed.on('connected', () => events.push('connected'));
    feed.on('disconnected', () => events.push('disconnected'));
    feed.on('reconnecting', () => events.push('reconnecting'));

    await feed.connect();
    await feed.subscribeQuotes(['NSE@15563', 'NSE@22']);
    await feed.subscribeQuotes(['NSE@22'], 'lite');
    await feed.subscribeDepth(['NSE@15563']);
    await feed.subscribeIndices(['NSE@26000'], 'full');

    server.sockets[0]!.terminate();
    await waitUntil(() => events.filter((e) => e === 'connected').length === 2);

    expect(events).toEqual(['connected', 'disconnected', 'reconnecting', 'connected']);
    const second = server.sockets[1]!;
    expect(second.requests[0]).toMatchObject({ type: 'cn', token: 'tok' });
    expect(second.requests.find((r) => r.type === 'mode')!.channels).toEqual([2, 5]);
    expect(second.requests.filter((r) => r.type === 'sub').map((r) => [r.channel, r.topics.join('&')])).toEqual([
      [FeedChannel.LITE, 'sf|nse_cm|22'],
      [FeedChannel.FULL, 'sf|nse_cm|15563&sf|nse_cm|22'],
      [FeedChannel.DEPTH, 'dp|nse_cm|15563'],
      [FeedChannel.INDEX_FULL, 'if|nse_cm|Nifty 50'],
    ]);
  }, 10_000);

  it('starts again from a fresh snapshot after reconnecting', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    const quotes: QuoteTickEvent[] = [];
    feed.on('quote', (e) => quotes.push(e));
    await feed.connect();
    await feed.subscribeQuotes(['NSE@15563']);
    server.sockets[0]!.snapshot('sf|nse_cm|15563', { ltp: 100, v: 5 });
    await waitUntil(() => quotes.length === 1);

    const reconnected = new Promise<void>((resolve) => feed!.once('connected', () => resolve()));
    server.sockets[0]!.terminate();
    await reconnected;
    server.sockets[1]!.snapshot('sf|nse_cm|15563', { ltp: 200 });
    await waitUntil(() => quotes.length === 2);

    expect(quotes[1]!.data.lastTradedPrice).toBe('2.00');
    expect(quotes[1]!.data.volume).toBeUndefined();
  }, 10_000);

  it('keeps backing off when accepted connections are dropped, until one lasts', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    const delays: number[] = [];
    let connected = 0;
    feed.on('connected', () => (connected += 1));
    feed.on('reconnecting', ({ delayMs }) => delays.push(delayMs));
    await feed.connect();

    for (let i = 0; i < 3; i += 1) {
      server.sockets[i]!.terminate();
      await waitUntil(() => connected === i + 2, 5_000);
    }
    expect(delays).toEqual([500, 1000, 2000]);

    const later = Date.now() + 30_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    server.sockets[3]!.terminate();
    await waitUntil(() => delays.length === 4);
    clock.mockRestore();
    expect(delays[3]).toBe(500);
  }, 15_000);

  it('does not reconnect after close()', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    await feed.connect();
    await feed.close();
    await new Promise((resolve) => setTimeout(resolve, 700));

    expect(server.sockets).toHaveLength(1);
    await expect(feed.connect()).rejects.toThrow(/closed/);
  });
});

describe('the async iterator of a feed nobody iterates', () => {
  it('keeps only the newest ticks', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
    let count = 0;
    feed.on('quote', () => (count += 1));
    await feed.connect();
    await feed.subscribeQuotes(['NSE@1']);
    server.sockets[0]!.snapshot('sf|nse_cm|1', { ltp: 1 });
    for (let i = 2; i <= 10_050; i += 1) server.sockets[0]!.update('sf|nse_cm|1', { ltp: i });
    await waitUntil(() => count === 10_050, 20_000);
    await feed.close();

    const prices: string[] = [];
    for await (const tick of feed) {
      if (tick.kind === 'quote') prices.push(tick.data.lastTradedPrice!);
    }
    expect(prices).toHaveLength(10_000);
    expect(prices[0]).toBe('0.51');
    expect(prices.at(-1)).toBe('100.50');
  }, 30_000);
});

describe('independent connections', () => {
  it('keeps two feeds in one process apart', async () => {
    server = await startFeedServer();
    feed = new HighFeed({ accessToken: 'one', wsBaseUrl: server.wsBaseUrl });
    const other = new HighFeed({ accessToken: 'two', wsBaseUrl: server.wsBaseUrl });
    const first: string[] = [];
    const second: string[] = [];
    feed.on('quote', (e) => first.push(e.scripKey));
    other.on('quote', (e) => second.push(e.scripKey));
    await feed.connect();
    await other.connect();
    await feed.subscribeQuotes(['NSE@1']);
    await other.subscribeQuotes(['NSE@2']);

    server.sockets[0]!.snapshot('sf|nse_cm|1', { ltp: 1 });
    server.sockets[1]!.snapshot('sf|nse_cm|2', { ltp: 2 });
    await waitUntil(() => first.length === 1 && second.length === 1);

    expect([first, second]).toEqual([['NSE@1'], ['NSE@2']]);
    expect(server.sockets.map((s) => s.requests[0]!.token)).toEqual(['one', 'two']);
    await other.close();
  });
});
