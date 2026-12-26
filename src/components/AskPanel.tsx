import { useState } from 'react';
import { HelpCircle, Send, ShieldAlert, Sparkles } from 'lucide-react';
import type { AskResponse } from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

interface AskPanelProps {
  matchId: string;
  dbReady: boolean;
  onJumpToSeq: (seq: number) => void;
}

const SUGGESTIONS = [
  'What is the current score?',
  'Who is the top batter?',
  'Who is the best bowler?',
  'What was the last wicket?',
  'How many sixes and fours?',
  'What is the required rate?',
];

export function AskPanel({ matchId, dbReady, onJumpToSeq }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ q: string; res: AskResponse }[]>([]);

  const submitQuestion = async (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length < 3) {
      setError('Ask at least 3 characters.');
      return;
    }
    setAsking(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as AskResponse & { error?: string };
      if (!res.ok) {
        setError(data.error ?? `Could not process question (${res.status}).`);
        return;
      }
      setHistory((prev) => [{ q: trimmed, res: data }, ...prev].slice(0, 10));
      setQuestion('');
    } catch {
      setError('Network error while asking the match.');
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  if (!dbReady) {
    return (
      <div className="kb-surface rounded-2xl px-5 py-12 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to ask grounded questions about stored match deliveries.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="kb-surface rounded-2xl p-5">
        <div className="flex items-start gap-2.5">
          <Sparkles className="mt-1 h-4 w-4 shrink-0 text-[#c6f135]" aria-hidden="true" />
          <div>
            <h2 className="font-display text-xl font-bold tracking-wide text-white">
              Ask the Match
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
              AI only classifies your question. Every score, stat, and cited delivery is computed directly from stored balls.
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              disabled={asking}
              onClick={() => void submitQuestion(s)}
              className="min-h-[36px] rounded-lg border border-white/10 bg-[#0b1019] px-3 text-xs font-medium text-slate-300 transition hover:border-[#c6f135]/45 hover:text-white disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex items-center gap-2">
          <input
            type="text"
            maxLength={240}
            aria-label="Ask a factual question about this match"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, overs, extras, players..."
            className="min-h-[46px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0b1019] px-4 text-sm text-white placeholder-slate-500 transition focus:border-[#c6f135] focus:outline-none"
          />
          <button
            type="submit"
            disabled={asking || question.trim().length < 3}
            aria-label="Submit question"
            className="inline-flex min-h-[46px] min-w-[46px] items-center justify-center gap-1.5 rounded-xl bg-[#c6f135] px-5 text-sm font-bold text-[#090d14] transition hover:bg-[#d5f75c] active:scale-[0.98] disabled:bg-white/[0.08] disabled:text-slate-500"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{asking ? 'Checking...' : 'Ask'}</span>
          </button>
        </form>

        {error && (
          <p role="alert" className="mt-3 text-xs font-medium text-rose-300">
            {error}
          </p>
        )}
      </section>

      {history.length === 0 ? (
        <div className="kb-surface rounded-2xl px-5 py-10 text-center">
          <HelpCircle className="mx-auto h-6 w-6 text-slate-600" aria-hidden="true" />
          <p className="mt-2 text-sm text-slate-400">
            Pick a suggested question above or ask anything factual about the match.
          </p>
        </div>
      ) : (
        <div className="space-y-3" aria-live="polite" aria-label="Match answers">
          {history.map((item, idx) => (
            <article
              key={`${idx}-${item.q}`}
              className="kb-surface animate-ball-arrive rounded-2xl p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <p className="font-medium text-slate-400">“{item.q}”</p>
                {item.res.refused ? (
                  <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    Refused
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-[#c6f135]">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    Verified · {item.res.routerSource}
                  </span>
                )}
              </div>

              <p className="mt-2.5 text-sm leading-relaxed text-white">{item.res.answer}</p>

              {item.res.evidenceSeqs.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3 text-xs">
                  <span className="text-slate-500">Evidence balls:</span>
                  {item.res.evidenceSeqs.map((seq) => (
                    <button
                      key={seq}
                      type="button"
                      onClick={() => onJumpToSeq(seq)}
                      className="min-h-[32px] rounded-lg border border-white/10 bg-[#0b1019] px-2.5 font-mono text-[11px] text-[#c6f135] tabular-nums transition hover:border-[#c6f135]/45 hover:bg-[#c6f135]/10"
                    >
                      #{seq}
                    </button>
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
