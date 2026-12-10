import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  Eye,
  FileText,
  FolderSync,
  Loader2,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, getAccessToken, getApiBase } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useAppContext } from '@/context/AppContext';
import { formatBeijingTime } from '@/lib/utils';
import {
  localBuildCoursewarePdf,
  sanitizePdfFileName,
  savePdfBytesToDevice,
} from '@/local/courseware';
import type { LocalCoursewareArchive } from '@/local/store';

type ExportFilter = 'all' | 'slides' | 'problems';

const SOURCE_LABELS: Record<LocalCoursewareArchive['sourceType'], string> = {
  LESSON_LIVE: '实时课堂存档',
  LESSON_HISTORY: '历史授课',
  COURSEWARE_PUSH: '课程推送 PPT',
};

export function CoursewareLibrarySection() {
  const { runMode } = useAppContext();
  const [items, setItems] = useState<LocalCoursewareArchive[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [courseFilter, setCourseFilter] = useState('ALL');
  const [exportFilter, setExportFilter] = useState<ExportFilter>('all');
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState('');
  const [previewItem, setPreviewItem] = useState<LocalCoursewareArchive | null>(null);

  const loadCoursewares = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: LocalCoursewareArchive[] }>('/api/coursewares');
      setItems(res.items);
    } catch {
      // ignore initial load error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCoursewares();
  }, [loadCoursewares]);

  const courseNames = useMemo(() => {
    return Array.from(new Set(items.map((i) => i.courseName).filter(Boolean)));
  }, [items]);

  const visibleItems = useMemo(() => {
    if (courseFilter === 'ALL') return items;
    return items.filter((i) => i.courseName === courseFilter);
  }, [items, courseFilter]);

  async function handleSyncHistory() {
    setSyncing(true);
    try {
      const res = await apiRequest<{ syncedCount: number; skippedRestricted: number }>(
        '/api/coursewares/sync',
        { method: 'POST', body: {} },
      );
      await loadCoursewares();
      if (res.syncedCount > 0) {
        toast.success(
          `已同步 ${res.syncedCount} 份课件${res.skippedRestricted > 0 ? `（${res.skippedRestricted} 份因教师未开放课后查看已跳过）` : ''}`,
        );
      } else if (res.skippedRestricted > 0) {
        toast.info(`未获取到可公开查看的历史课件（${res.skippedRestricted} 份未开放课后查看）；上课时开启监测会自动存档`);
      } else {
        toast.info('暂未发现新的历史课件；请先勾选要监测的课程，或在开启监测上课时自动存档');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步历史课件失败');
    } finally {
      setSyncing(false);
    }
  }

  async function handleExportPdf(item: LocalCoursewareArchive) {
    const filteredSlides =
      exportFilter === 'slides'
        ? item.slides.filter((s) => !s.hasProblem)
        : exportFilter === 'problems'
          ? item.slides.filter((s) => s.hasProblem)
          : item.slides;

    if (filteredSlides.length === 0) {
      toast.error(
        exportFilter === 'problems'
          ? '这份课件不包含随堂题目页'
          : '当前筛选条件下没有可导出的页面',
      );
      return;
    }

    setExportingId(item.id);
    setExportProgress(`准备导出 ${filteredSlides.length} 页...`);
    const suffix =
      exportFilter === 'slides' ? '-纯讲义' : exportFilter === 'problems' ? '-随堂题集' : '';
    const fileName = sanitizePdfFileName(`${item.title}${suffix}-${filteredSlides.length}页`);

    try {
      if (runMode === 'local') {
        const { pdfBytes, exportedPages } = await localBuildCoursewarePdf(
          filteredSlides,
          (done, total) => setExportProgress(`拉取页面 ${done}/${total}`),
        );
        setExportProgress('正在保存 PDF...');
        const saved = await savePdfBytesToDevice(pdfBytes, fileName);
        toast.success(`高清 PDF 已导出（共 ${exportedPages} 页）：${saved}`);
      } else {
        setExportProgress('云端合成无损 PDF 中...');
        const url = `${getApiBase()}/api/coursewares/${encodeURIComponent(item.id)}/export.pdf?filter=${exportFilter}`;
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${getAccessToken()}`,
          },
        });
        if (!res.ok) {
          const errData = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errData?.error || `PDF 导出失败（HTTP ${res.status}）`);
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        const saved = await savePdfBytesToDevice(buf, fileName);
        toast.success(`高清 PDF 已导出：${saved}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出 PDF 失败');
    } finally {
      setExportingId(null);
      setExportProgress('');
    }
  }

  async function handleDelete(item: LocalCoursewareArchive) {
    try {
      await apiRequest(`/api/coursewares/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      toast.success('已移除该课件存档');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <FileText className="h-4 w-4 text-[#2563EB]" />
            课件库与高清 PDF 导出
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            监测过的课堂自动存档 PPT 页面；也可点击同步拉取已选课程的历史授课与推送课件（个人学习复习用）。
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={syncing}
          onClick={() => void handleSyncHistory()}
        >
          <FolderSync className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          {syncing ? '同步中...' : '同步历史课件'}
        </Button>
      </div>

      {/* 导出内容筛选 + 课程过滤 */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5 border-y border-slate-100 py-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-medium text-slate-500">导出范围：</span>
          {(
            [
              { key: 'all', label: '全部页面' },
              { key: 'slides', label: '仅纯讲义' },
              { key: 'problems', label: '仅随堂题' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setExportFilter(opt.key)}
              className={`cursor-pointer rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                exportFilter === opt.key
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {courseNames.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setCourseFilter('ALL')}
              className={`cursor-pointer rounded-lg px-2.5 py-1 font-medium ${
                courseFilter === 'ALL'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              全部课程
            </button>
            {courseNames.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => setCourseFilter(name)}
                className={`cursor-pointer rounded-lg px-2.5 py-1 font-medium ${
                  courseFilter === name
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="py-10 text-center text-xs text-slate-400">正在加载课件存档...</div>
      ) : visibleItems.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400">
          暂无已存档课件。点右上角「同步历史课件」拉取过往课程 PPT，或开启监测上课后自动留存。
        </div>
      ) : (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {visibleItems.map((item) => {
            const isExporting = exportingId === item.id;
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-[#F8FAFC] p-3.5"
              >
                <div className="flex gap-3">
                  {item.previewCover ? (
                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      className="group relative h-16 w-24 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-slate-200 bg-white"
                      title="预览课件页面"
                    >
                      <img
                        src={item.previewCover}
                        alt={item.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                      <span className="absolute inset-0 flex items-center justify-center bg-slate-900/0 text-white opacity-0 transition group-hover:bg-slate-900/40 group-hover:opacity-100">
                        <Eye className="h-4 w-4" />
                      </span>
                    </button>
                  ) : (
                    <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-300">
                      <FileText className="h-6 w-6" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold text-slate-900" title={item.title}>
                      {item.title}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge variant="neutral">{SOURCE_LABELS[item.sourceType]}</Badge>
                      <Badge variant="primary">共 {item.slideCount} 页</Badge>
                      {item.problemCount > 0 && (
                        <Badge variant="urgent">含 {item.problemCount} 题</Badge>
                      )}
                    </div>
                    <div className="mt-1.5 truncate text-[11px] text-slate-500">
                      {item.courseName} · {formatBeijingTime(item.capturedAt, true)}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-200/70 pt-3">
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={exportingId !== null}
                      onClick={() => void handleExportPdf(item)}
                    >
                      {isExporting ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {exportProgress || '导出中...'}
                        </>
                      ) : (
                        <>
                          <Download className="h-3.5 w-3.5" />
                          导出高清 PDF
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setPreviewItem(item)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      预览
                    </Button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDelete(item)}
                    className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-[#DC2626]"
                    aria-label="删除存档"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 课件逐页缩略图预览弹窗 */}
      <Dialog open={Boolean(previewItem)} onOpenChange={(o) => !o && setPreviewItem(null)}>
        <DialogContent
          title={previewItem?.title || '课件预览'}
          description={
            previewItem
              ? `${previewItem.courseName} · 共 ${previewItem.slideCount} 页（含 ${previewItem.problemCount} 页随堂题）`
              : undefined
          }
          className="max-w-2xl"
        >
          {previewItem && (
            <div className="space-y-4">
              <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
                {previewItem.slides.map((s, idx) => (
                  <div
                    key={`${s.index}-${idx}`}
                    className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
                  >
                    <div className="flex items-center justify-between border-b border-slate-200/80 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600">
                      <span>第 {idx + 1} 页</span>
                      {s.hasProblem && <Badge variant="urgent">随堂题目页</Badge>}
                    </div>
                    <img
                      src={s.cover}
                      alt={`第 ${idx + 1} 页`}
                      loading="lazy"
                      className="w-full object-contain"
                    />
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={exportingId !== null}
                  onClick={() => void handleExportPdf(previewItem)}
                >
                  <Download className="h-3.5 w-3.5" />
                  立即导出高清 PDF
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
