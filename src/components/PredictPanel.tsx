import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Lock, RefreshCw, Target } from 'lucide-react';
import type {
  OverStatusItem,
  PredictionBucket,
  PredictionSummary,
} from '../../shared/cricket.ts';
import { apiFetch } from '../lib/api.ts';

interface PredictPanelProps {
  matchId: string;
  token: string | null;
  dbReady: boolean;
  lastScoredTick: number;
  currentRunId: string | null;
}

interface OversResponse {
  runId: string;
  maxOvers: number;
  currentInnings: 1 | 2;
  matchStatus: 'live' | 'innings_break' | 'completed';
  overs: OverStatusItem[];
}

const BUCKETS: { value: PredictionBucket; label: string; hint: string }[] = [
  { value: '0-5', label: '0–5', hint: 'Tight over or wicket' },
  { value: '6-10', label: '6–10', hint: 'Steady rotation' },
  { value: '11+', label: '11+', hint: 'Big hitting over' },
];

export function PredictPanel({
  matchId,
  token,
  dbReady,
  lastScoredTick,
  currentRunId,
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

      if (token) {
        const predRes = await apiFetch(
          `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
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
  }, [dbReady, matchId, token]);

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
    if (!token) {
      setFeedback({ kind: 'err', text: 'Sign in or create a fan account to submit predictions.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: selectedInnings,
          over: selectedOver,
          bucket: selectedBucket,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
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
      <div className="kb-surface rounded-2xl px-5 py-12 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to place atomic over predictions and score points.
      </div>
    );
  }

  const maxOvers = oversState?.maxOvers ?? 5;
  const activeSlotStatus = overStatusMap.get(`${selectedInnings}:${selectedOver}`)?.status ?? 'open';
  const alreadyPredicted = myRunPredMap.get(`${selectedInnings}:${selectedOver}`);

  return (
    <div className="space-y-5">
      <section className="kb-surface rounded-2xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-xl font-bold tracking-wide text-white">
              <Target className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
              Predict Next Over
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Exact pick <span className="font-semibold text-[#c6f135]">+10 pts</span>
              <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
              Adjacent <span className="font-semibold text-amber-300">+3 pts</span>
              <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
              Locks before the first delivery (incl. wides &amp; no-balls).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/[0.08] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-4 text-xs font-medium text-rose-300">
            {error}
          </p>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          {/* Innings selector */}
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-slate-400">Innings</span>
            <div className="inline-flex rounded-lg bg-[#0b1019] p-1 border border-white/[0.06] text-xs">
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
                    className={`min-h-[38px] whitespace-nowrap rounded-md px-4 font-semibold transition ${
                      active
                        ? 'bg-white/[0.12] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    } disabled:opacity-35`}
                  >
                    Innings {inn}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Over selector grid */}
          <div>
            <span className="mb-2.5 block text-xs font-medium text-slate-400">Select over</span>
            <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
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
                    className={`flex min-h-[64px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-0.5 py-2 text-xs tabular-nums transition sm:px-1 ${
                      isSelected
                        ? 'border-[#c6f135] bg-[#c6f135]/12 text-white'
                        : locked
                          ? 'border-white/[0.05] bg-[#0b1019]/60 text-slate-500 hover:border-white/15'
                          : 'border-white/10 bg-[#0b1019] text-slate-200 hover:border-white/25'
                    }`}
                  >
                    <span className="font-display text-sm font-bold leading-none sm:text-base">
                      Ov {ov}
                    </span>
                    <span className="flex max-w-full items-center gap-0.5 text-[9.5px] font-medium sm:gap-1 sm:text-[10px]">
                      {st?.status === 'scored' ? (
                        <span className="font-mono text-emerald-300">{st.runs}r</span>
                      ) : st?.status === 'locked' ? (
                        <>
                          <Lock className="h-2.5 w-2.5 shrink-0 text-amber-300" aria-hidden="true" />
                          <span className="truncate text-amber-200/80">Locked</span>
                        </>
                      ) : pred ? (
                        <span className="truncate font-mono text-[#c6f135]">{pred.bucket}</span>
                      ) : (
                        <>
                          <Clock className="h-2.5 w-2.5 shrink-0 text-[#c6f135]" aria-hidden="true" />
                          <span className="truncate text-slate-300">Open</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bucket selection cards */}
          <div>
            <span className="mb-2.5 block text-xs font-medium text-slate-400">
              Projected runs in over
            </span>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {BUCKETS.map((b) => {
                const active = selectedBucket === b.value;
                return (
                  <button
                    key={b.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedBucket(b.value)}
                    className={`flex min-h-[76px] flex-col items-start justify-center rounded-xl border px-4 py-3 text-left transition ${
                      active
                        ? 'border-[#c6f135] bg-[#c6f135]/12 text-white'
                        : 'border-white/10 bg-[#0b1019] text-slate-200 hover:border-white/25'
                    }`}
                  >
                    <span className="font-display text-2xl font-extrabold leading-none tabular-nums">
                      {b.label}
                      <span className="ml-1 font-sans text-xs font-medium text-slate-400">
                        runs
                      </span>
                    </span>
                    <span className="mt-1.5 text-xs text-slate-400">{b.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Submit row */}
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={submitting || !token || activeSlotStatus !== 'open' || Boolean(alreadyPredicted)}
              className="min-h-[46px] rounded-xl bg-[#c6f135] px-6 text-sm font-bold text-[#090d14] transition hover:bg-[#d5f75c] active:scale-[0.99] disabled:bg-white/[0.08] disabled:text-slate-400"
            >
              {submitting
                ? 'Locking pick...'
                : !token
                  ? 'Sign in to predict'
                  : alreadyPredicted
                    ? `Predicted: ${alreadyPredicted.bucket} runs`
                    : activeSlotStatus === 'scored'
                      ? 'Over scored'
                      : activeSlotStatus === 'locked'
                        ? 'Over locked'
                        : `Lock ${selectedBucket} · Inn ${selectedInnings} Ov ${selectedOver}`}
            </button>
            {alreadyPredicted && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#c6f135]">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Saved for scoring
              </span>
            )}
          </div>
        </form>

        {feedback && (
          <p
            role={feedback.kind === 'err' ? 'alert' : 'status'}
            className={`mt-4 text-xs font-medium ${
              feedback.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>

      {/* Prediction history */}
      <section className="kb-surface overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <h3 className="font-display text-lg font-bold tracking-wide text-white">
            Your Predictions
          </h3>
          {token && myPredictions.length > 0 && (
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {myPredictions.length} total
            </span>
          )}
        </div>
        {!token ? (
          <p className="px-5 py-8 text-center text-sm text-slate-400">
            Sign in to track your predictions and points.
          </p>
        ) : myPredictions.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-400">
            No predictions yet. Pick an open over above to play.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.05]">
            {myPredictions.map((p) => (
              <li
                key={`${p.runId}:${p.innings}:${p.over}`}
                className="flex items-center justify-between gap-3 px-5 py-3.5 text-xs tabular-nums transition hover:bg-white/[0.025]"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    Inn {p.innings}, Over {p.over}
                  </div>
                  <div className="mt-0.5 text-slate-400">
                    Pick <span className="font-mono text-slate-200">{p.bucket}</span>
                    {p.actualRuns !== null && p.actualRuns !== undefined && (
                      <>
                        <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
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
      </section>
    </div>
  );
}
