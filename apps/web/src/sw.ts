interface SwExtendableEvent extends Event {
  waitUntil(f: Promise<unknown>): void;
}

interface SwPushEvent extends SwExtendableEvent {
  data?: {
    json(): unknown;
    text(): string;
  } | null;
}

interface SwNotificationEvent extends SwExtendableEvent {
  notification: {
    close(): void;
    data?: { url?: string } | null;
  };
}

interface SwWindowClient {
  focus(): Promise<unknown>;
  navigate?(url: string): Promise<unknown>;
}

interface SwGlobalScope {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    matchAll(options?: { type?: string; includeUncontrolled?: boolean }): Promise<SwWindowClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  registration: {
    showNotification(
      title: string,
      options?: {
        body?: string;
        icon?: string;
        badge?: string;
        data?: { url: string };
        requireInteraction?: boolean;
      },
    ): Promise<void>;
  };
  addEventListener(type: 'install' | 'activate', listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: 'push', listener: (event: SwPushEvent) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: SwNotificationEvent) => void): void;
}

const sw = globalThis as unknown as SwGlobalScope;

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload: { title?: string; body?: string; url?: string; urgent?: boolean } = {};
  try {
    payload = event.data.json() as typeof payload;
  } catch {
    payload = { title: '雨课云助手', body: event.data.text() };
  }

  const title = payload.title || '雨课云助手提醒';
  event.waitUntil(
    sw.registration.showNotification(title, {
      body: payload.body || '',
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { url: payload.url || '/' },
      requireInteraction: Boolean(payload.urgent),
    }),
  );
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (typeof client.focus === 'function') {
          if (typeof client.navigate === 'function') {
            void client.navigate(targetUrl);
          }
          return client.focus();
        }
      }
      return sw.clients.openWindow(targetUrl);
    }),
  );
});
