import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, LogIn, MessageSquare, RotateCcw, Send, ShieldAlert, X } from 'lucide-react';
import type { ChatMessage } from '../../shared/cricket.ts';
import fanCrowdStands from '../assets/images/fan_crowd_stands_1798267493528.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

interface ChatPanelProps {
  matchId: string;
  token: string | null;
  isAuthenticated: boolean;
  authStatus: 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable';
  authRestoreError: string | null;
  currentUserId: string | null;
  messages: ChatMessage[];
  loading: boolean;
  dbReady: boolean;
  onRequestSignIn: () => void;
  onRetrySession: () => void;
  onUnauthorized: () => void;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'F';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function ChatPanel({
  matchId,
  token,
  isAuthenticated,
  authStatus,
  authRestoreError,
  currentUserId,
  messages,
  loading,
  dbReady,
  onRequestSignIn,
  onRetrySession,
  onUnauthorized,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{
    kind: 'rejected' | 'held' | 'rate' | 'err';
    text: string;
    detail?: string;
    retryText?: string;
  } | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const sendText = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!isAuthenticated) {
      if (authStatus === 'unavailable') onRetrySession();
      else if (authStatus !== 'checking') onRequestSignIn();
      return;
    }

    setSending(true);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ text: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        held?: boolean;
        retryAfterSec?: number;
      };

      if (res.status === 401) {
        setText((prev) => (prev.trim() ? prev : trimmed));
        onUnauthorized();
        return;
      }

      if (res.status === 422) {
        setText((prev) => (prev.trim() ? prev : trimmed));
        setNotice({
          kind: 'rejected',
          text: "Message rejected — it wasn't posted.",
          detail: data.error ?? 'Please keep chat respectful and try editing your message.',
        });
        inputRef.current?.focus();
        return;
      }
      if (res.status === 429) {
        const waitSec =
          typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0
            ? Math.ceil(data.retryAfterSec)
            : null;
        setText((prev) => (prev.trim() ? prev : trimmed));
        setNotice({
          kind: 'rate',
          text: waitSec
            ? `You're sending messages too fast. Please wait ${waitSec}s before retrying.`
            : "You're sending messages too fast. Please wait a moment before retrying.",
          retryText: trimmed,
        });
        return;
      }
      if (res.status === 503 || data.held) {
        setText((prev) => (prev.trim() ? prev : trimmed));
        setNotice({
          kind: 'held',
          text: "Chat moderation is temporarily unavailable. Your message hasn't been posted.",
          retryText: trimmed,
        });
        return;
      }
      if (!res.ok) {
        setText((prev) => (prev.trim() ? prev : trimmed));
        setNotice({
          kind: 'err',
          text: data.error ?? `Message couldn't be posted (${res.status}).`,
          retryText: trimmed,
        });
        return;
      }

      setText('');
      setNotice(null);
    } catch {
      setText((prev) => (prev.trim() ? prev : trimmed));
      setNotice({
        kind: 'held',
        text: "Couldn't reach chat right now. Your message hasn't been posted.",
        retryText: trimmed,
      });
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    void sendText(text);
  };

  if (!dbReady) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        The live fan zone opens once the match database is connected.
      </div>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-[#0b111c]">
      {/* Visible Stadium Crowd Fan-Zone Banner */}
      <div className="relative h-28 overflow-hidden border-b border-white/[0.09] sm:h-36">
        <ResilientPhoto
          src={fanCrowdStands}
          alt="Packed cricket stadium stands glowing under floodlights"
          className="h-full w-full object-cover object-[50%_62%] opacity-75"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0b111c] via-[#0b111c]/45 to-[#080c13]/40"
        />
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-2 px-5 pb-4 sm:px-6">
          <div>
            <h3 className="font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl">
              Stadium Fan Zone
            </h3>
            <p className="text-xs text-slate-200">Moderated · 5 messages every 10 seconds</p>
          </div>
          {!isAuthenticated &&
            (authStatus === 'checking' ? (
              <span className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#080c13]/70 px-3.5 text-xs font-medium text-slate-200">
                <RotateCcw className="h-3.5 w-3.5 animate-spin text-[#c6f135]" aria-hidden="true" />
                Checking session...
              </span>
            ) : authStatus === 'unavailable' ? (
              <button
                type="button"
                onClick={onRetrySession}
                title={authRestoreError ?? undefined}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-400/15 px-3.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/25"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry session
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#c6f135] px-3.5 text-xs font-bold text-[#080c13] transition hover:bg-[#d6f85c]"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign in to chat
              </button>
            ))}
        </div>
      </div>

      {/* Atmosphere-Layered Discussion Feed */}
      <div className="relative">
        <ResilientPhoto
          src={fanCrowdStands}
          alt=""
          ariaHidden
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-bottom opacity-[0.14] select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0b111c]/92 via-[#0b111c]/82 to-[#080c13]/94"
        />
        <div
          role="log"
          aria-live="polite"
          aria-label="Fan chat messages"
          className="relative h-[400px] space-y-4 overflow-y-auto px-4 py-5 sm:px-6"
        >
          {loading ? (
            <div className="space-y-3 py-4">
              <div className="h-11 w-2/3 rounded-xl bg-white/[0.06] animate-skeleton" />
              <div className="ml-auto h-11 w-1/2 rounded-xl bg-white/[0.05] animate-skeleton" />
              <div className="h-11 w-3/4 rounded-xl bg-white/[0.06] animate-skeleton" />
            </div>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <MessageSquare className="h-7 w-7 text-slate-500" aria-hidden="true" />
              <p className="text-base font-semibold text-white">Quiet stands so far</p>
              <p className="text-xs text-slate-400">Kick off the match conversation below.</p>
            </div>
          ) : (
            messages.map((msg) => {
              const isMe = currentUserId !== null && msg.userId === currentUserId;
              const timeLabel = new Date(msg.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              });
              return (
                <div
                  key={msg.id}
                  className={`animate-ball-arrive flex items-end gap-2.5 ${
                    isMe ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {!isMe && (
                    <div
                      aria-hidden="true"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#0f1622] font-display text-xs font-bold text-slate-100"
                    >
                      {initials(msg.userName)}
                    </div>
                  )}

                  <div className={`flex min-w-0 max-w-[82%] flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                    <div className="mb-1 flex items-baseline gap-2 text-[11px]">
                      <span
                        className={`font-semibold ${isMe ? 'text-[#c6f135]' : 'text-slate-200'}`}
                      >
                        {msg.userName}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {timeLabel}
                      </span>
                    </div>
                    <p
                      className={`break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        isMe
                          ? 'rounded-br-sm border border-[#c6f135]/35 bg-[#c6f135]/18 text-[#f7fcef]'
                          : 'rounded-bl-sm border border-white/10 bg-[#0f1622]/95 text-slate-100'
                      }`}
                    >
                      {msg.text}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <div ref={listEndRef} />
        </div>
      </div>

      {notice && (
        <div
          id="chat-status-notice"
          role={notice.kind === 'rejected' || notice.kind === 'err' ? 'alert' : 'status'}
          aria-live={notice.kind === 'rejected' || notice.kind === 'err' ? 'assertive' : 'polite'}
          className="border-t border-white/[0.08] bg-[#0a1019] px-4 py-2.5 sm:px-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {notice.kind === 'held' ? (
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#c6f135]"
                  aria-hidden="true"
                />
              ) : notice.kind === 'rate' ? (
                <Clock
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300"
                  aria-hidden="true"
                />
              ) : (
                <ShieldAlert
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 text-xs leading-snug">
                <span className="font-medium text-slate-100">{notice.text}</span>
                {notice.detail && (
                  <span className="mt-0.5 block text-[11px] text-slate-400">{notice.detail}</span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {notice.retryText && (
                <button
                  type="button"
                  onClick={() => void sendText(text.trim() ? text : (notice.retryText ?? ''))}
                  disabled={sending}
                  aria-label="Retry sending message"
                  className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#c6f135]/40 bg-[#c6f135]/10 px-3 text-xs font-semibold text-[#d9f968] transition hover:border-[#c6f135]/70 hover:bg-[#c6f135]/18 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss notice"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2.5 border-t border-white/[0.09] bg-[#080c13] p-3.5 sm:px-6 sm:py-4"
      >
        <input
          ref={inputRef}
          type="text"
          maxLength={300}
          aria-label="Chat message"
          aria-describedby={notice ? 'chat-status-notice' : undefined}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            isAuthenticated
              ? 'React to the match...'
              : authStatus === 'checking'
                ? 'Checking your session...'
                : authStatus === 'unavailable'
                  ? 'Session check unavailable — retry above'
                  : 'Sign in to join the stadium chat'
          }
          disabled={!isAuthenticated || sending}
          className="min-h-[46px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0f1622] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!isAuthenticated || sending || !text.trim()}
          aria-label="Send message"
          className="inline-flex min-h-[46px] min-w-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#c6f135] px-5 text-sm font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.98] disabled:bg-white/[0.08] disabled:text-slate-500"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
}
