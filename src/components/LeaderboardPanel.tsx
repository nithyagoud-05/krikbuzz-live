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
      <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-10 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to view ranked prediction standings.
      </div>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl border border-slate-800 bg-[#121a23]">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Trophy className="h-4 w-4 text-amber-400" />
            Prediction Leaderboard
          </h2>
          <p className="text-[11px] text-slate-400">
            Ranked by points, then exact hits, then user ID. Summed from scored overs only.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchLeaderboard()}
          disabled={loading}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div role="alert" className="border-b border-slate-800 bg-red-500/10 px-4 py-3 text-xs text-red-300">
          {error}
        </div>
      )}

      {entries.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-slate-400">
          {loading
            ? 'Loading standings...'
            : 'No scored predictions yet. Place a prediction before the next over starts!'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <caption className="sr-only">Prediction leaderboard standings</caption>
            <thead className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">Rank</th>
                <th scope="col" className="px-2 py-2.5 font-medium">Fan</th>
                <th scope="col" className="px-2 py-2.5 text-right font-medium">Exact</th>
                <th scope="col" className="px-2 py-2.5 text-right font-medium">Scored</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {entries.map((row) => {
                const isMe = currentUserId !== null && row.userId === currentUserId;
                return (
                  <tr
                    key={row.userId}
                    className={isMe ? 'bg-emerald-500/10' : 'hover:bg-slate-800/25'}
                  >
                    <td className="px-4 py-3 font-semibold text-slate-300">#{row.rank}</td>
                    <td className="px-2 py-3 font-medium text-white">
                      {row.name}
                      {isMe && (
                        <span className="ml-2 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          You
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-3 text-right text-slate-300">{row.exactHits}</td>
                    <td className="px-2 py-3 text-right text-slate-400">{row.scoredCount}</td>
                    <td className="px-4 py-3 text-right text-sm font-bold text-amber-300">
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
