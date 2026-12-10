import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AI_PROVIDER_DEFAULTS,
  DEFAULT_COURSE_RULE,
  DEFAULT_NOTIFICATION_PREFS,
  type AiProvider,
  type CourseRule,
  type NotificationPrefs,
} from '@ykt/shared';
import { BatteryCharging, BellRing, Cloud, Key, LogOut, Plus, Send, Smartphone, Sparkles, Ticket } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, getApiBase } from '@/api/client';
import { SortableAiKeyList, type AiKeyItem } from '@/components/SortableAiKeyList';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useAppContext } from '@/context/AppContext';
import { isAndroidNative, YktNative } from '@/local/native-bridge';
import { isNativeApp, subscribeWebPush } from '@/services/native';

const MODE_OPTIONS = [
  { value: 'OFF', label: '关闭' },
  { value: 'SEMI_AUTO', label: '半自动（推卡片人工确认）' },
  { value: 'SEMI_AUTO_FALLBACK', label: '半自动 + 超时自动兜底' },
  { value: 'FULL_AUTO', label: '全自动提交' },
];

const PROVIDER_OPTIONS = [
  { value: 'DEEPSEEK', label: 'DeepSeek' },
  { value: 'QWEN', label: '通义千问 · ModelScope' },
  { value: 'GEMINI', label: 'Google Gemini' },
  { value: 'OPENAI_COMPAT', label: 'OpenAI 兼容多模态接口' },
];

export function SettingsPage() {
  const { runMode, switchRunMode, triggerLocalDemo, publicInfo, refreshMe, logout, setVoiceTtsEnabled } = useAppContext();
  const navigate = useNavigate();

  const [rule, setRule] = useState<CourseRule>({ ...DEFAULT_COURSE_RULE });
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>({ ...DEFAULT_NOTIFICATION_PREFS });
  const [pushChannels, setPushChannels] = useState({
    barkUrl: '',
    pushPlusToken: '',
    emailTo: '',
    webhookUrl: '',
  });
  const [aiKeys, setAiKeys] = useState<AiKeyItem[]>([]);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);

  const [addKeyOpen, setAddKeyOpen] = useState(false);
  const [newKey, setNewKey] = useState({
    name: '主力 DeepSeek',
    provider: 'DEEPSEEK' as AiProvider,
    apiKey: '',
    baseUrl: AI_PROVIDER_DEFAULTS.DEEPSEEK.defaultBaseUrl,
    model: AI_PROVIDER_DEFAULTS.DEEPSEEK.defaultModel,
  });

  const [redeemCode, setRedeemCode] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [savingNotif, setSavingNotif] = useState(false);

  async function loadAll() {
    const [settings, keysRes] = await Promise.all([
      apiRequest<{
        globalRule: CourseRule;
        notificationPrefs: NotificationPrefs;
        pushChannels: { barkUrl: string; pushPlusToken: string; emailTo: string; webhookUrl: string };
      }>('/api/settings'),
      apiRequest<{ keys: AiKeyItem[] }>('/api/ai-keys'),
    ]);
    setRule(settings.globalRule);
    setNotifPrefs(settings.notificationPrefs);
    setVoiceTtsEnabled(settings.notificationPrefs.voiceTts);
    setPushChannels({
      barkUrl: settings.pushChannels.barkUrl,
      pushPlusToken: settings.pushChannels.pushPlusToken,
      emailTo: settings.pushChannels.emailTo,
      webhookUrl: settings.pushChannels.webhookUrl,
    });
    setAiKeys(keysRes.keys);
  }

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveRules() {
    setSavingRule(true);
    try {
      await apiRequest('/api/settings/rules', { method: 'PUT', body: rule });
      toast.success('通用答题规则已保存');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingRule(false);
    }
  }

  async function handleReorderKeys(nextItems: AiKeyItem[]) {
    setAiKeys(nextItems);
    try {
      await Promise.all(
        nextItems.map((item, index) =>
          apiRequest(`/api/ai-keys/${item.id}`, {
            method: 'PATCH',
            body: { priority: index },
          }),
        ),
      );
      toast.success('已更新 AI 密钥回退优先级');
    } catch {
      toast.error('保存顺序失败，请重试');
      void loadAll();
    }
  }

  async function handleAddKey() {
    try {
      await apiRequest('/api/ai-keys', {
        method: 'POST',
        body: { ...newKey, priority: aiKeys.length },
      });
      setNewKey((prev) => ({ ...prev, apiKey: '' }));
      setAddKeyOpen(false);
      toast.success('AI 密钥已加密保存');
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '添加密钥失败');
    }
  }

  async function handleTestKey(id: string) {
    setTestingKeyId(id);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(`/api/ai-keys/${id}/test`, {
        method: 'POST',
      });
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试失败');
    } finally {
      setTestingKeyId(null);
    }
  }

  async function handleDeleteKey(id: string) {
    await apiRequest(`/api/ai-keys/${id}`, { method: 'DELETE' });
    toast.info('已删除密钥');
    await loadAll();
  }

  async function saveNotifications() {
    setSavingNotif(true);
    try {
      await apiRequest('/api/settings/notifications', {
        method: 'PUT',
        body: { notificationPrefs: notifPrefs, pushChannels },
      });
      setVoiceTtsEnabled(notifPrefs.voiceTts);
      toast.success('推送通道已保存');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingNotif(false);
    }
  }

  async function handleEnableWebPush() {
    if (!publicInfo?.vapidPublicKey) {
      toast.error('服务器尚未配置 VAPID 公钥，请联系管理员启用 Web Push');
      return;
    }
    try {
      await subscribeWebPush(publicInfo.vapidPublicKey);
      toast.success('本机浏览器 / iOS PWA 锁屏推送已开启');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '开启 Web Push 失败');
    }
  }

  async function handleTestPush() {
    try {
      const res = await apiRequest<{ channelsAttempted: string[] }>(
        '/api/settings/notifications/test',
        { method: 'POST' },
      );
      toast.success(`测试提醒已下发：${res.channelsAttempted.join(', ')}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '测试发送失败');
    }
  }

  async function handleRedeem() {
    if (!redeemCode.trim()) return;
    try {
      const res = await apiRequest<{ applied: { daysAdded: number; slotsAdded: number } }>(
        '/api/redeem',
        { method: 'POST', body: { code: redeemCode } },
      );
      setRedeemCode('');
      await refreshMe();
      toast.success(
        `兑换成功！会员 +${res.applied.daysAdded} 天，雨课堂账号槽位 +${res.applied.slotsAdded}`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '卡密兑换失败');
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-[-0.03em] text-slate-900">规则与设置</h1>
          <p className="mt-1 text-xs text-slate-500">
            自定义全自动/半自动策略、BYOK AI 密钥回退顺序与多通道锁屏提醒
          </p>
        </div>
        {runMode === 'cloud' && (
          <Button
            variant="secondary"
            size="sm"
            className="text-[#DC2626] hover:bg-red-50"
            onClick={() => {
              logout();
              navigate('/login', { replace: true });
            }}
          >
            <LogOut className="h-3.5 w-3.5" />
            退出登录
          </Button>
        )}
      </header>

      {/* 0. 运行模式与手机后台保活（仅原生安卓 App 展示，网页版保持简洁） */}
      {isNativeApp() && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                {runMode === 'local' ? (
                  <Smartphone className="h-4 w-4 text-[#2563EB]" />
                ) : (
                  <Cloud className="h-4 w-4 text-[#2563EB]" />
                )}
                运行模式
                <Badge variant="primary">
                  {runMode === 'local' ? '纯手机本地运行（免服务器）' : '云端服务器托管（与网页版一致）'}
                </Badge>
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {runMode === 'local'
                  ? '全部雨课堂监测、AI 推理和作业同步都在本机完成；切换至云端模式登录你的服务器后可与 iPhone / 网页版完全同步。'
                  : `当前已连接云端后端${getApiBase() ? `（${getApiBase()}）` : ''}；也可随时一键切换回免登录的手机本地模式。`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {isAndroidNative() && runMode === 'local' && (
                <>
                  <Button
                    variant="subtle"
                    size="sm"
                    onClick={() => {
                      triggerLocalDemo();
                      navigate('/');
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[#EA580C]" />
                    模拟课堂演示
                  </Button>
                  <Button
                    variant="subtle"
                    size="sm"
                    onClick={() =>
                      void YktNative.requestBatteryOptimizationExemption().catch(() =>
                        toast.error('请在系统设置中手动允许忽略电池优化'),
                      )
                    }
                  >
                    <BatteryCharging className="h-3.5 w-3.5" />
                    申请电池优化豁免
                  </Button>
                </>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const next = runMode === 'local' ? 'cloud' : 'local';
                  switchRunMode(next);
                  toast.success(next === 'local' ? '已切换至纯手机本地运行模式' : '已切换至云端服务器模式');
                  navigate(next === 'cloud' ? '/login' : '/');
                }}
              >
                切换至{runMode === 'local' ? '云端模式' : '手机本地模式'}
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* 1. 卡密兑换（仅云端模式显示） */}
      {runMode === 'cloud' && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Ticket className="h-4 w-4 text-[#2563EB]" />
            卡密兑换（续期会员 / 扩展雨课堂账号槽位）
          </h2>
          <div className="mt-3.5 flex gap-2.5">
            <input
              type="text"
              value={redeemCode}
              onChange={(e) => setRedeemCode(e.target.value)}
              placeholder="输入卡密，如 YKT-XXXX-XXXX-XXXX-XXXX"
              className="h-10 flex-1 rounded-xl border border-slate-200 px-3.5 text-xs font-medium uppercase focus:border-[#2563EB] focus:outline-none"
            />
            <Button type="button" onClick={handleRedeem}>
              立即兑换
            </Button>
          </div>
        </section>
      )}

      {/* 2. 通用答题规则 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">通用答题策略（全自动 / 半自动共存）</h2>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">单选题</label>
            <Select
              value={rule.single}
              onValueChange={(v) => setRule({ ...rule, single: v as CourseRule['single'] })}
              options={MODE_OPTIONS}
              ariaLabel="单选题策略"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">多选题</label>
            <Select
              value={rule.multiple}
              onValueChange={(v) => setRule({ ...rule, multiple: v as CourseRule['multiple'] })}
              options={MODE_OPTIONS}
              ariaLabel="多选题策略"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">投票题</label>
            <Select
              value={rule.vote}
              onValueChange={(v) => setRule({ ...rule, vote: v as CourseRule['vote'] })}
              options={MODE_OPTIONS}
              ariaLabel="投票题策略"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">填空题</label>
            <Select
              value={rule.fillBlank}
              onValueChange={(v) => setRule({ ...rule, fillBlank: v as CourseRule['fillBlank'] })}
              options={MODE_OPTIONS}
              ariaLabel="填空题策略"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">主观简答题</label>
            <Select
              value={rule.shortAnswer}
              onValueChange={(v) => setRule({ ...rule, shortAnswer: v as CourseRule['shortAnswer'] })}
              options={MODE_OPTIONS}
              ariaLabel="主观简答题策略"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">
              附带前序 PPT 上下文页数（0~5）
            </label>
            <input
              type="number"
              min={0}
              max={5}
              value={rule.contextSlidesCount}
              onChange={(e) =>
                setRule({ ...rule, contextSlidesCount: Math.max(0, Math.min(5, Number(e.target.value) || 0)) })
              }
              className="h-10 w-full rounded-xl border border-slate-200 px-3 text-xs font-semibold tabular-nums focus:border-[#2563EB] focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-100 pt-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-slate-800">临近截止前 10~15 秒再提交</div>
              <div className="text-[11px] text-slate-500">
                全自动模式下延后至截止前再交，避免瞬时提交并给你留出手动修改窗口
              </div>
            </div>
            <Switch
              checked={rule.nearDeadline}
              onCheckedChange={(v) => setRule({ ...rule, nearDeadline: v })}
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-slate-800">AI 失败时允许随机选 / 填空格兜底</div>
              <div className="text-[11px] text-slate-500">
                默认关闭（安全优先）：AI 失败或低置信度时不乱交，立即高优推送转半自动人工处理
              </div>
            </div>
            <Switch
              checked={rule.allowRandomOrBlankOnAiFailure}
              onCheckedChange={(v) => setRule({ ...rule, allowRandomOrBlankOnAiFailure: v })}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button disabled={savingRule} onClick={saveRules}>
            {savingRule ? '保存中...' : '保存答题规则'}
          </Button>
        </div>
      </section>

      {/* 3. BYOK AI 密钥池（dnd-kit 拖拽排序） */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Key className="h-4 w-4 text-[#2563EB]" />
              自带 AI 密钥池（BYOK · 拖拽排序自动回退）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              按住左侧手柄上下拖拽可调整主备顺序，首条失败将自动回退下一条
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setAddKeyOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            新增密钥
          </Button>
        </div>

        <SortableAiKeyList
          items={aiKeys}
          testingId={testingKeyId}
          onReorder={handleReorderKeys}
          onTest={handleTestKey}
          onDelete={handleDeleteKey}
        />
      </section>

      {/* 4. 多通道锁屏推送 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <BellRing className="h-4 w-4 text-[#2563EB]" />
            多通道锁屏提醒
          </h2>
          <div className="flex gap-2">
            <Button variant="subtle" size="sm" onClick={handleEnableWebPush}>
              绑定本机 PWA 推送
            </Button>
            <Button variant="secondary" size="sm" onClick={handleTestPush}>
              <Send className="h-3.5 w-3.5" />
              发送测试
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {(
            [
              { key: 'webPush', label: 'PWA Web Push' },
              { key: 'voiceTts', label: '中文语音播报' },
              { key: 'bark', label: 'Bark (iOS)' },
              { key: 'pushPlus', label: 'PushPlus 微信' },
              { key: 'webhook', label: '群机器人 Webhook' },
              { key: 'email', label: '邮件提醒' },
            ] as const
          ).map((ch) => (
            <div
              key={ch.key}
              className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-medium text-slate-700"
            >
              <span>{ch.label}</span>
              <Switch
                checked={notifPrefs[ch.key]}
                onCheckedChange={(v) => setNotifPrefs({ ...notifPrefs, [ch.key]: v })}
              />
            </div>
          ))}
        </div>

        <div className="grid gap-2.5 text-xs sm:grid-cols-2">
          <input
            value={pushChannels.barkUrl}
            onChange={(e) => setPushChannels({ ...pushChannels, barkUrl: e.target.value })}
            placeholder="Bark 地址（https://api.day.app/你的Key）"
            className="h-10 rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
          />
          <input
            value={pushChannels.pushPlusToken}
            onChange={(e) => setPushChannels({ ...pushChannels, pushPlusToken: e.target.value })}
            placeholder="PushPlus Token"
            className="h-10 rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
          />
          <input
            value={pushChannels.webhookUrl}
            onChange={(e) => setPushChannels({ ...pushChannels, webhookUrl: e.target.value })}
            placeholder="飞书 / 钉钉 / 企业微信 Webhook（HTTPS）"
            className="h-10 rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
          />
          <input
            value={pushChannels.emailTo}
            onChange={(e) => setPushChannels({ ...pushChannels, emailTo: e.target.value })}
            placeholder="接收提醒的邮箱地址"
            className="h-10 rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
          />
        </div>

        <div className="flex justify-end">
          <Button disabled={savingNotif} onClick={saveNotifications}>
            {savingNotif ? '保存中...' : '保存推送配置'}
          </Button>
        </div>
      </section>

      {/* 新增 BYOK AI 密钥 Radix Dialog */}
      <Dialog open={addKeyOpen} onOpenChange={setAddKeyOpen}>
        <DialogContent
          title="新增自带 AI 密钥（BYOK）"
          description="密钥在云端采用 AES-256-GCM 静态加密，调用时与雨课堂会话完全网络隔离。"
        >
          <div className="space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">备注名称</label>
                <input
                  value={newKey.name}
                  onChange={(e) => setNewKey({ ...newKey, name: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">服务商</label>
                <Select
                  value={newKey.provider}
                  onValueChange={(v) => {
                    const p = v as AiProvider;
                    const def = AI_PROVIDER_DEFAULTS[p];
                    setNewKey({ ...newKey, provider: p, baseUrl: def.defaultBaseUrl, model: def.defaultModel });
                  }}
                  options={PROVIDER_OPTIONS}
                  ariaLabel="AI 服务商"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">API Base URL（仅限 HTTPS）</label>
              <input
                value={newKey.baseUrl}
                onChange={(e) => setNewKey({ ...newKey, baseUrl: e.target.value })}
                className="h-10 w-full rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">多模态模型名</label>
                <input
                  value={newKey.model}
                  onChange={(e) => setNewKey({ ...newKey, model: e.target.value })}
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">API Key</label>
                <input
                  type="password"
                  value={newKey.apiKey}
                  onChange={(e) => setNewKey({ ...newKey, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="h-10 w-full rounded-xl border border-slate-200 px-3 focus:border-[#2563EB] focus:outline-none"
                />
              </div>
            </div>

            <Button type="button" className="mt-2 w-full" onClick={handleAddKey}>
              加密保存密钥
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
