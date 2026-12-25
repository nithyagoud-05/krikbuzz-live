import { useState } from 'react';
import type { Scorecard } from '../../shared/cricket.ts';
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b1117] p-0.5 text-xs">
          {([1, 2] as const).map((innNum) => {
            const inn = scorecard.innings[innNum - 1];
            const active = selectedInnings === innNum;
            return (
              <button
                key={innNum}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedInnings(innNum)}
                className={`min-h-[38px] rounded-md px-3 font-medium transition tabular-nums ${
                  active
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {inn.battingTeam} {inn.runs}/{inn.wickets}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-slate-400">
          Rebuilt purely from stored balls · extras included
        </span>
      </div>

      <SummaryCard
        matchId={matchId}
        innings={selectedInnings}
        dbReady={dbReady}
        onJumpToSeq={onJumpToSeq}
      />

      {!hasAnyBalls ? (
        <div className="rounded-xl border border-slate-800 bg-[#121a23] px-4 py-10 text-center text-sm text-slate-400">
          No deliveries bowled yet in Innings {selectedInnings}.
        </div>
      ) : (
        <>
          {/* Batting table */}
          <section className="overflow-hidden rounded-xl border border-slate-800 bg-[#121a23]">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Batting · {activeInnings.battingTeam}
              </h3>
              <span className="text-xs tabular-nums text-slate-400">
                Extras: {activeInnings.extras.total} (wd {activeInnings.extras.wides}, nb{' '}
                {activeInnings.extras.noballs}, b {activeInnings.extras.byes}, lb{' '}
                {activeInnings.extras.legbyes})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Batting scorecard for {activeInnings.battingTeam}</caption>
                <thead className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Batter</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">R</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">B</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">4s</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">6s</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">SR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 tabular-nums">
                  {activeInnings.batters.map((b) => {
                    const isStriker = activeInnings.currentStriker === b.name && !b.out;
                    return (
                      <tr key={b.name} className="hover:bg-slate-800/25">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-100">
                            {b.name}
                            {isStriker ? <span className="ml-1 text-emerald-400">*</span> : null}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {b.out ? b.dismissal : 'not out'}
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-right font-semibold text-white">{b.runs}</td>
                        <td className="px-2 py-2.5 text-right text-slate-300">{b.balls}</td>
                        <td className="px-2 py-2.5 text-right text-slate-300">{b.fours}</td>
                        <td className="px-2 py-2.5 text-right text-slate-300">{b.sixes}</td>
                        <td className="px-4 py-2.5 text-right text-slate-300">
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
          <section className="overflow-hidden rounded-xl border border-slate-800 bg-[#121a23]">
            <div className="border-b border-slate-800 px-4 py-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Bowling · {activeInnings.bowlingTeam}
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Bowling figures for {activeInnings.bowlingTeam}</caption>
                <thead className="border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Bowler</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">O</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">R</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">W</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Wd/Nb</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Econ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 tabular-nums">
                  {activeInnings.bowlers.map((bw) => (
                    <tr key={bw.name} className="hover:bg-slate-800/25">
                      <td className="px-4 py-2.5 font-medium text-slate-100">{bw.name}</td>
                      <td className="px-2 py-2.5 text-right text-slate-300">{bw.overs}</td>
                      <td className="px-2 py-2.5 text-right text-slate-200">{bw.runsConceded}</td>
                      <td className="px-2 py-2.5 text-right font-semibold text-emerald-300">
                        {bw.wickets}
                      </td>
                      <td className="px-2 py-2.5 text-right text-slate-400">
                        {bw.wides}/{bw.noBalls}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-300">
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
            <section className="rounded-xl border border-slate-800 bg-[#121a23] p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Over Runs &amp; Buckets
              </h3>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                {activeInnings.overSummaries.map((ov) => (
                  <div
                    key={ov.over}
                    className="rounded-lg border border-slate-800 bg-[#0b1117] px-3 py-2 text-xs tabular-nums"
                  >
                    <div className="flex items-center justify-between text-slate-400">
                      <span>Ov {ov.over}</span>
                      <span>{ov.complete ? 'Done' : `${ov.legalBalls}/6`}</span>
                    </div>
                    <div className="mt-1 text-base font-bold text-white">
                      {ov.runs}
                      <span className="ml-1 text-xs font-normal text-slate-400">
                        /{ov.wickets}w
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] font-medium text-emerald-300">
                      Bucket: {ov.bucket}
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
