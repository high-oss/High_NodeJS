// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { EventEmitter } from 'node:events';

import { type HighClientOptions, resolveConfig, type ResolvedConfig } from '../config.js';
import { FeedExchange, type FeedKeys, FeedMode, type ScripKey } from './args.js';
import { AsyncQueue } from './async-queue.js';
import type { FeedChannel } from './channels.js';
import { classifyAuthFailure, HighFeedAuthError, HighFeedError } from './errors.js';
import { openVendorSession, type VendorSession } from './hypersync.js';
import { type FeedIdentity, feedTopicOf, translateScripKey } from './key-translation.js';
import {
  buildDepth,
  buildIndexTick,
  buildQuote,
  buildTopOfBookDepth,
  changedWireKeys,
  type ClientMessage,
  type FeedKind,
  type FeedTickEvent,
  mergeRaw,
  type RawTick,
  type SystemMessage,
  toLiteQuote,
} from './models.js';
import {
  type AuthAck,
  CHANNELS,
  FULL_MODE_CHANNELS,
  isAuthAck,
  isSubUnsubAck,
  KIND_PREFIX,
  type SubUnsubAck,
} from './wire.js';

export type {
  ClientMessage,
  Depth,
  DepthLevel,
  DepthTickEvent,
  FeedKind,
  FeedTickEvent,
  IndexTick,
  IndexTickEvent,
  Quote,
  QuoteTickEvent,
  SystemMessage,
} from './models.js';
export { HighFeedAuthError, HighFeedError } from './errors.js';
export type { FeedAuthFailureReason } from './errors.js';

type FeedState = 'idle' | 'connecting' | 'authenticating' | 'connected' | 'reconnecting' | 'closed' | 'failed';

interface Limits {
  readonly maxScripPerConn: number;
  readonly maxScripPerReq: number;
}

interface Pending<T> {
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

/** What each event on `HighFeed` carries, for `on`/`once`/`off`. */
export interface HighFeedEventMap {
  connected: [];
  disconnected: [detail: { code?: number; reason?: string }];
  reconnecting: [detail: { attempt: number; delayMs: number }];
  error: [error: Error];
  quote: [event: Extract<FeedTickEvent, { kind: 'quote' }>];
  depth: [event: Extract<FeedTickEvent, { kind: 'depth' }>];
  index: [event: Extract<FeedTickEvent, { kind: 'index' }>];
  systemMessage: [message: SystemMessage];
  clientMessage: [message: ClientMessage];
}

// A closed socket, dead but never reconnected, is worse than one that keeps
// trying: this is the backoff schedule for transport failures only — an auth
// rejection never reaches this path (see the plan's "auth is a gate" rule).
const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 30_000;
// The backoff starts over only after a connection that lasted this long, so a
// server that accepts and then drops one (e.g. over its connection limit) is
// not retried in a tight loop.
const STABLE_CONNECTION_MS = 30_000;

// A dead-but-open socket delivers nothing and closes nothing on its own.
// Any inbound frame — tick, ack, anything — resets this timer; its expiry is
// treated as a transport failure and folds into the same reconnect path.
const IDLE_TIMEOUT_MS = 45_000;

// Ticks kept for an async iterator that is behind, or was never started.
const MAX_QUEUED_TICKS = 10_000;

// The feed's limits. A server that declares lower ones is honoured.
const MAX_SCRIPS_PER_REQUEST = 100;
/** Unique scrip keys, however many ways each is subscribed. */
const MAX_SCRIPS_PER_CONNECTION = 2000;

const KINDS = ['quote', 'depth', 'index'] as const;
const MODES = [FeedMode.LITE, FeedMode.FULL] as const;
/** The prefix of each kind's merged tick state. */
const STATE_PREFIX = { quote: 'sf', depth: 'dp', index: 'if' } as const;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The distinct scrip keys and the mode a call asked for. */
function readKeys(input: FeedKeys, mode: FeedMode | undefined, fallback: FeedMode): { keys: string[]; mode: FeedMode } {
  const request = Array.isArray(input) ? undefined : (input as { scripKeys: readonly ScripKey[]; mode?: FeedMode });
  const list = request ? request.scripKeys : (input as readonly (string | ScripKey)[]);
  const chosen = mode ?? request?.mode ?? fallback;
  if (chosen !== FeedMode.LITE && chosen !== FeedMode.FULL) {
    throw new HighFeedError(`Unknown feed mode "${String(chosen)}" — expected "lite" or "full".`);
  }
  return { keys: [...new Set(list.map(String))], mode: chosen };
}

/**
 * HIGH's live datafeed — a separate client beside {@link HighClient}, built
 * from the same options and credentials. Production only: there is no
 * sandbox feed, so a client configured for one refuses construction outright.
 *
 * Subscribe by HIGH scrip key. The feed's own segment codes, tokens and
 * channel numbers never appear on this surface.
 *
 * Delivery is both an event emitter (`on('quote', …)`, `on('depth', …)`,
 * `on('index', …)`) and an async iterable over every tick regardless of kind:
 *
 * ```ts
 * const feed = new HighFeed({ accessToken });
 * await feed.connect();
 * await feed.subscribeQuotes(['NSE@2885']);
 * for await (const tick of feed) {
 *   if (tick.kind === 'quote') console.log(tick.data.lastTradedPrice);
 * }
 * ```
 */
export class HighFeed extends EventEmitter {
  private readonly config: ResolvedConfig;
  private readonly queue = new AsyncQueue<FeedTickEvent>(MAX_QUEUED_TICKS);

  private readonly subscriptions = new Map<FeedChannel, Set<string>>();
  private readonly identities = new Map<string, FeedIdentity>();
  private readonly topicToScripKey = new Map<string, string>();
  private readonly rawState = new Map<string, RawTick>();

  private session?: VendorSession;
  private state: FeedState = 'idle';
  private limits?: Limits;
  private connectPromise?: Promise<void>;
  private opQueue: Promise<unknown> = Promise.resolve();

  private pendingAuthAck?: Pending<AuthAck>;
  private pendingSubAck?: Pending<SubUnsubAck>;

  private idleTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;
  private connectedAt = 0;
  /** Set when the token is rejected during a reconnect; the feed is then finished. */
  private rejectedOnReconnect = false;

  constructor(options: HighClientOptions = {}) {
    super();
    const config = resolveConfig(options);
    if (config.environment !== 'production') {
      throw new HighFeedError(
        `HighFeed is production-only — there is no sandbox datafeed. This client was configured for ` +
          `"${config.environment}"; construct it with environment: "production" (the default) instead.`,
      );
    }
    this.config = config;
  }

  /**
   * Opens the socket, sends the auth frame, and waits for its acknowledgement
   * before returning. Idempotent while a connection attempt is in flight.
   */
  async connect(): Promise<void> {
    if (this.state === 'closed') {
      throw new HighFeedError('This HighFeed has been closed. Construct a new one to reconnect.');
    }
    if (this.rejectedOnReconnect) {
      throw new HighFeedError(
        'The datafeed rejected this access token while reconnecting, so this HighFeed cannot be reused. ' +
          'Construct a new one with a fresh token and subscribe again.',
      );
    }
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.openAndAuthenticate()
      .then(() => {
        this.emit('connected');
      })
      .catch((err: unknown) => {
        this.connectPromise = undefined;
        throw err;
      });
    return this.connectPromise;
  }

  // -- Subscriptions, one pair (plus snapshot) per kind ----------------------
  // Indices are subscribed deliberately, not as a side effect of an argument:
  // `subscribeQuotes`/`subscribeDepth` reject an index key outright, pointing
  // the caller at `subscribeIndices` instead of silently accepting a key that
  // would never tick under the wrong channel — see `assertKindMatchesIndex`.
  //
  // Each takes a list of scrip keys (strings or `ScripKey`) or a `FeedRequest`.
  // A key may be held in `lite` and `full` at once; unsubscribing one mode
  // leaves the other. A `mode` argument wins over `FeedRequest.mode`.

  /** Subscribes to quotes, `full` unless `mode` says otherwise. */
  subscribeQuotes(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doSubscribe(keys, 'quote', mode, FeedMode.FULL));
  }

  unsubscribeQuotes(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doUnsubscribe(keys, 'quote', mode, FeedMode.FULL));
  }

  /** Requests an immediate quote refresh for keys subscribed in that mode, delivered like any other tick. */
  snapshotQuotes(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doSnapshot(keys, 'quote', mode, FeedMode.FULL));
  }

  /** Subscribes to the five-level book. */
  subscribeDepth(keys: FeedKeys): Promise<void> {
    return this.enqueue(() => this.doSubscribe(keys, 'depth', FeedMode.FULL, FeedMode.FULL));
  }

  unsubscribeDepth(keys: FeedKeys): Promise<void> {
    return this.enqueue(() => this.doUnsubscribe(keys, 'depth', FeedMode.FULL, FeedMode.FULL));
  }

  /** Requests an immediate depth refresh for already-subscribed keys, delivered like any other tick. */
  snapshotDepth(keys: FeedKeys): Promise<void> {
    return this.enqueue(() => this.doSnapshot(keys, 'depth', FeedMode.FULL, FeedMode.FULL));
  }

  /** Subscribes to indices, `lite` unless `mode` says otherwise. Every key must be an index key. */
  subscribeIndices(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doSubscribe(keys, 'index', mode, FeedMode.LITE));
  }

  unsubscribeIndices(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doUnsubscribe(keys, 'index', mode, FeedMode.LITE));
  }

  /** Requests an immediate index refresh for keys subscribed in that mode, delivered like any other tick. */
  snapshotIndices(keys: FeedKeys, mode?: FeedMode): Promise<void> {
    return this.enqueue(() => this.doSnapshot(keys, 'index', mode, FeedMode.LITE));
  }

  async close(): Promise<void> {
    this.state = 'closed';
    this.clearIdleTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.queue.end();
    this.rejectPending(new HighFeedError('This HighFeed was closed.'));

    const session = this.session;
    this.session = undefined;
    await session?.close();
  }

  [Symbol.asyncIterator](): AsyncIterator<FeedTickEvent> {
    return this.queue[Symbol.asyncIterator]();
  }

  override on<K extends keyof HighFeedEventMap>(
    event: K,
    listener: (...args: HighFeedEventMap[K]) => void,
  ): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }

  override once<K extends keyof HighFeedEventMap>(
    event: K,
    listener: (...args: HighFeedEventMap[K]) => void,
  ): this {
    return super.once(event, listener as (...args: unknown[]) => void);
  }

  override off<K extends keyof HighFeedEventMap>(
    event: K,
    listener: (...args: HighFeedEventMap[K]) => void,
  ): this {
    return super.off(event, listener as (...args: unknown[]) => void);
  }

  // -- Sequenced operations --------------------------------------------------
  // subscribe/unsubscribe/snapshot run one at a time, in call order, so a sub
  // ack can never be matched against the wrong request.

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.opQueue.then(fn, fn);
    this.opQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async doSubscribe(
    input: FeedKeys,
    kind: FeedKind,
    requested: FeedMode | undefined,
    fallback: FeedMode,
  ): Promise<void> {
    this.assertConnected();
    const { keys, mode } = readKeys(input, requested, fallback);
    if (keys.length === 0) return;

    const identities = keys.map((key) => {
      const identity = translateScripKey(key);
      this.assertKindMatchesIndex(key, kind, identity.isIndex);
      return [key, identity] as const;
    });

    const channel = CHANNELS[kind][mode];
    const held = this.channelSet(channel);
    const newKeys = keys.filter((key) => !held.has(key));
    if (newKeys.length === 0) return;

    this.assertWithinConnLimit(newKeys);

    // Routed before the request goes out: the first tick can beat the acknowledgement.
    for (const [key, identity] of identities) {
      this.identities.set(key, identity);
      this.topicToScripKey.set(feedTopicOf(identity).toLowerCase(), key);
    }
    try {
      await this.sendRequests(newKeys, kind, channel, 'sub', (key) => held.add(key));
    } finally {
      for (const key of newKeys) this.release(key, kind);
    }
  }

  private async doUnsubscribe(
    input: FeedKeys,
    kind: FeedKind,
    requested: FeedMode | undefined,
    fallback: FeedMode,
  ): Promise<void> {
    this.assertConnected();
    const { keys, mode } = readKeys(input, requested, fallback);
    const channel = CHANNELS[kind][mode];
    const held = this.channelSet(channel);
    const gone = keys.filter((key) => held.has(key));
    if (gone.length === 0) return;

    await this.sendRequests(gone, kind, channel, 'unsub', (key) => {
      held.delete(key);
      this.release(key, kind);
      // A quote left on lite only stops updating the full-mode fields: drop them.
      const merged = this.rawState.get(`sf:${key}`);
      if (kind === 'quote' && mode === FeedMode.FULL && merged) {
        this.rawState.set(`sf:${key}`, toLiteQuote(merged));
      }
    });
  }

  private async doSnapshot(
    input: FeedKeys,
    kind: FeedKind,
    requested: FeedMode | undefined,
    fallback: FeedMode,
  ): Promise<void> {
    this.assertConnected();
    const { keys, mode } = readKeys(input, requested, fallback);
    const held = this.channelSet(CHANNELS[kind][mode]);
    for (const key of keys) {
      if (!held.has(key)) {
        throw new HighFeedError(
          `Cannot request a snapshot for "${key}" under kind "${kind}" in ${mode} mode — subscribe to it first.`,
        );
      }
    }

    for (const keyChunk of chunk(keys, this.requireLimits().maxScripPerReq)) {
      // A snapshot gets no acknowledgement: the refresh arrives as an ordinary tick.
      this.send({ type: `${KIND_PREFIX[kind]}sp`, scrips: this.topics(keyChunk) });
    }
  }

  private channelSet(channel: FeedChannel): Set<string> {
    let set = this.subscriptions.get(channel);
    if (!set) this.subscriptions.set(channel, (set = new Set()));
    return set;
  }

  /** Whether `key` is subscribed under `kind`, in either mode. */
  private holds(kind: FeedKind, key: string): boolean {
    return MODES.some((mode) => this.subscriptions.get(CHANNELS[kind][mode])?.has(key));
  }

  /** Forgets what is no longer needed once `key` holds nothing under `kind`. */
  private release(key: string, kind: FeedKind): void {
    if (this.holds(kind, key)) return;
    this.rawState.delete(`${STATE_PREFIX[kind]}:${key}`);
    if (KINDS.some((other) => this.holds(other, key))) return;
    const identity = this.identities.get(key);
    if (identity) this.topicToScripKey.delete(feedTopicOf(identity).toLowerCase());
  }

  private topics(keys: readonly string[]): string {
    return keys.map((key) => feedTopicOf(this.identities.get(key)!)).join('&');
  }

  private async sendRequests(
    keys: readonly string[],
    kind: FeedKind,
    channel: FeedChannel,
    action: 'sub' | 'unsub',
    acknowledged: (key: string) => void,
  ): Promise<void> {
    const type = `${KIND_PREFIX[kind]}${action === 'sub' ? 's' : 'u'}`;
    for (const keyChunk of chunk(keys, this.requireLimits().maxScripPerReq)) {
      const ack = await this.awaitReply<SubUnsubAck>(
        (pending) => (this.pendingSubAck = pending),
        () => this.send({ type, scrips: this.topics(keyChunk), channelnum: channel }),
        // An acknowledgement does not say which request it answers, so a late one
        // would be taken for the next request's. Start on a new connection.
        () => {
          this.state = 'reconnecting';
          this.session?.terminate();
        },
      );
      if (ack.stat !== 'Ok') {
        throw new HighFeedError(`HIGH datafeed ${action} request was refused (stCode ${ack.stCode}): ${ack.msg}`);
      }
      keyChunk.forEach(acknowledged);
    }
  }

  private async awaitReply<T>(
    register: (pending: Pending<T> | undefined) => void,
    send: () => void,
    onTimeout?: () => void,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        register({ resolve, reject });
        timer = setTimeout(() => {
          onTimeout?.();
          reject(new HighFeedError(`The HIGH datafeed did not answer within ${this.config.timeoutMs}ms.`));
        }, this.config.timeoutMs);
        send();
      });
    } finally {
      clearTimeout(timer);
      register(undefined);
    }
  }

  private send(request: object): void {
    if (!this.session?.isOpen()) throw new HighFeedError('The HIGH datafeed socket is not open.');
    // The request is not echoed in this error: the auth one carries the token.
    if (!this.session.send(request)) throw new HighFeedError('The datafeed library refused to send a request.');
  }

  private rejectPending(error: Error): void {
    this.pendingAuthAck?.reject(error);
    this.pendingSubAck?.reject(error);
  }

  // -- Connection lifecycle ---------------------------------------------------

  private async openAndAuthenticate(): Promise<void> {
    const token = this.config.accessToken;
    if (!token) {
      throw new HighFeedError('HighFeed needs an accessToken. Pass it to the client, or set HIGH_ACCESS_TOKEN.');
    }

    this.state = 'connecting';
    this.config.logger.info(`HIGH feed -> connecting ${this.config.wsBaseUrl}`);

    let session: VendorSession | undefined;
    let authenticated = false;
    let socketError: string | undefined;
    const current = () => session !== undefined && session === this.session;
    const redact = (text: string) => text.split(token).join('REDACTED');

    let ack: AuthAck;
    try {
      ack = await this.awaitReply<AuthAck>(
        (pending) => (this.pendingAuthAck = pending),
        () => {
          session = openVendorSession(
            this.config.wsBaseUrl,
            { userAgent: this.config.userAgent, handshakeTimeoutMs: this.config.timeoutMs },
            {
              onOpen: () => {
                if (!current()) return;
                this.state = 'authenticating';
                // The auth request goes first, and nothing else is sent until it
                // is acknowledged. The library fills in the user mode itself.
                try {
                  this.send({ type: 'cn', sessionid: token });
                } catch (error) {
                  this.pendingAuthAck?.reject(error);
                }
              },
              onText: (json) => {
                if (current()) this.handleMessage(json);
              },
              onSystemMessage: (name, json, code) => {
                if (current()) this.handleSystemMessage(name, json, code);
              },
              onActivity: () => {
                if (current() && authenticated) this.resetIdleTimer();
              },
              onSocketError: (error) => {
                socketError = redact(error.message);
                if (!current() || !authenticated) return;
                this.config.logger.error('HIGH feed socket error', socketError);
                this.safeEmitError(new HighFeedError(`HIGH datafeed socket error: ${socketError}`));
              },
              onClose: (code, reason) => {
                if (!current()) return;
                if (authenticated) {
                  this.handleClose(code, redact(reason));
                  return;
                }
                this.session = undefined;
                this.pendingAuthAck?.reject(
                  new HighFeedError(
                    socketError
                      ? `Failed to open the datafeed socket: ${socketError}`
                      : `The HIGH datafeed closed the connection before authenticating (code ${code}).`,
                  ),
                );
              },
            },
          );
          this.session = session;
        },
      );
    } catch (error) {
      if (current()) this.session = undefined;
      session?.terminate();
      if (error instanceof HighFeedError) throw error;
      // e.g. a malformed wsBaseUrl
      throw new HighFeedError(`Failed to open the datafeed socket: ${redact((error as Error).message)}`);
    }

    if (ack.stat !== 'Ok') {
      const reason = classifyAuthFailure(ack.stCode, ack.msg);
      this.state = 'failed';
      this.session = undefined;
      void session?.close();
      throw new HighFeedAuthError({ stCode: ack.stCode, msg: ack.msg, reason });
    }
    // The socket can drop between the acknowledgement and this line.
    if (!current()) {
      throw new HighFeedError('The HIGH datafeed closed the connection before it could be used.');
    }

    authenticated = true;
    this.connectedAt = Date.now();
    this.limits = {
      maxScripPerConn: Math.min(ack.maxScripPerConn ?? MAX_SCRIPS_PER_CONNECTION, MAX_SCRIPS_PER_CONNECTION),
      maxScripPerReq: Math.min(ack.maxScripPerReq ?? MAX_SCRIPS_PER_REQUEST, MAX_SCRIPS_PER_REQUEST),
    };
    session!.liftConnectionLimit();
    // The library refuses this on a protocol 1.0 server, which has no channel modes.
    session!.send({ type: 'ful', channelnums: FULL_MODE_CHANNELS });
    this.state = 'connected';
    this.resetIdleTimer();
  }

  private handleClose(code: number, reason: string): void {
    this.clearIdleTimer();
    this.session = undefined;
    this.rejectPending(new HighFeedError(`The HIGH datafeed connection closed (code ${code}).`));
    if (this.state === 'closed') return;
    if (Date.now() - this.connectedAt >= STABLE_CONNECTION_MS) this.reconnectAttempt = 0;
    this.emit('disconnected', { code, reason });
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.state === 'closed') return;
    this.state = 'reconnecting';
    const delay = Math.min(RECONNECT_BASE_DELAY_MS * 2 ** this.reconnectAttempt, RECONNECT_MAX_DELAY_MS);
    this.reconnectAttempt += 1;
    this.emit('reconnecting', { attempt: this.reconnectAttempt, delayMs: delay });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.runReconnectAttempt();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private runReconnectAttempt(): void {
    // Queued, so a caller's subscribe cannot interleave with the replay.
    this.enqueue(async () => {
      if (this.state === 'closed') return;
      await this.openAndAuthenticate();
      await this.resubscribeAll();
      this.emit('connected');
    }).catch((err: unknown) => {
      if (this.state === 'closed') return;
      if (err instanceof HighFeedAuthError) {
        // Never retried or reconnected — the server will keep refusing. This
        // is the one reconnect-path failure a caller truly needs to know
        // about, so it always reaches "error" (safely — see safeEmitError).
        this.connectPromise = undefined;
        this.rejectedOnReconnect = true;
        this.safeEmitError(err);
        return;
      }
      // A single failed reconnect attempt is expected, self-healing
      // behaviour, not something that should be capable of crashing a host
      // process that never attached an "error" listener (Node's
      // EventEmitter throws on an unheard "error"). Log it and try again.
      this.config.logger.warn(
        `HIGH feed reconnect attempt failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      // A replay that failed on a live socket starts again on a new one; its
      // close schedules the next attempt.
      if (this.session) this.session.terminate();
      else this.scheduleReconnect();
    });
  }

  private async resubscribeAll(): Promise<void> {
    // The new connection starts from fresh snapshots.
    this.rawState.clear();
    for (const kind of KINDS) {
      for (const mode of MODES) {
        const channel = CHANNELS[kind][mode];
        // Depth has one channel for both modes: replay it once.
        if (mode === FeedMode.FULL && channel === CHANNELS[kind][FeedMode.LITE]) continue;
        const keys = [...(this.subscriptions.get(channel) ?? [])];
        if (keys.length > 0) await this.sendRequests(keys, kind, channel, 'sub', () => {});
      }
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.config.logger.warn(
        `HIGH feed <- no messages for ${IDLE_TIMEOUT_MS}ms; treating the connection as stale`,
      );
      this.session?.terminate();
    }, IDLE_TIMEOUT_MS);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  // -- Message handling ---------------------------------------------------

  private handleMessage(json: string): void {
    try {
      const parsed: unknown = JSON.parse(json);
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        if (!item || typeof item !== 'object') continue;
        this.handleRecord(item as Record<string, unknown>);
      }
    } catch (error) {
      // The library swallows what its callbacks throw, so report it here.
      this.safeEmitError(error instanceof Error ? error : new HighFeedError(String(error)));
    }
  }

  private handleRecord(record: Record<string, unknown>): void {
    if (isAuthAck(record)) {
      this.pendingAuthAck?.resolve(record as unknown as AuthAck);
      return;
    }
    if (isSubUnsubAck(record)) {
      this.pendingSubAck?.resolve(record as unknown as SubUnsubAck);
      return;
    }

    const name = record['name'];
    if (name === 'sf' || name === 'dp' || name === 'if') {
      this.handleTick(record, name);
      return;
    }
    const type = record['type'];
    if (type === 'mg' || type === 'mg msg') {
      this.handleClientMessage(record);
      return;
    }
    this.config.logger.debug('HIGH feed <- unrecognised message', record);
  }

  private handleSystemMessage(name: string, json: string, code: number): void {
    // The library wraps the text the server sent in {"data":{"msg":…}} without encoding it.
    const text = json.slice('{"data":{"msg":'.length, -'}}'.length);
    let message: unknown = text;
    try {
      message = JSON.parse(text);
    } catch {
      // Not JSON: hand it over as received.
    }
    try {
      this.emit('systemMessage', { code, name, message } satisfies SystemMessage);
    } catch (error) {
      this.safeEmitError(error as Error);
    }
  }

  private handleClientMessage(record: Record<string, unknown>): void {
    const exchange = Object.values(FeedExchange).find(
      (candidate) => translateScripKey(`${candidate}@0`).feedSegment === record['exch'],
    );
    const token = String(record['token'] ?? '');
    this.emit('clientMessage', {
      message: String(record['msg'] ?? ''),
      ...(typeof record['num'] === 'number' && { number: record['num'] }),
      ...(exchange && /^\d+$/.test(token) && { scripKey: `${exchange}@${token}` }),
    } satisfies ClientMessage);
  }

  private handleTick(record: Record<string, unknown>, name: 'sf' | 'dp' | 'if'): void {
    const e = record['e'];
    const tk = record['tk'];
    if (typeof e !== 'string' || (typeof tk !== 'string' && typeof tk !== 'number')) return;

    const topic = `${e}|${tk}`.toLowerCase();
    const scripKey = this.topicToScripKey.get(topic);
    if (!scripKey) return; // A tick for something we no longer track — never crash on it.

    const bucketKey = `${name}:${scripKey}`;
    const raw = record as RawTick;
    const previous = this.rawState.get(bucketKey);
    const merged = mergeRaw(previous, raw);
    this.rawState.set(bucketKey, merged);
    const changed = changedWireKeys(raw, previous);

    if (name === 'sf') {
      const quoteResult = buildQuote(scripKey, merged, changed);
      if (quoteResult) {
        this.emitTick({ kind: 'quote', scripKey, data: quoteResult.quote, changedFields: quoteResult.changedFields });
      }
      const depthResult = buildTopOfBookDepth(scripKey, merged, changed);
      if (depthResult) {
        this.emitTick({ kind: 'depth', scripKey, data: depthResult.depth, changedFields: depthResult.changedFields });
      }
    } else if (name === 'dp') {
      const { depth, changedFields } = buildDepth(scripKey, merged, changed);
      this.emitTick({ kind: 'depth', scripKey, data: depth, changedFields });
    } else {
      const { indexTick, changedFields } = buildIndexTick(scripKey, merged, changed);
      this.emitTick({ kind: 'index', scripKey, data: indexTick, changedFields });
    }
  }

  private emitTick(event: FeedTickEvent): void {
    this.emit(event.kind, event);
    this.queue.push(event);
  }

  /**
   * Node's `EventEmitter` throws synchronously when `"error"` is emitted with
   * no listener attached — appropriate for a programming mistake, wrong for a
   * datafeed telling a caller who chose the async-iterator style (and so
   * never attached one) about a socket-level failure. Emits normally when
   * someone is listening; otherwise logs at `error` level instead of crashing
   * the host process.
   */
  private safeEmitError(err: Error): void {
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    } else {
      this.config.logger.error('HIGH feed error (no "error" listener attached)', err.message);
    }
  }

  // -- Guards ---------------------------------------------------------------

  private assertConnected(): void {
    if (this.state !== 'connected') {
      throw new HighFeedError(`HighFeed is not connected (state: "${this.state}"). Call connect() first.`);
    }
  }

  private requireLimits(): Limits {
    if (!this.limits) throw new HighFeedError('HighFeed has not completed authentication yet.');
    return this.limits;
  }

  /** A key counts once, whichever kinds and modes hold it. */
  private assertWithinConnLimit(keys: readonly string[]): void {
    const limit = this.requireLimits().maxScripPerConn;
    const held = new Set([...this.subscriptions.values()].flatMap((set) => [...set]));
    const additional = keys.filter((key) => !held.has(key)).length;
    if (additional > 0 && held.size + additional > limit) {
      throw new HighFeedError(
        `Subscribing to ${additional} more scrip(s) would exceed maxScripPerConn ` +
          `(${limit}); ${held.size} already subscribed. Nothing was sent.`,
      );
    }
  }

  private assertKindMatchesIndex(scripKey: string, kind: FeedKind, isIndex: boolean): void {
    if (isIndex && kind !== 'index') {
      throw new HighFeedError(
        `"${scripKey}" is one of the committed index keys — subscribe to it with kind: "index", not ` +
          `"${kind}". Indices are not published under the touchline or depth channels.`,
      );
    }
    if (!isIndex && kind === 'index') {
      throw new HighFeedError(
        `"${scripKey}" is not one of the committed index keys, so it cannot be subscribed with kind: "index".`,
      );
    }
  }
}
