# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `scrips.technicals`, covering `POST /scrips/technicals`: indicator values for
  up to 5 NSE/BSE equity or index instruments, with the exported
  `TechnicalsRequest` type and `examples/technicals.mjs`.
- `scrips.optionChain` accepts `includeGreeks` and `rate`, and returns
  `summary`, `pricing` and per-leg `analytics`.
- Response fields: `dataPlan` on the access token, `normalMarginUtilised` and
  `mtfMarginUtilised` on funds, `funding` on order charges, `ocassion` on market
  status and `volume` on a touchline.
- `HighApiError.data`, carrying `orderId` for an order that was registered and
  then rejected.
- `scrips.historical` and `scrips.intraday` accept the `NSECDS` and `MCX`
  exchange segments.
- More codes in `ERROR_CODES`, matching the spec's catalogue.
- `profile.get`, covering `GET /profile`: the account holder's identity, demat
  and bank details as a `Profile`. PAN, Aadhaar and bank account numbers come
  back masked to their last four characters.
- Datafeed argument models `FeedExchange`, `FeedMode`, `ScripKey`,
  `FeedRequest` and `FeedKeys`, and the `FeedChannel` constants. Every
  subscribe, unsubscribe and snapshot method accepts them as well as strings.
- `lite` and `full` modes for quote and index subscriptions.
- `Quote` gains `bestBidPrice`, `bestBidQuantity`, `bestAskPrice`,
  `bestAskQuantity`, `previousOpenInterest`, `openInterestChange` and
  `openInterestChangePercent`; `IndexTick` gains `yearHigh` and `yearLow`; all
  tick models gain `feederTime`, `ddsTime` and `receivedAt`, and `Depth` also
  `tradingSymbol`, `multiplier` and `precision`.
- `systemMessage` and `clientMessage` events.
- `THIRD-PARTY-NOTICES.md`.

### Changed

- `HighFeed` now runs on the vendored HyperSync datafeed SDK (v7.10.2) and its
  binary protocol.
- The default datafeed URL is `wss://open-feed.high.live`.
- A quote update that changes only the best bid or ask now raises a `quote`
  event as well as a `depth` event.
- Quotes are subscribed in `full` mode and indices in `lite` mode unless told
  otherwise, so index ticks may carry fewer fields than before.
- `NSE@26002`, `26020`, `26034`, `26040`, `26044` and `26046` are no longer
  rejected as ambiguous, and `NSE@26144` (Nifty Housing) is added.
- A connection holds at most 2000 distinct scrip keys. Larger calls are still
  split into requests of at most 100.
- The reconnect delay starts over only after a connection has lasted 30 seconds,
  so one the server accepts and then drops is not retried every half second.
- The server allows 5 connections per API key (documented, not enforced).
- A rejected token is reported as `stCode` 11001, `failed`.
- The async iterator keeps at most 10,000 unread ticks, dropping the oldest.
- Five-level `depth` events report `changedFields` as `bids` and `asks` instead
  of feed field codes.
- Dropping `full` mode for a quote still held in `lite` removes the full-mode
  fields from its later ticks.
- A subscribe or unsubscribe the server does not acknowledge now reconnects the
  feed, so a late acknowledgement cannot answer a later request.
- After a token is rejected during a reconnection, `connect()` throws.
- MCX quantities are in units (lots × lot size) on orders, trades and positions,
  like every other exchange. If you passed lots, multiply by the lot size.
- The types are regenerated from the updated spec. `POST /orders` is documented
  as answering 201, and `GET /auth/validate-token` is no longer in the spec (the
  SDK never wrapped it).

## [0.1.0] — 2026-10-24

Coverage: 28 of the 31 operations in the pinned spec — 27 authenticated
operations across five namespaces (`auth`, `orders`, `portfolio`, `scrips`,
`market`) plus the public instrument list. Not wrapped: token validation and
the consent flow (generate and consume).

### Added

- `scrips.intraday`, covering `POST /scrips/intraday`: OHLCV candles for the
  most recent trading session, in the same columnar shape as `historical`.
  Works over a weekend or holiday.
- `portfolio.setStoploss` and `portfolio.setTarget`, covering
  `PATCH /portfolio/positions/stoploss` and `/target`. Each places a new exit
  order on an open position or amends the existing one, and returns a
  `PositionRiskOrderResult`. The quantity comes from the live position. Both
  need a registered static IP and are never retried.
- Exported request types `IntradayRequest`, `SetStoplossRequest` and
  `SetTargetRequest`.

### Changed

- The spec is pinned to commit `c1f37de` and the types are regenerated from it.
- `scrips.historical` accepts `exchangeSegment` with `scripCode` in place of
  `tradingSymbol`. `tradingSymbol` is no longer required by the request type.

### Removed

- The `logo` field is removed from `ScripInfo`. The API no longer returns it.

## [0.0.1] — 2026-09-28

First release. Pre-1.0: the surface may still change.

### Added

- `HighClient` covering 24 of the 27 HIGH Open API operations across five
  namespaces: `auth`, `orders`, `portfolio`, `scrips` and `market`.
- `instruments.stream` and `instruments.list`, covering the instrument list —
  17 typed fields, five categories (`all`, `equity`, `derivatives`,
  `commodity`, `etfs`), no credentials required. `stream` parses rows as they
  arrive rather than buffering the whole file; `instrumentsAllowedHosts`
  configures which hosts the SDK will download from.
- Types generated from the canonical OpenAPI contract, pinned by commit in
  `spec.lock.json` and regenerated with `npm run regenerate`.
- Configuration by `environment` (`production` / `sandbox`) or explicit
  `baseUrl`, with an independently settable `versionPath`, and environment
  variable fallbacks. An unknown environment or a bad numeric option fails at
  construction.
- One `HighApiError` for every failure, including timeouts and transport
  failures, carrying `status`, `code`, `requestId`, `messages` and `body`.
- Retries for `GET` and `HEAD` only, on 429 and 5xx, honouring `Retry-After` in
  both its forms, capped by `maxRetryDelayMs`. Writes are never retried.
- Configurable logging (`silent` to `debug`) with ISO-8601 timestamps, request
  and response bodies at `debug`, and credential redaction throughout.
- Cancellation through an `AbortSignal` on every method, honoured during a
  retry delay as well as during a request.
- Dual ESM and CJS builds with type declarations.
- `HighFeed`, a live datafeed client separate from `HighClient`, built from
  the same options and credentials. Production only — there is no sandbox
  feed, and a client configured for one refuses construction. Subscribes by
  HIGH scrip key through three dedicated method pairs —
  `subscribeQuotes`/`unsubscribeQuotes`, `subscribeDepth`/`unsubscribeDepth`,
  `subscribeIndices`/`unsubscribeIndices` — plus a matching `snapshotX` for
  each; an index key is rejected by the quote/depth methods and a non-index
  key by the index methods, in both directions. Merges the feed's delta ticks
  into complete typed snapshots (`Quote`, `Depth`, `IndexTick`) carrying a
  `changedFields` set, with prices kept as exact decimal strings and
  timestamps parsed as IST wall-clock. Splits a FULL market-watch tick's
  quote and top-of-book fields into two separate events, and never presents
  the resulting one-level book as a five-level one. Delivery is both an event
  emitter and an `AsyncIterable`. Reconnects on transport failure with
  backoff, re-authenticating and re-subscribing everything before reporting
  connected again; a rejected `cn` handshake (`HighFeedAuthError`, carrying
  `stCode`/`msg`/a named `reason`) is never retried or reconnected. Adds `ws`
  as the package's one runtime dependency, used only by `HighFeed`.

### Notes

- The redirect consent flow and token introspection are not wrapped. Auth is
  the TOTP endpoint only.
- Six scripKeys in the scrip master (e.g. `NSE@26002`) genuinely resolve to
  more than one index — one shared token, different index names — a data
  defect, not a join artefact. `HighFeed` rejects them explicitly, naming
  every candidate, rather than picking one. See `AMBIGUOUS_INDEX_KEYS` in
  `src/feed/index-map.generated.ts`.
