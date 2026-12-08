import { Capacitor } from '@capacitor/core';
import { handleLocalApiRequest } from '@/local/router';

export type AppRunMode = 'local' | 'cloud';

const BUILD_TIME_API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') || '';
const SERVER_URL_STORAGE_KEY = 'ykt_custom_api_base';
const RUN_MODE_STORAGE_KEY = 'ykt_run_mode';

export function getRunMode(): AppRunMode {
  const saved = localStorage.getItem(RUN_MODE_STORAGE_KEY);
  if (saved === 'local' || saved === 'cloud') return saved;
  // 安卓原生 APK 默认直接进入纯手机本地运行模式；网页端默认连接云端
  return Capacitor.isNativePlatform() ? 'local' : 'cloud';
}

export function setRunMode(mode: AppRunMode): void {
  localStorage.setItem(RUN_MODE_STORAGE_KEY, mode);
}

export function getApiBase(): string {
  const saved = (localStorage.getItem(SERVER_URL_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  return saved || BUILD_TIME_API_BASE;
}

export function setCustomApiBase(url: string): void {
  const cleaned = url.trim().replace(/\/+$/, '');
  if (!cleaned) {
    localStorage.removeItem(SERVER_URL_STORAGE_KEY);
  } else {
    localStorage.setItem(SERVER_URL_STORAGE_KEY, cleaned);
  }
}

export function getWsUrl(accessToken: string): string {
  const base = getApiBase();
  if (base) {
    const wsOrigin = base.replace(/^http/i, 'ws');
    return `${wsOrigin}/ws?token=${encodeURIComponent(accessToken)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(accessToken)}`;
}

let accessToken = localStorage.getItem('ykt_access_token') || '';
let refreshToken = localStorage.getItem('ykt_refresh_token') || '';

export function setAuthTokens(nextAccess: string, nextRefresh: string): void {
  accessToken = nextAccess;
  refreshToken = nextRefresh;
  localStorage.setItem('ykt_access_token', nextAccess);
  localStorage.setItem('ykt_refresh_token', nextRefresh);
}

export function clearAuthTokens(): void {
  accessToken = '';
  refreshToken = '';
  localStorage.removeItem('ykt_access_token');
  localStorage.removeItem('ykt_refresh_token');
}

export function getAccessToken(): string {
  return accessToken;
}

async function tryRefresh(): Promise<boolean> {
  if (!refreshToken) return false;
  try {
    const res = await fetch(`${getApiBase()}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) {
      clearAuthTokens();
      return false;
    }
    const data = (await res.json()) as { accessToken: string; refreshToken: string };
    setAuthTokens(data.accessToken, data.refreshToken);
    return true;
  } catch {
    return false;
  }
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; skipAuth?: boolean } = {},
): Promise<T> {
  if (getRunMode() === 'local') {
    return handleLocalApiRequest<T>(path, options);
  }

  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!options.skipAuth && accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const base = getApiBase();
  let res = await fetch(`${base}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && !options.skipAuth && refreshToken) {
    const refreshed = await tryRefresh();
    if (refreshed) {
      headers.Authorization = `Bearer ${accessToken}`;
      res = await fetch(`${base}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    }
  }

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  }
  return data;
}
