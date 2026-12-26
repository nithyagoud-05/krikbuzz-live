import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Lock, LogIn, RefreshCw } from 'lucide-react';
import type {
  OverStatusItem,
  PredictionBucket,
  PredictionSummary,
} from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

interface PredictPanelProps {
  matchId: string;
  token: string | null;
  isAuthenticated: boolean;
  authStatus: 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable';
  authRestoreError: string | null;
  dbReady: boolean;
  lastScoredTick: number;
  currentRunId: string | null;
  onRequestSignIn: () => void;
  onRetrySession: () => void;
  onUnauthorized: () => void;
}

interface OversResponse {
  runId: string;
  maxOvers: number;
  currentInnings: 1 | 2;
  matchStatus: 'live' | 'innings_break' | 'completed';
  overs: OverStatusItem[];
}

const BUCKETS: {
  value: PredictionBucket;
  label: string;
  title: string;
  hint: string;
}[] = [
  { value: '0-5', label: '0–5', title: 'Tight Over', hint: 'Dot pressure or a key wicket' },
  { value: '6-10', label: '6–10', title: 'Balanced Over', hint: 'Smart rotation and one boundary' },
  { value: '11+', label: '11+', title: 'Big Over', hint: 'Power hitting and boundaries' },
];

export function PredictPanel({
  matchId,
  token,
  isAuthenticated,
  authStatus,
  authRestoreError,
  dbReady,
  lastScoredTick,
  currentRunId,
  onRequestSignIn,
  onRetrySession,
  onUnauthorized,
}: PredictPanelProps) {
  const [oversState, setOversState] = useState<OversResponse | null>(null);
  const [myPredictions, setMyPredictions] = useState<PredictionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(1);
  const [selectedOver, setSelectedOver] = useState<number>(2);
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const fetchData = useCallback(async () => {
    if (!dbReady) return;
    setLoading(true);
    setError(null);
    try {
      const oversRes = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/overs`);
      if (oversRes.ok) {
        const data = (await oversRes.json()) as OversResponse;
        setOversState(data);
      } else {
        const body = (await oversRes.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? 'Could not load over statuses.');
      }

      if (isAuthenticated) {
        const predRes = await apiFetch(
          `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
          token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
        );
        if (predRes.status === 401) {
          setMyPredictions([]);
          onUnauthorized();
          return;
        }
        if (predRes.ok) {
          const data = (await predRes.json()) as { predictions: PredictionSummary[] };
          setMyPredictions(data.predictions);
        }
      } else {
        setMyPredictions([]);
      }
    } catch {
      setError('Network error loading predictions.');
    } finally {
      setLoading(false);
    }
  }, [dbReady, isAuthenticated, matchId, onUnauthorized, token]);

  useEffect(() => {
    void fetchData();
  }, [fetchData, lastScoredTick, currentRunId]);

  const overStatusMap = useMemo(() => {
    const map = new Map<string, OverStatusItem>();
    for (const item of oversState?.overs ?? []) {
      map.set(`${item.innings}:${item.over}`, item);
    }
    return map;
  }, [oversState]);

  const myRunPredMap = useMemo(() => {
    const map = new Map<string, PredictionSummary>();
    const activeRun = oversState?.runId;
    for (const p of myPredictions) {
      if (p.runId === activeRun) {
        map.set(`${p.innings}:${p.over}`, p);
      }
    }
    return map;
  }, [myPredictions, oversState?.runId]);

  // Suggest the next open over automatically when the run changes.
  useEffect(() => {
    if (!oversState) return;
    for (const inn of [oversState.currentInnings, 2] as (1 | 2)[]) {
      if (inn < oversState.currentInnings) continue;
      for (let ov = 1; ov <= oversState.maxOvers; ov += 1) {
        const st = overStatusMap.get(`${inn}:${ov}`);
        if (!st || st.status === 'open') {
          setSelectedInnings(inn);
          setSelectedOver(ov);
          return;
        }
      }
    }
  }, [oversState?.runId, oversState?.currentInnings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      if (authStatus === 'unavailable') onRetrySession();
      else if (authStatus !== 'checking') onRequestSignIn();
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          innings: selectedInnings,
          over: selectedOver,
          bucket: selectedBucket,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        setFeedback({ kind: 'err', text: data.error ?? `Rejected (${res.status})` });
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Locked in ${selectedBucket} runs for Innings ${selectedInnings}, Over ${selectedOver}.`,
      });
      await fetchData();
    } catch {
      setFeedback({ kind: 'err', text: 'Network error submitting prediction.' });
    } finally {
      setSubmitting(false);
    }
  };

  if (!dbReady) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Predictions open automatically when the live match database is connected.
      </div>
    );
  }

  const maxOvers = oversState?.maxOvers ?? 5;
  const activeSlotStatus = overStatusMap.get(`${selectedInnings}:${selectedOver}`)?.status ?? 'open';
  const alreadyPredicted = myRunPredMap.get(`${selectedInnings}:${selectedOver}`);

  return (
    <div className="grid gap-12 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:items-start">
      {/* Left: Engaging Broadcast Predictor */}
      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Scoring Rules Strip + Refresh */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-300">
            <span>
              Exact pick <strong className="font-mono text-[#c6f135]">+10 pts</strong>
            </span>
            <span aria-hidden="true" className="text-white/20">·</span>
            <span>
              Adjacent <strong className="font-mono text-amber-300">+3 pts</strong>
            </span>
            <span aria-hidden="true" className="text-white/20">·</span>
            <span className="text-xs text-slate-400">Locks on first ball (incl. extras)</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/[0.04] px-3 text-xs font-semibold text-slate-200 transition hover:border-white/30 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {error && (
          <p role="alert" className="text-xs font-medium text-rose-300">
            {error}
          </p>
        )}

        {/* Innings underline toggle */}
        <div className="flex items-center gap-6 border-b border-white/[0.09]">
          {([1, 2] as const).map((inn) => {
            const disabled = oversState ? inn < oversState.currentInnings : false;
            const active = selectedInnings === inn;
            return (
              <button
                key={inn}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => setSelectedInnings(inn)}
                className={`relative min-h-[44px] whitespace-nowrap pb-2 font-display text-xl font-bold tracking-wide transition ${
                  active ? 'text-white' : 'text-slate-500 hover:text-slate-200'
                } disabled:opacity-35`}
              >
                Innings {inn}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#c6f135]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Bold Over Track Selector */}
        <div>
          <span className="mb-3 block text-xs font-semibold uppercase tracking-wider text-slate-400">
            Choose an over
          </span>
          <div className="grid grid-cols-5 gap-2 sm:gap-3">
            {Array.from({ length: maxOvers }, (_, idx) => idx + 1).map((ov) => {
              const st = overStatusMap.get(`${selectedInnings}:${ov}`);
              const pred = myRunPredMap.get(`${selectedInnings}:${ov}`);
              const isSelected = selectedOver === ov;
              const locked = st && st.status !== 'open';

              return (
                <button
                  key={ov}
                  type="button"
                  aria-pressed={isSelected}
                  aria-label={`Over ${ov}, ${st?.status ?? 'open'}`}
                  onClick={() => setSelectedOver(ov)}
                  className={`flex min-h-[78px] min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-1 py-2.5 tabular-nums transition ${
                    isSelected
                      ? 'border-[#c6f135] bg-[#c6f135]/14 text-white'
                      : locked
                        ? 'border-white/[0.06] bg-white/[0.02] text-slate-500 hover:border-white/15'
                        : 'border-white/10 bg-[#0f1622] text-slate-200 hover:border-white/25'
                  }`}
                >
                  <span className="font-display text-lg font-extrabold leading-none sm:text-2xl">
                    Ov {ov}
                  </span>
                  <span className="flex max-w-full items-center gap-1 text-[10px] font-semibold">
                    {st?.status === 'scored' ? (
                      <span className="font-mono text-emerald-300">{st.runs}r</span>
                    ) : st?.status === 'locked' ? (
                      <>
                        <Lock className="h-3 w-3 shrink-0 text-amber-300" aria-hidden="true" />
                        <span className="truncate text-amber-200">Locked</span>
                      </>
                    ) : pred ? (
                      <span className="truncate font-mono text-[#c6f135]">{pred.bucket}</span>
                    ) : (
                      <>
                        <Clock className="h-3 w-3 shrink-0 text-[#c6f135]" aria-hidden="true" />
                        <span className="truncate text-slate-300">Open</span>
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Dramatic Run-Bucket Selection Tiles */}
        <div>
          <span className="mb-3 block text-xs font-semibold uppercase tracking-wider text-slate-400">
            Projected runs in Over {selectedOver}
          </span>
          <div className="grid gap-3 sm:grid-cols-3">
            {BUCKETS.map((b) => {
              const active = selectedBucket === b.value;
              return (
                <button
                  key={b.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedBucket(b.value)}
                  className={`flex min-h-[120px] flex-col items-start justify-between rounded-2xl border p-5 text-left transition ${
                    active
                      ? 'border-[#c6f135] bg-gradient-to-br from-[#c6f135]/20 via-[#c6f135]/8 to-transparent text-white'
                      : 'border-white/10 bg-[#0f1622] text-slate-200 hover:border-white/25'
                  }`}
                >
                  <span
                    className={`text-xs font-semibold uppercase tracking-wider ${
                      active ? 'text-[#c6f135]' : 'text-slate-400'
                    }`}
                  >
                    {b.title}
                  </span>
                  <div className="mt-2 font-display text-5xl font-extrabold leading-none tabular-nums">
                    {b.label}
                  </div>
                  <span className="mt-2 text-xs text-slate-400">{b.hint}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Action Row */}
        <div className="flex flex-wrap items-center gap-4">
          {!isAuthenticated ? (
            authStatus === 'checking' ? (
              <div className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-6 text-sm font-medium text-slate-300">
                <RefreshCw className="h-4 w-4 animate-spin text-[#c6f135]" aria-hidden="true" />
                Checking session...
              </div>
            ) : authStatus === 'unavailable' ? (
              <button
                type="button"
                onClick={onRetrySession}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-400/10 px-6 text-sm font-semibold text-amber-100 transition hover:bg-amber-400/20"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                Retry session check
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#c6f135] px-7 text-sm font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.99]"
              >
                <LogIn className="h-4 w-4" aria-hidden="true" />
                Sign in to lock pick
              </button>
            )
          ) : (
            <button
              type="submit"
              disabled={submitting || activeSlotStatus !== 'open' || Boolean(alreadyPredicted)}
              className="min-h-[48px] rounded-xl bg-[#c6f135] px-7 text-sm font-bold text-[#080c13] transition hover:bg-[#d6f85c] active:scale-[0.99] disabled:bg-white/[0.08] disabled:text-slate-400"
            >
              {submitting
                ? 'Locking pick...'
                : alreadyPredicted
                  ? `Predicted: ${alreadyPredicted.bucket} runs`
                  : activeSlotStatus === 'scored'
                    ? 'Over already scored'
                    : activeSlotStatus === 'locked'
                      ? 'Over is locked'
                      : `Lock ${selectedBucket} runs · Inn ${selectedInnings} Ov ${selectedOver}`}
            </button>
          )}
          {alreadyPredicted && (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#c6f135]">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Saved for scoring
            </span>
          )}
        </div>

        {feedback && (
          <p
            role={feedback.kind === 'err' ? 'alert' : 'status'}
            className={`text-sm font-medium ${
              feedback.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </form>

      {/* Right: Open Hairline Prediction History Ledger */}
      <aside className="border-t border-white/[0.08] pt-8 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0">
        <div className="flex items-baseline justify-between border-b border-white/15 pb-3">
          <h3 className="font-display text-2xl font-extrabold tracking-wide text-white">
            Your Picks
          </h3>
          {isAuthenticated && myPredictions.length > 0 && (
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {myPredictions.length} total
            </span>
          )}
        </div>
        {!isAuthenticated ? (
          authStatus === 'checking' ? (
            <p className="py-10 text-sm text-slate-400">Checking your saved picks...</p>
          ) : authStatus === 'unavailable' ? (
            <div className="space-y-3 py-10">
              <p className="text-sm text-amber-100">
                {authRestoreError ?? 'Could not verify your session right now.'}
              </p>
              <button
                type="button"
                onClick={onRetrySession}
                className="text-xs font-semibold text-amber-200 underline underline-offset-4 hover:text-amber-100"
              >
                Retry session check
              </button>
            </div>
          ) : (
            <div className="space-y-3 py-10">
              <p className="text-sm text-slate-400">
                Sign in to track your over picks, exact hits, and live points.
              </p>
              <button
                type="button"
                onClick={onRequestSignIn}
                className="text-xs font-semibold text-[#c6f135] underline underline-offset-4 hover:text-[#d8fa68]"
              >
                Open account panel
              </button>
            </div>
          )
        ) : myPredictions.length === 0 ? (
          <p className="py-10 text-sm text-slate-400">
            No predictions locked yet. Choose an open over on the left to start scoring.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.07]">
            {myPredictions.map((p) => (
              <li
                key={`${p.runId}:${p.innings}:${p.over}`}
                className="flex items-center justify-between gap-3 py-4 text-xs tabular-nums"
              >
                <div className="min-w-0">
                  <div className="font-display text-xl font-bold text-white">
                    Inn {p.innings}, Over {p.over}
                  </div>
                  <div className="mt-0.5 text-slate-400">
                    Pick <span className="font-mono font-semibold text-slate-100">{p.bucket}</span>
                    {p.actualRuns !== null && p.actualRuns !== undefined && (
                      <>
                        <span aria-hidden="true" className="mx-1.5 text-white/20">·</span>
                        <span>
                          Actual{' '}
                          <span className="font-mono text-white">
                            {p.actualRuns} ({p.actualBucket})
                          </span>
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right font-mono text-xs font-bold">
                  {p.points === null ? (
                    <span className="text-slate-400">Pending</span>
                  ) : p.points === 10 ? (
                    <span className="text-[#c6f135]">+10 Exact</span>
                  ) : p.points === 3 ? (
                    <span className="text-amber-300">+3 Close</span>
                  ) : (
                    <span className="text-slate-500">0 pts</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}
