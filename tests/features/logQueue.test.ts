import { describe, expect, it } from 'vitest';
import type { LogEvent } from '../../src/core/logging/events.js';
import { LogQueue } from '../../src/core/logging/queue.js';
import type { LogSink } from '../../src/core/logging/sink.js';

function event(index: number): LogEvent {
  return {
    ts: new Date(0).toISOString(),
    level: 'info',
    service: 'gateway',
    event: 'stream.request.started',
    meta: { index },
  };
}

function collectingSink(): LogSink & { batches: LogEvent[][] } {
  const batches: LogEvent[][] = [];
  return {
    name: 'test',
    write() {},
    writeBatch(events) {
      batches.push(events);
    },
    batches,
  };
}

describe('LogQueue', () => {
  it('drops the oldest event at capacity without shifting the array', async () => {
    const sink = collectingSink();
    const queue = new LogQueue([sink], {
      maxSize: 2,
      batchSize: 10,
      flushIntervalMs: 60_000,
    });

    queue.enqueue(event(1));
    queue.enqueue(event(2));
    queue.enqueue(event(3));

    expect(queue.getDepth()).toBe(2);
    expect(queue.getMetrics().dropped).toBe(1);

    await queue.flush();
    expect(sink.batches).toHaveLength(1);
    expect(sink.batches[0]?.map((item) => item.meta?.index)).toEqual([2, 3]);
    queue.dispose();
  });

  it('flushes every batch and preserves order on close', async () => {
    const sink = collectingSink();
    const queue = new LogQueue([sink], {
      maxSize: 100,
      batchSize: 2,
      flushIntervalMs: 60_000,
    });

    for (let index = 1; index <= 5; index += 1) queue.enqueue(event(index));
    await queue.close();

    const delivered = sink.batches.flat().map((item) => item.meta?.index);
    expect(delivered).toEqual([1, 2, 3, 4, 5]);
    expect(queue.getDepth()).toBe(0);
  });

  it('drops new events after close and accounts for sink failures', async () => {
    const failing: LogSink = {
      name: 'failing',
      write() {},
      writeBatch() {
        throw new Error('sink down');
      },
    };
    const queue = new LogQueue([failing], {
      maxSize: 10,
      batchSize: 10,
      flushIntervalMs: 60_000,
    });

    queue.enqueue(event(1));
    await queue.flush();
    expect(queue.getMetrics().batchesFailed).toBe(1);
    expect(queue.getMetrics().flushed).toBe(0);

    await queue.close();
    queue.enqueue(event(2));
    expect(queue.getMetrics().dropped).toBe(1);
    expect(queue.getDepth()).toBe(0);
    queue.dispose();
  });
});
