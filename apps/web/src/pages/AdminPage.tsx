import { useEffect, useMemo, useState } from 'react';
import { Copy, PlusCircle, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '@/api/client';
import { DomainBarChart, type ActivityPoint } from '@/components/ActivityChart';
import { NumberTicker } from '@/components/magic/NumberTicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

interface AdminOverview {
  totalUsers: number;
  totalYktAccounts: number;
  totalEvents: number;
  monitor: {
    activeLessonCount: number;
    connectedLessonCount: number;
    byDomain: Record<string, number>;
  };
  policy: {
    allowRegister: boolean;
    requireInviteCode: boolean;
    inviteCodes: string[];
    announcement: string;
    minPollIntervalSec: number;
  };
}

interface AdminUserRow {
  id: string;
  email: string;
  role: string;
  status: 'ACTIVE' | 'DISABLED';
  membershipExpiresAt: string | null;
  maxYktAccounts: number;
}

interface RedeemCodeRow {
  id: string;
  codePrefix: string;
  type: string;
  days: number;
  extraSlots: number;
  batchNote: string;
  status: string;
}

const CODE_TYPE_OPTIONS = [
  { value: 'DURATION', label: '会员天数卡' },
  { value: 'SLOT', label: '雨课堂账号槽位卡' },
  { value: 'BUNDLE', label: '组合卡（天数 + 槽位）' },
];

export function AdminPage() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [usersList, setUsersList] = useState<AdminUserRow[]>([]);
  const [codesList, setCodesList] = useState<RedeemCodeRow[]>([]);
  const [inviteCodesText, setInviteCodesText] = useState('');

  const [genForm, setGenForm] = useState({
    type: 'DURATION' as 'DURATION' | 'SLOT' | 'BUNDLE',
    count: 5,
    days: 30,
    extraSlots: 0,
    batchNote: '常规月卡',
  });
  const [generatedPlainCodes, setGeneratedPlainCodes] = useState<string[]>([]);

  async function loadAll() {
    const [ov, u, c] = await Promise.all([
      apiRequest<AdminOverview>('/api/admin/overview'),
      apiRequest<{ users: AdminUserRow[] }>('/api/admin/users'),
      apiRequest<{ codes: RedeemCodeRow[] }>('/api/admin/redeem-codes'),
    ]);
    setOverview(ov);
    setInviteCodesText(ov.policy.inviteCodes.join('\n'));
    setUsersList(u.users);
    setCodesList(c.codes);
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const barData = useMemo<ActivityPoint[]>(() => {
    if (!overview) return [];
    const byDomain = overview.monitor.byDomain ?? {};
    const entries = Object.entries(byDomain);
    if (entries.length === 0) {
      return [
        { label: '用户', count: overview.totalUsers },
        { label: '雨课堂号', count: overview.totalYktAccounts },
        { label: '在线课堂', count: overview.monitor.activeLessonCount },
        { label: '未用卡密', count: codesList.filter((c) => c.status === 'UNUSED').length },
      ];
    }
    return entries.map(([label, count]) => ({ label: label.replace('.yuketang.cn', ''), count }));
  }, [overview, codesList]);

  async function handleGenerateCodes() {
    try {
      const res = await apiRequest<{ plainCodes: string[] }>('/api/admin/redeem-codes/generate', {
        method: 'POST',
        body: genForm,
      });
      setGeneratedPlainCodes(res.plainCodes);
      toast.success(`已生成 ${res.plainCodes.length} 张卡密，请立即复制保存`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成失败');
    }
  }

  async function handleCopyCodes() {
    await navigator.clipboard.writeText(generatedPlainCodes.join('\n'));
    toast.success('已复制全部新卡密');
  }

  async function handleRevoke(id: string) {
    await apiRequest(`/api/admin/redeem-codes/${id}/revoke`, { method: 'POST' });
    toast.info('卡密已作废');
    await loadAll();
  }

  async function handleQuickUserUpdate(
    userId: string,
    payload: { status?: 'ACTIVE' | 'DISABLED'; addDays?: number; maxYktAccounts?: number },
  ) {
    await apiRequest(`/api/admin/users/${userId}`, { method: 'PATCH', body: payload });
    toast.success('用户配额与状态已更新');
    await loadAll();
  }

  async function handleSavePolicy() {
    if (!overview) return;
    const inviteCodes = inviteCodesText
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await apiRequest('/api/admin/policy', {
      method: 'PUT',
      body: { ...overview.policy, inviteCodes },
    });
    toast.success('系统策略与公告已生效');
  }

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-[-0.03em] text-slate-900">
            <ShieldCheck className="h-6 w-6 text-[#2563EB]" />
            管理员控制台
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            全局运营指标、卡密批次发放、用户配额与站点防风控红线管理
          </p>
        </div>
      </header>

      {overview && (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-6">
            <h2 className="text-sm font-bold text-slate-900">系统核心规模</h2>
            <div className="mt-4 grid grid-cols-2 gap-4">
              <div className="rounded-xl bg-[#F8FAFC] p-3.5">
                <div className="text-xs text-slate-500">总注册用户</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900">
                  <NumberTicker value={overview.totalUsers} />
                </div>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] p-3.5">
                <div className="text-xs text-slate-500">绑定雨课堂账号</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900">
                  <NumberTicker value={overview.totalYktAccounts} />
                </div>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] p-3.5">
                <div className="text-xs text-slate-500">活跃监测课堂</div>
                <div className="mt-1 text-2xl font-extrabold text-[#059669] tabular-nums">
                  {overview.monitor.connectedLessonCount} / {overview.monitor.activeLessonCount}
                </div>
              </div>
              <div className="rounded-xl bg-[#F8FAFC] p-3.5">
                <div className="text-xs text-slate-500">累计事件记录</div>
                <div className="mt-1 text-2xl font-extrabold text-slate-900">
                  <NumberTicker value={overview.totalEvents} />
                </div>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-6">
            <h2 className="mb-3 text-sm font-bold text-slate-900">平台资源分布图</h2>
            <DomainBarChart data={barData} />
          </section>
        </div>
      )}

      {/* 批量生成卡密 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">卡密批量生成与管理</h2>

        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          <div>
            <label className="mb-1 block font-semibold text-slate-600">卡密类型</label>
            <Select
              value={genForm.type}
              onValueChange={(v) => setGenForm({ ...genForm, type: v as typeof genForm.type })}
              options={CODE_TYPE_OPTIONS}
              ariaLabel="卡密类型"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-600">生成数量（张）</label>
            <input
              type="number"
              min={1}
              max={200}
              value={genForm.count}
              onChange={(e) => setGenForm({ ...genForm, count: Number(e.target.value) || 1 })}
              placeholder="数量"
              className="h-10 w-full rounded-xl border border-slate-200 px-3 tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-600">增加会员天数</label>
            <input
              type="number"
              min={0}
              value={genForm.days}
              onChange={(e) => setGenForm({ ...genForm, days: Number(e.target.value) || 0 })}
              placeholder="增加天数"
              className="h-10 w-full rounded-xl border border-slate-200 px-3 tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-600">增加账号槽位</label>
            <input
              type="number"
              min={0}
              value={genForm.extraSlots}
              onChange={(e) => setGenForm({ ...genForm, extraSlots: Number(e.target.value) || 0 })}
              placeholder="增加槽位"
              className="h-10 w-full rounded-xl border border-slate-200 px-3 tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-semibold text-slate-600">批次备注</label>
            <input
              value={genForm.batchNote}
              onChange={(e) => setGenForm({ ...genForm, batchNote: e.target.value })}
              placeholder="如 2026秋季学期卡"
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-xs"
            />
          </div>
          <Button type="button" onClick={handleGenerateCodes}>
            <PlusCircle className="h-4 w-4" />
            生成卡密
          </Button>
        </div>

        {generatedPlainCodes.length > 0 && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs">
            <div className="mb-2 flex items-center justify-between font-bold text-[#047857]">
              <span>新生成卡密（仅显示一次，数据库只存哈希）</span>
              <Button variant="secondary" size="sm" onClick={handleCopyCodes}>
                <Copy className="h-3.5 w-3.5" />
                一键复制
              </Button>
            </div>
            <pre className="max-h-36 overflow-y-auto font-mono text-[11px] leading-relaxed text-emerald-950">
              {generatedPlainCodes.join('\n')}
            </pre>
          </div>
        )}

        <div className="max-h-56 divide-y divide-slate-100 overflow-y-auto text-xs">
          {codesList.slice(0, 30).map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <span className="font-mono font-bold text-slate-900">{c.codePrefix}****</span>
                <span className="ml-2 text-slate-500">
                  {c.type} · +{c.days}天 / +{c.extraSlots}槽 · {c.batchNote}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant={c.status === 'UNUSED' ? 'success' : 'neutral'}>{c.status}</Badge>
                {c.status === 'UNUSED' && (
                  <button
                    type="button"
                    onClick={() => handleRevoke(c.id)}
                    className="cursor-pointer font-semibold text-[#DC2626] hover:underline"
                  >
                    作废
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 用户列表 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-3.5 text-sm font-bold text-slate-900">用户配额与状态</h2>
        <div className="divide-y divide-slate-100 text-xs">
          {usersList.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <div className="flex items-center gap-2 font-bold text-slate-900">
                  {u.email}
                  <Badge variant={u.role === 'ADMIN' ? 'primary' : 'neutral'}>{u.role}</Badge>
                  {u.status === 'DISABLED' && <Badge variant="danger">已禁用</Badge>}
                </div>
                <div className="mt-1 text-slate-500 tabular-nums">
                  到期：{u.membershipExpiresAt ? new Date(u.membershipExpiresAt).toLocaleDateString('zh-CN') : '无'}
                  {' · '}账号槽位：{u.maxYktAccounts}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleQuickUserUpdate(u.id, { addDays: 30 })}
                >
                  +30天
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleQuickUserUpdate(u.id, { maxYktAccounts: u.maxYktAccounts + 1 })}
                >
                  +1槽位
                </Button>
                {u.role !== 'ADMIN' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="text-[#DC2626]"
                    onClick={() =>
                      handleQuickUserUpdate(u.id, {
                        status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
                      })
                    }
                  >
                    {u.status === 'ACTIVE' ? '禁用' : '恢复'}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 注册与公告策略 */}
      {overview && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 text-xs">
          <h2 className="text-sm font-bold text-slate-900">注册策略、防风控与全站公告</h2>
          <div className="flex flex-wrap gap-6">
            <div className="flex items-center gap-2.5 font-medium text-slate-700">
              <span>开放新用户注册</span>
              <Switch
                checked={overview.policy.allowRegister}
                onCheckedChange={(v) =>
                  setOverview({ ...overview, policy: { ...overview.policy, allowRegister: v } })
                }
              />
            </div>
            <div className="flex items-center gap-2.5 font-medium text-slate-700">
              <span>注册必填邀请码</span>
              <Switch
                checked={overview.policy.requireInviteCode}
                onCheckedChange={(v) =>
                  setOverview({ ...overview, policy: { ...overview.policy, requireInviteCode: v } })
                }
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-600">有效邀请码（每行一个）</label>
              <textarea
                rows={2}
                value={inviteCodesText}
                onChange={(e) => setInviteCodesText(e.target.value)}
                className="w-full rounded-xl border border-slate-200 p-2.5"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">全站公告</label>
              <input
                value={overview.policy.announcement}
                onChange={(e) =>
                  setOverview({ ...overview, policy: { ...overview.policy, announcement: e.target.value } })
                }
                className="h-10 w-full rounded-xl border border-slate-200 px-3"
              />
              <label className="mt-2.5 mb-1 block font-semibold text-slate-600">
                全局最低轮询间隔（秒，防云端 IP 风控）
              </label>
              <input
                type="number"
                min={15}
                max={120}
                value={overview.policy.minPollIntervalSec}
                onChange={(e) =>
                  setOverview({
                    ...overview,
                    policy: { ...overview.policy, minPollIntervalSec: Number(e.target.value) || 20 },
                  })
                }
                className="h-10 w-32 rounded-xl border border-slate-200 px-3 tabular-nums"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button onClick={handleSavePolicy}>保存系统策略</Button>
          </div>
        </section>
      )}
    </div>
  );
}
