// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * Internal request types and acknowledgement shapes of the datafeed library.
 * None of this is exported from the package's public surface — callers
 * subscribe by HIGH scrip key and never see a feed segment or a frame.
 */

import { FeedChannel } from './channels.js';
import type { FeedMode } from './args.js';
import type { FeedKind } from './models.js';

/** Request type prefix per kind: `<prefix>s` subscribes, `u` unsubscribes, `sp` snapshots. */
export const KIND_PREFIX: Readonly<Record<FeedKind, string>> = {
  quote: 'mw',
  depth: 'dp',
  index: 'if',
};

export const CHANNELS: Readonly<Record<FeedKind, Readonly<Record<FeedMode, FeedChannel>>>> = {
  quote: { lite: FeedChannel.LITE, full: FeedChannel.FULL },
  depth: { lite: FeedChannel.DEPTH, full: FeedChannel.DEPTH },
  index: { lite: FeedChannel.INDEX, full: FeedChannel.INDEX_FULL },
};

/** The channels switched to full mode on every connection. */
export const FULL_MODE_CHANNELS: readonly FeedChannel[] = [FeedChannel.FULL, FeedChannel.INDEX_FULL];

export interface AuthAck {
  readonly type: 'cn';
  readonly stat: 'Ok' | 'NotOk';
  readonly msg: string;
  readonly stCode: number;
  readonly maxScripPerConn?: number;
  readonly maxScripPerReq?: number;
}

export function isAuthAck(value: Record<string, unknown>): boolean {
  return value['type'] === 'cn' && typeof value['stat'] === 'string';
}

export interface SubUnsubAck {
  readonly type: 'sub' | 'unsub';
  readonly stat: 'Ok' | 'NotOk';
  readonly msg: string;
  readonly stCode: number;
}

export function isSubUnsubAck(value: Record<string, unknown>): boolean {
  return (value['type'] === 'sub' || value['type'] === 'unsub') && typeof value['stat'] === 'string';
}
