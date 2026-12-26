import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Clock, Lock, LogIn, RefreshCw } from 'lucide-react';
import type {
  NextPredictionTarget,
  OverStatusItem,
  PredictionBucket,
  PredictionSummary,
} from '../../shared/cricket.ts';
import bowlerAction from '../assets/images/cricket_bowler_action_1798271872227.jpg';
import { apiFetch } from '../lib/api.ts';
import { ResilientPhoto } from './ResilientPhoto.tsx';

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
  nextPermittedOver: NextPredictionTarget | null;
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
  const [selectedOver, setSelectedOver] = useState<number>(1);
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
        if (data.nextPermittedOver) {
          setSelectedInnings(data.nextPermittedOver.innings);
          setSelectedOver(data.nextPermittedOver.over);
        }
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

  const nextPermitted = oversState?.nextPermittedOver ?? null;
  const isSelectedNextPermitted =
    nextPermitted !== null &&
    selectedInnings === nextPermitted.innings &&
    selectedOver === nextPermitted.over;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) {
      if (authStatus === 'unavailable') onRetrySession();
      else if (authStatus !== 'checking') onRequestSignIn();
      return;
    }
    if (!nextPermitted) {
      setFeedback({ kind: 'err', text: 'No upcoming over is open for predictions right now.' });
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
          ...(oversState?.runId ? { runId: oversState.runId } : {}),
          innings: nextPermitted.innings,
          over: nextPermitted.over,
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
        await fetchData();
        return;
      }
      setFeedback({
        kind: 'ok',
        text: `Locked in ${selectedBucket} runs for Innings ${nextPermitted.innings}, Over ${nextPermitted.over}.`,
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
      <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-16 text-center text-sm text-[#4b5563]">
        Predictions open automatically when the live match database is connected.
      </div>
    );
  }

  const maxOvers = oversState?.maxOvers ?? 5;
  const activeSlotStatus = overStatusMap.get(`${selectedInnings}:${selectedOver}`)?.status ?? 'open';
  const alreadyPredicted = myRunPredMap.get(`${selectedInnings}:${selectedOver}`);

  return (
    <div className="space-y-6">
      {/* Golden-hour Cricket Bowler Header */}
      <div className="relative overflow-hidden rounded-2xl border border-[#e3e6e0] bg-[#0b1220]">
        <ResilientPhoto
          src={bowlerAction}
          alt="Cricket fast bowler running in during golden hour"
          className="h-28 w-full object-cover object-center opacity-80 sm:h-36"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b1220]/90 via-[#0b1220]/60 to-[#0b1220]/25"
        />
        <div className="absolute inset-0 flex items-end justify-between gap-3 p-5 sm:p-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#c6f135]">
              Next-Over Call
            </p>
            <h2 className="mt-0.5 font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Predict the Over
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void fetchData()}
            disabled={loading}
            className="inline-flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/25 bg-[#0b1220]/70 px-3.5 text-xs font-semibold text-white backdrop-blur-sm transition hover:border-[#c6f135]/70 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:items-start">
        {/* Left: Predictor Card */}
        <form
          onSubmit={handleSubmit}
          className="space-y-6 rounded-2xl border border-[#e3e6e0] bg-white p-5 shadow-xs sm:p-6"
        >
          {/* Scoring rules strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[#e3e6e0] pb-4 text-xs text-[#4b5563]">
            <span>
              Exact pick <strong className="font-mono text-[#3f6212]">+10 pts</strong>
            </span>
            <span aria-hidden="true" className="text-[#cbd5e1]">·</span>
            <span>
              Adjacent <strong className="font-mono text-[#b45309]">+3 pts</strong>
            </span>
            <span aria-hidden="true" className="text-[#cbd5e1]">·</span>
            <span>Only the next upcoming over is open</span>
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-rose-700">
              {error}
            </p>
          )}

          {/* Authoritative Target Callout */}
          {nextPermitted ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#3f6212]/25 bg-[#f4fbe0] px-4 py-3 text-sm text-[#0e1520]">
              <div className="flex items-center gap-2 font-semibold">
                <Clock className="h-4 w-4 shrink-0 text-[#3f6212]" aria-hidden="true" />
                <span>
                  Open now: Innings {nextPermitted.innings}, Over {nextPermitted.over}
                </span>
              </div>
              {!isSelectedNextPermitted && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedInnings(nextPermitted.innings);
                    setSelectedOver(nextPermitted.over);
                  }}
                  className="text-xs font-bold text-[#3f6212] underline underline-offset-4 hover:text-[#2f4b0c]"
                >
                  Jump to open over
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-[#e3e6e0] bg-[#f6f7f4] px-4 py-3 text-sm text-[#4b5563]">
              No upcoming over is currently open. A new match run starts automatically shortly after completion.
            </div>
          )}

          {/* Innings underline toggle */}
          <div className="flex items-center gap-6 border-b border-[#e3e6e0]">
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
                    active ? 'text-[#0e1520]' : 'text-[#64748b] hover:text-[#0e1520]'
                  } disabled:opacity-40`}
                >
                  Innings {inn}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[3px] rounded-full bg-[#3f6212]"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Over Track Selector */}
          <div>
            <span className="mb-3 block text-xs font-semibold uppercase tracking-wider text-[#64748b]">
              Over timeline
            </span>
            <div className="grid grid-cols-5 gap-2 sm:gap-3">
              {Array.from({ length: maxOvers }, (_, idx) => idx + 1).map((ov) => {
                const st = overStatusMap.get(`${selectedInnings}:${ov}`);
                const pred = myRunPredMap.get(`${selectedInnings}:${ov}`);
                const isSelected = selectedOver === ov;
                const isOpenNow =
                  nextPermitted !== null &&
                  nextPermitted.innings === selectedInnings &&
                  nextPermitted.over === ov;
                const isLocked = st?.status === 'locked' || st?.status === 'scored';

                let stateLabel = 'Later';
                if (st?.status === 'scored') stateLabel = `${st.runs}r`;
                else if (st?.status === 'locked') stateLabel = 'Locked';
                else if (pred && isOpenNow) stateLabel = pred.bucket;
                else if (isOpenNow) stateLabel = 'Open';

                return (
                  <button
                    key={ov}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`Over ${ov}, ${isOpenNow ? 'open now' : isLocked ? st?.status : 'opens later'}`}
                    onClick={() => setSelectedOver(ov)}
                    className={`flex min-h-[76px] min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2.5 tabular-nums transition ${
                      isSelected
                        ? 'border-[#3f6212] bg-[#f4fbe0] text-[#0e1520] ring-1 ring-[#3f6212]'
                        : isOpenNow
                          ? 'border-[#3f6212]/45 bg-white text-[#0e1520] hover:bg-[#f4fbe0]/60'
                          : isLocked
                            ? 'border-[#e3e6e0] bg-[#f6f7f4] text-[#64748b]'
                            : 'border-[#e3e6e0] bg-white text-[#64748b] hover:border-[#cbd5e1]'
                    }`}
                  >
                    <span className="font-display text-lg font-extrabold leading-none sm:text-2xl">
                      Ov {ov}
                    </span>
                    <span className="flex max-w-full items-center gap-1 text-xs font-semibold">
                      {st?.status === 'scored' ? (
                        <span className="font-mono text-[#3f6212]">{stateLabel}</span>
                      ) : st?.status === 'locked' ? (
                        <>
                          <Lock className="h-3 w-3 shrink-0 text-[#b45309]" aria-hidden="true" />
                          <span className="truncate text-[#92400e]">Locked</span>
                        </>
                      ) : pred ? (
                        <span className="truncate font-mono text-[#3f6212]">{stateLabel}</span>
                      ) : isOpenNow ? (
                        <span className="truncate text-[#3f6212]">Open</span>
                      ) : (
                        <span className="truncate text-[#64748b]">Later</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Run-Bucket Selection Tiles */}
          <div>
            <span className="mb-3 block text-xs font-semibold uppercase tracking-wider text-[#64748b]">
              Projected runs in{' '}
              {nextPermitted ? `Inn ${nextPermitted.innings}, Over ${nextPermitted.over}` : `Over ${selectedOver}`}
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
                    className={`flex min-h-[116px] flex-col items-start justify-between rounded-2xl border p-4 text-left transition sm:p-5 ${
                      active
                        ? 'border-[#3f6212] bg-[#f4fbe0] text-[#0e1520] ring-1 ring-[#3f6212]'
                        : 'border-[#e3e6e0] bg-[#f6f7f4] text-[#0e1520] hover:border-[#cbd5e1] hover:bg-white'
                    }`}
                  >
                    <span
                      className={`text-xs font-semibold uppercase tracking-wider ${
                        active ? 'text-[#3f6212]' : 'text-[#64748b]'
                      }`}
                    >
                      {b.title}
                    </span>
                    <div className="mt-2 font-display text-4xl font-extrabold leading-none tabular-nums sm:text-5xl">
                      {b.label}
                    </div>
                    <span className="mt-2 text-xs text-[#4b5563]">{b.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action Row */}
          <div className="flex flex-wrap items-center gap-4">
            {!isAuthenticated ? (
              authStatus === 'checking' ? (
                <div className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#e3e6e0] bg-[#f6f7f4] px-6 text-sm font-medium text-[#4b5563]">
                  <RefreshCw className="h-4 w-4 animate-spin text-[#3f6212]" aria-hidden="true" />
                  Checking session...
                </div>
              ) : authStatus === 'unavailable' ? (
                <button
                  type="button"
                  onClick={onRetrySession}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-6 text-sm font-semibold text-amber-900 transition hover:bg-amber-100"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Retry session check
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRequestSignIn}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#c6f135] px-7 text-sm font-bold text-[#0e1520] transition hover:bg-[#b8e61e] active:scale-[0.99]"
                >
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  Sign in to lock pick
                </button>
              )
            ) : (
              <button
                type="submit"
                disabled={
                  submitting ||
                  !nextPermitted ||
                  !isSelectedNextPermitted ||
                  activeSlotStatus !== 'open' ||
                  Boolean(alreadyPredicted)
                }
                className="min-h-[48px] rounded-xl bg-[#c6f135] px-7 text-sm font-bold text-[#0e1520] transition hover:bg-[#b8e61e] active:scale-[0.99] disabled:bg-[#ecefe8] disabled:text-[#64748b]"
              >
                {submitting
                  ? 'Locking pick...'
                  : !nextPermitted
                    ? 'No over open right now'
                    : !isSelectedNextPermitted
                      ? activeSlotStatus === 'scored'
                        ? 'Over already scored'
                        : activeSlotStatus === 'locked'
                          ? 'Over is locked'
                          : `Opens later — select Inn ${nextPermitted.innings} Ov ${nextPermitted.over}`
                      : alreadyPredicted
                        ? `Predicted: ${alreadyPredicted.bucket} runs`
                        : `Lock ${selectedBucket} runs · Inn ${nextPermitted.innings} Ov ${nextPermitted.over}`}
              </button>
            )}
            {alreadyPredicted && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3f6212]">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Saved for scoring
              </span>
            )}
          </div>

          {feedback && (
            <p
              role={feedback.kind === 'err' ? 'alert' : 'status'}
              className={`text-sm font-medium ${
                feedback.kind === 'ok' ? 'text-[#3f6212]' : 'text-rose-700'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </form>

        {/* Right: Your Picks Ledger */}
        <aside className="rounded-2xl border border-[#e3e6e0] bg-white p-5 shadow-xs sm:p-6">
          <div className="flex items-baseline justify-between border-b border-[#e3e6e0] pb-3">
            <h3 className="font-display text-2xl font-extrabold tracking-wide text-[#0e1520]">
              Your Picks
            </h3>
            {isAuthenticated && myPredictions.length > 0 && (
              <span className="font-mono text-xs tabular-nums text-[#64748b]">
                {myPredictions.length} total
              </span>
            )}
          </div>
          {!isAuthenticated ? (
            authStatus === 'checking' ? (
              <p className="py-10 text-sm text-[#64748b]">Checking your saved picks...</p>
            ) : authStatus === 'unavailable' ? (
              <div className="space-y-3 py-10">
                <p className="text-sm text-amber-900">
                  {authRestoreError ?? 'Could not verify your session right now.'}
                </p>
                <button
                  type="button"
                  onClick={onRetrySession}
                  className="text-xs font-semibold text-[#b45309] underline underline-offset-4 hover:text-[#92400e]"
                >
                  Retry session check
                </button>
              </div>
            ) : (
              <div className="space-y-3 py-10">
                <p className="text-sm text-[#4b5563]">
                  Sign in to track your over picks, exact hits, and live points.
                </p>
                <button
                  type="button"
                  onClick={onRequestSignIn}
                  className="text-xs font-bold text-[#3f6212] underline underline-offset-4 hover:text-[#2f4b0c]"
                >
                  Open account panel
                </button>
              </div>
            )
          ) : myPredictions.length === 0 ? (
            <p className="py-10 text-sm text-[#4b5563]">
              No predictions locked yet. Lock the next upcoming over to start scoring.
            </p>
          ) : (
            <ul className="divide-y divide-[#e3e6e0]">
              {myPredictions.map((p) => (
                <li
                  key={`${p.runId}:${p.innings}:${p.over}`}
                  className="flex items-center justify-between gap-3 py-4 text-xs tabular-nums"
                >
                  <div className="min-w-0">
                    <div className="font-display text-xl font-bold text-[#0e1520]">
                      Inn {p.innings}, Over {p.over}
                    </div>
                    <div className="mt-0.5 text-[#4b5563]">
                      Pick <span className="font-mono font-semibold text-[#0e1520]">{p.bucket}</span>
                      {p.actualRuns !== null && p.actualRuns !== undefined && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-[#cbd5e1]">·</span>
                          <span>
                            Actual{' '}
                            <span className="font-mono text-[#0e1520]">
                              {p.actualRuns} ({p.actualBucket})
                            </span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-xs font-bold">
                    {p.points === null ? (
                      <span className="text-[#64748b]">Pending</span>
                    ) : p.points === 10 ? (
                      <span className="text-[#3f6212]">+10 Exact</span>
                    ) : p.points === 3 ? (
                      <span className="text-[#b45309]">+3 Close</span>
                    ) : (
                      <span className="text-[#64748b]">0 pts</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
