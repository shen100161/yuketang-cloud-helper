import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { parseDynamicQrCheckInUrl } from '@ykt/shared';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  ImageUp,
  Link2,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';

interface DynamicQrCheckInResponse {
  ok: boolean;
  status: number;
  code: number | null;
  message: string;
  accountId?: string;
  accountName?: string;
  domain?: string;
}

export function DynamicQrScannerDialog({
  open,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSubmittedRef = useRef<{ url: string; at: number }>({ url: '', at: 0 });
  const submittingRef = useRef(false);

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'unsupported' | 'denied'>('idle');
  const [cameraError, setCameraError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [manualUrl, setManualUrl] = useState('');
  const [lastFeedback, setLastFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const submitQrUrl = useCallback(
    async (rawUrl: string) => {
      const parsed = parseDynamicQrCheckInUrl(rawUrl);
      if (!parsed.ok) {
        setLastFeedback({ ok: false, text: parsed.error });
        toast.error(parsed.error);
        return;
      }

      const now = Date.now();
      if (
        submittingRef.current ||
        (lastSubmittedRef.current.url === parsed.value.canonicalUrl &&
          now - lastSubmittedRef.current.at < 2500)
      ) {
        return;
      }
      submittingRef.current = true;
      lastSubmittedRef.current = { url: parsed.value.canonicalUrl, at: now };
      setSubmitting(true);
      setLastFeedback(null);

      try {
        const res = await apiRequest<DynamicQrCheckInResponse>('/api/ykt/dynamic-qr-checkin', {
          method: 'POST',
          body: { qrUrl: parsed.value.canonicalUrl },
        });
        if (res.ok) {
          setLastFeedback({ ok: true, text: res.message });
          toast.success(res.message);
          stopCamera();
          onSuccess();
          window.setTimeout(() => onOpenChange(false), 1200);
        } else {
          setLastFeedback({ ok: false, text: res.message });
          toast.error(res.message);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '动态二维码提交失败';
        setLastFeedback({ ok: false, text: msg });
        toast.error(msg);
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [onOpenChange, onSuccess, stopCamera],
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError('');
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setCameraState('unsupported');
      setCameraError(
        window.isSecureContext
          ? '当前浏览器不支持实时相机流，请点下方「拍照识别二维码」'
          : 'HTTP 网页模式下 iOS/浏览器限制实时视频流，请点下方「拍照识别二维码」（一步调起系统相机）',
      );
      return;
    }

    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();
      }
      setCameraState('active');

      scanTimerRef.current = window.setInterval(() => {
        if (submittingRef.current) return;
        const v = videoRef.current;
        const canvas = canvasRef.current;
        if (!v || !canvas || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) return;

        const maxDim = 960;
        const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
        const w = Math.max(1, Math.round(v.videoWidth * scale));
        const h = Math.max(1, Math.round(v.videoHeight * scale));
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(v, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const decoded = jsQR(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
        if (decoded?.data) {
          void submitQrUrl(decoded.data);
        }
      }, 140);
    } catch (err) {
      stopCamera();
      setCameraState('denied');
      const msg = err instanceof Error ? err.message : '无法打开后置摄像头';
      setCameraError(`相机启动失败（${msg}），可改用下方「拍照识别二维码」`);
    }
  }, [stopCamera, submitQrUrl]);

  useEffect(() => {
    if (open) {
      setLastFeedback(null);
      setManualUrl('');
      void startCamera();
    } else {
      stopCamera();
      setCameraState('idle');
    }
    return () => {
      stopCamera();
    };
  }, [open, startCamera, stopCamera]);

  async function handlePhotoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setSubmitting(true);
    setLastFeedback(null);
    try {
      const bitmapUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法读取所选图片'));
        el.src = bitmapUrl;
      });
      URL.revokeObjectURL(bitmapUrl);

      const maxDim = 1400;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = canvasRef.current ?? document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('画布初始化失败');
      ctx.drawImage(img, 0, 0, w, h);
      const imgData = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
      if (!decoded?.data) {
        setLastFeedback({ ok: false, text: '未识别到二维码，请靠近大屏重新对焦拍摄' });
        toast.error('未识别到二维码，请靠近重新拍摄');
        return;
      }
      setSubmitting(false);
      await submitQrUrl(decoded.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '识别照片失败';
      setLastFeedback({ ok: false, text: msg });
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRetryReconnect() {
    setRetrying(true);
    try {
      await apiRequest('/api/ykt/retry-lessons', { method: 'POST', body: {} });
      toast.success('已清除入课冷却并立刻触发课堂重连');
      onSuccess();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '触发重连失败');
    } finally {
      setRetrying(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="扫现场动态二维码签到"
        description="对准教室大屏 8 秒动态二维码自动识别提交，或使用下方拍照识别"
        className="max-w-md"
      >
        <div className="space-y-4">
          {/* 实时取景框（安卓 App 与 HTTPS 网页自动开启） */}
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-950">
            <video
              ref={videoRef}
              muted
              playsInline
              className={`h-full w-full object-cover ${cameraState === 'active' ? 'opacity-100' : 'opacity-0'}`}
            />
            <canvas ref={canvasRef} className="hidden" />

            {cameraState === 'active' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-44 w-44 rounded-2xl border-2 border-[#3B82F6] shadow-[0_0_0_9999px_rgba(15,23,42,0.42)]" />
                <span className="absolute bottom-3 rounded-full bg-slate-900/75 px-3 py-1 text-[11px] font-medium text-white">
                  对准教室大屏 8 秒动态二维码，自动识别秒签
                </span>
              </div>
            )}

            {cameraState === 'starting' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-300">
                <Loader2 className="h-5 w-5 animate-spin text-[#60A5FA]" />
                正在启动后置相机...
              </div>
            )}

            {(cameraState === 'unsupported' || cameraState === 'denied') && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-5 text-center">
                <Camera className="h-7 w-7 text-slate-400" />
                <p className="text-xs leading-relaxed text-slate-200">{cameraError}</p>
                {cameraState === 'denied' && (
                  <Button variant="secondary" size="sm" type="button" onClick={() => void startCamera()}>
                    重试打开相机
                  </Button>
                )}
              </div>
            )}

            {submitting && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/65 text-xs font-semibold text-white">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                正在提交动态二维码签到...
              </div>
            )}
          </div>

          {lastFeedback && (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                lastFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-orange-200 bg-orange-50 text-orange-800'
              }`}
            >
              {lastFeedback.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" />
              )}
              <span>{lastFeedback.text}</span>
            </div>
          )}

          {/* 一步调起系统相机拍照识别（HTTP iPhone Safari 也能直接用） */}
          <div className="flex flex-wrap gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void handlePhotoFile(e)}
            />
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="flex-1"
              disabled={submitting}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImageUp className="h-4 w-4" />
              拍照 / 选图识别二维码
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={retrying}
              onClick={() => void handleRetryReconnect()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`} />
              已用微信扫码，立即重连
            </Button>
          </div>

          {/* 粘贴动态二维码链接（备用） */}
          <div className="space-y-1.5 border-t border-slate-100 pt-3">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
              <Link2 className="h-3.5 w-3.5 text-slate-400" />
              或粘贴系统相机扫出的雨课堂动态签到链接
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="https://www.yuketang.cn/api/v3/lesson/check-in/dynamic-qr-code?..."
                className="h-9 flex-1 rounded-xl border border-slate-200 px-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-9 shrink-0"
                disabled={submitting || !manualUrl.trim()}
                onClick={() => void submitQrUrl(manualUrl)}
              >
                提交
              </Button>
            </div>
            <p className="text-[11px] text-slate-400">
              仅向雨课堂四大官方域名提交现场真实二维码，绝不泄露会话；最终考勤结果请以官方雨课堂为准。
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
