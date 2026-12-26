import { useEffect } from 'react';
import {
  LogIn,
  LogOut,
  Pause,
  Play,
  RefreshCw,
  Shield,
  SkipForward,
  X,
} from 'lucide-react';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
  createdAt: string;
}

interface AccountDrawerProps {
  open: boolean;
  onClose: () => void;
  user: PublicUser | null;
  authStatus: 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable';
  authRestoreError: string | null;
  onRetrySession: () => void;
  authMode: 'login' | 'signup';
  setAuthMode: (mode: 'login' | 'signup') => void;
  name: string;
  setName: (v: string) => void;
  email: string;
  setEmail: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  authBusy: boolean;
  signOutBusy: boolean;
  authMsg: { kind: 'ok' | 'err'; text: string } | null;
  onSubmitAuth: (e: React.FormEvent) => void;
  onSignOut: () => void;
  simBusy: boolean;
  simMsg: { kind: 'ok' | 'err'; text: string } | null;
  onSimulateAction: (action: 'step' | 'start' | 'pause' | 'next_run') => void;
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'F';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AccountDrawer({
  open,
  onClose,
  user,
  authStatus,
  authRestoreError,
  onRetrySession,
  authMode,
  setAuthMode,
  name,
  setName,
  email,
  setEmail,
  password,
  setPassword,
  authBusy,
  signOutBusy,
  authMsg,
  onSubmitAuth,
  onSignOut,
  simBusy,
  simMsg,
  onSimulateAction,
}: AccountDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Account panel">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="animate-fade-in fixed inset-0 bg-black/70 backdrop-blur-[2px]"
      />

      <div className="animate-drawer-in relative z-10 flex h-full w-full max-w-sm flex-col border-l border-white/10 bg-[#0d1420] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <h2 className="font-display text-2xl font-bold tracking-wide text-white">
            {user ? 'Your Account' : authMode === 'signup' ? 'Join Krikbuzz Live' : 'Welcome Back'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account panel"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          {user ? (
            <div className="space-y-5">
              <div className="flex items-center gap-3.5">
                <div
                  aria-hidden="true"
                  className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-display text-xl font-bold ${
                    user.role === 'admin'
                      ? 'border border-amber-400/45 bg-amber-400/15 text-amber-200'
                      : 'border border-[#c6f135]/45 bg-[#c6f135]/15 text-[#c6f135]'
                  }`}
                >
                  {getInitials(user.name)}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-base font-semibold text-white">{user.name}</span>
                    <span className="text-xs font-medium capitalize text-slate-400">
                      · {user.role}
                    </span>
                  </div>
                  <p className="truncate text-xs text-slate-400">{user.email}</p>
                </div>
              </div>

              <p className="border-t border-white/[0.06] pt-4 text-xs leading-relaxed text-slate-400">
                Your session stays signed in across refreshes using a secure browser cookie and ends immediately when you sign out.
              </p>

              <button
                type="button"
                disabled={signOutBusy}
                onClick={onSignOut}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-4 text-sm font-semibold text-slate-100 transition hover:border-white/25 hover:bg-white/[0.08] disabled:opacity-60"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                {signOutBusy ? 'Signing out...' : 'Sign out'}
              </button>
            </div>
          ) : authStatus === 'checking' ? (
            <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
              <RefreshCw className="h-5 w-5 animate-spin text-[#c6f135]" aria-hidden="true" />
              <p className="text-sm font-medium text-slate-200">Checking your session...</p>
              <p className="text-xs text-slate-400">Confirming your account with the server.</p>
            </div>
          ) : (
            <form onSubmit={onSubmitAuth} className="space-y-4">
              {authStatus === 'unavailable' && (
                <div
                  role="status"
                  className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-100"
                >
                  <p>{authRestoreError ?? 'Unable to verify your existing session right now.'}</p>
                  <button
                    type="button"
                    onClick={onRetrySession}
                    className="inline-flex items-center gap-1.5 font-semibold text-amber-200 underline underline-offset-4 hover:text-amber-100"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    Retry session check
                  </button>
                </div>
              )}
              <p className="text-xs leading-relaxed text-slate-400">
                Sign in to lock next-over predictions, climb the standings, and join the live fan zone.
              </p>

              <div className="grid grid-cols-2 rounded-xl bg-[#080c13] p-1 text-xs">
                <button
                  type="button"
                  aria-pressed={authMode === 'signup'}
                  onClick={() => setAuthMode('signup')}
                  className={`min-h-[40px] rounded-lg font-semibold transition ${
                    authMode === 'signup'
                      ? 'bg-[#c6f135] text-[#080c13]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Sign up
                </button>
                <button
                  type="button"
                  aria-pressed={authMode === 'login'}
                  onClick={() => setAuthMode('login')}
                  className={`min-h-[40px] rounded-lg font-semibold transition ${
                    authMode === 'login'
                      ? 'bg-[#c6f135] text-[#080c13]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Log in
                </button>
              </div>

              <div className="space-y-3">
                {authMode === 'signup' && (
                  <input
                    type="text"
                    required
                    aria-label="Display name"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Display name"
                    className="min-h-[46px] w-full rounded-xl border border-white/10 bg-[#080c13] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                  />
                )}
                <input
                  type="email"
                  required
                  aria-label="Email address"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email address"
                  className="min-h-[46px] w-full rounded-xl border border-white/10 bg-[#080c13] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                />
                <input
                  type="password"
                  required
                  aria-label="Password"
                  autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={authMode === 'signup' ? 'Password (min 8 chars)' : 'Password'}
                  className="min-h-[46px] w-full rounded-xl border border-white/10 bg-[#080c13] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={authBusy}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#c6f135] px-4 text-sm font-bold text-[#080c13] transition hover:bg-[#d5f75c] active:scale-[0.99] disabled:opacity-60"
              >
                <LogIn className="h-4 w-4" aria-hidden="true" />
                {authBusy ? 'Working...' : authMode === 'signup' ? 'Create account' : 'Log in'}
              </button>
            </form>
          )}

          {authMsg && (
            <p
              role={authMsg.kind === 'err' ? 'alert' : 'status'}
              className={`text-xs font-medium ${
                authMsg.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {authMsg.text}
            </p>
          )}

          {/* Strictly role-gated admin match controls */}
          {user?.role === 'admin' && (
            <section className="border-t border-white/[0.08] pt-6">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-amber-300" aria-hidden="true" />
                <h3 className="font-display text-xl font-bold tracking-wide text-amber-100">
                  Match Operator Controls
                </h3>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Admin actions to step deliveries and manage the live simulation loop.
              </p>
              <div className="mt-4 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => onSimulateAction('step')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#080c13] px-3 text-xs font-semibold text-white transition hover:border-amber-300/45 disabled:opacity-50"
                >
                  <SkipForward className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                  Step ball
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => onSimulateAction('next_run')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#080c13] px-3 text-xs font-semibold text-white transition hover:border-amber-300/45 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                  New run
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => onSimulateAction('start')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Start loop
                </button>
                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => onSimulateAction('pause')}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/12 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Pause loop
                </button>
              </div>
              {simMsg && (
                <p
                  role={simMsg.kind === 'err' ? 'alert' : 'status'}
                  className={`mt-3 text-xs font-medium ${
                    simMsg.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {simMsg.text}
                </p>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
