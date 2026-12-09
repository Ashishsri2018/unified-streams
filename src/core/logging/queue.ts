import { LogEvent } from './events.js';
import { LogSink } from './sink.js';

export interface LogQueueOptions {
  maxSize: number;
  batchSize: number;
  flushIntervalMs: number;
}

export interface LogQueueMetrics {
  enqueued: number;
  dropped: number;
  flushed: number;
  batchesSent: number;
  batchesFailed: number;
}

export class LogQueue {
  private queue: LogEvent[] = [];
  private head = 0;
  private timer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private activeFlush: Promise<void> | null = null;
  private closed = false;
  private readonly options: LogQueueOptions;
  private readonly sinks: LogSink[];
  private readonly metrics: LogQueueMetrics = {
    enqueued: 0,
    dropped: 0,
    flushed: 0,
    batchesSent: 0,
    batchesFailed: 0,
  };

  constructor(sinks: LogSink[], options: LogQueueOptions) {
    this.sinks = sinks;
    this.options = options;
    this.startTimer();
  }

  private startTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      void this.flush();
    }, this.options.flushIntervalMs);
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  private depth(): number {
    return this.queue.length - this.head;
  }

  private takeBatch(size: number): LogEvent[] {
    const end = Math.min(this.queue.length, this.head + size);
    const batch = this.queue.slice(this.head, end);
    this.head = end;
    if (this.head >= this.queue.length) {
      this.queue = [];
      this.head = 0;
    } else if (this.head >= 1024) {
      this.queue = this.queue.slice(this.head);
      this.head = 0;
    }
    return batch;
  }

  enqueue(event: LogEvent): void {
    if (this.closed) {
      this.metrics.dropped++;
      return;
    }
    this.metrics.enqueued++;
    if (this.depth() >= this.options.maxSize) {
      this.head += 1; // Drop oldest without O(n) shifting
      this.metrics.dropped++;
    }
    this.queue.push(event);

    if (this.depth() >= this.options.batchSize) {
      void this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.isFlushing) {
      await this.activeFlush;
      return;
    }
    if (this.depth() === 0) return;
    this.isFlushing = true;

    const task = (async () => {
      const batch = this.takeBatch(this.options.batchSize);
      // Per-sink isolation: one throwing sink must not skip the others.
      let anyFailure = false;
      for (const sink of this.sinks) {
        try {
          if (sink.writeBatch) {
            await sink.writeBatch(batch);
          } else {
            for (const item of batch) {
              await sink.write(item);
            }
          }
        } catch {
          anyFailure = true;
        }
      }
      if (anyFailure) {
        this.metrics.batchesFailed++;
      } else {
        this.metrics.flushed += batch.length;
        this.metrics.batchesSent++;
      }
    })();
    this.activeFlush = task;

    try {
      await task;
    } finally {
      this.isFlushing = false;
      this.activeFlush = null;
      if (this.depth() >= this.options.batchSize) {
        void this.flush();
      }
    }
  }

  getMetrics(): Readonly<LogQueueMetrics> {
    return { ...this.metrics };
  }

  getDepth(): number {
    return this.depth();
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeFlush) {
      await this.activeFlush;
    }
    while (this.depth() > 0) {
      await this.flush();
    }
    for (const sink of this.sinks) {
      if (sink.close) {
        try {
          await sink.close();
        } catch {
          // One sink's close failure must not skip the remaining sinks.
        }
      }
    }
  }
}
