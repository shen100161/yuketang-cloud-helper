import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Info,
  Play,
  QrCode,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  Ticket,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { ActivityAreaChart, type ActivityPoint } from '@/components/ActivityChart';
import { DynamicQrScannerDialog } from '@/components/DynamicQrScannerDialog';
import { NumberTicker } from '@/components/magic/NumberTicker';
import { PendingAnswerCard } from '@/components/PendingAnswerCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FloatingPopover } from '@/components/ui/floating-popover';
import { useAppContext } from '@/context/AppContext';
import { formatBeijingTime } from '@/lib/utils';

export function OverviewPage() {
  const {
    runMode,
    localMonitoring,
    toggleLocalMonitoring,
    user,
    publicInfo,
    wsConnected,
    membership,
    activeLessons,
    pendingAnswers,
    recentEvents,
    loadOverview,
    refreshMe,
  } = useAppContext();
  const navigate = useNavigate();
  const [refreshing, setRefreshing] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [retryingQr, setRetryingQr] = useState(false);

  const recentDynamicQrEvent = useMemo(() => {
    const cutoff = Date.now() - 15 * 60 * 1000;
    return recentEvents.find((ev) => ev.kind === 'DYNAMIC_QR' && Date.parse(ev.createdAt) >= cutoff) ?? null;
  }, [recentEvents]);

  async function handleQuickReconnect() {
    setRetryingQr(true);
    try {
      await apiRequest('/api/ykt/retry-lessons', { method: 'POST', body: {} });
      toast.success('已立即触发课堂重连');
      await loadOverview();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重连失败');
    } finally {
      setRetryingQr(false);
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([loadOverview(), refreshMe()]);
      toast.success('已同步最新云端状态');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '刷新失败');
    } finally {
      setRefreshing(false);
    }
  }

  // 将最近课堂事件按日期聚合供 Recharts 展示真实趋势
  const chartData = useMemo<ActivityPoint[]>(() => {
    const map = new Map<string, number>();
    const today = new Date();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(today.getTime() - i * 24 * 3600 * 1000);
      const label = `${d.getMonth() + 1}/${d.getDate()}`;
      map.set(label, 0);
    }
    for (const ev of recentEvents) {
      const d = new Date(ev.createdAt);
      const label = `${d.getMonth() + 1}/${d.getDate()}`;
      if (map.has(label)) {
        map.set(label, (map.get(label) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).map(([label, count]) => ({ label, count }));
  }, [recentEvents]);

  return (
    <div className="space-y-6">
      {/* 顶部标题与 Floating UI 诊断浮层 */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-slate-900">
            {runMode === 'local' ? '本地总览' : '云端总览'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            {runMode === 'local'
              ? `手机本地独立运行 · ${localMonitoring ? '前台保活监测运行中' : '未开启课堂监测'}`
              : `${user?.email} · ${membership?.active ? '托管监测运行正常' : '会员已到期，监测已暂停'}`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <FloatingPopover
            trigger={
              <Button variant="secondary" size="sm" type="button">
                {wsConnected ? (
                  <Wifi className="h-3.5 w-3.5 text-[#059669]" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-[#EA580C]" />
                )}
                {runMode === 'local'
                  ? localMonitoring
                    ? '本地监测中'
                    : '未开启监测'
                  : wsConnected
                    ? '实时通道正常'
                    : '重连中'}
                <Info className="h-3.5 w-3.5 text-slate-400" />
              </Button>
            }
          >
            <div className="font-bold text-slate-900">运行模式与边界说明</div>
            <p className="mt-1.5 leading-relaxed text-slate-600">
              {runMode === 'local'
                ? '当前完全在手机本地直连雨课堂与 AI 服务，无需任何中转服务器。建议授予电池优化豁免防止国产手机杀后台。遇到 8 秒动态二维码签到（50070）会立即高优提醒前往官方端扫码。'
                : '云端服务器独立保持雨课堂轮询与 WebSocket，不依赖手机常驻后台。若课堂开启 8 秒刷新动态二维码签到（50070），系统会立即高优推送提醒你前往官方端扫码。'}
            </p>
          </FloatingPopover>

          <Button variant="secondary" size="sm" type="button" onClick={() => setQrOpen(true)}>
            <QrCode className="h-3.5 w-3.5 text-[#2563EB]" />
            扫码签到
          </Button>

          <Button variant="secondary" size="sm" type="button" onClick={handleRefresh}>
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新
          </Button>
        </div>
      </header>

      {recentDynamicQrEvent && (
        <section className="rounded-2xl border border-orange-200 bg-orange-50/90 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#EA580C]" />
              <div>
                <div className="text-xs font-bold text-[#9A3412]">检测到课堂开启动态二维码签到（50070）</div>
                <p className="mt-0.5 text-xs text-[#C2410C]">{recentDynamicQrEvent.summary}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" type="button" onClick={() => setQrOpen(true)}>
                <QrCode className="h-3.5 w-3.5" />
                立即扫大屏动态码
              </Button>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={retryingQr}
                onClick={() => void handleQuickReconnect()}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${retryingQr ? 'animate-spin' : ''}`} />
                已用官方端扫码，立即重连
              </Button>
            </div>
          </div>
        </section>
      )}

      {publicInfo?.announcement && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-[#1D4ED8]">
          <strong className="font-bold">全站公告：</strong>
          {publicInfo.announcement}
        </div>
      )}

      {/* 统一的顶部状态配额条（与网页版保持完全一致的布局节奏） */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-6">
            <div>
              <div className="text-xs font-medium text-slate-500">
                {runMode === 'local' ? '运行状态' : '托管到期时间'}
              </div>
              <div className="mt-1 text-base font-bold text-slate-900 tabular-nums">
                {runMode === 'local' ? (
                  <Badge variant={localMonitoring ? 'success' : 'neutral'}>
                    {localMonitoring ? '监测运行中' : '已暂停'}
                  </Badge>
                ) : membership?.expiresAt ? (
                  formatBeijingTime(membership.expiresAt, true)
                ) : (
                  '未开通'
                )}
              </div>
            </div>
            <div className="hidden h-8 w-px bg-slate-200 sm:block" />
            <div>
              <div className="text-xs font-medium text-slate-500">雨课堂账号槽位</div>
              <div className="mt-1 text-base font-bold text-slate-900 tabular-nums">
                <NumberTicker value={membership?.usedYktAccounts ?? 0} />
                {runMode === 'local' ? ' 个' : ` / ${membership?.maxYktAccounts ?? 1}`}
              </div>
            </div>
            <div className="hidden h-8 w-px bg-slate-200 sm:block" />
            <div>
              <div className="text-xs font-medium text-slate-500">活跃监测课堂</div>
              <div className="mt-1 text-base font-bold text-[#2563EB] tabular-nums">
                <NumberTicker value={activeLessons.length} />
                {runMode === 'local' ? ' 堂' : ` / ${membership?.maxConcurrentLessons ?? 2}`}
              </div>
            </div>
          </div>

          {runMode === 'local' ? (
            <Button
              variant={localMonitoring ? 'destructive' : 'primary'}
              size="sm"
              onClick={() => void toggleLocalMonitoring()}
            >
              {localMonitoring ? (
                <>
                  <Square className="h-3.5 w-3.5" />
                  停止监测
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  开始本地监测
                </>
              )}
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={() => navigate('/settings')}>
              <Ticket className="h-3.5 w-3.5" />
              卡密续期与扩容
            </Button>
          )}
        </div>
      </section>

      {/* 置顶：半自动待确认答题队列 */}
      {pendingAnswers.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#C2410C]">
            <ShieldAlert className="h-4 w-4" />
            待确认课堂题目（{pendingAnswers.length}）
          </div>
          <div className="space-y-4">
            {pendingAnswers.map((item) => (
              <PendingAnswerCard key={item.id} item={item} onDone={handleRefresh} />
            ))}
          </div>
        </section>
      )}

      {/* 两栏布局：活跃课堂 + 7日事件趋势图 */}
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Radio className="h-4 w-4 text-[#059669]" />
              正在上课的监测课堂
            </h2>
            <button
              type="button"
              onClick={() => navigate('/courses')}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#2563EB] hover:underline"
            >
              管理课程
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeLessons.length === 0 ? (
            <div className="rounded-xl bg-[#F8FAFC] px-4 py-10 text-center text-xs leading-relaxed text-slate-500">
              当前没有正在进行的监测课堂。
              <br />
              {runMode === 'local'
                ? '只要雨课堂账号有效且已点击「开始本地监测」，老师开课后手机将自动接入。'
                : '只要雨课堂账号有效且开启监测，老师开课后云端将在轮询周期内自动接入。'}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {activeLessons.map((lesson) => (
                <div
                  key={`${lesson.yktAccountId}:${lesson.lessonId}`}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-slate-900">
                      {lesson.courseName}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      {lesson.domain} · 课堂 #{lesson.lessonId}
                    </div>
                  </div>
                  <Badge variant={lesson.connected ? 'success' : 'urgent'}>
                    {lesson.connected ? '实时监听中' : '重连中'}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">近 7 日课堂事件趋势</h2>
            <span className="text-xs text-slate-400 tabular-nums">共 {recentEvents.length} 条</span>
          </div>
          <ActivityAreaChart data={chartData} />
        </section>
      </div>

      {/* 最近课堂日志 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">最近动态</h2>
          <button
            type="button"
            onClick={() => navigate('/messages')}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-[#2563EB] hover:underline"
          >
            全部消息与作业
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {recentEvents.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">暂无事件记录</div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {recentEvents.slice(0, 8).map((ev) => (
              <li key={ev.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    {ev.courseName || '系统消息'}
                  </span>
                  <span className="text-slate-400 tabular-nums">
                    {formatBeijingTime(ev.createdAt, true)}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{ev.summary}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <DynamicQrScannerDialog
        open={qrOpen}
        onOpenChange={setQrOpen}
        onSuccess={() => {
          void loadOverview();
        }}
      />
    </div>
  );
}
