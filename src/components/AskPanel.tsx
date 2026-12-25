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
        setError(data.error ?? `HTTP ${res.status}: Could not process question.`);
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
      <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-10 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to ask grounded questions about stored match deliveries.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4 sm:p-5">
        <div className="flex items-start gap-2.5">
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <div>
            <h2 className="text-sm font-semibold text-white">Ask the Match</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              AI only chooses a query type. Every score, player stat, and evidence sequence number is computed from stored balls — unsupported or injected prompts are refused.
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              disabled={asking}
              onClick={() => void submitQuestion(s)}
              className="min-h-[36px] rounded-lg border border-slate-700 bg-[#0b1117] px-2.5 text-[11px] font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-white disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2">
          <input
            type="text"
            maxLength={240}
            aria-label="Ask a factual question about this match"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, overs, extras, players..."
            className="min-h-[44px] flex-1 rounded-lg border border-slate-700 bg-[#0b1117] px-3.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={asking || question.trim().length < 3}
            aria-label="Submit question"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{asking ? 'Checking...' : 'Ask'}</span>
          </button>
        </form>

        {error && (
          <p
            role="alert"
            className="mt-2.5 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200"
          >
            {error}
          </p>
        )}
      </section>

      {history.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-8 text-center text-xs text-slate-400">
          Pick a suggested question above or ask your own factual question.
        </div>
      ) : (
        <div className="space-y-3" aria-live="polite" aria-label="Match answers">
          {history.map((item, idx) => (
            <article
              key={`${idx}-${item.q}`}
              className="rounded-xl border border-slate-800 bg-[#121a23] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-400">“{item.q}”</p>
                <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase">
                  {item.res.refused ? (
                    <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-amber-300">
                      <ShieldAlert className="h-3 w-3" />
                      Refused
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                      <Sparkles className="h-3 w-3" />
                      Computed ({item.res.routerSource})
                    </span>
                  )}
                </div>
              </div>

              <p className="mt-2 text-sm text-white">{item.res.answer}</p>

              {item.res.evidenceSeqs.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-800/80 pt-2.5 text-[11px]">
                  <span className="text-slate-400">Evidence balls:</span>
                  {item.res.evidenceSeqs.map((seq) => (
                    <button
                      key={seq}
                      type="button"
                      onClick={() => onJumpToSeq(seq)}
                      className="rounded border border-slate-700 bg-[#0b1117] px-2 py-0.5 font-mono text-emerald-300 hover:border-emerald-500/50 hover:bg-emerald-500/10 tabular-nums"
                    >
                      seq #{seq}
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
