import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { InningsSummaryResponse } from '../../shared/cricket.ts';
import matchCelebrationBanner from '../assets/images/match_celebration_banner_1798267493764.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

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

  const sourceLabel =
    summary?.narrativeSource === 'ai_generated'
      ? 'AI wording'
      : summary?.narrativeSource === 'ai_cached'
        ? 'AI cached'
        : 'Template fallback';

  const sourceColor =
    summary?.narrativeSource === 'ai_generated'
      ? 'text-[#3f6212]'
      : summary?.narrativeSource === 'ai_cached'
        ? 'text-sky-700'
        : 'text-[#64748b]';

  return (
    <section className="overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs">
      {/* Compact celebratory strip */}
      <div className="relative h-20 overflow-hidden bg-[#0b1220] sm:h-24">
        <ResilientPhoto
          src={matchCelebrationBanner}
          alt="Cricket team celebrating a highlight moment under floodlights"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[50%_38%] opacity-75 select-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b1220]/90 via-[#0b1220]/60 to-[#0b1220]/35"
        />
        <div className="relative flex h-full items-center justify-between gap-3 px-5 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <Sparkles className="h-4 w-4 shrink-0 text-[#c6f135]" aria-hidden="true" />
            <h3 className="font-display text-2xl font-extrabold tracking-wide text-white">
              Innings {innings} Report
            </h3>
            {summary && !summary.unavailable && !summary.completed && (
              <span className="text-xs font-semibold text-amber-300">· In progress</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/25 bg-[#0b1220]/65 px-3 text-xs font-semibold text-white backdrop-blur-sm transition hover:border-[#c6f135]/70 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Update
          </button>
        </div>
      </div>

      <div className="p-5 sm:p-6">
        {summary && !summary.unavailable && (
          <p className={`mb-2 text-xs font-semibold ${sourceColor}`}>{sourceLabel}</p>
        )}

        {error && (
          <p role="alert" className="text-xs font-medium text-rose-700">
            {error}
          </p>
        )}

        {loading && !summary ? (
          <div className="space-y-2.5 py-2">
            <div className="h-4 w-4/5 rounded bg-[#ecefe8] animate-skeleton" />
            <div className="h-4 w-3/5 rounded bg-[#ecefe8] animate-skeleton" />
          </div>
        ) : summary?.unavailable ? (
          <p className="text-sm text-[#4b5563]">
            {summary.reason ?? `Innings ${innings} has not started yet.`}
          </p>
        ) : summary && summary.stats ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-start">
            <div className="space-y-4">
              <p className="max-w-[68ch] text-sm leading-relaxed text-[#0e1520] sm:text-base">
                {summary.narrative}
              </p>

              {summary.highlights.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-[#64748b]">Key moments:</span>
                  {summary.highlights.map((h) => (
                    <button
                      key={`${h.kind}:${h.seq}`}
                      type="button"
                      onClick={() => onJumpToSeq(h.seq)}
                      className="min-h-[34px] rounded-lg border border-[#e3e6e0] bg-[#f6f7f4] px-3 text-[#0e1520] transition hover:border-[#3f6212]/45 hover:bg-[#ecefe8]"
                    >
                      <span className="font-mono text-xs font-semibold text-[#3f6212]">#{h.seq}</span>{' '}
                      {h.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[#e3e6e0] pt-4 tabular-nums lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
              <div>
                <dt className="text-xs font-medium uppercase tracking-wider text-[#64748b]">Total</dt>
                <dd className="mt-0.5 font-display text-2xl font-extrabold text-[#0e1520]">
                  {summary.stats.runs}/{summary.stats.wickets}{' '}
                  <span className="font-mono text-xs font-medium text-[#4b5563]">
                    ({summary.stats.overs})
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wider text-[#64748b]">Run Rate</dt>
                <dd className="mt-0.5 font-display text-2xl font-extrabold text-[#0e1520]">
                  {summary.stats.runRate.toFixed(2)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium uppercase tracking-wider text-[#64748b]">Top Batter</dt>
                <dd className="mt-0.5 truncate text-sm font-semibold text-[#3f6212]">
                  {summary.stats.topBatter
                    ? `${summary.stats.topBatter.name} (${summary.stats.topBatter.runs})`
                    : '—'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium uppercase tracking-wider text-[#64748b]">Best Bowler</dt>
                <dd className="mt-0.5 truncate text-sm font-semibold text-[#b45309]">
                  {summary.stats.bestBowler
                    ? `${summary.stats.bestBowler.name} (${summary.stats.bestBowler.wickets}/${summary.stats.bestBowler.runsConceded})`
                    : '—'}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </div>
    </section>
  );
}
