// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * The feed channels `HighFeed` subscribes on, fixed and the same as the HIGH
 * app's. They are chosen from the method and {@link FeedMode}; no method takes
 * a channel number.
 *
 * `FULL` and `INDEX_FULL` are switched to full mode after every connect and
 * reconnect; the others stay in the feed's default, lite.
 */
export const FeedChannel = {
  /** Quotes, `lite` mode. */
  LITE: 1,
  /** Quotes, `full` mode. */
  FULL: 2,
  /** Five-level depth. */
  DEPTH: 3,
  /** Indices, `lite` mode. */
  INDEX: 4,
  /** Indices, `full` mode. */
  INDEX_FULL: 5,
} as const;

export type FeedChannel = (typeof FeedChannel)[keyof typeof FeedChannel];
