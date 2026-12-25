import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageSquare, RotateCcw, Send, ShieldAlert } from 'lucide-react';
import type { ChatMessage } from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

interface ChatPanelProps {
  matchId: string;
  token: string | null;
  currentUserId: string | null;
  messages: ChatMessage[];
  loading: boolean;
  dbReady: boolean;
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
        setNotice({ kind: 'err', text: `Blocked by moderation: ${data.error ?? 'Abusive content.'}` });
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
        setNotice({ kind: 'err', text: `HTTP ${res.status}: ${data.error ?? 'Could not send message.'}` });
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
      <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-10 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to join the live moderated fan chat.
      </div>
    );
  }

  return (
    <section className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#121a23]">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">Live Fan Chat</h2>
        </div>
        <span className="text-[11px] text-slate-400">Moderated · max 5 msgs / 10s</span>
      </div>

      <div
        role="log"
        aria-live="polite"
        aria-label="Fan chat messages"
        className="h-[340px] space-y-2.5 overflow-y-auto px-4 py-3"
      >
        {loading ? (
          <p className="py-10 text-center text-xs text-slate-400">Loading chat history...</p>
        ) : messages.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            Quiet stands so far. Kick off the match banter!
          </p>
        ) : (
          messages.map((msg) => {
            const isMe = currentUserId !== null && msg.userId === currentUserId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-0.5 flex items-baseline gap-2 text-[11px]">
                  <span className={isMe ? 'font-semibold text-emerald-300' : 'font-medium text-slate-300'}>
                    {msg.userName}
                  </span>
                  <span className="text-slate-500 tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p
                  className={`max-w-[85%] break-words rounded-xl px-3.5 py-2 text-sm ${
                    isMe
                      ? 'bg-emerald-600/25 text-emerald-50 border border-emerald-500/35'
                      : 'bg-[#0b1117] text-slate-100 border border-slate-800'
                  }`}
                >
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={listEndRef} />
      </div>

      {notice && (
        <div
          role={notice.kind === 'err' ? 'alert' : 'status'}
          className={`mx-4 mb-2 flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
            notice.kind === 'held'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              : notice.kind === 'rate'
                ? 'border-sky-500/40 bg-sky-500/10 text-sky-200'
                : 'border-red-500/40 bg-red-500/10 text-red-200'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.kind === 'held' ? (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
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
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded border border-current/40 px-2.5 py-1 font-medium hover:bg-white/10"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          )}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-slate-800 bg-[#0b1117]/70 p-3"
      >
        <input
          type="text"
          maxLength={300}
          aria-label="Chat message"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={token ? 'Say something about the match...' : 'Sign in to join fan chat'}
          disabled={!token || sending}
          className="min-h-[44px] flex-1 rounded-lg border border-slate-700 bg-[#121a23] px-3.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!token || sending || !text.trim()}
          aria-label="Send message"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
}
