// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { HighClient } from '../src/client.js';
import { json, startServer, type TestServer } from './server.js';

let server: TestServer;
afterEach(async () => { await server?.close(); });

const clientFor = (s: TestServer) => new HighClient({ baseUrl: s.baseUrl, accessToken: 'tok' });
const ok = (data: unknown) => ({ requestId: 'r', data });

describe('scrips resource', () => {
  it('quotes returns a map keyed by trading symbol, not a list', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      'RELIANCE-EQ': { scrip: 'NSE@2885', LTP: 1412.3, prevClose: 1405.8, change: 6.5, changePer: 0.46 },
    })));
    const quotes = await clientFor(server).scrips.quotes({ symbols: ['RELIANCE-EQ'] });
    expect(Array.isArray(quotes)).toBe(false);
    expect(quotes['RELIANCE-EQ']?.LTP).toBe(1412.3);
    expect(server.requests[0]!.url).toBe('/v1/scrips/quotes');
  });

  it('ohlc returns the same map shape with an ohlcv block', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      'RELIANCE-EQ': {
        scrip: 'NSE@2885', LTP: 1412.3, prevClose: 1405.8, change: 6.5, changePer: 0.46,
        ohlcv: { open: 1407, high: 1418.6, low: 1403.2, close: 1412.3, volume: 6843210 },
      },
    })));
    const ohlc = await clientFor(server).scrips.ohlc({ symbols: ['RELIANCE-EQ'] });
    expect(ohlc['RELIANCE-EQ']?.ohlcv?.volume).toBe(6843210);
  });

  it('depth encodes the symbol into the path', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      tradingSymbol: 'M&M-EQ', bids: [], asks: [],
      totalBidQuantity: 0, totalAskQuantity: 0, totalAskPercentage: 0, totalBidsPercentage: 0,
    })));
    await clientFor(server).scrips.depth('M&M-EQ');
    expect(server.requests[0]!.url).toBe('/v1/scrips/M%26M-EQ/depth');
  });

  it('expiries returns an array and encodes both parameters', async () => {
    server = await startServer((_req, res) => json(res, 200, ok([{ expiry: '2026-09-29', type: 'M' }])));
    const expiries = await clientFor(server).scrips.expiries('NIFTY 50', 'options');
    expect(expiries).toHaveLength(1);
    expect(expiries[0]?.type).toBe('M');
    expect(server.requests[0]!.url).toBe('/v1/scrips/NIFTY%2050/options/expiries');
  });

  it('futureData returns an array of scrips', async () => {
    server = await startServer((_req, res) => json(res, 200, ok([])));
    const futures = await clientFor(server).scrips.futureData('RELIANCE-EQ');
    expect(Array.isArray(futures)).toBe(true);
    expect(server.requests[0]!.url).toBe('/v1/scrips/RELIANCE-EQ/future-data');
  });

  it('historical returns parallel columns of equal length, not row objects', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      tradingSymbol: 'NSE@2885', interval: '1D',
      timestamp: [1789929000, 1790015400], open: [1398.5, 1402], high: [1406.2, 1409.8],
      low: [1394.1, 1399.3], close: [1401.7, 1407.4], volume: [7215430, 6532180],
    })));
    const candles = await clientFor(server).scrips.historical({
      tradingSymbol: 'RELIANCE-EQ', interval: '1D', fromTime: 1789929000, toTime: 1790330400,
    });
    expect(candles.timestamp).toHaveLength(2);
    expect(candles.close).toHaveLength(candles.timestamp.length);
    expect(Array.isArray(candles.open)).toBe(true);
  });

  it('historical accepts exchangeSegment + scripCode in place of tradingSymbol', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      tradingSymbol: 'NSE@2885', interval: '1D',
      timestamp: [1789929000], open: [1398.5], high: [1406.2], low: [1394.1], close: [1401.7], volume: [7215430],
    })));
    const candles = await clientFor(server).scrips.historical({
      exchangeSegment: 'NSE', scripCode: '2885', interval: '1D', fromTime: 1789929000, toTime: 1790330400,
    });
    expect(candles.close).toHaveLength(1);
    expect(server.requests[0]!.url).toBe('/v1/scrips/historical');
    const sent = JSON.parse(server.requests[0]!.body);
    expect(sent).toMatchObject({ exchangeSegment: 'NSE', scripCode: '2885' });
    expect(sent).not.toHaveProperty('tradingSymbol');
  });

  it('intraday POSTs the candle request and returns columnar candles', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      tradingSymbol: 'NSE@2885', interval: '5m',
      timestamp: [1789929000, 1789929300], open: [1398.5, 1402], high: [1406.2, 1409.8],
      low: [1394.1, 1399.3], close: [1401.7, 1407.4], volume: [120430, 98120],
    })));
    const candles = await clientFor(server).scrips.intraday({ tradingSymbol: 'RELIANCE-EQ', interval: '5m' });
    expect(candles.timestamp).toHaveLength(2);
    expect(candles.volume).toHaveLength(candles.timestamp.length);
    expect(server.requests[0]!.method).toBe('POST');
    expect(server.requests[0]!.url).toBe('/v1/scrips/intraday');
    expect(JSON.parse(server.requests[0]!.body)).toEqual({ tradingSymbol: 'RELIANCE-EQ', interval: '5m' });
  });

  it('intraday accepts exchangeSegment + scripCode', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      tradingSymbol: 'NSE@2885', interval: '15m', timestamp: [], open: [], high: [], low: [], close: [], volume: [],
    })));
    await clientFor(server).scrips.intraday({ exchangeSegment: 'NSE', scripCode: '2885', interval: '15m' });
    expect(JSON.parse(server.requests[0]!.body)).toEqual({ exchangeSegment: 'NSE', scripCode: '2885', interval: '15m' });
  });

  it('optionChain returns rows with call and put legs', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      baseStockInfo: {
        tradingSymbol: 'RELIANCE-EQ', scripCode: 2885, exchange: 'NSE', segment: 'ES',
        scripKey: 'NSE@2885', symbol: 'RELIANCE', scripName: 'Reliance', marketLot: 1, priceTick: 10,
      },
      optionChain: [{ strikePrice: 1400, call: {}, put: {} }],
      marketLot: 500, maxOrderLots: 36,
    })));
    const chain = await clientFor(server).scrips.optionChain({
      tradingSymbol: 'RELIANCE-EQ', expiry: '2026-09-29',
    });
    expect(chain.optionChain[0]?.strikePrice).toBe(1400);
  });

  it('optionChain sends includeGreeks and rate, and returns the analytics', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      baseStockInfo: { tradingSymbol: 'RELIANCE-EQ' },
      optionChain: [{ strikePrice: 1410, call: { analytics: { iv: 13.82, delta: 0.5122 } }, put: {} }],
      marketLot: 500, maxOrderLots: 36,
      summary: { totalCallOi: 100, totalPutOi: 54, pcrOi: 0.54 },
      pricing: {
        model: 'black-scholes', priceBasis: 'ltp', spot: 1412.3, expiry: '2026-09-29',
        timeToExpiryYears: 0.012, rate: 0.07, dividendYield: 0,
      },
    })));
    const chain = await clientFor(server).scrips.optionChain({
      tradingSymbol: 'RELIANCE-EQ', includeGreeks: true, rate: 0.07,
    });
    expect(JSON.parse(server.requests[0]!.body)).toEqual({
      tradingSymbol: 'RELIANCE-EQ', includeGreeks: true, rate: 0.07,
    });
    expect(chain.optionChain[0]?.call.analytics?.iv).toBe(13.82);
    expect(chain.summary?.pcrOi).toBe(0.54);
    expect(chain.pricing?.rate).toBe(0.07);
  });

  it('technicals POSTs the request and returns results, failed scrips included', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      timeframe: 'D',
      results: [
        {
          tradingSymbol: 'RELIANCE-EQ', exchange: 'NSE', segment: 'ES', asOf: 1790274600, candles: 150, close: 1412.3,
          data: { RSI_14: 58.2143, MACD: { macd: 6.4125, signal: 4.9875, hist: 1.425 } },
        },
        { tradingSymbol: 'NOPE-EQ', error: { code: 'SCRIP_NOT_FOUND', message: 'No stock found for NOPE-EQ.' } },
      ],
    })));
    const body = {
      scrips: [{ tradingSymbol: 'RELIANCE-EQ' }, { tradingSymbol: 'NOPE-EQ' }],
      timeframe: 'D' as const,
      indicators: ['RSI_14' as const, 'MACD' as const],
    };
    const technicals = await clientFor(server).scrips.technicals(body);
    expect(server.requests[0]!.method).toBe('POST');
    expect(server.requests[0]!.url).toBe('/v1/scrips/technicals');
    expect(JSON.parse(server.requests[0]!.body)).toEqual(body);
    const [found, missing] = technicals.results;
    expect(found?.data?.['RSI_14']).toBe(58.2143);
    expect(found?.data?.['MACD']).toMatchObject({ hist: 1.425 });
    expect(missing?.error?.code).toBe('SCRIP_NOT_FOUND');
  });

  it('retries a quotes failure? No — quotes is a POST', async () => {
    server = await startServer((_req, res) => json(res, 503, { code: 'SERVICE_UNAVAILABLE' }));
    await expect(clientFor(server).scrips.quotes({ symbols: ['RELIANCE-EQ'] })).rejects.toThrow();
    expect(server.requests).toHaveLength(1);
  });
});
