import { Sparkles, X } from 'lucide-react';
import type { CommentarySource, RecapResponse } from '../../shared/cricket.ts';
import matchCelebrationBanner from '../assets/images/match_celebration_banner_1798267493764.jpg';
import { ResilientPhoto } from './ResilientPhoto.tsx';

interface RecapCardProps {
  recap: RecapResponse | null;
  loading: boolean;
  error: string | null;
  onDismiss: () => void;
  onJumpToSeq: (seq: number) => void;
}

function sourceMeta(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return { label: 'AI wording', className: 'text-[#c6f135]' };
  }
  if (source === 'ai_cached') {
    return { label: 'AI cached', className: 'text-sky-300' };
  }
  return { label: 'Template fallback', className: 'text-slate-400' };
}

export function RecapCard({
  recap,
  loading,
  error,
  onDismiss,
  onJumpToSeq,
}: RecapCardProps) {
  if (!loading && !error && !recap) return null;

  const meta = recap ? sourceMeta(recap.narrativeSource) : null;

  return (
    <section
      role="region"
      aria-live="polite"
      aria-label="Catch Me Up recap"
      className="kb-surface animate-ball-arrive relative overflow-hidden rounded-2xl"
    >
      {/* Atmospheric team celebration header band */}
      <div className="relative h-36 overflow-hidden sm:h-44">
        <ResilientPhoto
          src={matchCelebrationBanner}
          alt="Cricket team celebrating a wicket together under stadium floodlights"
          className="h-full w-full object-cover object-[50%_38%] opacity-85"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0f1622] via-[#0f1622]/45 to-[#080c13]/30"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#c6f135]/65 to-transparent"
        />

        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 px-5 pb-4 sm:px-7">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <Sparkles className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
            <h2 className="font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl">
              Catch Me Up
            </h2>
            {meta && (
              <>
                <span aria-hidden="true" className="text-slate-400">·</span>
                <span className={`text-xs font-semibold ${meta.className}`}>{meta.label}</span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss recap"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#090d14]/65 text-slate-200 backdrop-blur-sm transition hover:bg-[#090d14]/90 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="p-5 pt-3">

      {loading && (
        <div className="mt-4 space-y-2.5">
          <div className="h-4 w-4/5 rounded bg-white/[0.06] animate-skeleton" />
          <div className="h-4 w-3/5 rounded bg-white/[0.04] animate-skeleton" />
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-xs font-medium text-rose-300">
          {error}
        </p>
      )}

      {recap && !loading && (
        <div className="mt-4 space-y-4">
          {recap.note && (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-100">
              {recap.note}
            </p>
          )}

          {/* Hairline stat row */}
          <dl className="grid grid-cols-3 gap-4 border-y border-white/[0.06] py-3.5 tabular-nums">
            <div>
              <dt className="text-[11px] text-slate-500">Runs ({recap.missedBalls}b)</dt>
              <dd className="mt-0.5 font-display text-2xl font-extrabold text-white">
                {recap.runs}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Wickets</dt>
              <dd className="mt-0.5 font-display text-2xl font-extrabold text-rose-400">
                {recap.wickets}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Req. Rate Δ</dt>
              <dd className="mt-0.5 font-display text-2xl font-extrabold text-amber-300">
                {recap.requiredRateDelta !== null
                  ? `${recap.requiredRateDelta >= 0 ? '+' : ''}${recap.requiredRateDelta.toFixed(2)}`
                  : '—'}
              </dd>
            </div>
          </dl>

          <p className="text-sm leading-relaxed text-slate-200">{recap.narrative}</p>

          {recap.turningPoints.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-400">
                Turning points (tap to jump to ball)
              </div>
              <div className="flex flex-wrap gap-2">
                {recap.turningPoints.map((tp) => (
                  <button
                    key={`${tp.kind}:${tp.seq}`}
                    type="button"
                    onClick={() => onJumpToSeq(tp.seq)}
                    className={`min-h-[34px] rounded-lg border px-2.5 text-left text-xs font-medium transition hover:bg-white/[0.08] ${
                      tp.kind === 'wicket'
                        ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                        : tp.kind === 'big_over'
                          ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                          : 'border-[#c6f135]/35 bg-[#c6f135]/10 text-[#e4fb8c]'
                    }`}
                  >
                    <span className="font-mono text-[11px] opacity-80">#{tp.seq}</span>{' '}
                    {tp.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500 tabular-nums">
            Computed from stored deliveries (seq {recap.sinceSeq + 1}–{recap.latestSeq}).
          </p>
        </div>
      )}
      </div>
    </section>
  );
}
