import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { CommentarySource, RecapResponse } from '../../shared/cricket.ts';
import matchCelebrationBanner from '../assets/images/match_celebration_banner_1798267493764.jpg';
import { ResilientPhoto } from './ResilientPhoto.tsx';

interface RecapCardProps {
  open: boolean;
  recap: RecapResponse | null;
  loading: boolean;
  error: string | null;
  onDismiss: () => void;
  onJumpToSeq: (seq: number) => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}

function sourceMeta(source: CommentarySource): { label: string; className: string } {
  if (source === 'ai_generated') {
    return { label: 'AI wording', className: 'text-[#c6f135]' };
  }
  if (source === 'ai_cached') {
    return { label: 'AI cached', className: 'text-sky-200' };
  }
  return { label: 'Template summary', className: 'text-slate-200' };
}

export function RecapCard({
  open,
  recap,
  loading,
  error,
  onDismiss,
  onJumpToSeq,
  triggerRef,
}: RecapCardProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Move focus into dialog on open.
    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 10);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      triggerRef?.current?.focus();
    };
  }, [open, onDismiss, triggerRef]);

  if (!open) return null;

  const meta = recap ? sourceMeta(recap.narrativeSource) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="catch-me-up-title"
    >
      {/* Dimmed backdrop */}
      <div
        aria-hidden="true"
        onClick={onDismiss}
        className="animate-fade-in fixed inset-0 bg-[#0b1220]/60 backdrop-blur-[2px]"
      />

      {/* Mobile slide-up bottom sheet / Desktop centered dialog */}
      <div
        ref={dialogRef}
        className="animate-sheet-up sm:animate-dialog-in relative z-10 flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#e3e6e0] bg-white shadow-2xl sm:max-h-[82vh] sm:rounded-2xl"
      >
        {/* Photo Header with mobile grab handle */}
        <div className="relative h-32 shrink-0 overflow-hidden bg-[#0b1220] sm:h-36">
          <ResilientPhoto
            src={matchCelebrationBanner}
            alt="Cricket team celebrating a highlight under floodlights"
            className="h-full w-full object-cover object-[50%_38%] opacity-85"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0b1220]/92 via-[#0b1220]/45 to-[#0b1220]/25"
          />

          {/* Grab handle (mobile only) */}
          <div aria-hidden="true" className="absolute inset-x-0 top-2.5 flex justify-center sm:hidden">
            <span className="h-1 w-10 rounded-full bg-white/55" />
          </div>

          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 px-5 pb-4 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Sparkles className="h-4 w-4 text-[#c6f135]" aria-hidden="true" />
              <h2
                id="catch-me-up-title"
                className="font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl"
              >
                Catch Me Up
              </h2>
              {meta && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className={`text-xs font-semibold ${meta.className}`}>{meta.label}</span>
                </>
              )}
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onDismiss}
              aria-label="Close Catch Me Up"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0b1220]/70 text-white backdrop-blur-sm transition hover:bg-[#0b1220]/90"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Scrollable Sheet Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 pb-safe sm:px-6">
          {loading && (
            <div aria-busy="true" className="space-y-3 py-4">
              <div className="h-14 w-full rounded-xl bg-[#ecefe8] animate-skeleton" />
              <div className="h-4 w-4/5 rounded bg-[#ecefe8] animate-skeleton" />
              <div className="h-4 w-3/5 rounded bg-[#ecefe8] animate-skeleton" />
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800"
            >
              {error}
            </div>
          )}

          {!loading && !error && !recap && (
            <p className="py-6 text-center text-sm text-[#4b5563]">
              No new deliveries to summarize yet. You are completely caught up.
            </p>
          )}

          {!loading && recap && (
            <div className="space-y-5">
              {recap.note && (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                  {recap.note}
                </p>
              )}

              {/* Stat Strip */}
              <dl className="grid grid-cols-3 gap-3 rounded-xl border border-[#e3e6e0] bg-[#f6f7f4] p-4 tabular-nums">
                <div>
                  <dt className="text-xs font-medium text-[#64748b]">Runs ({recap.missedBalls}b)</dt>
                  <dd className="mt-0.5 font-display text-3xl font-extrabold leading-none text-[#0e1520]">
                    {recap.runs}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-[#64748b]">Wickets</dt>
                  <dd className="mt-0.5 font-display text-3xl font-extrabold leading-none text-rose-700">
                    {recap.wickets}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-[#64748b]">Req. Rate Δ</dt>
                  <dd className="mt-0.5 font-display text-3xl font-extrabold leading-none text-[#b45309]">
                    {recap.requiredRateDelta !== null
                      ? `${recap.requiredRateDelta >= 0 ? '+' : ''}${recap.requiredRateDelta.toFixed(2)}`
                      : '—'}
                  </dd>
                </div>
              </dl>

              <p className="text-sm leading-relaxed text-[#0e1520] sm:text-base">
                {recap.narrative}
              </p>

              {recap.turningPoints.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#64748b]">
                    Turning points
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {recap.turningPoints.map((tp) => (
                      <button
                        key={`${tp.kind}:${tp.seq}`}
                        type="button"
                        onClick={() => onJumpToSeq(tp.seq)}
                        className={`min-h-[36px] rounded-lg border px-3 text-left text-xs font-medium transition ${
                          tp.kind === 'wicket'
                            ? 'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100'
                            : tp.kind === 'big_over'
                              ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
                              : 'border-[#3f6212]/25 bg-[#f4fbe0] text-[#0e1520] hover:bg-[#c6f135]/40'
                        }`}
                      >
                        <span className="font-mono text-xs font-semibold opacity-80">#{tp.seq}</span>{' '}
                        {tp.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <p className="border-t border-[#e3e6e0] pt-3 text-xs text-[#64748b] tabular-nums">
                Computed from stored deliveries (seq {recap.sinceSeq + 1}–{recap.latestSeq}).
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
