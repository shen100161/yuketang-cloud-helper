import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export interface RealtimeMessage {
  userId: string;
  type:
    | 'LESSON_EVENT'
    | 'PENDING_ANSWER'
    | 'PENDING_ANSWER_UPDATED'
    | 'LESSON_STATUS'
    | 'HOMEWORK_UPDATED'
    | 'SYSTEM_NOTICE';
  data: Record<string, unknown>;
}

export interface EventBus {
  publish(msg: RealtimeMessage): Promise<void>;
  subscribe(handler: (msg: RealtimeMessage) => void): () => void;
  close(): Promise<void>;
}

export class MemoryEventBus implements EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  async publish(msg: RealtimeMessage): Promise<void> {
    this.emitter.emit('message', msg);
  }

  subscribe(handler: (msg: RealtimeMessage) => void): () => void {
    this.emitter.on('message', handler);
    return () => {
      this.emitter.off('message', handler);
    };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

export class RedisEventBus implements EventBus {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly emitter = new EventEmitter();
  private readonly channel = 'ykt:realtime:events';

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.emitter.setMaxListeners(500);
    this.sub.subscribe(this.channel).catch(() => {});
    this.sub.on('message', (_ch, raw) => {
      try {
        const parsed = JSON.parse(raw) as RealtimeMessage;
        this.emitter.emit('message', parsed);
      } catch {
        // Ignore malformed messages
      }
    });
  }

  async publish(msg: RealtimeMessage): Promise<void> {
    await this.pub.publish(this.channel, JSON.stringify(msg));
  }

  subscribe(handler: (msg: RealtimeMessage) => void): () => void {
    this.emitter.on('message', handler);
    return () => {
      this.emitter.off('message', handler);
    };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}

export function createEventBus(redisUrl?: string): EventBus {
  if (redisUrl && redisUrl.trim()) {
    return new RedisEventBus(redisUrl.trim());
  }
  return new MemoryEventBus();
}
