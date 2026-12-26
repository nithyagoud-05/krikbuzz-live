import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, LogIn, MessageSquare, RotateCcw, Send, ShieldAlert, Trash2, X } from 'lucide-react';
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
  isAdmin?: boolean;
  messages: ChatMessage[];
  loading: boolean;
  dbReady: boolean;
  onRequestSignIn: () => void;
  onRetrySession: () => void;
  onUnauthorized: () => void;
  onMessageDeleted?: (messageId: string) => void;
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
  isAdmin = false,
  messages,
  loading,
  dbReady,
  onRequestSignIn,
  onRetrySession,
  onUnauthorized,
  onMessageDeleted,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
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
        const waitSec =
          typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0 && data.retryAfterSec <= 60
            ? Math.ceil(data.retryAfterSec)
            : null;
        const heldReason =
          typeof data.error === 'string' && data.error.trim()
            ? data.error.trim()
            : null;
        setText((prev) => (prev.trim() ? prev : trimmed));
        setNotice({
          kind: 'held',
          text: "Your message wasn't posted right now.",
          detail: heldReason
            ? waitSec
              ? `${heldReason} You can retry in ~${waitSec}s.`
              : heldReason
            : waitSec
              ? `Chat moderation is temporarily unavailable. You can retry in ~${waitSec}s.`
              : 'Chat moderation is temporarily unavailable. Please try rephrasing or try again shortly.',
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

  const handleDeleteMessage = async (messageId: string) => {
    if (!isAdmin || deletingId) return;
    setDeletingId(messageId);
    setNotice(null);
    try {
      const res = await apiFetch(
        `/api/matches/${encodeURIComponent(matchId)}/chat/${encodeURIComponent(messageId)}`,
        {
          method: 'DELETE',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        },
      );
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (res.status === 404) {
        onMessageDeleted?.(messageId);
        setConfirmDeleteId(null);
        return;
      }
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice({
          kind: 'err',
          text: data.error ?? `Couldn't delete message (${res.status}).`,
        });
        return;
      }
      onMessageDeleted?.(messageId);
      setConfirmDeleteId(null);
    } catch {
      setNotice({
        kind: 'err',
        text: "Couldn't reach the server to delete that message.",
      });
    } finally {
      setDeletingId(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    void sendText(text);
  };

  if (!dbReady) {
    return (
      <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-16 text-center text-sm text-[#4b5563]">
        The live fan zone opens once the match database is connected.
      </div>
    );
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs">
      {/* Stadium Crowd Banner */}
      <div className="relative h-28 overflow-hidden bg-[#0b1220] sm:h-36">
        <ResilientPhoto
          src={fanCrowdStands}
          alt="Packed cricket stadium stands glowing under floodlights"
          className="h-full w-full object-cover object-[50%_62%] opacity-80"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0b1220]/90 via-[#0b1220]/45 to-[#0b1220]/20"
        />
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-2 px-5 pb-4 sm:px-6">
          <div>
            <h2 className="font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Stadium Fan Zone
            </h2>
            <p className="text-xs text-slate-200">Moderated live · 5 messages every 10 seconds</p>
          </div>
          {!isAuthenticated &&
            (authStatus === 'checking' ? (
              <span className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/25 bg-[#0b1220]/70 px-3.5 text-xs font-medium text-white backdrop-blur-sm">
                <RotateCcw className="h-3.5 w-3.5 animate-spin text-[#c6f135]" aria-hidden="true" />
                Checking session...
              </span>
            ) : authStatus === 'unavailable' ? (
              <button
                type="button"
                onClick={onRetrySession}
                title={authRestoreError ?? undefined}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300/60 bg-amber-500/20 px-3.5 text-xs font-semibold text-amber-100 backdrop-blur-sm transition hover:bg-amber-500/30"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry session
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#c6f135] px-3.5 text-xs font-bold text-[#0e1520] transition hover:bg-[#b8e61e]"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign in to chat
              </button>
            ))}
        </div>
      </div>

      {/* Crisp Light Discussion Feed */}
      <div
        role="log"
        aria-live="polite"
        aria-label="Fan chat messages"
        className="h-[360px] space-y-4 overflow-y-auto bg-[#fafbf9] px-4 py-5 sm:h-[400px] sm:px-6"
      >
        {loading ? (
          <div className="space-y-3 py-4">
            <div className="h-11 w-2/3 rounded-xl bg-[#ecefe8] animate-skeleton" />
            <div className="ml-auto h-11 w-1/2 rounded-xl bg-[#ecefe8] animate-skeleton" />
            <div className="h-11 w-3/4 rounded-xl bg-[#ecefe8] animate-skeleton" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <MessageSquare className="h-7 w-7 text-[#94a3b8]" aria-hidden="true" />
            <p className="text-base font-semibold text-[#0e1520]">Quiet stands so far</p>
            <p className="text-xs text-[#64748b]">Kick off the match conversation below.</p>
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
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#e3e6e0] bg-[#ecefe8] font-display text-xs font-bold text-[#0e1520]"
                  >
                    {initials(msg.userName)}
                  </div>
                )}

                <div className={`flex min-w-0 max-w-[82%] flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-semibold ${isMe ? 'text-[#3f6212]' : 'text-[#0e1520]'}`}>
                      {msg.userName}
                    </span>
                    <span className="font-mono text-xs text-[#64748b] tabular-nums">
                      {timeLabel}
                    </span>
                    {isAdmin && (
                      confirmDeleteId === msg.id ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingId === msg.id}
                            onClick={() => void handleDeleteMessage(msg.id)}
                            aria-label={`Confirm delete message from ${msg.userName}`}
                            className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                          >
                            {deletingId === msg.id ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === msg.id}
                            onClick={() => setConfirmDeleteId(null)}
                            aria-label="Cancel message deletion"
                            className="rounded border border-[#e3e6e0] bg-white px-1.5 py-0.5 text-xs text-[#4b5563] transition hover:bg-[#f1f5f9]"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(msg.id)}
                          aria-label={`Delete message from ${msg.userName}`}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-[#64748b] transition hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      )
                    )}
                  </div>
                  <p
                    className={`break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      isMe
                        ? 'rounded-br-sm border border-[#3f6212]/25 bg-[#f4fbe0] text-[#0e1520]'
                        : 'rounded-bl-sm border border-[#e3e6e0] bg-white text-[#0e1520] shadow-xs'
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

      {notice && (
        <div
          id="chat-status-notice"
          role={notice.kind === 'rejected' || notice.kind === 'err' ? 'alert' : 'status'}
          aria-live={notice.kind === 'rejected' || notice.kind === 'err' ? 'assertive' : 'polite'}
          className="border-t border-[#e3e6e0] bg-[#f6f7f4] px-4 py-3 sm:px-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              {notice.kind === 'held' ? (
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#b45309]"
                  aria-hidden="true"
                />
              ) : notice.kind === 'rate' ? (
                <Clock
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#b45309]"
                  aria-hidden="true"
                />
              ) : (
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-rose-700"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0 text-xs leading-snug">
                <span className="font-semibold text-[#0e1520]">{notice.text}</span>
                {notice.detail && (
                  <span className="mt-0.5 block text-xs text-[#4b5563]">{notice.detail}</span>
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
                  className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#3f6212]/35 bg-[#f4fbe0] px-3 text-xs font-bold text-[#3f6212] transition hover:bg-[#c6f135]/40 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss notice"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#64748b] transition hover:bg-[#e3e6e0] hover:text-[#0e1520]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2.5 border-t border-[#e3e6e0] bg-white p-3.5 sm:px-6 sm:py-4"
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
          className="min-h-[46px] min-w-0 flex-1 rounded-xl border border-[#d6dbd2] bg-[#f6f7f4] px-4 text-sm text-[#0e1520] placeholder-[#64748b] transition focus:border-[#3f6212] focus:bg-white focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!isAuthenticated || sending || !text.trim()}
          aria-label="Send message"
          className="inline-flex min-h-[46px] min-w-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#c6f135] px-5 text-sm font-bold text-[#0e1520] transition hover:bg-[#b8e61e] active:scale-[0.98] disabled:bg-[#ecefe8] disabled:text-[#64748b]"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
}
