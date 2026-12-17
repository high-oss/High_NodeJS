// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/** The argument models `HighFeed`'s methods take. */

import { HighFeedError } from './errors.js';

/** The exchanges the datafeed streams. MCX spot has no feed, so it is not one. */
export const FeedExchange = {
  NSE: 'NSE',
  NSEFO: 'NSEFO',
  BSE: 'BSE',
  BSEFO: 'BSEFO',
  MCXFO: 'MCXFO',
} as const;

export type FeedExchange = (typeof FeedExchange)[keyof typeof FeedExchange];

/**
 * How much a quote tick carries. An index carries the same fields in either mode.
 *
 * For a quote, `lite` is last traded price, previous close, change and
 * change percent. `full` is every field.
 */
export const FeedMode = { LITE: 'lite', FULL: 'full' } as const;

export type FeedMode = (typeof FeedMode)[keyof typeof FeedMode];

const TOKEN_PATTERN = /^\d+$/;
const supported = () => Object.keys(FeedExchange).map((name) => `${name}@`).join(', ');

/** One instrument: `<Exchange>@<Token>`, for example `NSE@2885`. */
export class ScripKey {
  /** Exchange segment. */
  readonly exchange: FeedExchange;
  /** HIGH's numeric instrument token. */
  readonly token: string;

  constructor(exchange: FeedExchange, token: string | number) {
    const text = String(token);
    if (!Object.hasOwn(FeedExchange, exchange) || !TOKEN_PATTERN.test(text)) {
      ScripKey.reject(`${exchange}@${text}`);
    }
    this.exchange = exchange;
    this.token = text;
  }

  /** Parses `<Exchange>@<Token>` and throws {@link HighFeedError} on anything else. */
  static parse(value: string): ScripKey {
    const at = value.indexOf('@');
    if (at < 1) ScripKey.reject(value);
    return new ScripKey(value.slice(0, at) as FeedExchange, value.slice(at + 1));
  }

  /** `<Exchange>@<Token>`. */
  toString(): string {
    return `${this.exchange}@${this.token}`;
  }

  private static reject(value: string): never {
    const at = value.indexOf('@');
    const prefix = value.slice(0, Math.max(at, 0));
    if (prefix === 'MCX') {
      throw new HighFeedError(
        `"${value}" is an MCX spot key — the datafeed has no known feed code for MCX spot. ` +
          `Supported prefixes: ${supported()}.`,
      );
    }
    if (prefix && !Object.hasOwn(FeedExchange, prefix)) {
      throw new HighFeedError(
        `"${value}" has an unsupported prefix "${prefix}@". Supported prefixes: ${supported()}.`,
      );
    }
    throw new HighFeedError(
      `"${value}" is not a HIGH scrip key the datafeed can subscribe to — expected the form ` +
        `"<Exchange>@<Token>" with a numeric token (e.g. "NSE@2885").`,
    );
  }
}

/** The object form of a subscribe, unsubscribe or snapshot call. */
export interface FeedRequest {
  readonly scripKeys: readonly ScripKey[];
  /** For quotes and indices; ignored for depth. Quotes default to `full`, indices to `lite`. */
  readonly mode?: FeedMode;
}

/** What every subscribe, unsubscribe and snapshot method accepts. */
export type FeedKeys = FeedRequest | readonly (string | ScripKey)[];
