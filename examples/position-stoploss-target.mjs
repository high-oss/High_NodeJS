// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * Sets a stop-loss and then a target on an open RELIANCE intraday position.
 * Run with:
 *   HIGH_ENVIRONMENT=sandbox HIGH_ACCESS_TOKEN=... node examples/position-stoploss-target.mjs
 *
 * Before you run this:
 * - It needs a registered static IP. Calls from any other address are refused.
 * - It places real exit orders on an open position. Confirm the symbol,
 *   productType and flavor match your position, and the prices sit on the
 *   right side of LTP (stop-loss below it, target above it for a long), before
 *   running it against production.
 * - Quantity comes from the live position, never from this script.
 * - Nothing here is retried: a retried exit order could be a duplicate.
 */
import { HighApiError, HighClient } from '../dist/index.js';

const high = new HighClient({
  logLevel: /** @type {'silent'} */ (process.env.HIGH_LOG_LEVEL ?? 'silent'),
});

/** @type {Omit<import('../dist/index.js').SetStoplossRequest, 'triggerPrice'>} */
const position = {
  tradingSymbol: 'RELIANCE-EQ', // or exchangeSegment: 'NSE', scripCode: '2885'
  flavor: 'REGULAR',            // must match the position's flavor for BO/CO
  productType: 'INTRADAY',      // the open position's product type
};

/**
 * @param {string} label
 * @param {import('../dist/index.js').components['schemas']['PositionRiskOrderResult']} result
 */
function printRiskOrder(label, result) {
  console.log(
    `${label}: ${result.leg} ${result.action} orderId=${result.orderId || '(none)'}`
      + ` qty=${result.quantity} price=${result.price} limitPrice=${result.limitPrice ?? '(n/a)'}`,
  );
}

try {
  const stoploss = await high.portfolio.setStoploss({ ...position, triggerPrice: 2400 });
  printRiskOrder('stop-loss', stoploss);

  const target = await high.portfolio.setTarget({
    ...position,
    targetPrice: 2600,
  });
  printRiskOrder('target', target);
} catch (error) {
  if (error instanceof HighApiError) {
    console.error(`[${error.status}] ${error.code ?? 'no code'}: ${error.message}`);
    if (error.requestId) console.error('requestId:', error.requestId);
    process.exit(1);
  }
  throw error;
}
