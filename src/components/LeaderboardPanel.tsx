import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trophy } from 'lucide-react';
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
      <div className="kb-surface rounded-2xl px-5 py-12 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to view ranked prediction standings.
      </div>
    );
  }

  return (
    <section className="kb-surface overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 font-display text-xl font-bold tracking-wide text-white">
            <Trophy className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
            Leaderboard
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Ranked by points, then exact hits. Scored overs only.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchLeaderboard()}
          disabled={loading}
          className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/[0.08] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="border-b border-white/[0.08] bg-rose-500/10 px-5 py-3 text-xs font-medium text-rose-200"
        >
          {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-lg bg-white/[0.05] animate-skeleton" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="px-5 py-12 text-center text-sm text-slate-400">
          No scored predictions yet. Lock a pick before the next over starts.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[360px] text-left text-xs tabular-nums">
            <caption className="sr-only">Prediction leaderboard standings</caption>
            <thead className="border-b border-white/[0.06] text-[11px] text-slate-500">
              <tr>
                <th scope="col" className="px-5 py-2.5 font-medium">Rank</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Fan</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">Exact</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">Overs</th>
                <th scope="col" className="px-5 py-2.5 text-right font-medium">Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {entries.map((row) => {
                const isMe = currentUserId !== null && row.userId === currentUserId;
                const rankColor =
                  row.rank === 1
                    ? 'text-[#c6f135]'
                    : row.rank === 2
                      ? 'text-slate-100'
                      : row.rank === 3
                        ? 'text-amber-300'
                        : 'text-slate-500';
                return (
                  <tr
                    key={row.userId}
                    className={`transition ${
                      isMe ? 'bg-[#c6f135]/[0.08]' : 'hover:bg-white/[0.025]'
                    }`}
                  >
                    <td className={`px-5 py-3.5 font-display text-lg font-extrabold ${rankColor}`}>
                      #{row.rank}
                    </td>
                    <td className="px-3 py-3.5">
                      <span className="text-sm font-semibold text-white">{row.name}</span>
                      {isMe && (
                        <span className="ml-2 text-[11px] font-semibold text-[#c6f135]">
                          You
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3.5 text-right font-mono text-slate-300">
                      {row.exactHits}
                    </td>
                    <td className="px-3 py-3.5 text-right font-mono text-slate-400">
                      {row.scoredCount}
                    </td>
                    <td className="px-5 py-3.5 text-right font-display text-xl font-bold text-white">
                      {row.points}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
