// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

/**
 * A minimal pushable async queue: `push` never blocks, `next` awaits the next
 * item (or immediate completion once {@link AsyncQueue.end} has been called
 * and the backlog is drained). Backs `HighFeed`'s async-iterable delivery
 * alongside its event emitter — every tick goes through both.
 *
 * The backlog is bounded, so a caller who never reads the iterator does not
 * grow memory: beyond `maxItems` the oldest unread item is dropped.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((result: IteratorResult<T>) => void)[] = [];
  private ended = false;

  constructor(private readonly maxItems = Number.POSITIVE_INFINITY) {}

  push(item: T): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
      if (this.items.length > this.maxItems) this.items.shift();
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.items.length > 0) {
          return Promise.resolve({ value: this.items.shift()!, done: false });
        }
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<T>>((resolve) => this.waiters.push(resolve));
      },
    };
  }
}
