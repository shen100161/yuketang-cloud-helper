import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import * as Tabs from '@radix-ui/react-tabs';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAppContext, type LessonEventItem } from '@/context/AppContext';
import { formatBeijingTime } from '@/lib/utils';

const KIND_BADGE: Record<string, { label: string; variant: 'neutral' | 'primary' | 'urgent' | 'success' | 'danger' }> = {
  SIGN_IN: { label: '入课', variant: 'success' },
  DYNAMIC_QR: { label: '动态签到', variant: 'urgent' },
  QUESTION: { label: '题目', variant: 'urgent' },
  CALL: { label: '点名', variant: 'danger' },
  ANSWER: { label: '答题', variant: 'primary' },
  HOMEWORK: { label: '作业', variant: 'primary' },
  LESSON_END: { label: '下课', variant: 'neutral' },
  ERROR: { label: '异常', variant: 'danger' },
  SYSTEM: { label: '系统', variant: 'neutral' },
};

export function MessagesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { homeworks, loadHomeworks } = useAppContext();

  const activeTab = searchParams.get('tab') === 'homework' ? 'homework' : 'events';
  const [events, setEvents] = useState<LessonEventItem[]>([]);
  const [syncingHw, setSyncingHw] = useState(false);

  async function loadAll() {
    const [evRes] = await Promise.all([
      apiRequest<{ events: LessonEventItem[] }>('/api/events?limit=100'),
      loadHomeworks(),
    ]);
    setEvents(evRes.events);
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function syncHomeworksNow() {
    setSyncingHw(true);
    try {
      const res = await apiRequest<{ syncedCount: number; notifiedCount: number }>(
        '/api/homeworks/sync',
        { method: 'POST' },
      );
      await loadHomeworks();
      toast.success(`同步完成：检查 ${res.syncedCount} 份作业，新增或变更 ${res.notifiedCount} 份`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步作业失败');
    } finally {
      setSyncingHw(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-slate-900">消息与作业</h1>
          <p className="mt-1 text-xs text-slate-500">
            实时课堂事件流与云端作业变更提醒（截止时间按北京时间显示）
          </p>
        </div>

        {activeTab === 'homework' && (
          <Button size="sm" disabled={syncingHw} onClick={syncHomeworksNow}>
            <RefreshCw className={`h-3.5 w-3.5 ${syncingHw ? 'animate-spin' : ''}`} />
            立即同步作业
          </Button>
        )}
      </header>

      <Tabs.Root
        value={activeTab}
        onValueChange={(v) => setSearchParams(v === 'homework' ? { tab: 'homework' } : {})}
      >
        <Tabs.List className="relative grid w-full max-w-md grid-cols-2 rounded-xl bg-[#EEF2F7] p-1 text-xs font-semibold">
          {([
            { value: 'events', label: `课堂消息流（${events.length}）` },
            { value: 'homework', label: `作业提醒（${homeworks.length}）` },
          ] as const).map((tab) => {
            const active = activeTab === tab.value;
            return (
              <Tabs.Trigger
                key={tab.value}
                value={tab.value}
                className={`relative z-10 cursor-pointer rounded-lg py-2 transition-colors ${
                  active ? 'text-slate-900' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="messages-tab-pill"
                    transition={{ type: 'spring', duration: 0.3, bounce: 0.12 }}
                    className="absolute inset-0 -z-10 rounded-lg bg-white shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                  />
                )}
                {tab.label}
              </Tabs.Trigger>
            );
          })}
        </Tabs.List>

        <Tabs.Content value="events" className="mt-4">
          <div className="rounded-2xl border border-slate-200 bg-white">
            {events.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">暂无课堂事件记录</div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {events.map((ev) => {
                  const meta = KIND_BADGE[ev.kind] ?? { label: ev.kind, variant: 'neutral' as const };
                  return (
                    <li key={ev.id} className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={meta.variant}>{meta.label}</Badge>
                          <span className="text-xs font-semibold text-slate-800">
                            {ev.courseName || '系统'}
                          </span>
                        </div>
                        <span className="text-xs text-slate-400 tabular-nums">
                          {formatBeijingTime(ev.createdAt, true)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-700">{ev.summary}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Tabs.Content>

        <Tabs.Content value="homework" className="mt-4 space-y-3">
          {homeworks.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white py-12 text-center text-xs text-slate-400">
              暂无已同步作业。请先在「课程」勾选监测课程并点击「立即同步作业」。
            </div>
          ) : (
            homeworks.map((hw) => {
              const expired = hw.deadlineAt ? Date.parse(hw.deadlineAt) < Date.now() : false;
              return (
                <article
                  key={hw.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="primary">
                          {hw.hwType === 'QUIZ' ? '普通作业' : '新版练习'}
                        </Badge>
                        <span className="text-xs font-medium text-slate-500">{hw.courseName}</span>
                      </div>
                      <h3 className="mt-2 text-base font-bold text-slate-900">{hw.title}</h3>
                    </div>

                    {hw.detailUrl && (
                      <Button variant="secondary" size="sm" asChild>
                        <a href={hw.detailUrl} target="_blank" rel="noopener noreferrer">
                          官方端查看
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </Button>
                    )}
                  </div>

                  <div
                    className={`mt-2.5 text-xs font-semibold tabular-nums ${
                      expired ? 'text-slate-400' : 'text-[#C2410C]'
                    }`}
                  >
                    截止时间（北京时间）：{formatBeijingTime(hw.deadlineAt)}
                    {expired ? '（已截止）' : ''}
                  </div>

                  {hw.contentSummary && (
                    <p className="mt-2.5 whitespace-pre-line text-xs leading-relaxed text-slate-600">
                      {hw.contentSummary}
                    </p>
                  )}
                </article>
              );
            })
          )}
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
