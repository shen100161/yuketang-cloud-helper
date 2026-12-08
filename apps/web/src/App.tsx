import type * as React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import { MotionConfig } from 'motion/react';
import { Toaster } from 'sonner';
import { AppShell } from '@/components/AppShell';
import { AppProvider, useAppContext } from '@/context/AppContext';
import { AdminPage } from '@/pages/AdminPage';
import { CoursesPage } from '@/pages/CoursesPage';
import { LoginPage } from '@/pages/LoginPage';
import { MessagesPage } from '@/pages/MessagesPage';
import { OverviewPage } from '@/pages/OverviewPage';
import { SettingsPage } from '@/pages/SettingsPage';

function RequireAuth({ children, adminOnly = false }: { children: React.ReactNode; adminOnly?: boolean }) {
  const { ready, user } = useAppContext();
  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F8FAFC] text-sm font-medium text-slate-500">
        正在加载云端工作台...
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (adminOnly && user.role !== 'ADMIN') return <Navigate to="/" replace />;
  return <AppShell>{children}</AppShell>;
}

function LoginGuard() {
  const { ready, user } = useAppContext();
  if (!ready) return null;
  if (user) return <Navigate to="/" replace />;
  return <LoginPage />;
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={250}>
        <AppProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginGuard />} />
              <Route
                path="/"
                element={
                  <RequireAuth>
                    <OverviewPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/courses"
                element={
                  <RequireAuth>
                    <CoursesPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/messages"
                element={
                  <RequireAuth>
                    <MessagesPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/settings"
                element={
                  <RequireAuth>
                    <SettingsPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/admin"
                element={
                  <RequireAuth adminOnly>
                    <AdminPage />
                  </RequireAuth>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
          <Toaster position="top-center" offset={12} mobileOffset={12} richColors closeButton />
        </AppProvider>
      </TooltipProvider>
    </MotionConfig>
  );
}

export default App;
