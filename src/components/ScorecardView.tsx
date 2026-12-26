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
    <div className="space-y-10">
      {/* Editorial Underline Innings Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.09]">
        <div className="grid w-full grid-cols-2 sm:flex sm:w-auto sm:gap-2">
          {([1, 2] as const).map((innNum) => {
            const inn = scorecard.innings[innNum - 1];
            const active = selectedInnings === innNum;
            return (
              <button
                key={innNum}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedInnings(innNum)}
                className={`relative min-h-[48px] min-w-0 truncate px-3 pb-3 text-left font-display text-xl font-bold tracking-wide transition tabular-nums sm:px-4 sm:text-2xl ${
                  active ? 'text-white' : 'text-slate-500 hover:text-slate-200'
                }`}
              >
                <span>{inn.battingTeam}</span>{' '}
                <span className={active ? 'text-[#c6f135]' : 'text-slate-500'}>
                  {inn.runs}/{inn.wickets}
                </span>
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
        <span className="pb-3 text-xs text-slate-400">
          {activeInnings.overs} ov · Extras {activeInnings.extras.total}
        </span>
      </div>

      {/* Editorial Innings Summary Band */}
      <SummaryCard
        matchId={matchId}
        innings={selectedInnings}
        dbReady={dbReady}
        onJumpToSeq={onJumpToSeq}
      />

      {!hasAnyBalls ? (
        <div className="py-16 text-center text-sm text-slate-400">
          No deliveries bowled yet in Innings {selectedInnings}.
        </div>
      ) : (
        <div className="space-y-12">
          {/* Open Editorial Batting Ledger */}
          <section aria-label={`Batting scorecard for ${activeInnings.battingTeam}`}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-white/15 pb-3">
              <h3 className="font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl">
                Batting · {activeInnings.battingTeam}
              </h3>
              <span className="font-mono text-xs tabular-nums text-slate-400">
                Extras {activeInnings.extras.total} (wd {activeInnings.extras.wides}, nb{' '}
                {activeInnings.extras.noballs}, b {activeInnings.extras.byes}, lb{' '}
                {activeInnings.extras.legbyes})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs">
                <caption className="sr-only">
                  Batting scorecard for {activeInnings.battingTeam}
                </caption>
                <thead className="border-b border-white/[0.08] text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="py-3 pr-4 font-semibold">Batter</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">R</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">B</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">4s</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">6s</th>
                    <th scope="col" className="py-3 pl-3 text-right font-semibold">SR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] tabular-nums">
                  {activeInnings.batters.map((b) => {
                    const isStriker = activeInnings.currentStriker === b.name && !b.out;
                    return (
                      <tr
                        key={b.name}
                        className={`transition ${
                          isStriker ? 'bg-[#c6f135]/[0.05]' : 'hover:bg-white/[0.025]'
                        }`}
                      >
                        <td className="py-3.5 pr-4">
                          <div className="flex items-center gap-3">
                            <PlayerAvatar
                              name={b.name}
                              accent={isStriker ? 'lime' : 'neutral'}
                              size="md"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-white">
                                {b.name}
                                {isStriker && (
                                  <span className="ml-1 text-[#c6f135]">*</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-slate-400">
                                {b.out ? b.dismissal : 'not out'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right font-display text-xl font-bold text-white">
                          {b.runs}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-300">
                          {b.balls}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-300">
                          {b.fours}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-300">
                          {b.sixes}
                        </td>
                        <td className="py-3.5 pl-3 text-right font-mono text-sm text-slate-300">
                          {b.strikeRate.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Open Editorial Bowling Ledger */}
          <section aria-label={`Bowling figures for ${activeInnings.bowlingTeam}`}>
            <div className="mb-3 border-b border-white/15 pb-3">
              <h3 className="font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl">
                Bowling · {activeInnings.bowlingTeam}
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs">
                <caption className="sr-only">
                  Bowling figures for {activeInnings.bowlingTeam}
                </caption>
                <thead className="border-b border-white/[0.08] text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="py-3 pr-4 font-semibold">Bowler</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">O</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">R</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">W</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">Wd/Nb</th>
                    <th scope="col" className="py-3 pl-3 text-right font-semibold">Econ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] tabular-nums">
                  {activeInnings.bowlers.map((bw) => (
                    <tr key={bw.name} className="transition hover:bg-white/[0.025]">
                      <td className="py-3.5 pr-4">
                        <div className="flex items-center gap-3">
                          <PlayerAvatar
                            name={bw.name}
                            accent={bw.wickets > 0 ? 'amber' : 'neutral'}
                            size="md"
                          />
                          <span className="text-sm font-semibold text-white">{bw.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-300">
                        {bw.overs}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-200">
                        {bw.runsConceded}
                      </td>
                      <td className="px-3 py-3.5 text-right font-display text-xl font-bold text-[#c6f135]">
                        {bw.wickets}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-slate-400">
                        {bw.wides}/{bw.noBalls}
                      </td>
                      <td className="py-3.5 pl-3 text-right font-mono text-sm text-slate-300">
                        {bw.economy.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Horizontal Over-by-Over Strip */}
          {activeInnings.overSummaries.length > 0 && (
            <section aria-label="Over-by-over breakdown">
              <h3 className="mb-4 border-b border-white/15 pb-3 font-display text-2xl font-extrabold tracking-wide text-white sm:text-3xl">
                Over-by-Over Scoring
              </h3>
              <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-5">
                {activeInnings.overSummaries.map((ov) => (
                  <div
                    key={ov.over}
                    className="border-t-2 border-white/15 pt-3 tabular-nums"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-semibold text-slate-200">Over {ov.over}</span>
                      <span className="font-mono text-[11px]">
                        {ov.complete ? 'Done' : `${ov.legalBalls}/6`}
                      </span>
                    </div>
                    <div className="mt-1 font-display text-4xl font-extrabold leading-none text-white">
                      {ov.runs}
                      <span className="ml-1 font-sans text-xs font-medium text-slate-400">
                        /{ov.wickets}w
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono text-xs font-semibold text-[#c6f135]">
                      {ov.bucket} runs
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
