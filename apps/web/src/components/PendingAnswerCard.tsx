import { useEffect, useMemo, useState } from 'react';
import { Clock, Expand, Send, SkipForward, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { BorderBeam } from '@/components/magic/BorderBeam';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import type { PendingAnswerItem } from '@/context/AppContext';

export function PendingAnswerCard({
  item,
  onDone,
}: {
  item: PendingAnswerItem;
  onDone: () => void;
}) {
  const [selectedChoices, setSelectedChoices] = useState<string[]>(
    item.aiAnswerJson?.choices ?? [],
  );
  const [textAnswer, setTextAnswer] = useState(item.aiAnswerJson?.text ?? '');
  const [blanksAnswer, setBlanksAnswer] = useState<string[]>(
    item.aiAnswerJson?.blanks ??
      Array.from({ length: Math.max(1, item.blanksCount) }, () => ''),
  );
  const [submitting, setSubmitting] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remainingSec = useMemo(() => {
    if (!item.deadlineAt) return null;
    return Math.max(0, Math.floor((Date.parse(item.deadlineAt) - nowMs) / 1000));
  }, [item.deadlineAt, nowMs]);

  const typeLabel = useMemo(() => {
    switch (item.problemType) {
      case 1:
        return '单选题';
      case 2:
        return '多选题';
      case 3:
        return '投票题';
      case 4:
        return '填空题';
      case 5:
        return '主观简答';
      default:
        return `题型 #${item.problemType}`;
    }
  }, [item.problemType]);

  function toggleChoice(opt: string) {
    if (item.problemType === 1) {
      setSelectedChoices([opt]);
      return;
    }
    setSelectedChoices((prev) => {
      if (prev.includes(opt)) return prev.filter((x) => x !== opt);
      if (prev.length >= item.maxChoices) return prev;
      return [...prev, opt];
    });
  }

  async function handleSubmit() {
    setSubmitting(true);
    try {
      let body: Record<string, unknown> = {};
      if (item.problemType === 5) body = { text: textAnswer };
      else if (item.problemType === 4) body = { blanks: blanksAnswer };
      else body = { choices: selectedChoices };

      const res = await apiRequest<{ ok: boolean; note: string }>(
        `/api/pending-answers/${item.id}/submit`,
        { method: 'POST', body },
      );
      if (res.ok) toast.success(res.note);
      else toast.error(res.note);
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSkip() {
    setSubmitting(true);
    try {
      await apiRequest(`/api/pending-answers/${item.id}/skip`, { method: 'POST' });
      toast.info('已跳过本题');
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  }

  const urgent = remainingSec !== null && remainingSec <= 15;

  return (
    <motion.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      className="relative overflow-hidden rounded-2xl border border-orange-200 bg-white p-5"
    >
      <BorderBeam size={120} duration={7} colorFrom="#ea580c" colorTo="#2563eb" />

      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="urgent">待确认 · {typeLabel}</Badge>
            {item.autoFallback && <Badge variant="primary">截止前自动兜底</Badge>}
          </div>
          <h3 className="mt-2 text-base font-bold tracking-[-0.02em] text-slate-900">
            {item.courseName} · 题目 #{item.problemId}
          </h3>
        </div>

        {remainingSec !== null && (
          <div
            className={`inline-flex shrink-0 items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold tabular-nums ${
              urgent ? 'bg-red-50 text-[#DC2626]' : 'bg-orange-50 text-[#C2410C]'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            {remainingSec}s
          </div>
        )}
      </div>

      {item.slideCoverUrl && (
        <div className="group relative mt-3.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
          <img
            src={item.slideCoverUrl}
            alt="题目课件截图"
            className="max-h-60 w-full object-contain"
            loading="lazy"
          />
          <Dialog>
            <DialogTrigger asChild>
              <button
                type="button"
                aria-label="放大查看课件原图"
                className="tactile-press absolute right-2.5 bottom-2.5 inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-900/75 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-xs hover:bg-slate-900"
              >
                <Expand className="h-3.5 w-3.5" />
                大图
              </button>
            </DialogTrigger>
            <DialogContent title={`${item.courseName} · 题目 #${item.problemId}`} className="max-w-2xl">
              <img
                src={item.slideCoverUrl}
                alt="课件高清原图"
                className="max-h-[70vh] w-full rounded-xl object-contain"
              />
            </DialogContent>
          </Dialog>
        </div>
      )}

      {item.aiAnswerJson && (
        <div className="mt-3.5 rounded-xl bg-[#EEF2F7] px-3.5 py-3 text-xs text-slate-700">
          <div className="flex items-center justify-between gap-2 font-semibold text-slate-900">
            <span className="inline-flex items-center gap-1.5 text-[#1D4ED8]">
              <Sparkles className="h-3.5 w-3.5" />
              AI 推荐（{item.aiAnswerJson.provider || 'AI'}）
            </span>
            {item.aiAnswerJson.confidence !== undefined && (
              <span className="tabular-nums text-slate-600">
                置信度 {Math.round(item.aiAnswerJson.confidence * 100)}%
              </span>
            )}
          </div>
          {item.aiAnswerJson.reasoning && (
            <p className="mt-1.5 leading-relaxed text-slate-600">{item.aiAnswerJson.reasoning}</p>
          )}
        </div>
      )}

      {/* 交互选项区 */}
      {item.problemType === 1 || item.problemType === 2 || item.problemType === 3 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {item.optionsJson.map((opt) => {
            const active = selectedChoices.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                onClick={() => toggleChoice(opt)}
                className={`tactile-press min-w-12 cursor-pointer rounded-xl border px-4 py-2 text-sm font-bold ${
                  active
                    ? 'border-[#2563EB] bg-[#2563EB] text-white'
                    : 'border-slate-200 bg-white text-slate-800 hover:border-slate-400'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      ) : item.problemType === 4 ? (
        <div className="mt-4 space-y-2">
          {blanksAnswer.map((val, idx) => (
            <input
              key={idx}
              type="text"
              value={val}
              onChange={(e) => {
                const next = [...blanksAnswer];
                next[idx] = e.target.value;
                setBlanksAnswer(next);
              }}
              placeholder={`第 ${idx + 1} 空答案`}
              className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-[#2563EB] focus:outline-none"
            />
          ))}
        </div>
      ) : (
        <div className="mt-4">
          <textarea
            value={textAnswer}
            onChange={(e) => setTextAnswer(e.target.value)}
            rows={3}
            placeholder="编辑或确认简答题答案..."
            className="w-full rounded-xl border border-slate-200 bg-white p-3 text-sm leading-relaxed focus:border-[#2563EB] focus:outline-none"
          />
        </div>
      )}

      <div className="mt-4 flex items-center gap-2.5">
        <Button
          type="button"
          variant="urgent"
          size="lg"
          disabled={submitting}
          className="flex-1"
          onClick={handleSubmit}
        >
          <Send className="h-4 w-4" />
          {submitting ? '正在提交...' : '确认并提交答案'}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          disabled={submitting}
          onClick={handleSkip}
        >
          <SkipForward className="h-4 w-4" />
          跳过
        </Button>
      </div>
    </motion.article>
  );
}
