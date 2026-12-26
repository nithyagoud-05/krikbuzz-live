import { useState } from 'react';
import type { Scorecard } from '../../shared/cricket.ts';
import pitchDaylight from '../assets/images/cricket_pitch_daylight_1798271871399.jpg';
import { PlayerAvatar, ResilientPhoto } from './ResilientPhoto.tsx';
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
    <div className="space-y-6">
      {/* Sunlit Cricket Pitch Editorial Header */}
      <div className="relative overflow-hidden rounded-2xl border border-[#e3e6e0] bg-[#0b1220]">
        <ResilientPhoto
          src={pitchDaylight}
          alt="Sunlit green cricket pitch and wooden stumps"
          className="h-28 w-full object-cover object-center opacity-85 sm:h-36"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b1220]/88 via-[#0b1220]/55 to-transparent"
        />
        <div className="absolute inset-0 flex flex-col justify-end p-5 sm:p-6">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#c6f135]">
            Full Match Ledger
          </p>
          <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-3xl font-extrabold tracking-wide text-white sm:text-4xl">
              Scorecard
            </h2>
            <span className="font-mono text-xs font-medium text-slate-200 tabular-nums">
              {activeInnings.overs} ov · Extras {activeInnings.extras.total}
            </span>
          </div>
        </div>
      </div>

      {/* Innings Underline Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#e3e6e0]">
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
                className={`relative min-h-[46px] min-w-0 truncate px-3 pb-2.5 text-left font-display text-xl font-bold tracking-wide transition tabular-nums sm:px-4 sm:text-2xl ${
                  active ? 'text-[#0e1520]' : 'text-[#64748b] hover:text-[#0e1520]'
                }`}
              >
                <span>{inn.battingTeam}</span>{' '}
                <span className={active ? 'text-[#3f6212]' : 'text-[#64748b]'}>
                  {inn.runs}/{inn.wickets}
                </span>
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
        <span className="hidden pb-3 text-xs text-[#64748b] tabular-nums sm:inline">
          CRR {activeInnings.runRate.toFixed(2)}
        </span>
      </div>

      {!hasAnyBalls ? (
        <div className="rounded-2xl border border-[#e3e6e0] bg-white px-6 py-12 text-center text-sm text-[#4b5563]">
          No deliveries bowled yet in Innings {selectedInnings}.
        </div>
      ) : (
        <div className="space-y-6">
          {/* Bright White Batting Table */}
          <section
            aria-label={`Batting scorecard for ${activeInnings.battingTeam}`}
            className="overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#e3e6e0] px-4 py-3.5 sm:px-6">
              <h3 className="font-display text-2xl font-extrabold tracking-wide text-[#0e1520]">
                Batting · {activeInnings.battingTeam}
              </h3>
              <span className="font-mono text-xs tabular-nums text-[#64748b]">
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
                <thead className="border-b border-[#e3e6e0] bg-[#f6f7f4] text-xs uppercase tracking-wider text-[#64748b]">
                  <tr>
                    <th scope="col" className="py-3 pl-4 pr-3 font-semibold sm:pl-6">Batter</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">R</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">B</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">4s</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">6s</th>
                    <th scope="col" className="py-3 pl-3 pr-4 text-right font-semibold sm:pr-6">SR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3e6e0] tabular-nums">
                  {activeInnings.batters.map((b) => {
                    const isStriker = activeInnings.currentStriker === b.name && !b.out;
                    return (
                      <tr
                        key={b.name}
                        className={`transition ${
                          isStriker ? 'bg-[#c6f135]/14' : 'hover:bg-[#f6f7f4]'
                        }`}
                      >
                        <td className="py-3.5 pl-4 pr-3 sm:pl-6">
                          <div className="flex items-center gap-3">
                            <PlayerAvatar
                              name={b.name}
                              accent={isStriker ? 'lime' : 'neutral'}
                              size="md"
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-[#0e1520]">
                                {b.name}
                                {isStriker && (
                                  <span className="ml-1 text-[#3f6212]">*</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-xs text-[#64748b]">
                                {b.out ? b.dismissal : 'not out'}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right font-display text-xl font-bold text-[#0e1520]">
                          {b.runs}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-[#4b5563]">
                          {b.balls}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-[#4b5563]">
                          {b.fours}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-sm text-[#4b5563]">
                          {b.sixes}
                        </td>
                        <td className="py-3.5 pl-3 pr-4 text-right font-mono text-sm text-[#4b5563] sm:pr-6">
                          {b.strikeRate.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Bright White Bowling Table */}
          <section
            aria-label={`Bowling figures for ${activeInnings.bowlingTeam}`}
            className="overflow-hidden rounded-2xl border border-[#e3e6e0] bg-white shadow-xs"
          >
            <div className="border-b border-[#e3e6e0] px-4 py-3.5 sm:px-6">
              <h3 className="font-display text-2xl font-extrabold tracking-wide text-[#0e1520]">
                Bowling · {activeInnings.bowlingTeam}
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs">
                <caption className="sr-only">
                  Bowling figures for {activeInnings.bowlingTeam}
                </caption>
                <thead className="border-b border-[#e3e6e0] bg-[#f6f7f4] text-xs uppercase tracking-wider text-[#64748b]">
                  <tr>
                    <th scope="col" className="py-3 pl-4 pr-3 font-semibold sm:pl-6">Bowler</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">O</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">R</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">W</th>
                    <th scope="col" className="px-3 py-3 text-right font-semibold">Wd/Nb</th>
                    <th scope="col" className="py-3 pl-3 pr-4 text-right font-semibold sm:pr-6">Econ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e3e6e0] tabular-nums">
                  {activeInnings.bowlers.map((bw) => (
                    <tr key={bw.name} className="transition hover:bg-[#f6f7f4]">
                      <td className="py-3.5 pl-4 pr-3 sm:pl-6">
                        <div className="flex items-center gap-3">
                          <PlayerAvatar
                            name={bw.name}
                            accent={bw.wickets > 0 ? 'amber' : 'neutral'}
                            size="md"
                          />
                          <span className="text-sm font-semibold text-[#0e1520]">{bw.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-[#4b5563]">
                        {bw.overs}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-[#0e1520]">
                        {bw.runsConceded}
                      </td>
                      <td className="px-3 py-3.5 text-right font-display text-xl font-bold text-[#3f6212]">
                        {bw.wickets}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono text-sm text-[#64748b]">
                        {bw.wides}/{bw.noBalls}
                      </td>
                      <td className="py-3.5 pl-3 pr-4 text-right font-mono text-sm text-[#4b5563] sm:pr-6">
                        {bw.economy.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Over-by-Over Strip */}
          {activeInnings.overSummaries.length > 0 && (
            <section
              aria-label="Over-by-over breakdown"
              className="rounded-2xl border border-[#e3e6e0] bg-white p-4 shadow-xs sm:p-6"
            >
              <h3 className="mb-4 font-display text-2xl font-extrabold tracking-wide text-[#0e1520]">
                Over-by-Over Scoring
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {activeInnings.overSummaries.map((ov) => (
                  <div
                    key={ov.over}
                    className="rounded-xl border border-[#e3e6e0] bg-[#f6f7f4] p-3.5 tabular-nums"
                  >
                    <div className="flex items-center justify-between text-xs text-[#64748b]">
                      <span className="font-semibold text-[#0e1520]">Over {ov.over}</span>
                      <span className="font-mono text-xs">
                        {ov.complete ? 'Done' : `${ov.legalBalls}/6`}
                      </span>
                    </div>
                    <div className="mt-1.5 font-display text-3xl font-extrabold leading-none text-[#0e1520]">
                      {ov.runs}
                      <span className="ml-1 font-sans text-xs font-medium text-[#64748b]">
                        /{ov.wickets}w
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono text-xs font-semibold text-[#3f6212]">
                      {ov.bucket} runs
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Editorial Innings Report placed cleanly below statistical tables */}
      <SummaryCard
        matchId={matchId}
        innings={selectedInnings}
        dbReady={dbReady}
        onJumpToSeq={onJumpToSeq}
      />
    </div>
  );
}
