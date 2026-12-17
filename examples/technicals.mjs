// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * Reads daily indicator values for RELIANCE and the Nifty 50 index. Run with:
 *   HIGH_ENVIRONMENT=sandbox HIGH_ACCESS_TOKEN=... node examples/technicals.mjs
 *
 * Needs a data plan. Values come from closed candles only, and an indicator
 * without enough history is absent. A scrip that fails carries its own
 * `error` inside a successful response, so check each result.
 */
import { HighApiError, HighClient } from '../dist/index.js';

const high = new HighClient({
  logLevel: /** @type {'silent'} */ (process.env.HIGH_LOG_LEVEL ?? 'silent'),
});

try {
  const { timeframe, results } = await high.scrips.technicals({
    // By trading symbol, or by exchange segment and scrip code.
    scrips: [{ tradingSymbol: 'RELIANCE-EQ' }, { exchangeSegment: 'NSE', scripCode: '26000' }],
    timeframe: 'D',
    indicators: ['SMA_20', 'RSI_14', 'MACD', 'PIVOT_CLASSIC'],
  });

  for (const result of results) {
    if (result.error) {
      console.log(`${result.tradingSymbol}: ${result.error.code} ${result.error.message}`);
      continue;
    }
    console.log(`${result.tradingSymbol} ${timeframe}: close ${result.close}, ${result.candles} candles`);
    // A number for most indicators, a named set of numbers for MACD and pivots.
    for (const [id, value] of Object.entries(result.data ?? {})) {
      console.log(`  ${id}: ${typeof value === 'number' ? value : JSON.stringify(value)}`);
    }
  }
} catch (error) {
  if (error instanceof HighApiError) {
    console.error(`[${error.status}] ${error.code ?? 'no code'}: ${error.message}`);
    if (error.requestId) console.error('requestId:', error.requestId);
    process.exit(1);
  }
  throw error;
}
