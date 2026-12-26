import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '../../shared/cricket.ts';
import matchCelebrationBanner from '../assets/images/match_celebration_banner_1798267493764.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

interface LeaderboardPanelProps {
  matchId: string;
  currentUserId: string | null;
  dbReady: boolean;
  lastScoredTick: number;
}

export function LeaderboardPanel({
  matchId,
  currentUserId,
  dbReady,
  lastScoredTick,
}: LeaderboardPanelProps) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchLeaderboard = useCallback(async () => {
    if (!dbReady) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? 'Failed to load leaderboard.');
        return;
      }
      const data = (await res.json()) as { leaderboard: LeaderboardEntry[] };
      setEntries(Array.isArray(data.leaderboard) ? data.leaderboard : []);
      setHasLoaded(true);
    } catch {
      setError('Network error loading leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [dbReady, matchId]);

  useEffect(() => {
    void fetchLeaderboard();
  }, [fetchLeaderboard, lastScoredTick]);

  const { rankCounts, nameCounts, summaryNote } = useMemo(() => {
    const rCounts = new Map<number, number>();
    const nCounts = new Map<string, number>();
    for (const row of entries) {
      rCounts.set(row.rank, (rCounts.get(row.rank) ?? 0) + 1);
      nCounts.set(row.name, (nCounts.get(row.name) ?? 0) + 1);
    }
    const countLabel = `${entries.length} ${entries.length === 1 ? 'predictor' : 'predictors'}`;
    const leadersCount = rCounts.get(1) ?? 0;
    let note = countLabel;
    if (entries.length > 1 && leadersCount === entries.length) {
      note = `${countLabel} · All tied for 1st`;
    } else if (leadersCount > 1) {
      note = `${countLabel} · ${leadersCount}-way tie for 1st`;
    }
    return { rankCounts: rCounts, nameCounts: nCounts, summaryNote: note };
  }, [entries]);

  return (
    <div className="space-y-6">
      {/* Championship Standings Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-[#e3e6e0] bg-[#0b1220]">
        <ResilientPhoto
          src={matchCelebrationBanner}
          alt="Cricket team celebrating victory under floodlights"
          className="h-28 w-full object-cover object-[50%_38%] opacity-75 sm:h-34"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b1220]/90 via-[#0b1220]/60 to-[#0b1220]/30"
        />
        <div className="absolute inset-0 flex items-end justify-between gap-3 p-5 sm:p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#c6f135]">
              Prediction Table
            </p>
            <h2 className="mt-0.5 font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Leaderboard
            </h2>
          </div>
          {dbReady && (
            <button
              type="button"
              onClick={() => void fetchLeaderboard()}
              disabled={loading}
              className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/25 bg-[#0b1220]/70 px-3.5 text-xs font-semibold text-white backdrop-blur-sm transition hover:border-[#c6f135]/70 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {loading && hasLoaded ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>
      </div>

      {!dbReady ? (
        <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-16 text-center shadow-xs">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#e3e6e0] bg-[#f6f7f4]">
            <Trophy className="h-5 w-5 text-[#64748b]" aria-hidden="true" />
          </div>
          <p className="mt-4 text-base font-semibold text-[#0e1520]">Standings unavailable</p>
          <p className="mt-1 text-sm text-[#4b5563]">
            Prediction standings appear once the live match feed is connected.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#4b5563]">
            <p>Ranked by total points, then exact hits. Scored overs only.</p>
            {entries.length > 0 && (
              <p className="font-medium text-[#0e1520] tabular-nums">{summaryNote}</p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800"
            >
              {error}
            </div>
          )}

          {loading && !hasLoaded ? (
            <div
              aria-busy="true"
              aria-label="Loading leaderboard standings"
              className="overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs"
            >
              <div className="border-b border-[#e3e6e0] bg-[#f6f7f4] px-5 py-3.5">
                <div className="h-3 w-40 rounded bg-[#e3e6e0] animate-skeleton" />
              </div>
              <div className="divide-y divide-[#e3e6e0]">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center justify-between gap-4 px-5 py-5">
                    <div className="flex items-center gap-4">
                      <div className="h-7 w-9 rounded bg-[#ecefe8] animate-skeleton" />
                      <div className="space-y-1.5">
                        <div className="h-4 w-32 rounded bg-[#ecefe8] animate-skeleton" />
                        <div className="h-3 w-20 rounded bg-[#f1f3ee] animate-skeleton sm:hidden" />
                      </div>
                    </div>
                    <div className="h-7 w-12 rounded bg-[#ecefe8] animate-skeleton" />
                  </div>
                ))}
              </div>
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-16 text-center shadow-xs">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#3f6212]/20 bg-[#c6f135]/20">
                <Trophy className="h-5 w-5 text-[#3f6212]" aria-hidden="true" />
              </div>
              <p className="mt-4 text-base font-semibold text-[#0e1520]">No standings yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-[#4b5563]">
                Scores appear here once the first over with fan predictions finishes.
              </p>
            </div>
          ) : (
            <div
              className={`overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs transition-opacity ${
                loading ? 'opacity-70' : 'opacity-100'
              }`}
            >
              <table className="w-full text-left tabular-nums">
                <caption className="sr-only">Prediction leaderboard standings</caption>
                <thead className="border-b border-[#e3e6e0] bg-[#f6f7f4] text-xs uppercase tracking-wider text-[#64748b]">
                  <tr>
                    <th scope="col" className="w-20 py-3.5 pl-4 pr-2 font-semibold sm:w-24 sm:pl-6">
                      Pos
                    </th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">
                      Predictor
                    </th>
                    <th scope="col" className="hidden px-3 py-3.5 text-right font-semibold sm:table-cell">
                      Exact
                    </th>
                    <th scope="col" className="hidden px-3 py-3.5 text-right font-semibold sm:table-cell">
                      Overs
                    </th>
                    <th scope="col" className="py-3.5 pl-3 pr-4 text-right font-semibold sm:pr-6">
                      Points
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3e6e0]">
                  {entries.map((row) => {
                    const isMe = currentUserId !== null && row.userId === currentUserId;
                    const isTied = (rankCounts.get(row.rank) ?? 0) > 1;
                    const hasDuplicateName = (nameCounts.get(row.name) ?? 0) > 1;
                    const isFirst = row.rank === 1;
                    const isSecond = row.rank === 2;
                    const isThird = row.rank === 3;

                    const rowSurface = isFirst
                      ? 'bg-[#f4fbe0]'
                      : isMe
                        ? 'bg-[#f6f7f4]'
                        : isSecond
                          ? 'bg-slate-50/70'
                          : isThird
                            ? 'bg-amber-50/50'
                            : 'hover:bg-[#f6f7f4]';

                    const rankColor = isFirst
                      ? 'text-[#3f6212]'
                      : isSecond
                        ? 'text-[#475569]'
                        : isThird
                          ? 'text-[#b45309]'
                          : 'text-[#64748b]';

                    const shortTag = row.userId.slice(0, 4);

                    return (
                      <tr key={row.userId} className={`transition ${rowSurface}`}>
                        <td className="py-4 pl-4 pr-2 sm:py-5 sm:pl-6">
                          <div className="flex items-center gap-2">
                            <span
                              aria-label={isTied ? `Tied for rank ${row.rank}` : `Rank ${row.rank}`}
                              className={`font-display text-2xl font-extrabold leading-none sm:text-3xl ${rankColor}`}
                            >
                              {row.rank}
                            </span>
                            {isFirst && (
                              <Trophy className="hidden h-4 w-4 shrink-0 text-[#b45309] sm:block" aria-hidden="true" />
                            )}
                          </div>
                          {isTied && (
                            <span className="mt-0.5 block text-xs font-medium text-[#64748b]">
                              Tied
                            </span>
                          )}
                        </td>

                        <td className="min-w-0 px-3 py-4 sm:py-5">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="break-words text-sm font-semibold text-[#0e1520] sm:text-base">
                              {row.name}
                            </span>
                            {isMe && (
                              <span className="text-xs font-bold text-[#3f6212]">You</span>
                            )}
                            {hasDuplicateName && (
                              <span
                                title={`Account ID starts with ${shortTag}`}
                                className="font-mono text-xs text-[#64748b]"
                              >
                                #{shortTag}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-[#64748b] sm:hidden">
                            {row.exactHits} exact · {row.scoredCount} {row.scoredCount === 1 ? 'over' : 'overs'}
                          </p>
                        </td>

                        <td className="hidden px-3 py-5 text-right font-mono text-sm text-[#4b5563] sm:table-cell">
                          {row.exactHits}
                        </td>

                        <td className="hidden px-3 py-5 text-right font-mono text-sm text-[#64748b] sm:table-cell">
                          {row.scoredCount}
                        </td>

                        <td className="py-4 pl-3 pr-4 text-right sm:py-5 sm:pr-6">
                          <span
                            className={`font-display text-2xl font-extrabold leading-none sm:text-3xl ${
                              isFirst ? 'text-[#3f6212]' : 'text-[#0e1520]'
                            }`}
                          >
                            {row.points}
                          </span>
                          <span className="ml-1 text-xs font-medium text-[#64748b]">pts</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
