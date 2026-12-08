import type { FastifyInstance } from 'fastify';
import type WebSocket from 'ws';
import type { AppContext } from './helpers.js';

export function registerWsRoute(app: FastifyInstance, ctx: AppContext): void {
  const userSockets = new Map<string, Set<WebSocket>>();

  const unsubscribe = ctx.eventBus.subscribe((msg) => {
    const sockets = userSockets.get(msg.userId);
    if (!sockets || sockets.size === 0) return;
    const serialized = JSON.stringify(msg);
    for (const sock of sockets) {
      if (sock.readyState === 1) {
        sock.send(serialized);
      }
    }
  });

  app.addHook('onClose', async () => {
    unsubscribe();
    for (const set of userSockets.values()) {
      for (const sock of set) {
        sock.close(1001, 'server_shutdown');
      }
    }
    userSockets.clear();
  });

  app.get('/ws', { websocket: true }, async (socket, req) => {
    const token = String((req.query as { token?: string }).token ?? '').trim();
    if (!token) {
      socket.close(4401, 'missing_token');
      return;
    }

    let userId: string;
    try {
      const payload = await ctx.jwt.verify(token, 'access');
      userId = payload.sub;
    } catch {
      socket.close(4401, 'invalid_token');
      return;
    }

    let set = userSockets.get(userId);
    if (!set) {
      set = new Set();
      userSockets.set(userId, set);
    }
    set.add(socket);

    socket.send(JSON.stringify({ type: 'CONNECTED', data: { at: new Date().toISOString() } }));

    socket.on('close', () => {
      const current = userSockets.get(userId);
      if (current) {
        current.delete(socket);
        if (current.size === 0) userSockets.delete(userId);
      }
    });
  });
}
