// Shared job queue + pub/sub bus. Backed by Redis lists/pubsub when a URL is
// provided, otherwise an in-process implementation for tests and local runs.
import { Redis } from "ioredis";

export interface JobQueue {
  close(): Promise<void>;
  push(queue: string, payload: unknown): Promise<void>;
  pop(queue: string, timeoutSeconds: number): Promise<unknown>;
  publish(channel: string, payload: unknown): Promise<void>;
  subscribe(channel: string, handler: (payload: unknown) => void): Promise<() => void>;
}

class MemoryQueue implements JobQueue {
  close(): Promise<void> {
    return Promise.resolve();
  }

  private queues = new Map<string, unknown[]>();
  private subs = new Map<string, Array<(payload: unknown) => void>>();

  push(queue: string, payload: unknown): Promise<void> {
    const list = this.queues.get(queue) ?? [];
    list.push(payload);
    this.queues.set(queue, list);
    return Promise.resolve();
  }

  pop(queue: string, timeoutSeconds: number): Promise<unknown> {
    void timeoutSeconds;
    const list = this.queues.get(queue) ?? [];
    const item = list.shift();
    return Promise.resolve(item ?? null);
  }

  publish(channel: string, payload: unknown): Promise<void> {
    for (const handler of this.subs.get(channel) ?? []) handler(payload);
    return Promise.resolve();
  }

  subscribe(channel: string, handler: (payload: unknown) => void): Promise<() => void> {
    const list = this.subs.get(channel) ?? [];
    list.push(handler);
    this.subs.set(channel, list);
    return Promise.resolve(() => {
      this.subs.set(channel, (this.subs.get(channel) ?? []).filter((h) => h !== handler));
    });
  }
}

class RedisQueue implements JobQueue {
  private closing: Promise<void> | undefined;
  private client: Redis;
  private subscriber: Redis;

  constructor(url: string) {
    const options = { lazyConnect: true, maxRetriesPerRequest: 2 };
    this.client = new Redis(url, options);
    this.subscriber = new Redis(url, options);
  }

  close(): Promise<void> {
    this.closing ??= Promise.all([this.closeClient(this.client), this.closeClient(this.subscriber)]).then(() => {});
    return this.closing;
  }

  private async closeClient(client: Redis): Promise<void> {
    if (client.status === "end") return;
    // Do not connect an unused lazy client or wait for a reconnect just to quit.
    if (client.status !== "ready") {
      client.disconnect();
      return;
    }
    const timer = setTimeout(() => client.disconnect(), 1000);
    try {
      await client.quit();
    } catch {
      client.disconnect();
    } finally {
      clearTimeout(timer);
    }
  }

  async push(queue: string, payload: unknown): Promise<void> {
    await this.client.rpush(queue, JSON.stringify(payload));
  }

  async pop(queue: string, timeoutSeconds: number): Promise<unknown> {
    const result = await this.client.blpop(queue, timeoutSeconds);
    if (!result) return null;
    return JSON.parse(result[1]);
  }

  async publish(channel: string, payload: unknown): Promise<void> {
    await this.client.publish(channel, JSON.stringify(payload));
  }

  async subscribe(channel: string, handler: (payload: unknown) => void): Promise<() => void> {
    await this.subscriber.subscribe(channel);
    const listener = (_ch: string, raw: string): void => {
      handler(JSON.parse(raw));
    };
    this.subscriber.on("message", listener);
    return () => {
      this.subscriber.off("message", listener);
      void this.subscriber.unsubscribe(channel);
    };
  }
}

export const QUEUES = {
  ledgers: "stellariq:ledgers",
  swaps: "stellariq:swaps",
  poolUpdates: "stellariq:pool-updates",
  priceTicks: "stellariq:price-ticks",
  signals: "stellariq:signals",
} as const;

export const CHANNELS = {
  donationsLive: "stellariq:donations-live",
} as const;

export function createQueue(redisUrl: string | undefined): JobQueue {
  if (!redisUrl) return new MemoryQueue();
  return new RedisQueue(redisUrl);
}
