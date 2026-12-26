import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageSquare, RotateCcw, Send, ShieldAlert } from 'lucide-react';
import type { ChatMessage } from '../../shared/cricket.ts';
import fanCrowdStands from '../assets/images/fan_crowd_stands_1798267493528.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

interface ChatPanelProps {
  matchId: string;
  token: string | null;
  currentUserId: string | null;
  messages: ChatMessage[];
  loading: boolean;
  dbReady: boolean;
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
  currentUserId,
  messages,
  loading,
  dbReady,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{
    kind: 'err' | 'held' | 'rate';
    text: string;
    retryText?: string;
  } | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const sendText = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!token) {
      setNotice({ kind: 'err', text: 'Sign in or create a fan account to post in chat.' });
      return;
    }

    setSending(true);
    setNotice(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        held?: boolean;
        retryAfterSec?: number;
      };

      if (res.status === 422) {
        setNotice({
          kind: 'err',
          text: `Blocked by moderation: ${data.error ?? 'Abusive content.'}`,
        });
        return;
      }
      if (res.status === 429) {
        setNotice({
          kind: 'rate',
          text: data.error ?? 'Rate limit reached (5 messages / 10 seconds).',
          retryText: trimmed,
        });
        return;
      }
      if (res.status === 503 || data.held) {
        setNotice({
          kind: 'held',
          text: data.error ?? 'Moderation unavailable — message held. Please retry.',
          retryText: trimmed,
        });
        return;
      }
      if (!res.ok) {
        setNotice({
          kind: 'err',
          text: data.error ?? `Could not send message (${res.status}).`,
        });
        return;
      }

      setText('');
    } catch {
      setNotice({
        kind: 'held',
        text: 'Network issue sending message. Tap Retry.',
        retryText: trimmed,
      });
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendText(text);
  };

  if (!dbReady) {
    return (
      <div className="kb-surface rounded-2xl px-5 py-12 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to join the live moderated fan chat.
      </div>
    );
  }

  return (
    <section className="kb-surface flex flex-col overflow-hidden rounded-2xl">
      <div className="relative flex flex-wrap items-center justify-between gap-2 overflow-hidden border-b border-white/[0.08] px-5 py-4">
        <ResilientPhoto
          src={fanCrowdStands}
          alt="Packed cricket stadium crowd cheering under night floodlights"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[50%_62%] opacity-[0.45] select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090d14]/92 via-[#0e1522]/78 to-[#090d14]/88"
        />

        <div className="relative flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
          <h2 className="font-display text-xl font-bold tracking-wide text-white">
            Fan Chat
          </h2>
        </div>
        <span className="relative text-xs text-slate-300">Moderated · 5 msgs / 10s</span>
      </div>

      <div className="relative">
        <ResilientPhoto
          src={fanCrowdStands}
          alt=""
          ariaHidden
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-bottom opacity-[0.09] select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#101621]/90 via-[#101621]/78 to-[#0b1019]/92"
        />
        <div
          role="log"
          aria-live="polite"
          aria-label="Fan chat messages"
          className="relative h-[360px] space-y-3.5 overflow-y-auto px-4 py-4 sm:px-5"
        >
        {loading ? (
          <div className="space-y-3 py-4">
            <div className="h-10 w-2/3 rounded-xl bg-white/[0.05] animate-skeleton" />
            <div className="ml-auto h-10 w-1/2 rounded-xl bg-white/[0.04] animate-skeleton" />
            <div className="h-10 w-3/4 rounded-xl bg-white/[0.05] animate-skeleton" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <MessageSquare className="h-7 w-7 text-slate-600" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-300">Quiet stands so far</p>
            <p className="text-xs text-slate-500">Kick off the match conversation below.</p>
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
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.07] font-display text-xs font-bold text-slate-200"
                  >
                    {initials(msg.userName)}
                  </div>
                )}

                <div className={`flex min-w-0 max-w-[82%] flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <div className="mb-1 flex items-baseline gap-2 text-[11px]">
                    <span
                      className={`font-semibold ${isMe ? 'text-[#c6f135]' : 'text-slate-300'}`}
                    >
                      {msg.userName}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {timeLabel}
                    </span>
                  </div>
                  <p
                    className={`break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      isMe
                        ? 'rounded-br-sm bg-[#c6f135]/15 text-[#f4f7fb] border border-[#c6f135]/30'
                        : 'rounded-bl-sm bg-[#0b1019] text-slate-100 border border-white/[0.07]'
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
          role={notice.kind === 'err' ? 'alert' : 'status'}
          className={`mx-4 mb-3 flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            notice.kind === 'held'
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-100'
              : notice.kind === 'rate'
                ? 'border-sky-500/35 bg-sky-500/10 text-sky-100'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-100'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.kind === 'held' ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            ) : (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{notice.text}</span>
          </div>
          {notice.retryText && (
            <button
              type="button"
              onClick={() => void sendText(notice.retryText ?? '')}
              disabled={sending}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-current/35 px-2.5 font-semibold transition hover:bg-white/10"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          )}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-white/[0.08] bg-[#0b1019]/80 p-3 sm:p-4"
      >
        <input
          type="text"
          maxLength={300}
          aria-label="Chat message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={token ? 'Join the live discussion...' : 'Sign in to post in chat'}
          disabled={!token || sending}
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#101621] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!token || sending || !text.trim()}
          aria-label="Send message"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#c6f135] px-4 text-sm font-bold text-[#090d14] transition hover:bg-[#d5f75c] active:scale-[0.98] disabled:bg-white/[0.08] disabled:text-slate-500"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
}
