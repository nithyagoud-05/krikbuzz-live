import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { InningsSummaryResponse } from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

interface SummaryCardProps {
  matchId: string;
  innings: 1 | 2;
  dbReady: boolean;
  onJumpToSeq: (seq: number) => void;
}

export function SummaryCard({ matchId, innings, dbReady, onJumpToSeq }: SummaryCardProps) {
  const [summary, setSummary] = useState<InningsSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    if (!dbReady) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(
        `/api/matches/${encodeURIComponent(matchId)}/summary?innings=${innings}`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? 'Could not load innings summary.');
        return;
      }
      const data = (await res.json()) as InningsSummaryResponse;
      setSummary(data);
    } catch {
      setError('Network error loading innings summary.');
    } finally {
      setLoading(false);
    }
  }, [dbReady, innings, matchId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  if (!dbReady) return null;

  return (
    <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-400" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Innings {innings} Summary
          </h3>
          {summary && !summary.unavailable && (
            <span
              className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                summary.narrativeSource === 'ai_generated' || summary.narrativeSource === 'ai_cached'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-600 bg-slate-800 text-slate-300'
              }`}
            >
              {summary.narrativeSource === 'ai_generated'
                ? 'AI wording'
                : summary.narrativeSource === 'ai_cached'
                  ? 'AI cached'
                  : 'Template fallback'}
            </span>
          )}
          {summary && !summary.unavailable && !summary.completed && (
            <span className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              In progress
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadSummary()}
          disabled={loading}
          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          Update
        </button>
      </div>

      {error && <p className="mt-2.5 text-xs text-red-300">{error}</p>}

      {summary?.unavailable ? (
        <p className="mt-2.5 text-xs text-slate-400">
          {summary.reason ?? `Innings ${innings} has not started yet.`}
        </p>
      ) : summary && summary.stats ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-slate-100">{summary.narrative}</p>

          <div className="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-2">
              <div className="text-[10px] text-slate-400">Total</div>
              <div className="font-semibold text-white">
                {summary.stats.runs}/{summary.stats.wickets} ({summary.stats.overs})
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-2">
              <div className="text-[10px] text-slate-400">Run Rate</div>
              <div className="font-semibold text-white">{summary.stats.runRate.toFixed(2)}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-2">
              <div className="text-[10px] text-slate-400">Top Batter</div>
              <div className="truncate font-semibold text-emerald-300">
                {summary.stats.topBatter
                  ? `${summary.stats.topBatter.name} (${summary.stats.topBatter.runs})`
                  : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-2">
              <div className="text-[10px] text-slate-400">Best Bowler</div>
              <div className="truncate font-semibold text-amber-300">
                {summary.stats.bestBowler
                  ? `${summary.stats.bestBowler.name} (${summary.stats.bestBowler.wickets}/${summary.stats.bestBowler.runsConceded})`
                  : '—'}
              </div>
            </div>
          </div>

          {summary.highlights.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-400">Highlights:</span>
              {summary.highlights.map((h) => (
                <button
                  key={`${h.kind}:${h.seq}`}
                  type="button"
                  onClick={() => onJumpToSeq(h.seq)}
                  className="rounded border border-slate-700 bg-[#0b1117] px-2 py-1 text-slate-200 hover:border-emerald-500/50 hover:text-white"
                >
                  <span className="font-mono text-[10px] text-emerald-400">#{h.seq}</span> {h.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
