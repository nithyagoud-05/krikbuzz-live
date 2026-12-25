import { Sparkles, X } from 'lucide-react';
import type { CommentarySource, RecapResponse } from '../../shared/cricket.ts';

interface RecapCardProps {
  recap: RecapResponse | null;
  loading: boolean;
  error: string | null;
  onDismiss: () => void;
  onJumpToSeq: (seq: number) => void;
}

function sourceBadge(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return {
      label: 'AI wording',
      className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (source === 'ai_cached') {
    return {
      label: 'AI cached',
      className: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    };
  }
  return {
    label: 'Template fallback',
    className: 'border-slate-600 bg-slate-800 text-slate-300',
  };
}

export function RecapCard({
  recap,
  loading,
  error,
  onDismiss,
  onJumpToSeq,
}: RecapCardProps) {
  if (!loading && !error && !recap) return null;

  const badge = recap ? sourceBadge(recap.narrativeSource) : null;

  return (
    <section
      role="region"
      aria-live="polite"
      aria-label="Catch Me Up recap"
      className="rounded-xl border border-emerald-500/35 bg-[#112022] p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">Catch Me Up</h2>
          {badge && (
            <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${badge.className}`}>
              {badge.label}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss recap"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {loading && (
        <p className="mt-2.5 text-xs text-slate-300">Computing missed deliveries from stored balls...</p>
      )}

      {error && (
        <p className="mt-2.5 text-xs text-red-300">{error}</p>
      )}

      {recap && !loading && (
        <div className="mt-3 space-y-3">
          {recap.note && (
            <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
              {recap.note}
            </p>
          )}

          <div className="grid grid-cols-3 gap-2 tabular-nums">
            <div className="rounded-lg border border-slate-800/90 bg-[#0b1117]/80 px-3 py-2">
              <div className="text-[11px] text-slate-400">Runs ({recap.missedBalls}b)</div>
              <div className="text-lg font-bold text-white">{recap.runs}</div>
            </div>
            <div className="rounded-lg border border-slate-800/90 bg-[#0b1117]/80 px-3 py-2">
              <div className="text-[11px] text-slate-400">Wickets</div>
              <div className="text-lg font-bold text-red-300">{recap.wickets}</div>
            </div>
            <div className="rounded-lg border border-slate-800/90 bg-[#0b1117]/80 px-3 py-2">
              <div className="text-[11px] text-slate-400">Req. Rate Δ</div>
              <div className="text-lg font-bold text-amber-300">
                {recap.requiredRateDelta !== null
                  ? `${recap.requiredRateDelta >= 0 ? '+' : ''}${recap.requiredRateDelta.toFixed(2)}`
                  : '—'}
              </div>
            </div>
          </div>

          <p className="text-sm text-slate-100">{recap.narrative}</p>

          {recap.turningPoints.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                Turning Points (tap to jump to ball)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recap.turningPoints.map((tp) => (
                  <button
                    key={`${tp.kind}:${tp.seq}`}
                    type="button"
                    onClick={() => onJumpToSeq(tp.seq)}
                    className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition hover:bg-white/10 ${
                      tp.kind === 'wicket'
                        ? 'border-red-500/40 bg-red-500/10 text-red-200'
                        : tp.kind === 'big_over'
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    <span className="font-mono text-[10px] opacity-80">#{tp.seq}</span>{' '}
                    {tp.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500 tabular-nums">
            Numbers computed from stored balls (seq {recap.sinceSeq + 1}–{recap.latestSeq}).
          </p>
        </div>
      )}
    </section>
  );
}
