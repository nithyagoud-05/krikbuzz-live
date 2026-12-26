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
  { value: '0-5', label: '0–5 runs', hint: 'Tight over / wicket' },
  { value: '6-10', label: '6–10 runs', hint: 'Steady scoring' },
  { value: '11+', label: '11+ runs', hint: 'Big hitting over' },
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
        setFeedback({ kind: 'err', text: `HTTP ${res.status}: ${data.error ?? 'Rejected'}` });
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
      <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-10 text-center text-sm text-slate-400">
        Connect MongoDB Atlas to place atomic over predictions and score points.
      </div>
    );
  }

  const maxOvers = oversState?.maxOvers ?? 5;
  const activeSlotStatus = overStatusMap.get(`${selectedInnings}:${selectedOver}`)?.status ?? 'open';
  const alreadyPredicted = myRunPredMap.get(`${selectedInnings}:${selectedOver}`);

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Target className="h-4 w-4 text-emerald-400" />
              Predict Next Over Runs
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Exact bucket: <strong className="text-emerald-300">10 pts</strong> · Adjacent bucket:{' '}
              <strong className="text-amber-300">3 pts</strong> · Locked before the first delivery (including wides &amp; no-balls).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
          >
            {error}
          </p>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* Innings selector */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-400">Innings:</span>
            {([1, 2] as const).map((inn) => {
              const disabled = oversState ? inn < oversState.currentInnings : false;
              return (
                <button
                  key={inn}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selectedInnings === inn}
                  onClick={() => setSelectedInnings(inn)}
                  className={`min-h-[38px] rounded-lg border px-3.5 text-xs font-medium transition ${
                    selectedInnings === inn
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-700 bg-[#0b1117] text-slate-300 hover:bg-slate-800'
                  } disabled:opacity-40`}
                >
                  Innings {inn}
                </button>
              );
            })}
          </div>

          {/* Over selector grid */}
          <div>
            <span className="mb-2 block text-xs font-medium text-slate-400">Select Over (1-indexed)</span>
            <div className="grid grid-cols-5 gap-2">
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
                    className={`flex min-h-[56px] flex-col items-center justify-center rounded-lg border px-1 py-1.5 text-xs tabular-nums transition ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-500/15 text-white ring-1 ring-emerald-400/40'
                        : locked
                          ? 'border-slate-800 bg-[#0b1117]/70 text-slate-500'
                          : 'border-slate-700 bg-[#0b1117] text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    <span className="font-semibold">Ov {ov}</span>
                    <span className="mt-0.5 flex items-center gap-0.5 text-[10px]">
                      {st?.status === 'scored' ? (
                        <span className="text-emerald-300">{st.runs}r</span>
                      ) : st?.status === 'locked' ? (
                        <>
                          <Lock className="h-2.5 w-2.5" /> Locked
                        </>
                      ) : pred ? (
                        <span className="text-amber-300">{pred.bucket}</span>
                      ) : (
                        <>
                          <Clock className="h-2.5 w-2.5 text-emerald-400" /> Open
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bucket cards */}
          <div className="grid gap-2 sm:grid-cols-3">
            {BUCKETS.map((b) => {
              const active = selectedBucket === b.value;
              return (
                <button
                  key={b.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedBucket(b.value)}
                  className={`flex min-h-[60px] flex-col items-start justify-center rounded-lg border px-3.5 py-2.5 text-left transition ${
                    active
                      ? 'border-emerald-400 bg-emerald-500/15 text-white'
                      : 'border-slate-700 bg-[#0b1117] text-slate-200 hover:border-slate-500'
                  }`}
                >
                  <span className="text-sm font-bold tabular-nums">{b.label}</span>
                  <span className="text-[11px] text-slate-400">{b.hint}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={submitting || !token || activeSlotStatus !== 'open' || Boolean(alreadyPredicted)}
              className="min-h-[44px] rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting
                ? 'Submitting...'
                : !token
                  ? 'Sign in to predict'
                  : alreadyPredicted
                    ? `Predicted: ${alreadyPredicted.bucket}`
                    : activeSlotStatus === 'scored'
                      ? 'Over scored'
                      : activeSlotStatus === 'locked'
                        ? 'Over locked'
                        : `Lock ${selectedBucket} for Inn ${selectedInnings} Ov ${selectedOver}`}
            </button>
            {alreadyPredicted && (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                Saved ({alreadyPredicted.bucket})
              </span>
            )}
          </div>
        </form>

        {feedback && (
          <p
            role={feedback.kind === 'err' ? 'alert' : 'status'}
            className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
              feedback.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-red-500/35 bg-red-500/10 text-red-200'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>

      {/* Prediction history */}
      <section className="rounded-xl border border-slate-800 bg-[#121a23]">
        <div className="border-b border-slate-800 px-4 py-3">
          <h3 className="text-sm font-semibold text-white">Your Predictions</h3>
        </div>
        {!token ? (
          <p className="px-4 py-6 text-center text-xs text-slate-400">
            Sign in to view your prediction history and points.
          </p>
        ) : myPredictions.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-slate-400">
            No predictions placed yet. Pick an open over above!
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {myPredictions.map((p) => (
              <li
                key={`${p.runId}:${p.innings}:${p.over}`}
                className="flex items-center justify-between gap-3 px-4 py-3 text-xs tabular-nums"
              >
                <div>
                  <span className="font-semibold text-white">
                    Inn {p.innings}, Over {p.over}
                  </span>
                  <span className="ml-2 text-slate-400">Picked {p.bucket}</span>
                  {p.actualRuns !== null && p.actualRuns !== undefined && (
                    <span className="ml-2 text-slate-300">
                      → Actual {p.actualRuns} ({p.actualBucket})
                    </span>
                  )}
                </div>
                {p.points === null ? (
                  <span className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-slate-300">
                    Pending
                  </span>
                ) : p.points === 10 ? (
                  <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                    +10 Exact
                  </span>
                ) : p.points === 3 ? (
                  <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-300">
                    +3 Close
                  </span>
                ) : (
                  <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-400">
                    0 pts
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
