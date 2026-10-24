// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * Reads the most recent session's 5-minute candles for RELIANCE, once by
 * trading symbol and once by exchange segment + scrip code. Run with:
 *   HIGH_ENVIRONMENT=sandbox HIGH_ACCESS_TOKEN=... node examples/intraday-candles.mjs
 *
 * The window is the last trading day, so this also works over a weekend or
 * holiday. Candles come back columnar: index i across the arrays is one candle.
 * Reads are retried on 429 and 5xx by the SDK; this call is a read, so a retry
 * cannot place anything.
 */
import { HighApiError, HighClient } from '../dist/index.js';

const high = new HighClient({
  logLevel: /** @type {'silent'} */ (process.env.HIGH_LOG_LEVEL ?? 'silent'),
});

/**
 * @param {string} label
 * @param {import('../dist/index.js').components['schemas']['HistoricalCandles']} candles
 */
function printCandles(label, candles) {
  console.log(`${label}: ${candles.tradingSymbol} ${candles.interval}, ${candles.timestamp.length} candles`);
  for (const [i, ts] of candles.timestamp.slice(0, 3).entries()) {
    console.log(
      `  ${new Date(ts * 1000).toISOString()}`
        + ` O=${candles.open[i]} H=${candles.high[i]} L=${candles.low[i]} C=${candles.close[i]} V=${candles.volume[i]}`,
    );
  }
}

try {
  // By trading symbol, from the instrument list.
  const bySymbol = await high.scrips.intraday({ tradingSymbol: 'RELIANCE-EQ', interval: '5m' });
  printCandles('by tradingSymbol', bySymbol);

  // By exchange segment and scrip code, in place of tradingSymbol.
  const byCode = await high.scrips.intraday({ exchangeSegment: 'NSE', scripCode: '2885', interval: '5m' });
  printCandles('by exchangeSegment + scripCode', byCode);
} catch (error) {
  if (error instanceof HighApiError) {
    console.error(`[${error.status}] ${error.code ?? 'no code'}: ${error.message}`);
    if (error.requestId) console.error('requestId:', error.requestId);
    process.exit(1);
  }
  throw error;
}
