// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { HighFeed } from '../../src/feed/feed.js';
import { FeedMode } from '../../src/feed/args.js';
import type { ClientMessage, DepthTickEvent, IndexTickEvent, QuoteTickEvent, SystemMessage } from '../../src/feed/models.js';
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
  const quotes: QuoteTickEvent[] = [];
  const depths: DepthTickEvent[] = [];
  const indices: IndexTickEvent[] = [];
  feed.on('quote', (e) => quotes.push(e));
  feed.on('depth', (e) => depths.push(e));
  feed.on('index', (e) => indices.push(e));
  await feed.connect();
  const socket: ServerSocket = server.sockets[0]!;
  return { feed, socket, quotes, depths, indices };
}

const SF = 'sf|nse_cm|15563';
const epoch = (iso: string) => Date.parse(iso) / 1000;

describe('quote ticks, decoded from binary records', () => {
  it('merges a later partial record into a complete typed snapshot under the caller\'s own key', async () => {
    const { feed, socket, quotes } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot(SF, { ltp: 190565, v: 1000 }, { tradingSymbol: 'RELIANCE-EQ' });
    socket.update(SF, { ltp: 190610 });
    await waitUntil(() => quotes.length === 2);

    const [first, second] = quotes;
    expect(first!.scripKey).toBe('NSE@15563');
    expect(first!.data).toMatchObject({
      tradingSymbol: 'RELIANCE-EQ', lastTradedPrice: '1905.65', volume: 1000,
    });
    expect(first!.data.receivedAt).toBeInstanceOf(Date);
    expect(second!.data.lastTradedPrice).toBe('1906.10');
    expect(second!.data.tradingSymbol).toBe('RELIANCE-EQ');
    expect(second!.data.volume).toBe(1000);
    expect([...second!.changedFields]).toEqual(['lastTradedPrice']);
  });

  it('delivers every scrip field as a named, typed property, times in IST', async () => {
    const { feed, socket, quotes } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot(SF, {
      ftm0: epoch('2026-04-29T10:00:00Z'), dtm1: epoch('2026-04-29T10:00:01Z'),
      fdtm: epoch('2026-04-29T12:04:36Z'), ltt: epoch('2026-04-29T10:29:44Z'),
      v: 5, ltp: 10500, ltq: 3, bp: 10400, sp: 10600, bq: 7, bs: 9, c: 10000, op: 10100, h: 10700, lo: 9900,
      oi: 1200, tbq: 70, tsq: 90, ap: 10300, yh: 20000, yl: 5000, lcl: 9000, ucl: 11000, poi: 1000, eqt: 42,
    });
    await waitUntil(() => quotes.length === 1);

    const data = quotes[0]!.data;
    expect(data).toMatchObject({
      volume: 5, lastTradedPrice: '105.00', lastTradedQuantity: 3, bestBidPrice: '104.00', bestAskPrice: '106.00',
      bestBidQuantity: 7, bestAskQuantity: 9, previousClose: '100.00', open: '101.00', high: '107.00',
      low: '99.00', openInterest: 1200, totalBuyQuantity: 70, totalSellQuantity: 90, averageTradePrice: '103.00',
      yearHigh: '200.00', yearLow: '50.00', lowerCircuitLimit: '90.00', upperCircuitLimit: '110.00',
      previousOpenInterest: 1000, change: '5.00', changePercent: '5.00', turnover: '515.00', extra: { eqt: '42' },
    });
    expect(data.lastTradedTime?.toISOString()).toBe('2026-04-29T10:29:44.000Z');
    expect(data.feedTime?.toISOString()).toBe('2026-04-29T12:04:36.000Z');
    expect(data.feederTime?.toISOString()).toBe('2026-04-29T10:00:00.000Z');
    expect(data.ddsTime?.toISOString()).toBe('2026-04-29T10:00:01.000Z');
  });

  it('keeps prices as exact decimal strings and scales by precision and multiplier', async () => {
    const { feed, socket, quotes } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot(SF, { ltp: 100000 }, { precision: 4, multiplier: 10 });
    await waitUntil(() => quotes.length === 1);

    expect(quotes[0]!.data.lastTradedPrice).toBe('1.0000');
  });

  it('decodes a 2.1 snapshot record and then a price delta', async () => {
    const { feed, socket, quotes } = await connect({ dialect: '2.1' });
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot21(SF, 100000, 'RELIANCE-EQ');
    socket.delta21(SF, 3);
    await waitUntil(() => quotes.length === 2);

    expect(quotes[0]!.data).toMatchObject({ tradingSymbol: 'RELIANCE-EQ', lastTradedPrice: '1000.00' });
    expect(quotes[1]!.data).toMatchObject({ tradingSymbol: 'RELIANCE-EQ', lastTradedPrice: '1000.15' });
  });
});

describe('one record, two events', () => {
  it('emits a quote and a one-level depth when a quote record carries top-of-book fields', async () => {
    const { feed, socket, quotes, depths } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot(SF, { ltp: 190565, bp: 190500, bq: 10, sp: 190550, bs: 20 });
    await waitUntil(() => quotes.length === 1 && depths.length === 1);

    const depth = depths[0]!.data;
    expect(depth.levels).toBe(1);
    expect(depth.source).toBe('quote');
    expect(depth.bids).toEqual([{ price: '1905.00', quantity: 10 }]);
    expect(depth.asks).toEqual([{ price: '1905.50', quantity: 20 }]);
    expect([...depths[0]!.changedFields].sort()).toEqual(
      ['bestAskPrice', 'bestAskQuantity', 'bestBidPrice', 'bestBidQuantity'],
    );
    expect(quotes[0]!.data.bestBidPrice).toBe('1905.00');
  });

  it('emits no depth event when a delta touches no top-of-book field', async () => {
    const { feed, socket, quotes, depths } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);

    socket.snapshot(SF, { ltp: 1 });
    await waitUntil(() => quotes.length === 1);

    expect(depths).toHaveLength(0);
  });
});

describe('five-level depth', () => {
  it('pairs level n\'s price and quantity with its order count', async () => {
    const { feed, socket, depths } = await connect();
    await feed.subscribeDepth(['NSE@15563']);

    socket.snapshot('dp|nse_cm|15563', {
      bp: 10000, bp1: 9995, bp2: 9990, bp3: 9985, bp4: 9980,
      bq: 10, bq1: 11, bq2: 12, bq3: 13, bq4: 14,
      bno1: 1, bno2: 2, bno3: 3, bno4: 4, bno5: 5,
      sp: 10005, sp1: 10010, sp2: 10015, sp3: 10020, sp4: 10025,
      bs: 20, bs1: 21, bs2: 22, bs3: 23, bs4: 24,
      sno1: 6, sno2: 7, sno3: 8, sno4: 9, sno5: 10,
    });
    await waitUntil(() => depths.length === 1);

    const data = depths[0]!.data;
    expect(data).toMatchObject({ levels: 5, source: 'depth' });
    expect(data.bids).toHaveLength(5);
    expect(data.asks).toHaveLength(5);
    expect(data.bids[0]).toEqual({ price: '100.00', quantity: 10, orders: 1 });
    expect(data.bids[1]).toEqual({ price: '99.95', quantity: 11, orders: 2 });
    expect(data.bids[4]).toEqual({ price: '99.80', quantity: 14, orders: 5 });
    expect(data.asks[0]).toEqual({ price: '100.05', quantity: 20, orders: 6 });
    expect(data.asks[4]).toEqual({ price: '100.25', quantity: 24, orders: 10 });
    expect([...depths[0]!.changedFields].sort()).toEqual(['asks', 'bids']);

    socket.update('dp|nse_cm|15563', { sno3: 80 });
    await waitUntil(() => depths.length === 2);
    expect([...depths[1]!.changedFields]).toEqual(['asks']);
  });
});

describe('index ticks', () => {
  it('turns an index record into a typed IndexTick keyed by the caller\'s scrip key', async () => {
    const { feed, socket, indices } = await connect();
    await feed.subscribeIndices(['BSE@19000'], FeedMode.FULL);

    socket.snapshot('if|bse_cm|SENSEX', {
      iv: 7364862, ic: 7308833, openingPrice: 7320010, highPrice: 7370000, lowPrice: 7315000,
      yh: 8000000, yl: 6000000, tvalue: epoch('2026-04-29T09:04:36Z'),
    }, { tradingSymbol: 'SENSEX' });
    await waitUntil(() => indices.length === 1);

    expect(indices[0]!.scripKey).toBe('BSE@19000');
    expect(indices[0]!.data).toMatchObject({
      indexName: 'SENSEX', indexValue: '73648.62', previousClose: '73088.33', open: '73200.10',
      high: '73700.00', low: '73150.00', yearHigh: '80000.00', yearLow: '60000.00',
      change: '560.29', changePercent: '0.77',
    });
    expect(indices[0]!.data.feedTime?.toISOString()).toBe('2026-04-29T09:04:36.000Z');
  });

  it('routes an index whose name has a space', async () => {
    const { feed, socket, indices } = await connect();
    await feed.subscribeIndices(['NSE@26000']);

    socket.snapshot('if|nse_cm|Nifty 50', { iv: 2500000 });
    await waitUntil(() => indices.length === 1);

    expect(indices[0]!.data.indexValue).toBe('25000.00');
  });
});

describe('messages that are not ticks', () => {
  it('delivers a market status message and a client message on their own events', async () => {
    const { feed, socket } = await connect({ dialect: '2.1' });
    const system: SystemMessage[] = [];
    const client: ClientMessage[] = [];
    feed.on('systemMessage', (m) => system.push(m));
    feed.on('clientMessage', (m) => client.push(m));

    socket.systemMessage(21, '{"segment":"nse_cm","status":"open"}');
    socket.systemMessage(22, 'plain notice');
    socket.clientMessage(7, 'maintenance at 6');
    await waitUntil(() => system.length === 2 && client.length === 1);

    expect(system[0]).toEqual({ code: 21, name: '21', message: { segment: 'nse_cm', status: 'open' } });
    expect(system[1]).toEqual({ code: 22, name: '22', message: 'plain notice' });
    expect(client[0]).toEqual({ message: 'maintenance at 6', number: 7 });
  });
});

describe('delivery', () => {
  it('yields the same ticks through the async iterator as through the event emitter', async () => {
    const { feed, socket, quotes } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);
    const next = feed[Symbol.asyncIterator]().next();

    socket.snapshot(SF, { ltp: 1000 });
    const result = await next;
    await waitUntil(() => quotes.length === 1);

    expect(result.done).toBe(false);
    expect((result.value as QuoteTickEvent).data.lastTradedPrice).toBe('10.00');
  });

  it('reports a listener that throws on "error" rather than losing it', async () => {
    const { feed, socket } = await connect();
    await feed.subscribeQuotes(['NSE@15563']);
    const errors: Error[] = [];
    feed.on('error', (e) => errors.push(e));
    feed.on('quote', () => {
      throw new Error('listener bug');
    });

    socket.snapshot(SF, { ltp: 1000 });
    await waitUntil(() => errors.length === 1);

    expect(errors[0]!.message).toBe('listener bug');
  });
});
