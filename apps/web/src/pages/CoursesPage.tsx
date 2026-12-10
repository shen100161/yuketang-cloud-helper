import { useEffect, useMemo, useRef, useState } from 'react';
import { YKT_DOMAINS, getYktDomainLabel, type YktDomainHost } from '@ykt/shared';
import { Download, KeyRound, QrCode, RefreshCw, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { CoursewareLibrarySection } from '@/components/CoursewareLibrarySection';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { saveQrDataUrlToDevice } from '@/services/native';

interface YktAccountItem {
  id: string;
  domain: YktDomainHost;
  yktUserId: string;
  displayName: string;
  sessionStatus: 'VALID' | 'EXPIRED';
  monitorEnabled: boolean;
  pollIntervalSec: number;
  lastError: string;
}

interface CourseItem {
  id: string;
  classroomId: string;
  courseName: string;
  classroomName: string;
  teacherName: string;
  selected: boolean;
}

interface QrTaskState {
  taskId: string;
  stage: string;
  qrImageDataUrl: string | null;
  message: string;
}

export function CoursesPage() {
  const [accounts, setAccounts] = useState<YktAccountItem[]>([]);
  const [activeAccountId, setActiveAccountId] = useState('');
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [syncingCourses, setSyncingCourses] = useState(false);

  const [bindOpen, setBindOpen] = useState(false);
  const [bindMode, setBindMode] = useState<'qr' | 'session'>('qr');
  const [selectedDomain, setSelectedDomain] = useState<YktDomainHost>('changjiang.yuketang.cn');
  const [manualSessionId, setManualSessionId] = useState('');
  const [qrTask, setQrTask] = useState<QrTaskState | null>(null);
  const pollRef = useRef<number | null>(null);

  const domainOptions = useMemo(
    () => YKT_DOMAINS.map((d) => ({ value: d.host, label: `${d.label}（${d.host}）` })),
    [],
  );

  async function loadCourses(accountId: string) {
    const res = await apiRequest<{ courses: CourseItem[] }>(`/api/ykt/accounts/${accountId}/courses`);
    setCourses(res.courses);
  }

  async function loadAccounts(preferredId?: string) {
    const res = await apiRequest<{ accounts: YktAccountItem[] }>('/api/ykt/accounts');
    setAccounts(res.accounts);
    const nextId = preferredId || activeAccountId || res.accounts[0]?.id || '';
    if (nextId && res.accounts.some((a) => a.id === nextId)) {
      setActiveAccountId(nextId);
      await loadCourses(nextId);
    } else {
      setActiveAccountId('');
      setCourses([]);
    }
  }

  useEffect(() => {
    void loadAccounts();
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredCourses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return courses;
    return courses.filter(
      (c) =>
        c.courseName.toLowerCase().includes(q) ||
        c.teacherName.toLowerCase().includes(q) ||
        c.classroomName.toLowerCase().includes(q),
    );
  }, [courses, searchQuery]);

  const selectedCount = useMemo(() => courses.filter((c) => c.selected).length, [courses]);

  function stopQrPoll() {
    if (pollRef.current) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  async function startQrLogin() {
    stopQrPoll();
    try {
      const task = await apiRequest<QrTaskState>('/api/ykt/qr-login/start', {
        method: 'POST',
        body: { domain: selectedDomain },
      });
      setQrTask(task);
      pollRef.current = window.setInterval(async () => {
        try {
          const next = await apiRequest<QrTaskState>(`/api/ykt/qr-login/${task.taskId}`);
          setQrTask(next);
          if (next.stage === 'SUCCESS') {
            stopQrPoll();
            setBindOpen(false);
            toast.success(next.message);
            await loadAccounts();
          } else if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(next.stage)) {
            stopQrPoll();
          }
        } catch {
          stopQrPoll();
        }
      }, 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起扫码失败');
    }
  }

  async function handleBindDialogChange(open: boolean) {
    if (!open) {
      stopQrPoll();
      if (qrTask && ['CONNECTING', 'WAITING_SCAN'].includes(qrTask.stage)) {
        void apiRequest(`/api/ykt/qr-login/${qrTask.taskId}`, { method: 'DELETE' }).catch(() => {});
      }
      setQrTask(null);
    }
    setBindOpen(open);
  }

  async function handleSaveQr() {
    if (!qrTask?.qrImageDataUrl) return;
    try {
      const msg = await saveQrDataUrlToDevice(qrTask.qrImageDataUrl);
      toast.success(msg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    }
  }

  async function handleManualSession() {
    try {
      const res = await apiRequest<{ id: string; displayName: string }>('/api/ykt/accounts/import-session', {
        method: 'POST',
        body: { domain: selectedDomain, sessionId: manualSessionId },
      });
      setManualSessionId('');
      setBindOpen(false);
      toast.success(`已绑定：${res.displayName}`);
      await loadAccounts(res.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入失败');
    }
  }

  async function toggleMonitor(acc: YktAccountItem, next: boolean) {
    try {
      await apiRequest(`/api/ykt/accounts/${acc.id}`, {
        method: 'PATCH',
        body: { monitorEnabled: next },
      });
      setAccounts((prev) => prev.map((a) => (a.id === acc.id ? { ...a, monitorEnabled: next } : a)));
      toast.success(next ? `已开启「${acc.displayName}」云端监测` : `已暂停「${acc.displayName}」监测`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新失败');
    }
  }

  async function removeAccount(acc: YktAccountItem) {
    if (!window.confirm(`确定移除雨课堂账号「${acc.displayName}」？`)) return;
    await apiRequest(`/api/ykt/accounts/${acc.id}`, { method: 'DELETE' });
    toast.info('已移除雨课堂账号');
    await loadAccounts('');
  }

  async function syncCourses() {
    if (!activeAccountId) return;
    setSyncingCourses(true);
    try {
      const res = await apiRequest<{ courses: CourseItem[] }>(
        `/api/ykt/accounts/${activeAccountId}/courses/sync`,
        { method: 'POST' },
      );
      setCourses(res.courses);
      toast.success(`已同步 ${res.courses.length} 门课程`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncingCourses(false);
    }
  }

  async function saveSelection() {
    if (!activeAccountId) return;
    const ids = courses.filter((c) => c.selected).map((c) => c.classroomId);
    await apiRequest(`/api/ykt/accounts/${activeAccountId}/courses/selection`, {
      method: 'PUT',
      body: { selectedClassroomIds: ids },
    });
    toast.success(`已保存监测范围（共 ${ids.length} 门课程）`);
  }

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-slate-900">账号与课程</h1>
          <p className="mt-1 text-xs text-slate-500">
            多雨课堂账号隔离托管，按勾选范围自动进课与同步作业
          </p>
        </div>
        <Button type="button" onClick={() => setBindOpen(true)}>
          <QrCode className="h-4 w-4" />
          绑定雨课堂
        </Button>
      </header>

      {/* 雨课堂账号列表 */}
      <section className="space-y-3">
        {accounts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
            <p className="text-sm font-semibold text-slate-700">尚未绑定任何雨课堂账号</p>
            <p className="mt-1 text-xs text-slate-500">
              点击右上角「绑定雨课堂」，支持微信扫码（5 分钟单码稳定等待）或导入 Session。
            </p>
          </div>
        ) : (
          accounts.map((acc) => {
            const active = activeAccountId === acc.id;
            return (
              <div
                key={acc.id}
                onClick={() => {
                  setActiveAccountId(acc.id);
                  void loadCourses(acc.id);
                }}
                className={`hover-lift cursor-pointer rounded-2xl border bg-white p-4 ${
                  active ? 'border-[#2563EB] ring-1 ring-[#2563EB]' : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">{acc.displayName}</span>
                      <Badge variant={acc.sessionStatus === 'VALID' ? 'success' : 'danger'}>
                        {acc.sessionStatus === 'VALID' ? '会话有效' : '会话失效'}
                      </Badge>
                    </div>
                    <div className="mt-1 text-xs text-slate-500 tabular-nums">
                      {getYktDomainLabel(acc.domain)} · UID {acc.yktUserId} · 每 {acc.pollIntervalSec}s 轮询
                    </div>
                  </div>

                  <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                      <span>云端监测</span>
                      <Switch
                        checked={acc.monitorEnabled}
                        onCheckedChange={(v) => toggleMonitor(acc, v)}
                        aria-label={`切换 ${acc.displayName} 监测开关`}
                      />
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="移除账号"
                      className="text-slate-400 hover:bg-red-50 hover:text-[#DC2626]"
                      onClick={() => removeAccount(acc)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                {acc.lastError && (
                  <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-[#B91C1C]">
                    {acc.lastError}
                  </p>
                )}
              </div>
            );
          })
        )}
      </section>

      {/* 当前选中账号的课程列表 */}
      {activeAccountId && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-slate-900 tabular-nums">
              监测课程范围（已选 {selectedCount} / {courses.length}）
            </h2>
            <Button variant="secondary" size="sm" disabled={syncingCourses} onClick={syncCourses}>
              <RefreshCw className={`h-3.5 w-3.5 ${syncingCourses ? 'animate-spin' : ''}`} />
              同步课程列表
            </Button>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="按课程名、班级或任课教师筛选..."
                className="h-9 w-full rounded-xl border border-slate-200 pl-9 pr-3 text-xs focus:border-[#2563EB] focus:outline-none"
              />
            </div>
            <Button
              variant="subtle"
              size="sm"
              onClick={() => setCourses((prev) => prev.map((c) => ({ ...c, selected: true })))}
            >
              全选
            </Button>
            <Button
              variant="subtle"
              size="sm"
              onClick={() => setCourses((prev) => prev.map((c) => ({ ...c, selected: false })))}
            >
              全不选
            </Button>
          </div>

          {filteredCourses.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              暂无课程，请点击「同步课程列表」从雨课堂拉取。
            </div>
          ) : (
            <ul className="mt-4 max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {filteredCourses.map((course) => (
                <li key={course.id} className="py-3">
                  <label className="flex cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      checked={course.selected}
                      onChange={(e) =>
                        setCourses((prev) =>
                          prev.map((c) =>
                            c.id === course.id ? { ...c, selected: e.target.checked } : c,
                          ),
                        )
                      }
                      className="h-4 w-4 rounded accent-[#2563EB]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-900">
                        {course.courseName}
                      </div>
                      <div className="truncate text-xs text-slate-500">
                        {course.classroomName}
                        {course.teacherName ? ` · ${course.teacherName}` : ''}
                      </div>
                    </div>
                  </label>
                </li>
              ))}
            </ul>
          )}

          {courses.length > 0 && (
            <div className="mt-4 flex justify-end border-t border-slate-100 pt-4">
              <Button onClick={saveSelection}>应用课程选择</Button>
            </div>
          )}
        </section>
      )}

      {/* 课件库与无损高清 PDF 导出 */}
      <CoursewareLibrarySection />

      {/* Radix Dialog：扫码登录 / 手动 Session 绑定 */}
      <Dialog open={bindOpen} onOpenChange={handleBindDialogChange}>
        <DialogContent
          title="绑定雨课堂账号"
          description="选择与你学校一致的雨课堂站点，登录凭据在云端采用 AES-256-GCM 加密保存。"
        >
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">雨课堂站点</label>
              <Select
                value={selectedDomain}
                onValueChange={(v) => setSelectedDomain(v as YktDomainHost)}
                options={domainOptions}
                ariaLabel="雨课堂站点"
              />
            </div>

            <div className="grid grid-cols-2 rounded-xl bg-[#EEF2F7] p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setBindMode('qr')}
                className={`cursor-pointer rounded-lg py-1.5 ${
                  bindMode === 'qr' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                微信扫码登录
              </button>
              <button
                type="button"
                onClick={() => setBindMode('session')}
                className={`cursor-pointer rounded-lg py-1.5 ${
                  bindMode === 'session' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                导入 Session
              </button>
            </div>

            {bindMode === 'qr' ? (
              <div className="text-center">
                {qrTask?.qrImageDataUrl && (
                  <div className="mx-auto inline-block rounded-2xl border border-slate-200 p-2.5">
                    <img src={qrTask.qrImageDataUrl} alt="雨课堂微信扫码登录二维码" className="h-48 w-48" />
                  </div>
                )}
                <p className="mt-2.5 text-xs leading-relaxed text-slate-600">
                  {qrTask?.message || '点击下方获取登录二维码（单码保持等待最长 5 分钟，不自动换码）'}
                </p>
                <div className="mt-4 flex gap-2">
                  <Button type="button" className="flex-1" onClick={startQrLogin}>
                    {qrTask ? '重新获取二维码' : '获取登录二维码'}
                  </Button>
                  {qrTask?.qrImageDataUrl && (
                    <Button type="button" variant="secondary" onClick={handleSaveQr}>
                      <Download className="h-4 w-4" />
                      保存
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="flex items-center gap-1.5 text-xs text-slate-500">
                  <KeyRound className="h-3.5 w-3.5 shrink-0" />
                  在电脑浏览器登录雨课堂后，复制 Cookie 中的 <code>sessionid</code>：
                </p>
                <input
                  type="password"
                  value={manualSessionId}
                  onChange={(e) => setManualSessionId(e.target.value)}
                  placeholder="粘贴 sessionid"
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 text-sm focus:border-[#2563EB] focus:outline-none"
                />
                <Button type="button" className="w-full" onClick={handleManualSession}>
                  验证并绑定
                </Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
