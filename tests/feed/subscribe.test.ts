// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { FeedExchange, FeedMode, ScripKey } from '../../src/feed/args.js';
import { FeedChannel } from '../../src/feed/channels.js';
import { HighFeedError } from '../../src/feed/errors.js';
import { HighFeed } from '../../src/feed/feed.js';
import type { IndexTickEvent, QuoteTickEvent } from '../../src/feed/models.js';
import { type FeedServerOptions, type FeedTestServer, type ServerSocket, startFeedServer, waitUntil } from './server.js';

let server: FeedTestServer | undefined;
let feed: HighFeed | undefined;

afterEach(async () => {
  await feed?.close();
  await server?.close();
  server = undefined;
  feed = undefined;
});

async function connect(options?: FeedServerOptions) {
  server = await startFeedServer(options);
  feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl });
  await feed.connect();
  const socket: ServerSocket = server.sockets[0]!;
  return { feed, socket };
}

/** Requests other than auth and the channel-mode switch. */
const sent = (socket: ServerSocket) => socket.requests.filter((r) => r.type !== 'cn' && r.type !== 'mode');
const sentAs = (socket: ServerSocket) => sent(socket).map((r) => [r.type, r.topics.join('&'), r.channel]);

describe('predefined channels', () => {
  it('switches channels 2 and 5 to full mode on connect', async () => {
    const { socket } = await connect();
    await waitUntil(() => socket.requests.some((r) => r.type === 'mode'));
    expect(socket.requests.find((r) => r.type === 'mode')!.channels).toEqual([2, 5]);
    expect(FeedChannel).toEqual({ LITE: 1, FULL: 2, DEPTH: 3, INDEX: 4, INDEX_FULL: 5 });
  });

  it('picks the channel from the kind and mode, quotes full and indices lite by default', async () => {
    const { feed, socket } = await connect();

    await feed.subscribeQuotes(['NSE@15563']);
    await feed.subscribeQuotes(['NSE@15563'], FeedMode.LITE);
    await feed.subscribeDepth(['NSE@15563']);
    await feed.subscribeIndices(['NSE@26000']);
    await feed.subscribeIndices(['NSE@26000'], FeedMode.FULL);

    expect(sentAs(socket)).toEqual([
      ['sub', 'sf|nse_cm|15563', FeedChannel.FULL],
      ['sub', 'sf|nse_cm|15563', FeedChannel.LITE],
      ['sub', 'dp|nse_cm|15563', FeedChannel.DEPTH],
      ['sub', 'if|nse_cm|Nifty 50', FeedChannel.INDEX],
      ['sub', 'if|nse_cm|Nifty 50', FeedChannel.INDEX_FULL],
    ]);
  });

  it('unsubscribing one mode leaves the other delivering, without its full-only fields', async () => {
    const { feed, socket } = await connect();
    const quotes: QuoteTickEvent[] = [];
    feed.on('quote', (e) => quotes.push(e));
    await feed.subscribeQuotes(['NSE@15563'], 'full');
    await feed.subscribeQuotes(['NSE@15563'], 'lite');
    socket.snapshot('sf|nse_cm|15563', { ltp: 100, v: 5 });
    await waitUntil(() => quotes.length === 1);

    await feed.unsubscribeQuotes(['NSE@15563'], 'full');
    socket.update('sf|nse_cm|15563', { ltp: 200 });
    await waitUntil(() => quotes.length === 2);

    expect(sentAs(socket).at(-1)).toEqual(['unsub', 'sf|nse_cm|15563', FeedChannel.FULL]);
    expect(quotes[1]!.data.lastTradedPrice).toBe('2.00');
    expect(quotes[1]!.data.volume).toBeUndefined();
    await expect(feed.snapshotQuotes(['NSE@15563'])).rejects.toThrow(/subscribe to it first/);
    await expect(feed.snapshotQuotes(['NSE@15563'], 'lite')).resolves.toBeUndefined();
  });
});

describe('argument models', () => {
  it('parses and formats a ScripKey, and rejects anything else', () => {
    const key = ScripKey.parse('NSE@2885');
    expect(key).toMatchObject({ exchange: FeedExchange.NSE, token: '2885' });
    expect(String(key)).toBe('NSE@2885');
    expect(String(new ScripKey('MCXFO', 227915))).toBe('MCXFO@227915');
    for (const bad of ['nse_cm|2885', 'NSE@abc', 'NSE@', '2885', '@1', 'MCX@1', 'NCDEX@1']) {
      expect(() => ScripKey.parse(bad), bad).toThrow(HighFeedError);
    }
  });

  it('accepts strings, ScripKeys and a FeedRequest, and lets the argument override its mode', async () => {
    const { feed, socket } = await connect();

    await feed.subscribeQuotes([new ScripKey('NSE', 1), 'NSE@2', 'NSE@1']);
    await feed.subscribeQuotes({ scripKeys: [new ScripKey('BSE', 3)], mode: FeedMode.LITE });
    await feed.subscribeQuotes({ scripKeys: [new ScripKey('BSE', 4)], mode: FeedMode.LITE }, FeedMode.FULL);

    expect(sentAs(socket)).toEqual([
      ['sub', 'sf|nse_cm|1&sf|nse_cm|2', FeedChannel.FULL],
      ['sub', 'sf|bse_cm|3', FeedChannel.LITE],
      ['sub', 'sf|bse_cm|4', FeedChannel.FULL],
    ]);
  });

  it('rejects an unknown mode', async () => {
    const { feed, socket } = await connect();
    await expect(feed.subscribeQuotes(['NSE@1'], 'turbo' as FeedMode)).rejects.toThrow(/Unknown feed mode/);
    expect(sent(socket)).toEqual([]);
  });
});

describe('subscribe: translation and guards', () => {
  it('sends an index by name', async () => {
    const { feed, socket } = await connect();
    await feed.subscribeIndices(['BSE@19000']);
    expect(sent(socket)[0]!.topics).toEqual(['if|bse_cm|SENSEX']);
  });

  it('subscribes an index key the scrip master once resolved two ways', async () => {
    const { feed, socket } = await connect();
    await feed.subscribeIndices(['NSE@26002']);
    expect(sent(socket)[0]!.topics).toEqual(['if|nse_cm|Nifty FMCG']);
  });

  it('rejects an index key under quote or depth, naming the key, and sends nothing', async () => {
    const { feed, socket } = await connect();
    await expect(feed.subscribeQuotes(['NSE@26000'])).rejects.toThrow(/NSE@26000.*kind: "index"/s);
    await expect(feed.subscribeDepth(['BSE@19000'])).rejects.toThrow(/BSE@19000.*kind: "index"/s);
    await expect(feed.subscribeIndices(['NSE@15563'])).rejects.toThrow(/NSE@15563/);
    await expect(feed.subscribeQuotes(['XYZ@1'])).rejects.toThrow(HighFeedError);
    expect(sent(socket)).toEqual([]);
  });

  it('forgets a key whose subscription was refused', async () => {
    const { feed, socket } = await connect({ ack: 'refuse' });
    const quotes: QuoteTickEvent[] = [];
    feed.on('quote', (e) => quotes.push(e));

    await expect(feed.subscribeQuotes(['NSE@1'])).rejects.toThrow(/sub request was refused/);
    socket.snapshot('sf|nse_cm|1', { ltp: 1 });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(quotes).toHaveLength(0);
    await expect(feed.snapshotQuotes(['NSE@1'])).rejects.toThrow(/subscribe to it first/);
  });

  it('fails a subscription the server never answers, and on close', async () => {
    server = await startFeedServer({ ack: 'silent' });
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl, timeoutMs: 200 });
    await feed.connect();
    await expect(feed.subscribeQuotes(['NSE@1'])).rejects.toThrow(/did not answer/);

    // The unanswered request drops the connection; wait for the next one.
    await new Promise<void>((resolve) => feed!.once('connected', () => resolve()));
    const pending = feed.subscribeQuotes(['NSE@2']);
    const rejected = expect(pending).rejects.toThrow(HighFeedError);
    await feed.close();
    await rejected;
  });
});

describe('a late acknowledgement', () => {
  it('is never taken for the answer to a later request', async () => {
    server = await startFeedServer({ ack: 'late' });
    feed = new HighFeed({ accessToken: 'tok', wsBaseUrl: server.wsBaseUrl, timeoutMs: 200 });
    await feed.connect();
    // The next connection never answers, so only the stale ack could resolve a request.
    server.options.ack = 'silent';
    const reconnected = new Promise<void>((resolve) => feed!.once('connected', () => resolve()));

    await expect(feed.subscribeQuotes(['NSE@1'])).rejects.toThrow(/did not answer/);
    await expect(feed.subscribeQuotes(['NSE@2'])).rejects.toThrow(/not connected/);
    await reconnected;
    await expect(feed.subscribeQuotes(['NSE@2'])).rejects.toThrow(/did not answer/);
    // Nothing unacknowledged is replayed.
    expect(sent(server.sockets[1]!).map((r) => r.topics.join())).toEqual(['sf|nse_cm|2']);
  });
});

describe('switching an index from full to lite', () => {
  it('keeps every field, and asks for nothing more', async () => {
    const { feed, socket } = await connect();
    const ticks: IndexTickEvent[] = [];
    feed.on('index', (e) => ticks.push(e));
    const topic = 'if|nse_cm|Nifty 50';
    await feed.subscribeIndices(['NSE@26000'], 'full');
    await feed.subscribeIndices(['NSE@26000'], 'lite');
    socket.snapshot(topic, { iv: 100, openingPrice: 90, highPrice: 110, yh: 500 });
    await waitUntil(() => ticks.length === 1);

    await feed.unsubscribeIndices(['NSE@26000'], 'full');
    socket.update(topic, { iv: 120 });
    await waitUntil(() => ticks.length === 2);

    expect(ticks[1]!.data).toMatchObject({ indexValue: '1.20', open: '0.90', high: '1.10', yearHigh: '5.00' });
    expect(socket.requests.some((r) => r.type === 'snapshot')).toBe(false);
  });
});

const keys = (count: number, from = 1) => Array.from({ length: count }, (_, i) => `NSE@${from + i}`);
const sizes = (socket: ServerSocket, type: string) =>
  socket.requests.filter((r) => r.type === type).map((r) => r.topics.length);

describe('batching', () => {
  it('splits subscribe, mode switch, snapshot and unsubscribe into requests of at most 100', async () => {
    const { feed, socket } = await connect({ limits: { maxScripPerConn: 5000, maxScripPerReq: 200 } });

    await feed.subscribeQuotes(keys(250));
    await feed.subscribeQuotes(keys(250), 'lite');
    await feed.snapshotQuotes(keys(250));
    await feed.unsubscribeQuotes(keys(250));
    await waitUntil(() => sizes(socket, 'snapshot').length === 3);

    expect(sizes(socket, 'sub')).toEqual([100, 100, 50, 100, 100, 50]);
    expect(sizes(socket, 'snapshot')).toEqual([100, 100, 50]);
    expect(sizes(socket, 'unsub')).toEqual([100, 100, 50]);
  });

  it('splits the replay after a reconnect the same way', async () => {
    const { feed } = await connect();
    await feed.subscribeQuotes(keys(250));
    await feed.subscribeDepth(keys(150));

    const reconnected = new Promise<void>((resolve) => feed.once('connected', () => resolve()));
    server!.sockets[0]!.terminate();
    await reconnected;

    expect(sizes(server!.sockets[1]!, 'sub')).toEqual([100, 100, 50, 100, 50]);
  });

  it('honours a lower per-request limit, for indices too', async () => {
    const { feed, socket } = await connect({ limits: { maxScripPerConn: 10, maxScripPerReq: 2 } });
    await feed.subscribeQuotes(keys(3));
    await feed.subscribeIndices(['NSE@26000', 'NSE@26009', 'BSE@19000']);
    expect(sizes(socket, 'sub')).toEqual([2, 1, 2, 1]);
  });

  it('keeps the batches acknowledged before a refused one, and can be retried', async () => {
    const { feed } = await connect({ refuseFrom: 2 });

    await expect(feed.subscribeQuotes(keys(250))).rejects.toThrow(/sub request was refused/);

    expect(sizes(server!.sockets[0]!, 'sub')).toEqual([100, 100]);
    await expect(feed.snapshotQuotes(['NSE@100'])).resolves.toBeUndefined();
    await expect(feed.snapshotQuotes(['NSE@101'])).rejects.toThrow(/subscribe to it first/);

    server!.options.refuseFrom = 0;
    const reconnected = new Promise<void>((resolve) => feed.once('connected', () => resolve()));
    server!.sockets[0]!.terminate();
    await reconnected;
    await feed.subscribeQuotes(keys(250));
    expect(sizes(server!.sockets[1]!, 'sub')).toEqual([100, 100, 50]);
  });
});

describe('the per-connection limit', () => {
  it.each([
    ['declares a higher one', { maxScripPerConn: 5000, maxScripPerReq: 100 }],
    ['declares none', 'undeclared' as const],
  ])('is 2000 scrip keys when the server %s, however each is subscribed', async (_, limits) => {
    const { feed, socket } = await connect({ limits });

    await feed.subscribeQuotes(keys(1999));
    await feed.subscribeDepth(keys(1999));
    await feed.subscribeQuotes(keys(1999), 'lite');
    const before = sent(socket).length;

    await expect(feed.subscribeQuotes(keys(2, 2000))).rejects.toThrow(/maxScripPerConn \(2000\)/);
    await expect(feed.subscribeDepth(keys(2, 2000))).rejects.toThrow(HighFeedError);
    expect(sent(socket)).toHaveLength(before);

    await feed.subscribeIndices(['NSE@26000']);
    await expect(feed.subscribeQuotes(keys(1, 2000))).rejects.toThrow(/maxScripPerConn/);
    await expect(feed.subscribeIndices(['NSE@26009'])).rejects.toThrow(/maxScripPerConn/);
    await feed.subscribeIndices(['NSE@26000'], 'full');
  }, 20_000);

  it('honours a lower declared limit, and frees a key only when nothing holds it', async () => {
    const { feed, socket } = await connect({ limits: { maxScripPerConn: 1, maxScripPerReq: 10 } });
    await feed.subscribeQuotes(['NSE@1']);
    await feed.subscribeQuotes(['NSE@1'], 'lite');
    await feed.subscribeDepth(['NSE@1']);
    await expect(feed.subscribeQuotes(['NSE@2'])).rejects.toThrow(/maxScripPerConn \(1\)/);
    expect(sent(socket)).toHaveLength(3);

    await feed.unsubscribeQuotes(['NSE@1']);
    await feed.unsubscribeQuotes(['NSE@1'], 'lite');
    await expect(feed.subscribeQuotes(['NSE@2'])).rejects.toThrow(/maxScripPerConn/);
    await feed.unsubscribeDepth(['NSE@1']);
    await expect(feed.subscribeQuotes(['NSE@2'])).resolves.toBeUndefined();
  });
});

describe('snapshot', () => {
  it('refuses a key that was never subscribed', async () => {
    const { feed } = await connect();
    await expect(feed.snapshotQuotes(['NSE@1'])).rejects.toThrow(/subscribe to it first/);
    await expect(feed.snapshotDepth(['NSE@1'])).rejects.toThrow(/subscribe to it first/);
    await expect(feed.snapshotIndices(['BSE@19000'])).rejects.toThrow(/subscribe to it first/);
  });

  it('sends a request for a subscribed key', async () => {
    const { feed, socket } = await connect();
    await feed.subscribeQuotes(['NSE@1']);
    await feed.snapshotQuotes(['NSE@1']);
    await waitUntil(() => socket.requests.some((r) => r.type === 'snapshot'));
    expect(socket.requests.find((r) => r.type === 'snapshot')!.topics).toEqual(['sf|nse_cm|1']);
  });
});
