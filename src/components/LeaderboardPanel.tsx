import { useCallback, useEffect, useState } from 'react';
import { Award, RefreshCw } from 'lucide-react';
import type { LeaderboardEntry } from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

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
      setEntries(data.leaderboard ?? []);
    } catch {
      setError('Network error loading leaderboard.');
    } finally {
      setLoading(false);
    }
  }, [dbReady, matchId]);

  useEffect(() => {
    void fetchLeaderboard();
  }, [fetchLeaderboard, lastScoredTick]);

  if (!dbReady) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Tournament standings appear once the live match feed is connected.
      </div>
    );
  }

  const topThree = entries.slice(0, 3);

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-400">
          Ranked by total points, then exact hits. Scored overs only.
        </p>
        <button
          type="button"
          onClick={() => void fetchLeaderboard()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/[0.04] px-3.5 text-xs font-semibold text-white transition hover:border-white/30 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs font-medium text-rose-200"
        >
          {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 rounded-xl bg-white/[0.05] animate-skeleton" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-400">
          No scored predictions yet. Lock a pick in Predict before the next over starts.
        </div>
      ) : (
        <>
          {/* Tournament Top-3 Podium Highlight (strictly real entries only) */}
          {topThree.length > 0 && (
            <div className="grid gap-4 md:grid-cols-3">
              {topThree.map((row) => {
                const isFirst = row.rank === 1;
                const isSecond = row.rank === 2;
                const isMe = currentUserId !== null && row.userId === currentUserId;
                return (
                  <div
                    key={row.userId}
                    className={`relative overflow-hidden rounded-2xl border p-6 tabular-nums ${
                      isFirst
                        ? 'border-[#c6f135]/50 bg-gradient-to-br from-[#c6f135]/16 via-[#0f1622] to-[#0a1019]'
                        : isSecond
                          ? 'border-white/20 bg-gradient-to-br from-white/[0.08] via-[#0f1622] to-[#0a1019]'
                          : 'border-amber-400/35 bg-gradient-to-br from-amber-400/[0.12] via-[#0f1622] to-[#0a1019]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`font-display text-5xl font-extrabold leading-none ${
                          isFirst
                            ? 'text-[#c6f135]'
                            : isSecond
                              ? 'text-white'
                              : 'text-amber-300'
                        }`}
                      >
                        #{row.rank}
                      </span>
                      {isFirst && (
                        <Award className="h-6 w-6 text-[#c6f135]" aria-hidden="true" />
                      )}
                    </div>
                    <div className="mt-4 flex items-baseline gap-2">
                      <p className="truncate text-lg font-bold text-white">{row.name}</p>
                      {isMe && (
                        <span className="shrink-0 text-xs font-semibold text-[#c6f135]">You</span>
                      )}
                    </div>
                    <div className="mt-4 flex items-baseline justify-between border-t border-white/10 pt-3">
                      <span className="text-xs text-slate-400">
                        {row.exactHits} exact · {row.scoredCount} overs
                      </span>
                      <span className="font-display text-3xl font-extrabold leading-none text-white">
                        {row.points}
                        <span className="ml-1 font-sans text-xs font-medium text-slate-400">
                          pts
                        </span>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Full Standings Ledger */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[380px] text-left text-xs tabular-nums">
              <caption className="sr-only">Full prediction leaderboard standings</caption>
              <thead className="border-b border-white/15 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th scope="col" className="py-3 pr-4 font-semibold">Pos</th>
                  <th scope="col" className="px-3 py-3 font-semibold">Predictor</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">Exact</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">Overs</th>
                  <th scope="col" className="py-3 pl-3 text-right font-semibold">Points</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {entries.map((row) => {
                  const isMe = currentUserId !== null && row.userId === currentUserId;
                  const rankColor =
                    row.rank === 1
                      ? 'text-[#c6f135]'
                      : row.rank === 2
                        ? 'text-white'
                        : row.rank === 3
                          ? 'text-amber-300'
                          : 'text-slate-400';
                  return (
                    <tr
                      key={row.userId}
                      className={`transition ${
                        isMe ? 'bg-[#c6f135]/[0.08]' : 'hover:bg-white/[0.025]'
                      }`}
                    >
                      <td className={`py-4 pr-4 font-display text-2xl font-extrabold ${rankColor}`}>
                        #{row.rank}
                      </td>
                      <td className="px-3 py-4">
                        <span className="text-sm font-semibold text-white">{row.name}</span>
                        {isMe && (
                          <span className="ml-2 text-xs font-semibold text-[#c6f135]">You</span>
                        )}
                      </td>
                      <td className="px-3 py-4 text-right font-mono text-sm text-slate-300">
                        {row.exactHits}
                      </td>
                      <td className="px-3 py-4 text-right font-mono text-sm text-slate-400">
                        {row.scoredCount}
                      </td>
                      <td className="py-4 pl-3 text-right font-display text-2xl font-extrabold text-white">
                        {row.points}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
