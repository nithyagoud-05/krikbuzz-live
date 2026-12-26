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
      <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-16 text-center text-sm text-[#4b5563]">
        Match Desk activates once the live match database is connected.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Grounded Match Desk Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-[#e3e6e0] bg-[#0b1220]">
        <ResilientPhoto
          src={stadiumBackdrop}
          alt="Cricket stadium under floodlights at night"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-45 select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b1220]/94 via-[#0b1220]/82 to-[#0b1220]/65"
        />
        <div className="relative p-5 sm:p-7">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#c6f135]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Current Match Data Only</span>
            </div>
            <h2 className="mt-1 font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Ask This Match
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-200">
              Every run, wicket, and cited delivery comes straight from the live stored match balls. Historical or career stats are declined instead of guessed.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex max-w-3xl items-center gap-2.5">
            <input
              type="text"
              maxLength={240}
              aria-label="Ask a factual question about this match"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about score, overs, extras, players in this match..."
              className="min-h-[48px] min-w-0 flex-1 rounded-xl border border-white/20 bg-white px-4 text-sm text-[#0e1520] placeholder-[#64748b] transition focus:border-[#c6f135] focus:outline-none sm:text-base"
            />
            <button
              type="submit"
              disabled={asking || question.trim().length < 3}
              aria-label="Submit question"
              className="inline-flex min-h-[48px] min-w-[48px] items-center justify-center gap-2 rounded-xl bg-[#c6f135] px-5 text-sm font-bold text-[#0e1520] transition hover:bg-[#b8e61e] active:scale-[0.98] disabled:bg-white/20 disabled:text-slate-300"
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
                className="min-h-[36px] rounded-lg border border-white/20 bg-[#0b1220]/70 px-3 text-xs font-medium text-white backdrop-blur-sm transition hover:border-[#c6f135]/70 disabled:opacity-50"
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

      {/* Bright Editorial Answer Cards */}
      {history.length === 0 ? (
        <div className="rounded-2xl border border-[#e3e6e0] bg-white py-12 text-center shadow-xs">
          <HelpCircle className="mx-auto h-6 w-6 text-[#64748b]" aria-hidden="true" />
          <p className="mt-2 text-sm text-[#4b5563]">
            Select a quick question above or type your own factual match query.
          </p>
        </div>
      ) : (
        <div className="space-y-4" aria-live="polite" aria-label="Match answers">
          {history.map((item, idx) => (
            <article
              key={`${idx}-${item.q}`}
              className={`animate-ball-arrive rounded-2xl border p-5 shadow-xs sm:p-6 ${
                item.res.refused
                  ? 'border-amber-200 bg-amber-50/70'
                  : 'border-[#e3e6e0] bg-white'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <p className="font-medium text-[#4b5563]">“{item.q}”</p>
                {item.res.refused ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#92400e]">
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.res.routerSource === 'guard'
                      ? 'Out of scope · Not guessed'
                      : 'No verified data'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#3f6212]">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.res.routerSource === 'ai'
                      ? 'Verified live match data'
                      : 'Verified live match data · Rule router'}
                  </span>
                )}
              </div>

              <p className="mt-2.5 max-w-[72ch] text-base font-medium leading-relaxed text-[#0e1520] sm:text-lg">
                {item.res.answer}
              </p>

              {item.res.evidenceSeqs.length > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-[#64748b]">Cited balls:</span>
                  {item.res.evidenceSeqs.map((seq) => (
                    <button
                      key={seq}
                      type="button"
                      onClick={() => onJumpToSeq(seq)}
                      className="min-h-[32px] rounded-lg border border-[#e3e6e0] bg-[#f6f7f4] px-2.5 font-mono text-xs font-semibold text-[#3f6212] tabular-nums transition hover:border-[#3f6212]/45 hover:bg-[#f4fbe0]"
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
