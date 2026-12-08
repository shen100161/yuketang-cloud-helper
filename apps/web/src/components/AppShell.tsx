import type * as React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bell, BookOpen, LayoutDashboard, Settings, ShieldCheck, Wifi, WifiOff } from 'lucide-react';
import { motion } from 'motion/react';
import { useAppContext } from '@/context/AppContext';
import { cn } from '@/lib/utils';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, wsConnected, pendingAnswers } = useAppContext();
  const location = useLocation();

  const navItems = [
    { path: '/', label: '云端总览', shortLabel: '总览', icon: LayoutDashboard, badge: pendingAnswers.length },
    { path: '/courses', label: '账号与课程', shortLabel: '课程', icon: BookOpen, badge: 0 },
    { path: '/messages', label: '消息与作业', shortLabel: '消息', icon: Bell, badge: 0 },
    { path: '/settings', label: '规则与设置', shortLabel: '设置', icon: Settings, badge: 0 },
    ...(user?.role === 'ADMIN'
      ? [{ path: '/admin', label: '管理后台', shortLabel: '管理', icon: ShieldCheck, badge: 0 }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] lg:flex">
      {/* 桌面端固定左侧导航栏（Operate 模式高密度清晰导航） */}
      <aside className="hidden lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white">
        <div className="flex items-center gap-3 px-5 py-5">
          <img src="/icon.svg" alt="雨课云助手" className="h-9 w-9 rounded-xl" />
          <div className="min-w-0">
            <div className="truncate text-sm font-extrabold tracking-[-0.02em] text-slate-900">
              雨课云助手
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium">
              {wsConnected ? (
                <>
                  <Wifi className="h-3 w-3 text-[#059669]" />
                  <span className="text-[#059669]">实时通道在线</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3 text-[#EA580C]" />
                  <span className="text-[#EA580C]">通道重连中</span>
                </>
              )}
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-2" aria-label="主导航">
          {navItems.map((item) => {
            const active = location.pathname === item.path;
            const Icon = item.icon;
            return (
              <Link
                key={item.path}
                to={item.path}
                className={cn(
                  'relative flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors',
                  active ? 'text-[#1D4ED8]' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="desktop-nav-pill"
                    transition={{ type: 'spring', duration: 0.32, bounce: 0.12 }}
                    className="absolute inset-0 rounded-xl bg-blue-50"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.badge > 0 && (
                  <span className="relative z-10 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#EA580C] px-1.5 text-[11px] font-bold text-white tabular-nums">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-slate-100 px-5 py-4 text-xs text-slate-500">
          <div className="truncate font-medium text-slate-800">{user?.email}</div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            {user?.role === 'ADMIN' ? '系统管理员' : '云端托管成员'}
          </div>
        </div>
      </aside>

      {/* 主内容区（左右对称留白） */}
      <main className="flex-1 px-4 safe-top pb-24 lg:px-8 lg:py-8 lg:pb-12">
        <div className="mx-auto w-full max-w-4xl">{children}</div>
      </main>

      {/* 移动端底部导航栏（Emil 共享元素弹簧切换） */}
      <nav
        aria-label="底部导航"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 shadow-[0_-4px_16px_-4px_rgba(15,23,42,0.06)] backdrop-blur-md safe-bottom lg:hidden"
      >
        <div className="mx-auto flex max-w-xl items-center justify-around px-2 pt-2">
          {navItems.map((item) => {
            const active = location.pathname === item.path;
            const Icon = item.icon;
            return (
              <Link
                key={item.path}
                to={item.path}
                className={cn(
                  'relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition-colors',
                  active ? 'text-[#2563EB]' : 'text-slate-500',
                )}
              >
                {active && (
                  <motion.span
                    layoutId="mobile-nav-pill"
                    transition={{ type: 'spring', duration: 0.32, bounce: 0.14 }}
                    className="absolute inset-x-2 inset-y-0.5 rounded-xl bg-blue-50/90"
                  />
                )}
                <span className="relative z-10">
                  <Icon className="h-5 w-5" />
                </span>
                <span className="relative z-10 truncate">{item.shortLabel}</span>
                {item.badge > 0 && (
                  <span className="absolute right-2.5 top-0.5 z-20 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#EA580C] px-1 text-[10px] font-bold text-white tabular-nums">
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
