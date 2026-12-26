import { useState } from 'react';
import type { Scorecard } from '../../shared/cricket.ts';
import { PlayerAvatar } from './ResilientPhoto.tsx';
import { SummaryCard } from './SummaryCard.tsx';

interface ScorecardViewProps {
  scorecard: Scorecard;
  matchId: string;
  dbReady: boolean;
  onJumpToSeq: (seq: number) => void;
}

export function ScorecardView({ scorecard, matchId, dbReady, onJumpToSeq }: ScorecardViewProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(scorecard.currentInnings);
  const activeInnings = scorecard.innings[selectedInnings - 1];
  const hasAnyBalls = activeInnings.batters.length > 0 || activeInnings.bowlers.length > 0;

  return (
    <div className="space-y-5">
      {/* Innings switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid w-full grid-cols-2 rounded-xl border border-white/[0.06] bg-[#0b1019] p-1 text-xs sm:inline-flex sm:w-auto">
          {([1, 2] as const).map((innNum) => {
            const inn = scorecard.innings[innNum - 1];
            const active = selectedInnings === innNum;
            return (
              <button
                key={innNum}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedInnings(innNum)}
                className={`min-h-[40px] min-w-0 truncate rounded-lg px-2.5 font-semibold transition tabular-nums sm:px-3.5 ${
                  active
                    ? 'bg-[#c6f135] text-[#090d14]'
                    : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                {inn.battingTeam} {inn.runs}/{inn.wickets}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-slate-500">
          Computed from stored balls · extras included
        </span>
      </div>

      <SummaryCard
        matchId={matchId}
        innings={selectedInnings}
        dbReady={dbReady}
        onJumpToSeq={onJumpToSeq}
      />

      {!hasAnyBalls ? (
        <div className="kb-surface rounded-2xl px-5 py-12 text-center text-sm text-slate-400">
          No deliveries bowled yet in Innings {selectedInnings}.
        </div>
      ) : (
        <>
          {/* Batting table */}
          <section className="kb-surface overflow-hidden rounded-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
              <h3 className="font-display text-lg font-bold tracking-wide text-white">
                Batting · {activeInnings.battingTeam}
              </h3>
              <span className="font-mono text-xs tabular-nums text-slate-400">
                Extras {activeInnings.extras.total} (wd {activeInnings.extras.wides}, nb{' '}
                {activeInnings.extras.noballs}, b {activeInnings.extras.byes}, lb{' '}
                {activeInnings.extras.legbyes})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-left text-xs">
                <caption className="sr-only">
                  Batting scorecard for {activeInnings.battingTeam}
                </caption>
                <thead className="border-b border-white/[0.06] text-[11px] text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-medium">Batter</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">R</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">B</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">4s</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">6s</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">SR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] tabular-nums">
                  {activeInnings.batters.map((b) => {
                    const isStriker = activeInnings.currentStriker === b.name && !b.out;
                    return (
                      <tr key={b.name} className="transition hover:bg-white/[0.025]">
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2.5">
                            <PlayerAvatar
                              name={b.name}
                              accent={isStriker ? 'lime' : 'neutral'}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-white">
                                {b.name}
                                {isStriker && (
                                  <span className="ml-1 text-[#c6f135]">*</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                {b.out ? b.dismissal : 'not out'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-sm font-bold text-white">
                          {b.runs}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-slate-300">{b.balls}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-300">{b.fours}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-300">{b.sixes}</td>
                        <td className="px-5 py-3 text-right font-mono text-slate-300">
                          {b.strikeRate.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Bowling table */}
          <section className="kb-surface overflow-hidden rounded-2xl">
            <div className="border-b border-white/[0.08] px-5 py-3.5">
              <h3 className="font-display text-lg font-bold tracking-wide text-white">
                Bowling · {activeInnings.bowlingTeam}
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-left text-xs">
                <caption className="sr-only">
                  Bowling figures for {activeInnings.bowlingTeam}
                </caption>
                <thead className="border-b border-white/[0.06] text-[11px] text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-medium">Bowler</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">O</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">R</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">W</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Wd/Nb</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">Econ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] tabular-nums">
                  {activeInnings.bowlers.map((bw) => (
                    <tr key={bw.name} className="transition hover:bg-white/[0.025]">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5">
                          <PlayerAvatar
                            name={bw.name}
                            accent={bw.wickets > 0 ? 'amber' : 'neutral'}
                            size="sm"
                          />
                          <span className="text-sm font-semibold text-white">{bw.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-slate-300">{bw.overs}</td>
                      <td className="px-3 py-3 text-right font-mono text-slate-200">
                        {bw.runsConceded}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-sm font-bold text-[#c6f135]">
                        {bw.wickets}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-slate-400">
                        {bw.wides}/{bw.noBalls}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-slate-300">
                        {bw.economy.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Over-by-over summary */}
          {activeInnings.overSummaries.length > 0 && (
            <section className="kb-surface rounded-2xl p-5">
              <h3 className="font-display text-lg font-bold tracking-wide text-white">
                Over-by-Over Runs
              </h3>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
                {activeInnings.overSummaries.map((ov) => (
                  <div
                    key={ov.over}
                    className="kb-surface-inset rounded-xl px-3.5 py-3 tabular-nums"
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-medium">Over {ov.over}</span>
                      <span className="font-mono text-slate-500">
                        {ov.complete ? 'Done' : `${ov.legalBalls}/6`}
                      </span>
                    </div>
                    <div className="mt-1.5 font-display text-2xl font-bold leading-none text-white">
                      {ov.runs}
                      <span className="ml-1 font-sans text-xs font-medium text-slate-400">
                        /{ov.wickets}w
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono text-[11px] font-medium text-[#c6f135]">
                      {ov.bucket} runs
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
