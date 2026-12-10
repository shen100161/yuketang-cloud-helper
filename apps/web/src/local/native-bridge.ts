import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeHttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  setCookies: string[];
  body?: string;
  base64?: string;
  mimeType?: string;
}

export interface YktNativePluginInterface {
  httpRequest(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    contentType?: string;
    returnBase64?: boolean;
    followRedirects?: boolean;
  }): Promise<NativeHttpResponse>;

  wsConnect(options: {
    id: string;
    url: string;
    headers?: Record<string, string>;
  }): Promise<void>;

  wsSend(options: { id: string; text: string }): Promise<{ ok: boolean }>;
  wsClose(options: { id: string }): Promise<void>;

  startForegroundMonitor(options?: { title?: string; text?: string }): Promise<void>;
  stopForegroundMonitor(): Promise<void>;
  getBackgroundStatus(): Promise<{
    ignoringBatteryOptimizations: boolean;
    foregroundRunning: boolean;
    manufacturer: string;
    sdkInt: number;
  }>;
  requestBatteryOptimizationExemption(): Promise<void>;
  saveImageToGallery(options: { base64: string; filename?: string }): Promise<{ uri: string }>;
  savePdfToDownloads(options: { base64: string; filename?: string }): Promise<{ path: string }>;

  addListener(
    eventName: 'wsOpen',
    listenerFunc: (event: { id: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsMessage',
    listenerFunc: (event: { id: string; text: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsClose',
    listenerFunc: (event: { id: string; code: number; reason: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wsError',
    listenerFunc: (event: { id: string; status: number; message: string }) => void,
  ): Promise<PluginListenerHandle>;
}

export const YktNative = registerPlugin<YktNativePluginInterface>('YktNative');

export function isAndroidNative(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function nativeHttp(options: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  returnBase64?: boolean;
  followRedirects?: boolean;
}): Promise<NativeHttpResponse> {
  if (isAndroidNative()) {
    return YktNative.httpRequest(options);
  }

  // 浏览器端开发降级实现
  const res = await fetch(options.url, {
    method: options.method ?? 'GET',
    headers: options.headers,
    body: options.body,
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  if (options.returnBase64) {
    const buf = await res.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return {
      status: res.status,
      ok: res.ok,
      headers,
      setCookies: [],
      base64: btoa(binary),
      mimeType: headers['content-type']?.split(';')[0] || 'image/jpeg',
    };
  }

  return {
    status: res.status,
    ok: res.ok,
    headers,
    setCookies: [],
    body: await res.text(),
  };
}
