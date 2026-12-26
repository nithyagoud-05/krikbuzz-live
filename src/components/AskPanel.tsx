import { useState } from 'react';
import { HelpCircle, Send, ShieldAlert, Sparkles } from 'lucide-react';
import type { AskResponse } from '../../shared/cricket.ts';
import stadiumBackdrop from '../assets/images/stadium_night_backdrop_1798266720544.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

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
      <div className="py-16 text-center text-sm text-slate-400">
        Match Intelligence activates once the live match database is connected.
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Distinctive Match Intelligence Desk Banner */}
      <section className="relative overflow-hidden rounded-2xl border border-white/10">
        <ResilientPhoto
          src={stadiumBackdrop}
          alt="Cricket stadium under floodlights at night"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-35 select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#080c13]/96 via-[#0c1421]/88 to-[#080c13]/78"
        />
        <div className="relative p-6 sm:p-8">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#c6f135]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Grounded Match Desk</span>
            </div>
            <h3 className="mt-1.5 font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Ask Anything About This Match
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
              AI only routes your question. Every run, wicket, and cited delivery comes straight from stored match data.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 flex max-w-3xl items-center gap-2.5">
            <input
              type="text"
              maxLength={240}
              aria-label="Ask a factual question about this match"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about score, overs, extras, players..."
              className="min-h-[50px] min-w-0 flex-1 rounded-xl border border-white/15 bg-[#080c13]/90 px-4 text-sm text-white placeholder-slate-400 backdrop-blur-sm transition focus:border-[#c6f135] focus:outline-none sm:text-base"
            />
            <button
              type="submit"
              disabled={asking || question.trim().length < 3}
              aria-label="Submit question"
              className="inline-flex min-h-[50px] min-w-[50px] items-center justify-center gap-2 rounded-xl bg-[#c6f135] px-6 text-sm font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.98] disabled:bg-white/[0.1] disabled:text-slate-500"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{asking ? 'Checking...' : 'Ask'}</span>
            </button>
          </form>

          <div className="mt-4 flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                disabled={asking}
                onClick={() => void submitQuestion(s)}
                className="min-h-[36px] rounded-lg border border-white/12 bg-[#080c13]/70 px-3 text-xs font-medium text-slate-200 backdrop-blur-sm transition hover:border-[#c6f135]/50 hover:text-white disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>

          {error && (
            <p role="alert" className="mt-4 text-xs font-medium text-rose-300">
              {error}
            </p>
          )}
        </div>
      </section>

      {/* Open Editorial Answer Stream */}
      {history.length === 0 ? (
        <div className="py-12 text-center">
          <HelpCircle className="mx-auto h-6 w-6 text-slate-500" aria-hidden="true" />
          <p className="mt-2 text-sm text-slate-400">
            Select a quick question above or type your own factual match query.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.09]" aria-live="polite" aria-label="Match answers">
          {history.map((item, idx) => (
            <article key={`${idx}-${item.q}`} className="animate-ball-arrive py-6 first:pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <p className="font-medium text-slate-400">“{item.q}”</p>
                {item.res.refused ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    Refused
                  </span>
                ) : (
                  <span
                    className={`inline-flex items-center gap-1.5 font-semibold ${
                      item.res.routerSource === 'ai' ? 'text-[#c6f135]' : 'text-sky-300'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.res.routerSource === 'ai'
                      ? 'AI routed · Verified data'
                      : item.res.routerSource === 'guard'
                        ? 'Safety guard · Verified data'
                        : 'Rule fallback · Verified data'}
                  </span>
                )}
              </div>

              <p className="mt-2.5 max-w-[72ch] text-base font-medium leading-relaxed text-white sm:text-lg">
                {item.res.answer}
              </p>

              {item.res.evidenceSeqs.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400">Cited balls:</span>
                  {item.res.evidenceSeqs.map((seq) => (
                    <button
                      key={seq}
                      type="button"
                      onClick={() => onJumpToSeq(seq)}
                      className="min-h-[32px] rounded-lg border border-white/12 bg-[#0f1622] px-2.5 font-mono text-[11px] text-[#c6f135] tabular-nums transition hover:border-[#c6f135]/50 hover:bg-[#c6f135]/10"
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
