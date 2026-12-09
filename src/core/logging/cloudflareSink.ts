import { LogEvent } from './events.js';
import { LogSink } from './sink.js';
import { redactObject } from '../redact.js';

export interface CloudflareSinkOptions {
  endpoint: string;
  token?: string;
  timeoutMs?: number;
}

export class CloudflareSink implements LogSink {
  readonly name = 'cloudflare';
  private readonly endpoint: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private circuitOpenUntil = 0;
  private consecutiveFailures = 0;

  constructor(options: CloudflareSinkOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async write(event: LogEvent): Promise<void> {
    await this.writeBatch([event]);
  }

  async writeBatch(events: LogEvent[]): Promise<void> {
    if (Date.now() < this.circuitOpenUntil) {
      throw new Error('Cloudflare log sink circuit is open');
    }

    // Ingest caps batches at 500: chunk instead of silently truncating.
    for (let i = 0; i < events.length; i += 500) {
      await this.writeChunk(events.slice(i, i + 500));
    }
  }

  private async writeChunk(events: LogEvent[]): Promise<void> {
    const payload = events.map((e) => {
      const redacted = redactObject(e) as LogEvent & { meta?: Record<string, unknown> };
      // Lift status buried in meta by existing callers (D1 status column).
      if (redacted.status === undefined && typeof redacted.meta?.status === 'number') {
        redacted.status = redacted.meta.status;
      }
      return redacted;
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (this.token) {
        headers['authorization'] = `Bearer ${this.token}`;
      }

      const res = await fetch(`${this.endpoint}/v1/logs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ events: payload }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Cloudflare ingest HTTP ${res.status}`);
      }

      this.consecutiveFailures = 0;
    } catch (error) {
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= 3) {
        // Open circuit for 2 minutes
        this.circuitOpenUntil = Date.now() + 120000;
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
}
