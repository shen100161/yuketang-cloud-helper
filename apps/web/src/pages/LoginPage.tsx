import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Clock, Radio, Server, ShieldCheck, Smartphone, Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { getApiBase, setCustomApiBase } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAppContext } from '@/context/AppContext';
import { isNativeApp } from '@/services/native';

export function LoginPage() {
  const { publicInfo, login, register, switchRunMode, refreshPublicInfo } = useAppContext();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [serverUrl, setServerUrl] = useState(() => getApiBase());
  const [showServerConfig, setShowServerConfig] = useState(() => isNativeApp());
  const [checkingServer, setCheckingServer] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleCheckServer() {
    if (!serverUrl.trim()) {
      toast.error('请先填写云端服务器地址，例如 http://你的公网IP:8787');
      return;
    }
    setCustomApiBase(serverUrl);
    setCheckingServer(true);
    try {
      const info = await refreshPublicInfo();
      toast.success(info?.requireInviteCode ? '服务器连接正常（已开启邀请码注册）' : '服务器连接正常');
    } catch (err) {
      toast.error(err instanceof Error ? `连接失败：${err.message}` : '无法连接到该服务器');
    } finally {
      setCheckingServer(false);
    }
  }

  function handleBackToLocal() {
    switchRunMode('local');
    toast.success('已切回手机本地独立模式');
    navigate('/', { replace: true });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (showServerConfig && serverUrl.trim()) {
      setCustomApiBase(serverUrl);
    } else if (isNativeApp() && !getApiBase()) {
      toast.error('请先填写云端或局域网后端服务器地址（例如 http://你的IP:8787 或 https://你的域名）');
      return;
    }
    setLoading(true);
    try {
      if (mode === 'login') {
        await login(email, password);
        toast.success('欢迎回来');
      } else {
        await register(email, password, inviteCode);
        toast.success('注册成功');
      }
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] px-4 safe-top pb-8 lg:flex lg:items-center lg:justify-center lg:px-10 lg:py-8">
      <div className="mx-auto grid w-full max-w-5xl items-center gap-10 lg:grid-cols-12">
        {/* 左侧：真实产品 UI 预览（遵循 Taste Skill：展示真实可理解的软件运行面，不做空泛口号） */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, ease: [0.23, 1, 0.32, 1] }}
          className="hidden lg:col-span-7 lg:block"
        >
          <div className="flex items-center gap-3">
            <img src="/icon.svg" alt="雨课云助手" className="h-10 w-10 rounded-xl" />
            <span className="text-lg font-extrabold tracking-[-0.02em] text-slate-900">
              雨课云助手
            </span>
          </div>

          <h1 className="mt-6 text-4xl font-extrabold leading-[1.15] tracking-[-0.03em] text-slate-900">
            云端值守每一堂雨课堂，
            <br />
            关键题目交给你一秒拍板。
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-slate-600">
            支持主站、荷塘、长江、黄河四大站点。后端 7×24 监听开课、点名与作业变更；发题时携带前序 PPT
            上下文推理，半自动确认与超时自动兜底无缝衔接，绝不覆盖你在官方端的手动答案。
          </p>

          {/* 实景交互样机帧 */}
          <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <Radio className="h-4 w-4 text-[#059669]" />
                高等数学（上）· 长江雨课堂
              </div>
              <Badge variant="success">实时监听中</Badge>
            </div>

            <div className="mt-4 flex items-start justify-between gap-3">
              <div>
                <Badge variant="urgent">半自动待确认 · 单选题</Badge>
                <div className="mt-2 text-sm font-bold text-slate-900">
                  题目 #7042 · 利用洛必达法则求极限
                </div>
              </div>
              <span className="inline-flex items-center gap-1 rounded-lg bg-orange-50 px-2.5 py-1 text-xs font-bold text-[#C2410C] tabular-nums">
                <Clock className="h-3.5 w-3.5" />
                28s
              </span>
            </div>

            <div className="mt-3 rounded-xl bg-[#EEF2F7] px-3.5 py-2.5 text-xs text-slate-700">
              <div className="flex items-center justify-between font-semibold text-[#1D4ED8]">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3.5 w-3.5" />
                  AI 结合前 3 页课件推荐：B
                </span>
                <span className="tabular-nums text-slate-600">置信度 94%</span>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#2563EB]" />
                提交前强制复查官方端手动提交
              </span>
              <span className="inline-flex items-center gap-1 font-semibold text-[#059669]">
                <CheckCircle2 className="h-4 w-4" />
                BYOK 加密直连
              </span>
            </div>
          </div>
        </motion.div>

        {/* 右侧：登录与注册表单 */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, delay: 0.04, ease: [0.23, 1, 0.32, 1] }}
          className="mx-auto w-full max-w-md lg:col-span-5"
        >
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <img src="/icon.svg" alt="雨课云助手" className="h-11 w-11 rounded-xl" />
            <div>
              <h1 className="text-xl font-extrabold tracking-[-0.02em] text-slate-900">
                雨课云助手
              </h1>
              <p className="text-xs text-slate-500">云端 7×24 上课监测与半自动 AI 答题</p>
            </div>
          </div>

          {publicInfo?.announcement && (
            <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs leading-relaxed text-[#1D4ED8]">
              <strong className="font-bold">公告：</strong>
              {publicInfo.announcement}
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="relative mb-6 grid grid-cols-2 rounded-xl bg-[#EEF2F7] p-1 text-sm font-semibold">
              {(['login', 'register'] as const).map((tab) => {
                const active = mode === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setMode(tab)}
                    className={`relative z-10 cursor-pointer rounded-lg py-2 transition-colors ${
                      active ? 'text-slate-900' : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="auth-mode-pill"
                        transition={{ type: 'spring', duration: 0.3, bounce: 0.12 }}
                        className="absolute inset-0 -z-10 rounded-lg bg-white shadow-[0_1px_3px_rgba(15,23,42,0.08)]"
                      />
                    )}
                    {tab === 'login' ? '登录账号' : '注册新账号'}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="auth-email" className="mb-1.5 block text-xs font-semibold text-slate-700">
                  邮箱地址
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="mb-1.5 block text-xs font-semibold text-slate-700">
                  密码
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 8 位密码"
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
                />
              </div>

              {mode === 'register' && (publicInfo?.requireInviteCode || (isNativeApp() && !publicInfo)) && (
                <div>
                  <label htmlFor="auth-invite" className="mb-1.5 block text-xs font-semibold text-slate-700">
                    邀请码{!publicInfo?.requireInviteCode && '（如服务器开启邀请制则必填）'}
                  </label>
                  <input
                    id="auth-invite"
                    type="text"
                    required={Boolean(publicInfo?.requireInviteCode)}
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="输入管理员提供的邀请码"
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
                  />
                </div>
              )}

              {showServerConfig && (
                <div>
                  <label htmlFor="auth-server-url" className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <Server className="h-3.5 w-3.5 text-[#2563EB]" />
                    云端服务器地址
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="auth-server-url"
                      type="url"
                      value={serverUrl}
                      onChange={(e) => {
                        setServerUrl(e.target.value);
                        setCustomApiBase(e.target.value);
                      }}
                      placeholder="如 http://你的公网IP:8787"
                      className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#2563EB] focus:outline-none"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-11 shrink-0 px-3"
                      disabled={checkingServer}
                      onClick={() => void handleCheckServer()}
                    >
                      {checkingServer ? '检测中...' : '检测连接'}
                    </Button>
                  </div>
                </div>
              )}

              <Button type="submit" size="lg" disabled={loading} className="mt-2 w-full">
                {loading ? '正在提交...' : mode === 'login' ? '立即登录云端' : '立即注册'}
              </Button>

              {isNativeApp() && (
                <div className="pt-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    className="w-full"
                    onClick={handleBackToLocal}
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <Smartphone className="h-4 w-4 text-[#2563EB]" />
                    暂不登录，直接切回手机本地模式
                  </Button>
                </div>
              )}

              {!isNativeApp() && (
                <button
                  type="button"
                  onClick={() => setShowServerConfig((v) => !v)}
                  className="w-full cursor-pointer pt-1 text-center text-xs text-slate-400 hover:text-slate-600"
                >
                  {showServerConfig ? '隐藏自定义服务器地址' : '连接远程 / 自定义后端服务器'}
                </button>
              )}
            </form>
          </div>

          <p className="mt-4 text-center text-xs leading-relaxed text-slate-500">
            iOS 用户可在 Safari 点击底部「分享 → 添加到主屏幕」获得原生全屏体验与锁屏 Web Push。
          </p>
        </motion.div>
      </div>
    </div>
  );
}
