import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { LocalNotifications } from '@capacitor/local-notifications';
import { apiRequest } from '../api/client';
import { isAndroidNative, YktNative } from '../local/native-bridge';

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export async function triggerLocalAlert(title: string, body: string, voiceEnabled = false): Promise<void> {
  if (voiceEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const utter = new SpeechSynthesisUtterance(`${title}。${body}`);
      utter.lang = 'zh-CN';
      utter.rate = 1.05;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore TTS failure
    }
  }

  if (isNativeApp()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        await LocalNotifications.requestPermissions();
      }
      await LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 2_000_000_000),
            title,
            body,
            schedule: { at: new Date(Date.now() + 200) },
          },
        ],
      });
    } catch {
      // ignore
    }
  }
}

export async function saveQrDataUrlToDevice(dataUrl: string): Promise<string> {
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1]! : dataUrl;
  const filename = `ykt_qr_${Date.now()}.png`;
  if (isAndroidNative()) {
    try {
      await YktNative.saveImageToGallery({ base64, filename });
      return '二维码已保存到系统相册（Pictures/YuketangHelper），请打开微信扫一扫从相册选取';
    } catch {
      // Fallback to app documents
    }
  }
  if (isNativeApp()) {
    await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: Directory.Documents,
    });
    return `已保存二维码文件：${filename}，请打开微信扫一扫从相册/文件选取`;
  }

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `ykt-login-qr-${Date.now()}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return '已触发二维码下载，请打开微信扫一扫相册识别';
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

export async function subscribeWebPush(vapidPublicKey: string): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('当前浏览器不支持 Web Push（iOS 请先在 Safari 点击“添加到主屏幕”再打开）');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('未获得系统通知权限');
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
  });
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('浏览器未返回完整的推送订阅密钥');
  }
  await apiRequest('/api/settings/web-push/subscribe', {
    method: 'POST',
    body: {
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    },
  });
}
