// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/** Which stream a caller subscribes to. */
export type FeedKind = 'quote' | 'depth' | 'index';

/** Times and scaling every kind of tick can carry. */
interface TickStamps {
  /** The feed server's own time for the data (wire `ftm0`), IST. */
  readonly feederTime?: Date;
  /** The distribution server's time (wire `dtm1`), IST. */
  readonly ddsTime?: Date;
  /** When the datafeed library decoded this update, on this machine's clock. */
  readonly receivedAt?: Date;
  /** Contract multiplier. Prices are already scaled by it. */
  readonly multiplier?: number;
  /** Decimal places of the prices. */
  readonly precision?: number;
}

/**
 * A live quote, keyed by the caller's own scrip key. Prices are decimal
 * strings and stay strings, never parsed to a binary float. A field the feed
 * has not sent is absent. In `lite` mode only `lastTradedPrice`,
 * `previousClose`, `change`, `changePercent`, `tradingSymbol` and the scaling
 * fields arrive.
 */
export interface Quote extends TickStamps {
  /** The `<Exchange>@<Token>` key you subscribed with. */
  readonly scripKey: string;
  /** Exchange trading symbol. */
  readonly tradingSymbol?: string;
  /** Last traded price. */
  readonly lastTradedPrice?: string;
  /** Quantity of the last trade. */
  readonly lastTradedQuantity?: number;
  /** Time of the last trade, IST. */
  readonly lastTradedTime?: Date;
  /** Quantity traded today. */
  readonly volume?: number;
  /** Value traded today. */
  readonly turnover?: string;
  /** Volume-weighted average price today. */
  readonly averageTradePrice?: string;
  /** Today's open. */
  readonly open?: string;
  /** Today's high. */
  readonly high?: string;
  /** Today's low. */
  readonly low?: string;
  /** The prior session's close, not today's. */
  readonly previousClose?: string;
  /** 52-week (yearly) high. */
  readonly yearHigh?: string;
  /** 52-week (yearly) low. */
  readonly yearLow?: string;
  /** Absolute change from `previousClose` (wire `cng`). */
  readonly change?: string;
  /** Percentage change (wire `nc`). */
  readonly changePercent?: string;
  /** Highest bid price in the book. */
  readonly bestBidPrice?: string;
  /** Quantity at the best bid. */
  readonly bestBidQuantity?: number;
  /** Lowest ask price in the book. */
  readonly bestAskPrice?: string;
  /** Quantity at the best ask. */
  readonly bestAskQuantity?: number;
  /** Total quantity on the bid side. */
  readonly totalBuyQuantity?: number;
  /** Total quantity on the ask side. */
  readonly totalSellQuantity?: number;
  /** Open interest (derivatives). */
  readonly openInterest?: number;
  /** Previous session's open interest. */
  readonly previousOpenInterest?: number;
  /** `openInterest` minus `previousOpenInterest`. */
  readonly openInterestChange?: number;
  /** `openInterestChange` as a percentage of `previousOpenInterest`. */
  readonly openInterestChangePercent?: string;
  /** Lower circuit limit. */
  readonly lowerCircuitLimit?: string;
  /** Upper circuit limit. */
  readonly upperCircuitLimit?: string;
  /** Exchange's time for this data, IST. */
  readonly feedTime?: Date;
  /** Wire fields this SDK does not name, preserved as received rather than dropped. */
  readonly extra?: Readonly<Record<string, string>>;
}

/** One level of the book. */
export interface DepthLevel {
  /** Price at this level. */
  readonly price?: string;
  /** Quantity at this level. */
  readonly quantity?: number;
  /** Number of orders. Present for a `depth`-sourced level; absent for the one split out of a quote tick. */
  readonly orders?: number;
}

/**
 * The book: five levels a side from a depth subscription, or the single
 * top-of-book level split out of a `full` quote tick. `levels` and `source`
 * say which.
 */
export interface Depth extends TickStamps {
  /** The `<Exchange>@<Token>` key you subscribed with. */
  readonly scripKey: string;
  /** Exchange trading symbol. */
  readonly tradingSymbol?: string;
  /** `1` for the top-of-book split out of a quote tick; `5` for a depth subscription. */
  readonly levels: 1 | 5;
  /** Which subscription this came from. */
  readonly source: 'quote' | 'depth';
  /** Buy side, best first. */
  readonly bids: readonly DepthLevel[];
  /** Sell side, best first. */
  readonly asks: readonly DepthLevel[];
}

/** An index value. `lite` and `full` mode carry the same fields. */
export interface IndexTick extends TickStamps {
  /** The `<Exchange>@<Token>` key you subscribed with. */
  readonly scripKey: string;
  /** The index's name on the feed. */
  readonly indexName?: string;
  /** Current index value. */
  readonly indexValue?: string;
  /** The prior session's close. */
  readonly previousClose?: string;
  /** Today's open. */
  readonly open?: string;
  /** Today's high. */
  readonly high?: string;
  /** Today's low. */
  readonly low?: string;
  /** 52-week (yearly) high. */
  readonly yearHigh?: string;
  /** 52-week (yearly) low. */
  readonly yearLow?: string;
  /** Absolute change from `previousClose`. */
  readonly change?: string;
  /** Percentage change. */
  readonly changePercent?: string;
  /** Exchange's time for this value, IST. */
  readonly feedTime?: Date;
  /** Wire fields this SDK does not name, preserved as received. */
  readonly extra?: Readonly<Record<string, string>>;
}

/**
 * An exchange-wide message the feed pushes, such as a market status change or
 * an exchange notice. Not tied to a subscription.
 */
export interface SystemMessage {
  /** The feed's message type number (21 market status, 22 exchange message). */
  readonly code: number;
  /** The server's name for that type; the number as text when it sends none. */
  readonly name: string;
  /** The message body: parsed JSON, or the text as received. Its fields are not published. */
  readonly message: unknown;
}

/** A message the server addresses to this client, optionally about one instrument. */
export interface ClientMessage {
  /** Message text. */
  readonly message: string;
  /** Server's message number, when it sends one. */
  readonly number?: number;
  /** The instrument concerned, as `<Exchange>@<Token>`, when the message names one. */
  readonly scripKey?: string;
}

export interface QuoteTickEvent {
  readonly kind: 'quote';
  readonly scripKey: string;
  readonly data: Quote;
  readonly changedFields: ReadonlySet<string>;
}

export interface DepthTickEvent {
  readonly kind: 'depth';
  readonly scripKey: string;
  readonly data: Depth;
  readonly changedFields: ReadonlySet<string>;
}

export interface IndexTickEvent {
  readonly kind: 'index';
  readonly scripKey: string;
  readonly data: IndexTick;
  readonly changedFields: ReadonlySet<string>;
}

/** Everything `HighFeed` delivers, whether through an event or the async iterator. */
export type FeedTickEvent = QuoteTickEvent | DepthTickEvent | IndexTickEvent;

// ---------------------------------------------------------------------------
// Parsing. The library delivers values as strings; each parser returns
// `undefined` for a blank, missing or unreadable one.
// ---------------------------------------------------------------------------

function trimmedString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Prices and other decimals: kept as a trimmed string, never parsed to a binary float. */
function decimalString(raw: unknown): string | undefined {
  const text = trimmedString(raw);
  return text === 'NaN' || text === 'Infinity' || text === '-Infinity' ? undefined : text;
}

function integer(raw: unknown): number | undefined {
  const text = trimmedString(raw);
  if (text === undefined) return undefined;
  const value = Number.parseInt(text, 10);
  return Number.isFinite(value) ? value : undefined;
}

const IST_OFFSET_MINUTES = 5 * 60 + 30;

const MONTHS: Readonly<Record<string, number>> = {
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
};

/** `dd/MM/yyyy HH:mm:ss` or `dd-MMM-yyyy HH:mm:ss`. */
const DATETIME = /^(\d{2})[/-](\d{2}|[A-Za-z]{3})[/-](\d{4}) (\d{2}):(\d{2}):(\d{2})$/;

/** A wall-clock time in IST. A zero timestamp (a 1970 date) counts as absent. */
function istDateTime(raw: unknown): Date | undefined {
  const match = DATETIME.exec(trimmedString(raw) ?? '');
  if (!match) return undefined;
  const [, dd, mm, yyyy, hh, mi, ss] = match;
  const month = MONTHS[mm!] ?? Number(mm);
  if (!month || Number(yyyy) < 1980) return undefined;
  const wallClock = Date.UTC(Number(yyyy), month - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  return new Date(wallClock - IST_OFFSET_MINUTES * 60_000);
}

function epochMillis(raw: unknown): Date | undefined {
  return typeof raw === 'number' && raw > 0 ? new Date(raw) : undefined;
}

// ---------------------------------------------------------------------------
// Field maps, from the datafeed library's own field tables. `e`, `tk`, `name`
// and `type` are routing and never surfaced.
// ---------------------------------------------------------------------------

interface FieldSpec {
  readonly publicName: string;
  readonly parse: (raw: unknown) => unknown;
}

type FieldMap = Readonly<Record<string, FieldSpec>>;

const field = (publicName: string, parse: FieldSpec['parse']): FieldSpec => ({ publicName, parse });

/** Keys present on every tick that only route it. */
const INTERNAL_KEYS = new Set(['e', 'tk', 'name', 'type']);

const STAMP_FIELDS: FieldMap = {
  ftm0: field('feederTime', istDateTime),
  dtm1: field('ddsTime', istDateTime),
  rt: field('receivedAt', epochMillis),
  mul: field('multiplier', integer),
  prec: field('precision', integer),
};

const QUOTE_FIELD_MAP: FieldMap = {
  ...STAMP_FIELDS,
  ts: field('tradingSymbol', trimmedString),
  ltp: field('lastTradedPrice', decimalString),
  ltq: field('lastTradedQuantity', integer),
  ltt: field('lastTradedTime', istDateTime),
  v: field('volume', integer),
  to: field('turnover', decimalString),
  ap: field('averageTradePrice', decimalString),
  op: field('open', decimalString),
  h: field('high', decimalString),
  lo: field('low', decimalString),
  c: field('previousClose', decimalString),
  yh: field('yearHigh', decimalString),
  yl: field('yearLow', decimalString),
  cng: field('change', decimalString),
  nc: field('changePercent', decimalString),
  bp: field('bestBidPrice', decimalString),
  bq: field('bestBidQuantity', integer),
  sp: field('bestAskPrice', decimalString),
  bs: field('bestAskQuantity', integer),
  tbq: field('totalBuyQuantity', integer),
  tsq: field('totalSellQuantity', integer),
  oi: field('openInterest', integer),
  poi: field('previousOpenInterest', integer),
  oicng: field('openInterestChange', integer),
  oinc: field('openInterestChangePercent', decimalString),
  lcl: field('lowerCircuitLimit', decimalString),
  ucl: field('upperCircuitLimit', decimalString),
  fdtm: field('feedTime', istDateTime),
};

/** What a `lite` quote tick carries; the rest is dropped when a key leaves `full`. */
const LITE_QUOTE_KEYS = ['ts', 'ltp', 'c', 'cng', 'nc', 'mul', 'prec', 'rt'];

/** The fields a quote tick splits into a one-level `depth` event. */
const TOP_OF_BOOK_KEYS = ['bp', 'bq', 'sp', 'bs'];

// The index's open, high and low are camel-cased in the library's default
// table and lower-cased in the feed's samples.
const INDEX_FIELD_MAP: FieldMap = {
  ...STAMP_FIELDS,
  ts: field('indexName', trimmedString),
  iv: field('indexValue', decimalString),
  ic: field('previousClose', decimalString),
  openingPrice: field('open', decimalString),
  openingprice: field('open', decimalString),
  highPrice: field('high', decimalString),
  highprice: field('high', decimalString),
  lowPrice: field('low', decimalString),
  lowprice: field('low', decimalString),
  yh: field('yearHigh', decimalString),
  yl: field('yearLow', decimalString),
  cng: field('change', decimalString),
  nc: field('changePercent', decimalString),
  tvalue: field('feedTime', istDateTime),
  fdtm: field('feedTime', istDateTime),
};

/** Depth-array keys for one side, in level order 1..5, with their two numbering bases reconciled. */
function levelKeys(priceBase: string, qtyBase: string, ordersBase: string): readonly [string, string, string][] {
  return [1, 2, 3, 4, 5].map((level) => {
    // Level 1 is the unnumbered key; levels 2-5 are `<base>1`..`<base>4`. Order
    // counts have no unnumbered form — they start at 1 — so level n pairs
    // `<priceBase>{n-1}` (or the bare key for n=1) with `<ordersBase>{n}`.
    const suffix = level === 1 ? '' : String(level - 1);
    return [`${priceBase}${suffix}`, `${qtyBase}${suffix}`, `${ordersBase}${level}`] as [string, string, string];
  });
}

const BID_LEVEL_KEYS = levelKeys('bp', 'bq', 'bno');
const ASK_LEVEL_KEYS = levelKeys('sp', 'bs', 'sno');

/** The `Depth` property each wire key of the book belongs to. */
const DEPTH_SIDES: ReadonlyMap<string, 'bids' | 'asks'> = new Map([
  ...BID_LEVEL_KEYS.flat().map((key) => [key, 'bids'] as const),
  ...ASK_LEVEL_KEYS.flat().map((key) => [key, 'asks'] as const),
]);

// ---------------------------------------------------------------------------
// Merge + build. `HighFeed` keeps one merged raw dict per scripKey per frame
// family and calls these on every tick; they never mutate their input.
// ---------------------------------------------------------------------------

export type RawTick = Readonly<Record<string, unknown>>;

/** Merges a delta tick over the previous merged state — deltas only ever add or replace. */
export function mergeRaw(previous: RawTick | undefined, tick: RawTick): RawTick {
  const merged: Record<string, unknown> = { ...previous };
  for (const [key, value] of Object.entries(tick)) {
    if (INTERNAL_KEYS.has(key)) continue;
    merged[key] = value;
  }
  return merged;
}

/** Drops the fields only a `full` quote subscription supplies. An index has none: its lite equals full. */
export function toLiteQuote(merged: RawTick): RawTick {
  return Object.fromEntries(LITE_QUOTE_KEYS.filter((key) => key in merged).map((key) => [key, merged[key]]));
}

/**
 * The wire keys this tick changed. The library repeats the trading symbol on
 * every tick and stamps its receive time, so those count only when they differ.
 */
export function changedWireKeys(tick: RawTick, previous?: RawTick): string[] {
  return Object.keys(tick).filter(
    (key) => !INTERNAL_KEYS.has(key) && key !== 'rt' && !(key === 'ts' && previous?.['ts'] === tick['ts']),
  );
}

function readFields(merged: RawTick, fields: FieldMap): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(fields)) {
    const value = spec.parse(merged[key]);
    if (value !== undefined) out[spec.publicName] = value;
  }
  return out;
}

function buildExtra(merged: RawTick, known: FieldMap): Record<string, string> | undefined {
  const extra: Record<string, string> = {};
  let any = false;
  for (const [key, value] of Object.entries(merged)) {
    if (key in known) continue;
    const text = trimmedString(value) ?? (typeof value === 'number' ? String(value) : undefined);
    if (text === undefined) continue;
    extra[key] = text;
    any = true;
  }
  return any ? extra : undefined;
}

function publicNames(changedKeys: readonly string[], fields: FieldMap): Set<string> {
  return new Set(changedKeys.map((key) => fields[key]?.publicName ?? key));
}

function buildTick<T>(scripKey: string, merged: RawTick, fields: FieldMap): T {
  const model: Record<string, unknown> = { scripKey, ...readFields(merged, fields) };
  const extra = buildExtra(merged, fields);
  if (extra) model['extra'] = extra;
  return model as T;
}

/** The quote half of an `sf` tick; `undefined` when the delta changed nothing. */
export function buildQuote(
  scripKey: string,
  merged: RawTick,
  changedKeys: readonly string[],
): { quote: Quote; changedFields: Set<string> } | undefined {
  if (changedKeys.length === 0) return undefined;
  return {
    quote: buildTick<Quote>(scripKey, merged, QUOTE_FIELD_MAP),
    changedFields: publicNames(changedKeys, QUOTE_FIELD_MAP),
  };
}

/** The trading symbol and stamps a `depth` model carries beside the book. */
function depthHeader(merged: RawTick): Record<string, unknown> {
  return readFields(merged, { ...STAMP_FIELDS, ts: field('tradingSymbol', trimmedString) });
}

/**
 * The one-level book split out of an `sf` tick. `undefined` when the delta
 * changed none of `bp`/`bq`/`sp`/`bs`.
 */
export function buildTopOfBookDepth(
  scripKey: string,
  merged: RawTick,
  changedKeys: readonly string[],
): { depth: Depth; changedFields: Set<string> } | undefined {
  const touched = changedKeys.filter((key) => TOP_OF_BOOK_KEYS.includes(key));
  if (touched.length === 0) return undefined;

  const bid = readFields(merged, { bp: field('price', decimalString), bq: field('quantity', integer) });
  const ask = readFields(merged, { sp: field('price', decimalString), bs: field('quantity', integer) });

  return {
    depth: {
      ...depthHeader(merged),
      scripKey,
      levels: 1,
      source: 'quote',
      bids: [bid as DepthLevel],
      asks: [ask as DepthLevel],
    },
    changedFields: publicNames(touched, QUOTE_FIELD_MAP),
  };
}

/** The five-level book from a `dp` tick. */
export function buildDepth(
  scripKey: string,
  merged: RawTick,
  changedKeys: readonly string[],
): { depth: Depth; changedFields: Set<string> } {
  const changedFields = new Set<string>();
  for (const key of changedKeys) {
    const side = DEPTH_SIDES.get(key);
    if (side) changedFields.add(side);
  }

  const buildSide = (keys: readonly [string, string, string][]): DepthLevel[] =>
    keys.map(([priceKey, qtyKey, ordersKey]) =>
      readFields(merged, {
        [priceKey]: field('price', decimalString),
        [qtyKey]: field('quantity', integer),
        [ordersKey]: field('orders', integer),
      }) as DepthLevel,
    );

  return {
    depth: {
      ...depthHeader(merged),
      scripKey,
      levels: 5,
      source: 'depth',
      bids: buildSide(BID_LEVEL_KEYS),
      asks: buildSide(ASK_LEVEL_KEYS),
    },
    changedFields,
  };
}

export function buildIndexTick(
  scripKey: string,
  merged: RawTick,
  changedKeys: readonly string[],
): { indexTick: IndexTick; changedFields: Set<string> } {
  return {
    indexTick: buildTick<IndexTick>(scripKey, merged, INDEX_FIELD_MAP),
    changedFields: publicNames(changedKeys, INDEX_FIELD_MAP),
  };
}
