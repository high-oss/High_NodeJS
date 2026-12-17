# @high/openapi

Official Node.js SDK for the [HIGH Open API](https://openapi.high.live). Typed
against the canonical OpenAPI contract. Includes a client for the
[live datafeed](#live-datafeed).

## Install

```bash
npm install @high/openapi
```

Node 20 or newer. The SDK uses the global `fetch`, so there is nothing to polyfill.

## Quickstart

```ts
import { HighClient } from '@high/openapi';

const high = new HighClient({
  environment: 'sandbox',        // or 'production' (the default)
  apiKey: process.env.HIGH_API_KEY,
  accessToken: process.env.HIGH_ACCESS_TOKEN,
});

const funds = await high.portfolio.funds();
console.log(funds.availableBalance);
```

## Configuration

| Option | Default | Notes |
|---|---|---|
| `environment` | `production` | `production` or `sandbox` |
| `baseUrl` | from `environment` | Overrides the REST host |
| `wsBaseUrl` | from `environment` | Datafeed socket host, used by `HighFeed` |
| `versionPath` | `v1` | The segment between host and operation path |
| `apiKey` | `HIGH_API_KEY` | Sent as `x-api-key`, for `auth.generateAccessToken` |
| `accessToken` | `HIGH_ACCESS_TOKEN` | Sent as `Authorization: Bearer` |
| `timeoutMs` | `30000` | Per request |
| `maxRetries` | `2` | Idempotent reads only |
| `maxRetryDelayMs` | `30000` | Ceiling on one retry delay; a longer `Retry-After` fails fast |
| `logLevel` | `silent` | `silent`, `error`, `warn`, `info`, `debug` |
| `logSink` | `console` | Where log lines go |
| `userAgent` | — | Appended to the SDK's own |
| `fetch` | global `fetch` | Transport override |
| `instrumentsAllowedHosts` | the CDN HIGH publishes from | Hosts `instruments` may download from |

Host resolution order: explicit `baseUrl`, then explicit `environment`, then
`HIGH_BASE_URL`, then `HIGH_ENVIRONMENT`, then production. An unknown
environment throws at construction, naming the valid values — never at request
time.

Sandbox and production issue **separate API keys**. Switching environment means
switching credentials too; the SDK does not rewrite them for you.

## Authentication

The SDK covers the **TOTP flow**, which is one call:

```ts
const high = new HighClient({ apiKey: process.env.HIGH_API_KEY });

const { accessToken, expiresAt } = await high.auth.generateAccessToken({
  clientId: 'C1',
  tOtp: '123456',
});

// Use it for everything else.
const trading = new HighClient({ accessToken });
```

A HIGH access token lasts 24 hours. The SDK attaches whatever you give it and
**does not refresh** — minting the next one needs a fresh TOTP, so the timing is
yours to choose. Configuration is settled at construction, so a new token means
a new client.

### What this SDK does not do

It wraps the TOTP endpoint and nothing else from the auth area. The redirect
consent flow is not part of the SDK; if you need it, call those endpoints
directly.

## Errors

Every failure is a `HighApiError`, including timeouts and transport failures
(which carry `status: 0`). No raw `fetch` rejection and no JSON `SyntaxError`
escapes the SDK.

```ts
import { HighApiError } from '@high/openapi';

try {
  await high.orders.place(order);
} catch (error) {
  if (error instanceof HighApiError) {
    error.status;     // HTTP status, or 0 for transport failures
    error.code;       // e.g. 'ORDER_REJECTED' — see ERROR_CODES
    error.requestId;  // quote this in support tickets
    error.messages;   // validation errors return several
    error.data?.orderId; // a rejected order the broker had already registered
    error.body;       // the parsed payload, for a non-standard error
  }
}
```

`ERROR_CODES` holds the documented catalogue. The gateway can return codes
outside it, so `code` is a plain string — compare against the constants, but do
not assume the set is closed.

## Retries

Retried: `GET` and `HEAD` only, on 429, 500, 502, 503 and 504, honouring
`Retry-After` in both its seconds and HTTP-date forms, with exponential backoff
otherwise. A `Retry-After` longer than `maxRetryDelayMs` (30s by default) is not
waited out — the SDK gives up and throws, rather than blocking your call inside
an `await` you cannot break out of.

Never retried: `POST`, `PATCH` and `DELETE`. A retried `orders.place` would be
a duplicate order, and a retried square-off would be a second square-off.

## Logging

Off by default. Each level prints itself and everything more severe.

```ts
const high = new HighClient({ accessToken, logLevel: 'debug' });
// 2026-09-28T17:05:12.345Z DEBUG HIGH -> POST https://openapi.high.live/v1/orders
//   { body: { tradeSide: 'B', tradingSymbol: 'RELIANCE-EQ', quantity: 1, … } }
// 2026-09-28T17:05:12.488Z DEBUG HIGH <- 200 in 143ms https://openapi.high.live/v1/orders
//   { requestId: 'a1b2c3', body: { orderId: '2609250000123456', error: '' } }
```

| Level | What it prints |
|---|---|
| `error` | API error responses (status, code, requestId), timeouts, transport failures |
| `warn` | Each retry, and giving up when `Retry-After` exceeds the ceiling |
| `info` | One line per request: method and URL |
| `debug` | The above plus request and response bodies, and response timing |

Every line is prefixed with an ISO-8601 timestamp and the level.

Credentials never reach the log. Headers are not logged at all, and the
`tOtp`, `apiKey`, `accessToken`, `tokenId` and `stepToken` query parameters are
replaced with `REDACTED` — so debug logs are safe to ship to an aggregator.
Pass `logSink` to route lines somewhere other than the console.

## Cancellation

Every method takes an optional `AbortSignal` as its last argument. Your abort is
surfaced unchanged — never converted into a timeout, and never retried.

```ts
const controller = new AbortController();
setTimeout(() => controller.abort(), 1000);
await high.scrips.quotes({ symbols: ['RELIANCE-EQ'] }, controller.signal);
```

## Resources

29 operations across six authenticated namespaces, plus the credential-free
instrument list.

| Namespace | Methods |
|---|---|
| `auth` | `generateAccessToken` |
| `orders` | `place` · `modify` · `get` · `cancel` · `list` · `trades` · `tradesFor` · `charges` · `margin` |
| `portfolio` | `positions` · `holdings` · `funds` · `convertPosition` · `exitAllPositions` · `exitPosition` · `setStoploss` · `setTarget` |
| `profile` | `get` |
| `scrips` | `quotes` · `ohlc` · `depth` · `expiries` · `futureData` · `historical` · `intraday` · `optionChain` · `technicals` |
| `market` | `status` |
| `instruments` | `stream` · `list` |

Each method returns the response's `data` — the `{requestId, data}` envelope is
unwrapped for you, and `requestId` reaches you on the error.

A few shapes worth knowing, because they are not what you might guess:

```ts
// quotes and ohlc return a MAP keyed by trading symbol, not an array
const quotes = await high.scrips.quotes({ symbols: ['RELIANCE-EQ'] });
quotes['RELIANCE-EQ']?.LTP;

// historical and intraday name the instrument by tradingSymbol, or by
// exchangeSegment + scripCode
const candles = await high.scrips.intraday({ exchangeSegment: 'NSE', scripCode: '2885', interval: '5m' });

// historical returns COLUMNAR arrays — index i across them is one candle
const c = await high.scrips.historical({
  tradingSymbol: 'RELIANCE-EQ',
  interval: '1D',
  fromTime: 1789929000,   // epoch seconds
  toTime: 1790330400,
});
c.close[0];               // not c[0].close

// intraday is the most recent session's candles, so it works on a weekend or
// holiday; name the instrument by tradingSymbol instead if you prefer
const today = await high.scrips.intraday({ tradingSymbol: 'RELIANCE-EQ', interval: '5m' });
today.close[0];

// positions and holdings both have `snapshot`, with different shapes
(await high.portfolio.positions()).snapshot.totalPL;
(await high.portfolio.holdings()).snapshot.investment;

// stop-loss and target place or amend an exit order on an open position.
// Quantity comes from the live position, never from the caller. Both need a
// registered static IP and are never retried.
const stop = await high.portfolio.setStoploss({
  tradingSymbol: 'RELIANCE-EQ', flavor: 'REGULAR', productType: 'INTRADAY', triggerPrice: 2400,
});
stop.action;   // 'PLACED' or 'MODIFIED'
stop.orderId;

const target = await high.portfolio.setTarget({
  tradingSymbol: 'RELIANCE-EQ', flavor: 'REGULAR', productType: 'INTRADAY', targetPrice: 2600,
});
target.limitPrice; // same as the target price
```

The runnable versions live in [`examples/`](./examples):
[`intraday-candles.mjs`](./examples/intraday-candles.mjs),
[`technicals.mjs`](./examples/technicals.mjs) and
[`position-stoploss-target.mjs`](./examples/position-stoploss-target.mjs).
The stop-loss one places real exit orders, so read its header before running it.

### Technical indicators

`scrips.technicals` computes up to 30 indicators for up to 5 NSE/BSE equity or
index instruments at one timeframe (`1`, `5`, `15` or `D`), from closed candles
only. It needs a data plan, and is limited to 20 calls a minute and 1200 an hour.

```ts
const { results } = await high.scrips.technicals({
  scrips: [{ tradingSymbol: 'RELIANCE-EQ' }, { exchangeSegment: 'NSE', scripCode: '26000' }],
  timeframe: 'D',
  indicators: ['SMA_20', 'RSI_14', 'MACD', 'PIVOT_CLASSIC'],
});

for (const result of results) {       // in request order
  if (result.error) continue;         // one scrip failing does not fail the call
  result.data?.['RSI_14'];            // a number
  result.data?.['MACD'];              // { macd, signal, hist }
}
```

The ids are `SMA_` and `EMA_` for 5, 10, 20, 50, 100 and 200, then `RSI_14`,
`MACD_HIST`, `MACD`, `STOCH`, `STOCHRSI_14`, `ATR_14`, `ADX_14`, `DMI_14`, `UO`,
`ROC`, `WILLR`, `PIVOT_CLASSIC`, `PIVOT_FIBONACCI` and `PIVOT_CAMARILLA`. Most
values are numbers. `STOCH` is `{ k, d }`, `MACD` is `{ macd, signal, hist }`,
`DMI_14` is `{ adx, plusDi, minusDi }`, and the pivots are `{ pivot, r1, r2, r3,
s1, s2, s3 }`, with `r4` and `s4` too for Camarilla. An indicator without enough
history is absent from `data`.

### Option chain Greeks

Pass `includeGreeks` to add implied volatility and Greeks to each leg, plus a
chain `summary` and the `pricing` inputs. `rate` is the risk-free rate as a
fraction from 0 to 0.25, default `0.065`.

```ts
const chain = await high.scrips.optionChain({
  tradingSymbol: 'RELIANCE-EQ', strikeCount: 5, includeGreeks: true, rate: 0.07,
});

chain.optionChain[0]?.call.analytics?.delta; // iv, delta, gamma, theta, vega, rho, intrinsic, timeValue
chain.summary?.maxPain;                      // atmStrike, atmIv, pcrOi, straddlePrice, ...
chain.pricing?.spot;                         // model, expiry, timeToExpiryYears, rate, ...
```

`iv` is in percent. Every analytics value can be absent when it cannot be
computed, and so can `summary` and `pricing` when the underlying has no quote.

### Quantities and MCX

Order, trade and position quantities are in units (lots × lot size for
derivatives), MCX included. An MCX order that is not a whole number of lots is
rejected with `QUANTITY_NOT_IN_LOTS`. The exception is `orders.charges`: the
`quantity` it returns is in lots for instruments with a lot size above 1.

### Other response fields

The API leaves out a field that has no value. These are optional, except the two
margin figures, which are always present:

| Field | What it is |
|---|---|
| `auth.generateAccessToken` → `dataPlan` | Data API subscription when the token was issued: `active`, `planCode`, `expiresAt`, `cancelAtPeriodEnd` |
| `portfolio.funds` → `normalMarginUtilised`, `mtfMarginUtilised` | Margin used on normal and on MTF positions, as positive amounts |
| `orders.charges` → `funding` | Your share and the broker's share of an MTF order; only for MTF on an eligible equity |
| `market.status` → `ocassion` | Holiday name or `Weekend`, spelt as the API spells it |
| touchline → `volume` | Derivatives only, and currently usually absent |

### Instrument list

The scrip master — every instrument HIGH knows, as a CSV — in five categories:
`all`, `equity`, `derivatives`, `commodity`, `etfs`. It needs no `apiKey` and no
`accessToken`; it is public data, so `instruments` works on a client built with
no credentials at all.

`stream` is the primary form — an `AsyncIterable` that parses rows as they
arrive rather than holding the whole file in memory. `all` and `derivatives`
are tens of megabytes; prefer `stream` for those. `list` materialises an array
and suits the smaller categories.

```ts
for await (const row of high.instruments.stream('equity')) {
  console.log(row.highTradingSymbol, row.symbol, row.lotSize);
}

const commodities = await high.instruments.list('commodity');
```

Every row has these 17 fields. Blank cells come through as `undefined`, never
an empty string:

| Field | Type | Notes |
|---|---|---|
| `exchange` | `string` | |
| `segment` | `string` | |
| `instrument` | `string` | The scrip's own type (e.g. equity, future, option) |
| `highTradingSymbol` | `string` | |
| `scripKey` | `string` | |
| `isin` | `string?` | Equity only |
| `scripCode` | `number` | Integer, broker-assigned |
| `symbol` | `string` | |
| `name` | `string` | May contain commas — parsed properly, not by splitting on `,` |
| `groupSeries` | `string?` | |
| `hasFno` | `number` | `1` or `0` |
| `underlyingSymbol` | `string?` | Derivatives only |
| `expiry` | `string?` | Derivatives only, left as the CSV's own date string |
| `optionType` | `string?` | Options only |
| `strikePrice` | `number?` | Options only |
| `priceTick` | `number` | Integer. Its scale is segment-specific — never rescaled by the SDK |
| `lotSize` | `number` | Integer |

These files are rebuilt once each trading morning and do not change intraday —
cache the result yourself rather than calling this on every request. `all` and
`derivatives` are large downloads (tens of megabytes), so give a call more time
if your connection or your own row processing needs it:

```ts
const rows = await high.instruments.list('all', { timeoutMs: 120_000 });
```

## Live datafeed

`HighFeed` is a second client, separate from `HighClient`, built from the same
options and credentials. It streams live quotes, market depth and index values
over a WebSocket.

- [Requirements and install](#requirements-and-install)
- [Feed quick start](#feed-quick-start)
- [Scrip keys and exchanges](#scrip-keys-and-exchanges)
- [Subscribe](#subscribe)
- [Unsubscribe](#unsubscribe)
- [Channels and lite/full modes](#channels-and-litefull-modes)
- [Index feed](#index-feed)
- [Data models](#data-models)
- [Events, errors and reconnection](#events-errors-and-reconnection)
- [Limits and known limitations](#limits-and-known-limitations)

### Requirements and install

```bash
npm install @high/openapi
```

- Node 20 or newer, ESM or CommonJS.
- A HIGH access token, passed as `accessToken` or set in `HIGH_ACCESS_TOKEN`.
- The production environment. There is no sandbox datafeed: a client configured
  for `sandbox` (by option or by `HIGH_ENVIRONMENT`) throws `HighFeedError` at
  construction.

The feed is at `wss://open-feed.high.live`. You can override it with the
`wsBaseUrl` option or `HIGH_WS_BASE_URL`; the environment variable is ignored
when you pass `environment` explicitly.

The feed also uses the `timeoutMs` (how long to wait for the server to answer),
`userAgent`, `logLevel` and `logSink` options.

### Feed quick start

```ts
import { HighFeed } from '@high/openapi';

const feed = new HighFeed({ accessToken: process.env.HIGH_ACCESS_TOKEN });

feed.on('quote', ({ scripKey, data }) => {
  console.log(scripKey, data.lastTradedPrice);
});
feed.on('depth', ({ scripKey, data }) => {
  console.log(scripKey, data.levels, data.bids[0]?.price, data.asks[0]?.price);
});
feed.on('index', ({ scripKey, data }) => {
  console.log(scripKey, data.indexValue);
});
feed.on('error', (error) => {
  console.error(error.message);
});

await feed.connect();
await feed.subscribeQuotes(['NSE@2885']); // RELIANCE
await feed.subscribeDepth(['NSE@2885']); // five-level book
await feed.subscribeIndices(['NSE@26000']); // Nifty 50

setTimeout(() => void feed.close(), 60_000);
```

Register listeners before subscribing: the first tick can arrive before the
subscribe call resolves.

Instead of listeners you can read every tick from one async iterator. The loop
ends when you call `close()`.

```ts
for await (const tick of feed) {
  if (tick.kind === 'quote') console.log(tick.data.lastTradedPrice);
  if (tick.kind === 'depth') console.log(tick.data.bids[0]?.price);
  if (tick.kind === 'index') console.log(tick.data.indexValue);
}
```

### Scrip keys and exchanges

Every instrument is named by its HIGH scrip key, `<Exchange>@<Token>`, where the
token is numeric: `NSE@2885`.

| Exchange | Market | Example |
|---|---|---|
| `NSE` | NSE cash and NSE indices | `NSE@2885` |
| `NSEFO` | NSE futures and options | `NSEFO@52190` |
| `BSE` | BSE cash and BSE indices | `BSE@532540` |
| `BSEFO` | BSE futures and options | `BSEFO@842150` |
| `MCXFO` | MCX futures and options | `MCXFO@227915` |

MCX spot (`MCX@...`) has no feed and is rejected, as is any other prefix. The
`scripKey` column of the [instrument list](#instrument-list) is the place to
look up keys; contracts expire, so do not copy the derivative tokens above.

A method takes an array of keys (strings, `ScripKey`s or a mix) or a
`FeedRequest`:

```ts
import { FeedExchange, FeedMode, ScripKey } from '@high/openapi';

const reliance = new ScripKey(FeedExchange.NSE, 2885);
const tcs = ScripKey.parse('NSE@11536');

await feed.subscribeQuotes([reliance, 'NSE@1594']);
await feed.subscribeQuotes({ scripKeys: [tcs], mode: FeedMode.LITE });
```

### Subscribe

Call `connect()` first. Each method returns a promise that resolves once the
server has acknowledged the request.

| Method | Modes | Events |
|---|---|---|
| `subscribeQuotes(keys, mode?)` | `full` (default), `lite` | `quote`; also a one-level `depth` when the best bid or ask changes |
| `subscribeDepth(keys)` | none | `depth`, five levels a side |
| `subscribeIndices(keys, mode?)` | `lite` (default), `full` | `index` |

- A `mode` argument overrides `FeedRequest.mode`.
- Subscribing to a key already held in that mode does nothing.
- Quote and depth methods reject index keys, and `subscribeIndices` rejects
  everything else.
- A large call is split into several requests. If one fails, the keys from the
  requests already acknowledged stay subscribed.

`snapshotQuotes(keys, mode?)`, `snapshotDepth(keys)` and
`snapshotIndices(keys, mode?)` ask for an immediate refresh, which arrives as an
ordinary tick. The keys must already be subscribed in that mode. The default
modes are the same as for subscribe, and the server sends no acknowledgement.

### Unsubscribe

Each unsubscribe call removes exactly one mode. Without a mode it uses the same
default as subscribe.

| Call | Removes | Keeps |
|---|---|---|
| `unsubscribeQuotes(keys)` | `full` quotes | `lite` quotes, depth |
| `unsubscribeQuotes(keys, 'full')` | `full` quotes | `lite` quotes, depth |
| `unsubscribeQuotes(keys, 'lite')` | `lite` quotes | `full` quotes, depth |
| `unsubscribeDepth(keys)` | the five-level book | quotes, including their one-level `depth` events |
| `unsubscribeIndices(keys)` | `lite` index | `full` index |
| `unsubscribeIndices(keys, 'lite')` | `lite` index | `full` index |
| `unsubscribeIndices(keys, 'full')` | `full` index | `lite` index |

A `FeedRequest` works the same way: its `mode` is used unless you pass a `mode`
argument, and the default applies when neither is given.

Unsubscribing something you do not hold in that mode does nothing and raises no
error. In particular, `unsubscribeQuotes(keys)` does not end a `lite`
subscription. To drop a key completely, remove each mode you subscribed:

```ts
await feed.unsubscribeQuotes(['NSE@2885'], 'full');
await feed.unsubscribeQuotes(['NSE@2885'], 'lite');
await feed.unsubscribeDepth(['NSE@2885']);
```

To drop everything, call `close()`. A closed feed cannot be reconnected; create a
new one.

### Channels and lite/full modes

| Mode | Quote fields | Index fields |
|---|---|---|
| `lite` | last price, previous close, change, change percent, symbol | the same fields as `full` |
| `full` | every field the feed has for the instrument | every field the feed has for the index |

The feed server decides what each mode sends.

The SDK chooses the feed channel from the method and the mode, and switches the
full channels to full mode on every connection. You never pass a channel number.
The numbers are exported as `FeedChannel` for reference.

| `FeedChannel` | Number | Used by |
|---|---|---|
| `LITE` | 1 | Quotes, `lite` |
| `FULL` | 2 | Quotes, `full` |
| `DEPTH` | 3 | Depth |
| `INDEX` | 4 | Indices, `lite` |
| `INDEX_FULL` | 5 | Indices, `full` |

**Switching a subscription from one mode to the other.** There is no single
call: subscribe in the new mode, then unsubscribe the old one. In that order the
key stays subscribed throughout.

```ts
// full -> lite
await feed.subscribeQuotes(['NSE@2885'], 'lite');
await feed.unsubscribeQuotes(['NSE@2885'], 'full');

// lite -> full
await feed.subscribeQuotes(['NSE@2885'], 'full');
await feed.unsubscribeQuotes(['NSE@2885'], 'lite');
```

After a quote leaves `full`, the fields only `full` supplies are removed from its
later `data`, so you do not read values that have stopped updating. An index
keeps all its fields, because its two modes carry the same ones.

A key may also stay in both modes. It still produces one stream of `quote` events
under its scrip key; events do not say which mode they came from.

### Index feed

Indices have their own methods and their own `IndexTick` model, and are `lite`
unless you ask for `full`.

```ts
await feed.subscribeIndices(['NSE@26000', 'BSE@19000']);
await feed.subscribeIndices(['NSE@26009'], 'full');
```

Only the 88 index keys built into the SDK are accepted. Common ones:

| Key | Index |
|---|---|
| `NSE@26000` | Nifty 50 |
| `NSE@26009` | Nifty Bank |
| `NSE@26037` | Nifty Fin Service |
| `NSE@26074` | Nifty Mid Select |
| `NSE@26013` | Nifty Next 50 |
| `NSE@26017` | India VIX |
| `BSE@19000` | Sensex |
| `BSE@19012` | Bankex |

The full list is in
[`src/feed/index-feed-map.json`](https://github.com/high-live/high-sdk-node/blob/main/src/feed/index-feed-map.json).

### Data models

#### Tick events

`quote`, `depth` and `index` listeners, and the async iterator, receive
`QuoteTickEvent`, `DepthTickEvent` and `IndexTickEvent`. Their union is
`FeedTickEvent`.

| Field | Type | Meaning |
|---|---|---|
| `kind` | `'quote' \| 'depth' \| 'index'` (`FeedKind`) | Which event this is |
| `scripKey` | `string` | The key you subscribed with |
| `data` | `Quote \| Depth \| IndexTick` | The current values |
| `changedFields` | `ReadonlySet<string>` | What this update carried |

The feed sends only what changed. The SDK merges each update, so `data` is the
complete current picture and `changedFields` says what moved:

- `quote` and `index`: `Quote` or `IndexTick` property names, such as
  `lastTradedPrice`. A field the SDK does not name appears under the feed's own
  name, as in `extra`.
- one-level `depth` (from a quote): `bestBidPrice`, `bestBidQuantity`,
  `bestAskPrice`, `bestAskQuantity`.
- five-level `depth`: `bids` and `asks`, for the sides that changed.

Prices are decimal strings, never floats. Times are read as IST and returned as
`Date`. Apart from the fields marked "always", a model field is absent until the
feed supplies it.

#### Fields on every tick model

| Field | Type | Meaning |
|---|---|---|
| `scripKey` | `string` | Always. `<Exchange>@<Token>` |
| `feederTime` | `Date` | The feed server's time for the data |
| `ddsTime` | `Date` | The distribution server's time |
| `receivedAt` | `Date` | When the update was decoded, on your machine's clock |
| `multiplier` | `number` | Contract multiplier, already applied to prices |
| `precision` | `number` | Decimal places of the prices |

#### `Quote`

| Field | Type | Meaning |
|---|---|---|
| `tradingSymbol` | `string` | Exchange trading symbol |
| `lastTradedPrice` | `string` | Last traded price |
| `lastTradedQuantity` | `number` | Quantity of the last trade |
| `lastTradedTime` | `Date` | Time of the last trade |
| `volume` | `number` | Quantity traded today |
| `turnover` | `string` | Value traded today |
| `averageTradePrice` | `string` | Volume-weighted average price today |
| `open` | `string` | Today's open |
| `high` | `string` | Today's high |
| `low` | `string` | Today's low |
| `previousClose` | `string` | The prior session's close |
| `yearHigh` | `string` | 52-week high |
| `yearLow` | `string` | 52-week low |
| `change` | `string` | Change from `previousClose` |
| `changePercent` | `string` | Percentage change |
| `bestBidPrice` | `string` | Highest bid |
| `bestBidQuantity` | `number` | Quantity at the best bid |
| `bestAskPrice` | `string` | Lowest ask |
| `bestAskQuantity` | `number` | Quantity at the best ask |
| `totalBuyQuantity` | `number` | Total quantity bid |
| `totalSellQuantity` | `number` | Total quantity offered |
| `openInterest` | `number` | Open interest (derivatives) |
| `previousOpenInterest` | `number` | Previous session's open interest |
| `openInterestChange` | `number` | Change in open interest, when the server's protocol supports it |
| `openInterestChangePercent` | `string` | The same as a percentage |
| `lowerCircuitLimit` | `string` | Lower circuit limit |
| `upperCircuitLimit` | `string` | Upper circuit limit |
| `feedTime` | `Date` | The exchange's time for the data |
| `extra` | `Record<string, string>` | Feed fields the SDK does not name, under the feed's names |

#### `Depth`

| Field | Type | Meaning |
|---|---|---|
| `tradingSymbol` | `string` | Exchange trading symbol |
| `levels` | `1 \| 5` | Always. `1` from a quote, `5` from a depth subscription |
| `source` | `'quote' \| 'depth'` | Always. Which subscription produced it |
| `bids` | `DepthLevel[]` | Always. Buy side, best first, `levels` entries |
| `asks` | `DepthLevel[]` | Always. Sell side, best first, `levels` entries |

#### `DepthLevel`

| Field | Type | Meaning |
|---|---|---|
| `price` | `string` | Price at this level |
| `quantity` | `number` | Quantity at this level |
| `orders` | `number` | Number of orders; absent from a one-level book |

#### `IndexTick`

| Field | Type | Meaning |
|---|---|---|
| `indexName` | `string` | The index's name on the feed |
| `indexValue` | `string` | Current value |
| `previousClose` | `string` | The prior session's close |
| `open` | `string` | Today's open |
| `high` | `string` | Today's high |
| `low` | `string` | Today's low |
| `yearHigh` | `string` | 52-week high |
| `yearLow` | `string` | 52-week low |
| `change` | `string` | Change from `previousClose` |
| `changePercent` | `string` | Percentage change |
| `feedTime` | `Date` | The exchange's time for the value |
| `extra` | `Record<string, string>` | Feed fields the SDK does not name |

#### `SystemMessage` and `ClientMessage`

Exchange-wide notices and messages addressed to your connection. They are not
tied to a subscription and do not appear in the async iterator.

| `SystemMessage` field | Type | Meaning |
|---|---|---|
| `code` | `number` | Message type: 21 market status, 22 exchange message |
| `name` | `string` | The server's name for the type, or the number as text |
| `message` | `unknown` | Parsed JSON, or text. Its fields are not published |

| `ClientMessage` field | Type | Meaning |
|---|---|---|
| `message` | `string` | Message text |
| `number` | `number?` | Server's message number |
| `scripKey` | `string?` | The instrument concerned, if the message names one |

#### Argument models

| Model | Definition |
|---|---|
| `FeedExchange` | `'NSE' \| 'NSEFO' \| 'BSE' \| 'BSEFO' \| 'MCXFO'` |
| `ScripKey` | `exchange: FeedExchange` and `token: string`. Build with `new ScripKey(exchange, token)` (token `string \| number`) or `ScripKey.parse(text)`; `String(key)` gives `<Exchange>@<Token>`. Invalid input throws `HighFeedError` |
| `FeedMode` | `'lite' \| 'full'` |
| `FeedRequest` | `scripKeys: ScripKey[]` and optional `mode: FeedMode` |
| `FeedKeys` | `FeedRequest`, or an array of `string \| ScripKey` |
| `FeedChannel` | `1 \| 2 \| 3 \| 4 \| 5`, see the channel table |

`FeedExchange`, `FeedMode` and `FeedChannel` are each exported as both a type and
an object of named values (`FeedMode.LITE`, `FeedChannel.DEPTH`).

### Events, errors and reconnection

| Event | Argument | When |
|---|---|---|
| `quote` | `QuoteTickEvent` | A quote update |
| `depth` | `DepthTickEvent` | A book update |
| `index` | `IndexTickEvent` | An index update |
| `systemMessage` | `SystemMessage` | A market status or exchange message |
| `clientMessage` | `ClientMessage` | A message for this connection |
| `connected` | none | Connected, or reconnected with subscriptions restored |
| `disconnected` | `{ code?, reason? }` | The connection dropped |
| `reconnecting` | `{ attempt, delayMs }` | A retry is scheduled |
| `error` | `Error` | A socket error, a token rejected during reconnection, or a listener that threw |

Without an `error` listener these errors are logged through `logSink` (subject to
`logLevel`, which is `silent` by default) instead of crashing the process.

There are two error classes:

- `HighFeedAuthError`: the server rejected the token. It is never retried. It
  carries `stCode`, `msg` and `reason` (`FeedAuthFailureReason`: `noDataPlan`,
  `invalidToken`, `malformedRequest` or `unknown`). The underlying datafeed
  library currently reports every rejection as `11001` / `failed`, so expect
  `unknown`.
- `HighFeedError`: everything else, such as a bad scrip key, a limit, a call
  while not connected, a refused or unanswered request, or a socket that could
  not be opened.

```ts
import { HighFeedAuthError } from '@high/openapi';

try {
  await feed.connect();
} catch (error) {
  if (error instanceof HighFeedAuthError) console.error(error.stCode, error.msg);
  else throw error;
}
```

**Reconnection.** If an established connection drops, or nothing arrives for 45
seconds, the SDK reconnects with a delay of 500 ms doubling to 30 s; it starts
again at 500 ms only after a connection has lasted 30 seconds. It
authenticates again, restores channel modes and every subscription, and then
emits `connected`. Each restored instrument starts from fresh values.

A failed first `connect()` is not retried. Call it again yourself. Subscribe,
unsubscribe and snapshot calls made while disconnected reject; subscriptions you
already hold are restored without any action.

If the token is rejected during a reconnection, the SDK emits `error` and stops.
That feed cannot be reused: `connect()` throws. Close it, create a new one with a
fresh token and subscribe again. Its async iterator does not end until you call
`close()`.

**Unanswered requests.** If the server does not acknowledge a subscribe or
unsubscribe within `timeoutMs`, the call rejects and the SDK drops the connection
and reconnects, because acknowledgements cannot be matched to requests. Calls
made before `connected` is emitted again reject. The keys of a failed subscribe
are not held; those of a failed unsubscribe still are.

### Limits and known limitations

- **2000 scrips per connection**, counted as distinct scrip keys: one key held
  as `lite`, `full` and depth counts once, and index keys count too. A subscribe
  call that would pass the limit throws `HighFeedError` and nothing is sent. A
  lower limit declared by the server is honoured.
- **5 connections per API key.** Each `HighFeed` is one connection, and every
  process using the key counts towards the same five. The SDK cannot see other
  processes, so it does not enforce this; `close()` feeds you no longer need. How
  the server refuses a sixth connection has not been observed. An authentication
  refusal throws `HighFeedAuthError` and is not retried; a refused or dropped
  socket is retried with growing delays once the feed has connected (up to 30 s
  apart), and makes `connect()` reject if it has not.
- **100 scrips per request.** You can pass more: subscribe, unsubscribe,
  snapshot and the replay after a reconnect are split into requests of at most
  100 (fewer if the server says so), sent one after another.
- **If one of those requests fails,** the call rejects and the later requests are
  not sent. A subscribe keeps the keys of the requests already acknowledged, and
  an unsubscribe has removed only those, so repeating the same call finishes the
  job. A snapshot's earlier requests have already gone. A replay that fails is
  started again from the beginning on a new connection, and `connected` is not
  emitted until all of it succeeds.
- The async iterator holds at most 10,000 unread ticks. When it falls further
  behind, or is never started, the oldest are dropped without notice. Listeners
  miss nothing. A later `quote`, `index` or five-level `depth` tick still carries
  the merged values, but a dropped tick's `changedFields` is lost. An iterator
  started late begins with up to 10,000 earlier ticks.
- The iterator has one queue: if two loops read it, each tick goes to only one.
- Do not let a listener throw. The error is reported on `error`, but other ticks
  that arrived in the same message are dropped.
- The automated tests run against a fake server. Field coverage per mode, message
  timing and the formats of system messages have not been confirmed against live
  market data.

`HighFeed` runs on the HyperSync JS SDK v7.10.2, shipped in `vendor/` and
compiled into `dist/`; there is nothing extra to install. It is third-party code
and not covered by the MIT licence (see
[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)). Each connection runs its own
copy, so several `HighFeed`s can live in one process. The SDK discards the
library's console output, never logs the access token and writes no files. When
the library cannot decode a message it sends a diagnostic report (the reason, and
possibly the message and subscribed instruments) back to the feed server. `ws` is
the package's one runtime dependency; `HighClient` does not use it.

## Regenerating from the spec

Types come from the canonical spec at the commit pinned in `spec.lock.json`.

```bash
npm run regenerate   # rewrites generated/ from that commit
```

`generated/` is committed and never hand-edited. To move to a newer contract,
update `spec.lock.json`, regenerate, and commit both.

`src/feed/index-map.generated.ts` — the datafeed's index-name table — has its
own generator, from the committed `src/feed/index-feed-map.json`:

```bash
npm run regenerate:index-map
```

## Development

```bash
npm test        # vitest
npm run check   # typecheck + test + build
```

Tests run against a real local HTTP server rather than a mocked `fetch`, so a
change in how requests are built is caught rather than asserted around. The
datafeed's tests (`tests/feed/`) run the vendored library over a real local
WebSocket against a fake server (`tests/feed/server.ts`) that speaks its binary
protocol. They do not show that the production server behaves the same way.

## Licence

MIT. See [LICENSE](./LICENSE). The vendored datafeed library is excluded; see
[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
