// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * A fake datafeed server speaking the binary protocol the vendored library
 * speaks, so tests run the real encoder and decoder over a real socket. It is
 * written from what the library parses, not from the server itself.
 *
 * Two dialects: `1.5` (the default; declares limits, sends full tick records)
 * and `2.1` (snapshot plus delta records, system and client messages).
 */

import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

export interface FeedRequestFrame {
  readonly type: 'cn' | 'sub' | 'unsub' | 'snapshot' | 'mode' | 'other';
  /** `cn` only. */
  readonly token?: string;
  readonly userMode?: string;
  /** Library topics, e.g. `sf|nse_cm|15563`. */
  readonly topics: readonly string[];
  /** Topic ids the library assigned (dialect 2.1 subscribe only). */
  readonly topicIds: readonly number[];
  readonly channel?: number;
  /** `mode` only: the channels switched to full. */
  readonly channels?: readonly number[];
}

export interface Limits {
  maxScripPerConn: number;
  maxScripPerReq: number;
}

export interface FeedServerOptions {
  dialect?: '1.5' | '2.1';
  /** `undeclared` leaves both limits out of the auth reply. */
  limits?: Limits | 'undeclared';
  /** `ok` (default), `reject`, or `silent` to answer nothing to the auth request. */
  auth?: 'ok' | 'reject' | 'silent';
  authDelayMs?: number;
  /** Refuse the nth subscribe or unsubscribe request and those after it; 0 refuses none. */
  refuseFrom?: number;
  /** Answer subscribe and unsubscribe requests with `ok` (default), a refusal, nothing, or `late` (after 300 ms). */
  ack?: 'ok' | 'refuse' | 'silent' | 'late';
}

/** Field values by wire name; a field left out is not sent. */
export type Values = Record<string, number>;

export interface InstrumentInfo {
  multiplier?: number;
  precision?: number;
  tradingSymbol?: string;
}

// The server's field tables: position in the list is the field's index in a record.
const SCRIP = [
  'ltp', 'ftm0', 'fdtm', 'ltt', 'v', 'ltq', 'bp', 'sp', 'bq', 'bs', 'c', 'op', 'h', 'lo',
  'oi', 'tbq', 'tsq', 'ap', 'yh', 'yl', 'lcl', 'ucl', 'poi', 'eqt', 'dtm1',
];
const INDEX = ['ftm0', 'iv', 'ic', 'tvalue', 'openingPrice', 'highPrice', 'lowPrice', 'yh', 'yl'];
const levels = (base: string) => [base, `${base}1`, `${base}2`, `${base}3`, `${base}4`];
const DEPTH = [
  'ftm0', ...levels('bp'), ...levels('sp'), ...levels('bq'), ...levels('bs'),
  'bno1', 'bno2', 'bno3', 'bno4', 'bno5', 'sno1', 'sno2', 'sno3', 'sno4', 'sno5',
];

/** The field ids the library looks up by name. */
const SCRIP_IDS: Record<string, string> = { v: 's104', ltp: 's105', c: 's121', ap: 's113', oi: 's122', poi: 's123' };
const INDEX_IDS: Record<string, string> = { iv: 'i102', ic: 'i103' };
const DERIVED: [string, string][] = [
  ['f101', 'cng'], ['f102', 'nc'], ['f103', 'to'], ['f106', 'mul'], ['f107', 'prec'],
  ['f104', 'cng'], ['f105', 'nc'], ['f108', 'mul'], ['f109', 'prec'], ['f110', 'mul'], ['f111', 'prec'],
];

const TIMESTAMPS = new Set(['ftm0', 'dtm1', 'fdtm', 'ltt', 'tvalue']);
const COUNTS = new Set(['v', 'ltq', 'bq', 'bs', 'oi', 'poi', 'tbq', 'tsq', 'eqt', ...levels('bq'), ...levels('bs'),
  'bno1', 'bno2', 'bno3', 'bno4', 'bno5', 'sno1', 'sno2', 'sno3', 'sno4', 'sno5']);

/** The value the library reads as "no value". */
const ABSENT = -2147483648;

function mappings(protocol: string): string {
  const fields = new Map<string, { fid: string; fld: string; dataType: string; details: string }>();
  const add = (fid: string, fld: string) => {
    const dataType = TIMESTAMPS.has(fld) ? 'timestamp' : COUNTS.has(fld) || fld === 'mul' || fld === 'prec' ? 'Number' : 'ConvNumber';
    fields.set(fid, { fid, fld, dataType, details: fld });
  };
  const ids = (names: string[], known: Record<string, string>) =>
    names.map((name) => {
      const fid = known[name] ?? name;
      add(fid, name);
      return fid;
    });
  const scrip = ids(SCRIP, SCRIP_IDS);
  const index = ids(INDEX, INDEX_IDS);
  const depth = ids(DEPTH, {});
  for (const [fid, fld] of DERIVED) add(fid, fld);
  return JSON.stringify({
    protocol, constTmSec: 0, fields: [...fields.values()], scrip, index, depth,
    scrip_lite: { hfid: 1 }, index_lite: { hfid: 1 },
  });
}

const u8 = (n: number) => Buffer.from([n & 0xff]);
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff); return b; };
const u16le = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const i32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i32le = (n: number) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const text = (s: string) => Buffer.concat([u8(Buffer.byteLength(s)), Buffer.from(s)]);
const field = (id: number, bytes: Buffer) => Buffer.concat([u8(id), u16(bytes.length), bytes]);
/** A length-prefixed frame: every dialect-1.5 message, and the auth reply. */
const frame = (type: number, body: Buffer) => Buffer.concat([u16(body.length + 1), u8(type), body]);

function decodeRequest(data: Buffer): FeedRequestFrame {
  let at = 2;
  const byte = () => data[at++]!;
  const short = () => { const n = data.readUInt16BE(at); at += 2; return n; };
  const read = (length: number) => data.subarray(at, (at += length));

  let type: number;
  if (data[at]! < 0x80) {
    type = byte();
  } else {
    type = data.readInt16BE(at);
    at += 2;
    if (type !== -32509) at += 10; // request id and timestamp
  }
  const fieldCount = byte();
  const fields = new Map<number, Buffer>();
  for (let i = 0; i < fieldCount; i += 1) {
    const id = byte();
    fields.set(id, read(short()));
  }

  const kind = ({ 1: 'cn', 4: 'sub', 5: 'unsub', 9: 'snapshot', 12: 'mode',
    [-32504]: 'sub', [-32505]: 'unsub', [-32509]: 'snapshot', [-32512]: 'mode' } as const)[type] ?? 'other';

  if (kind === 'cn') {
    return { type: kind, token: fields.get(1)!.toString(), userMode: fields.get(2)!.toString(), topics: [], topicIds: [] };
  }
  if (kind === 'mode') {
    const mask = fields.get(1)!.readBigUInt64BE(0);
    const channels = Array.from({ length: 64 }, (_, i) => i).filter((i) => (mask >> BigInt(i)) & 1n);
    return { type: kind, topics: [], topicIds: [], channels };
  }
  if (kind === 'other') return { type: kind, topics: [], topicIds: [] };

  const list = fields.get(1)!;
  const topics: string[] = [];
  const topicIds: number[] = [];
  let pos = 2;
  for (let i = 0; i < list.readUInt16BE(0); i += 1) {
    if (type === -32504) {
      topicIds.push(list.readUInt16BE(pos));
      pos += 2;
    }
    const length = list[pos]!;
    topics.push(list.toString('utf8', pos + 1, pos + 1 + length));
    pos += 1 + length;
  }
  const channel = fields.get(2)?.[0];
  return { type: kind, topics, topicIds, ...(channel !== undefined && { channel }) };
}

/** One accepted connection on the fake feed server. */
export class ServerSocket {
  readonly requests: FeedRequestFrame[] = [];
  readonly userAgent: string;
  private readonly ids = new Map<string, number>();

  constructor(
    readonly raw: WebSocket,
    userAgent: string,
    private readonly options: Required<FeedServerOptions>,
  ) {
    this.userAgent = userAgent;
    raw.on('message', (data) => {
      const request = decodeRequest(data as Buffer);
      if (request.type === 'other') return;
      this.requests.push(request);
      request.topicIds.forEach((id, i) => this.ids.set(request.topics[i]!, id));
      this.respond(request);
    });
  }

  private acks = 0;

  private respond(request: FeedRequestFrame): void {
    if (this.options.refuseFrom > 0 && (request.type === 'sub' || request.type === 'unsub')) {
      this.acks += 1;
      this.sendAck(request.type, this.acks < this.options.refuseFrom);
      return;
    }
    if (this.options.ack === 'late' && (request.type === 'sub' || request.type === 'unsub')) {
      // Answers only after the client has given up.
      const type = request.type;
      setTimeout(() => this.sendAck(type), 300);
      return;
    }
    if (request.type === 'cn') {
      if (this.options.auth === 'silent') return;
      setTimeout(() => this.sendAuth(this.options.auth === 'ok'), this.options.authDelayMs);
    } else if ((request.type === 'sub' || request.type === 'unsub') && this.options.ack !== 'silent') {
      this.sendAck(request.type, this.options.ack === 'ok');
    }
  }

  private sendAuth(ok: boolean): void {
    const fields = [
      field(1, Buffer.from(ok ? 'K' : 'N')),
      field(2, i32(0)),
      field(3, Buffer.from(mappings(this.options.dialect === '2.1' ? '2.1.0' : '1.5.0'))),
    ];
    const limits = this.options.limits;
    if (limits !== 'undeclared') {
      fields.push(field(4, i32(limits.maxScripPerConn)), field(5, i32(limits.maxScripPerReq)));
    }
    this.raw.send(frame(1, Buffer.concat([u8(fields.length), ...fields])));
  }

  sendAck(type: 'sub' | 'unsub', ok = true): void {
    const status = Buffer.from(ok ? 'K' : 'N');
    if (this.options.dialect === '2.1') {
      this.raw.send(Buffer.concat([u16(1), u16(type === 'sub' ? -32504 : -32505), status]));
    } else {
      this.raw.send(frame(type === 'sub' ? 4 : 5, Buffer.concat([u8(1), field(1, status)])));
    }
  }

  // -- Dialect 1.5 ----------------------------------------------------------

  private topicId(topic: string): number {
    let id = this.ids.get(topic);
    if (id === undefined) this.ids.set(topic, (id = this.ids.size));
    return id;
  }

  private ints(topic: string, values: Values): Buffer {
    const prefix = topic.split('|')[0];
    const table = prefix === 'sf' ? SCRIP : prefix === 'if' ? INDEX : DEPTH;
    const unknown = Object.keys(values).filter((name) => !table.includes(name));
    if (unknown.length > 0) throw new Error(`fake server: no field ${unknown.join()} for ${topic}`);
    const count = Math.max(0, ...Object.keys(values).map((name) => table.indexOf(name) + 1));
    return Buffer.concat([u8(count), ...table.slice(0, count).map((name) => i32(values[name] ?? ABSENT))]);
  }

  private record(body: Buffer): void {
    this.raw.send(frame(6, Buffer.concat([u16(1), body])));
  }

  /** A full record, which introduces the topic to the library. */
  snapshot(topic: string, values: Values, info: InstrumentInfo = {}): void {
    const [, exchange, token] = topic.split('|');
    this.record(Buffer.concat([
      u8(83), u16(this.topicId(topic)), text(topic), this.ints(topic, values), u16(0),
      u16(info.multiplier ?? 1), u8(info.precision ?? 2),
      text(exchange!), text(token!), text(info.tradingSymbol ?? ''),
    ]));
  }

  /** A change to a topic already introduced by {@link snapshot}. */
  update(topic: string, values: Values): void {
    this.record(Buffer.concat([u8(85), u16(this.topicId(topic)), this.ints(topic, values)]));
  }

  // -- Dialect 2.1 ----------------------------------------------------------

  /** A snapshot record for a scrip the library has subscribed: base price, then the price itself. */
  snapshot21(topic: string, base: number, tradingSymbol: string): void {
    const id = this.ids.get(topic)!;
    this.raw.send(Buffer.concat([
      u16(1), u8(id), u8(2 << 3), u8(0xf8), text(tradingSymbol), u16le(1), u8(2), i32le(base),
      u16le(5), u16le(1), // tick size, lot size
      u8(0), u8(0), // field 0 (last traded price): base + 0 ticks
    ]));
  }

  /** A last-traded-price-only delta: base price plus `ticks` ticks. */
  delta21(topic: string, ticks: number): void {
    this.raw.send(Buffer.concat([u16(1), u8(this.ids.get(topic)!), u8(0), u8(ticks)]));
  }

  systemMessage(type: number, message: string): void {
    const body = field(1, Buffer.from(message));
    this.raw.send(Buffer.concat([u16(1), u16(-32527), u16(1), u8(type), u8(0), u16(body.length), body]));
  }

  clientMessage(number: number, message: string): void {
    this.raw.send(Buffer.concat([u16(1), u16(-32520), u16(1), u16(number), u16(Buffer.byteLength(message)), Buffer.from(message)]));
  }

  close(code?: number, reason?: string): void {
    this.raw.close(code, reason);
  }

  terminate(): void {
    this.raw.terminate();
  }
}

export interface FeedTestServer {
  readonly wsBaseUrl: string;
  /** Every connection accepted so far, in order — index 0 is the first connect, index 1 the first reconnect, etc. */
  readonly sockets: ServerSocket[];
  /** Behaviour for connections accepted from now on; change it between connects. */
  readonly options: Required<FeedServerOptions>;
  close(): Promise<void>;
}

export function startFeedServer(options: FeedServerOptions = {}): Promise<FeedTestServer> {
  const settings: Required<FeedServerOptions> = {
    dialect: '1.5',
    limits: { maxScripPerConn: 500, maxScripPerReq: 100 },
    auth: 'ok',
    authDelayMs: 0,
    refuseFrom: 0,
    ack: 'ok',
    ...options,
  };
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const sockets: ServerSocket[] = [];

    wss.on('connection', (ws, request) => {
      sockets.push(new ServerSocket(ws, request.headers['user-agent'] ?? '', { ...settings }));
    });

    wss.on('listening', () => {
      const { port } = wss.address() as AddressInfo;
      resolve({
        wsBaseUrl: `ws://127.0.0.1:${port}`,
        sockets,
        options: settings,
        close: () =>
          new Promise<void>((res, rej) => {
            for (const client of wss.clients) client.terminate();
            wss.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

export async function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil: timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
