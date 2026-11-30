import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { GameAnalytics, GameId } from '../types/lottery';
import { LotteryBall } from './LotteryBall';

type AnalyticsTab = 'frequency' | 'overdue' | 'cooccurrence' | 'patterns';

interface GameAnalyticsPanelProps {
  analytics: GameAnalytics;
  gameId: GameId;
}

export const GameAnalyticsPanel: React.FC<GameAnalyticsPanelProps> = ({ analytics, gameId }) => {
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('frequency');
  const [ballPool, setBallPool] = useState<'white' | 'bonus'>('white');

  const isMega = gameId === 'megamillions';
  const accentHex = isMega ? '#EAB308' : '#E11D48';
  const bonusVariant = isMega ? 'mega' : 'power';

  const activeStats = ballPool === 'white' ? analytics.whiteBallStats : analytics.bonusBallStats;
  const expectedLine = activeStats[0]?.expectedCount ?? 0;

  const overdueChartData = useMemo(() => {
    const source = ballPool === 'white' ? analytics.overdueWhiteBalls : analytics.overdueBonusBalls;
    return source.slice(0, 10).map((s) => ({
      ball: s.number < 10 ? `0${s.number}` : String(s.number),
      overdueGap: s.overdueGap,
      averageGap: s.averageGap,
      overdueRatio: s.overdueRatio,
      lastSeenDate: s.lastSeenDate ?? 'Never in window',
    }));
  }, [analytics, ballPool]);

  return (
    <div className="border-t border-slate-800/80 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0D131F] border border-slate-800/90"
          role="tablist"
          aria-label={`${analytics.summary.config.name} statistical views`}
        >
          {(
            [
              { id: 'frequency', label: 'Frequency Chart' },
              { id: 'overdue', label: 'Overdue Gaps' },
              { id: 'cooccurrence', label: 'Pairs & Triplets' },
              { id: 'patterns', label: 'Positional & Markov' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {(activeTab === 'frequency' || activeTab === 'overdue') && (
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0D131F] border border-slate-800/90">
            <button
              onClick={() => setBallPool('white')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                ballPool === 'white'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              White Balls (1–{analytics.summary.config.whiteBallMax})
            </button>
            <button
              onClick={() => setBallPool('bonus')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                ballPool === 'bonus'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {analytics.summary.config.bonusName} (1–{analytics.summary.config.bonusBallMax})
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: FREQUENCY CHART (HOT & COLD) */}
      {activeTab === 'frequency' && (
        <div className="space-y-6">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h4 className="text-sm font-semibold text-slate-200">
                {ballPool === 'white' ? 'White Ball' : analytics.summary.config.bonusName} Appearance Frequency
              </h4>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                Uniform expected mean: {expectedLine} draws · Sample: {analytics.summary.totalDrawsAnalyzed} draws
              </p>
            </div>
            <div className="h-64 w-full bg-[#0D131F] border border-slate-800/80 rounded-lg p-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activeStats} margin={{ top: 10, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="number"
                    tick={{ fill: '#94A3B8', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                    interval={ballPool === 'white' ? 4 : 0}
                    axisLine={{ stroke: '#1E293B' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#94A3B8', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(value: unknown, _name: unknown, props: { payload?: { percentage?: number; overdueGap?: number; classification?: string } }) => {
                      const payload = props.payload;
                      return [
                        `${String(value)} draws (${payload?.percentage ?? 0}% · gap ${payload?.overdueGap ?? 0})`,
                        payload?.classification === 'hot'
                          ? 'Hot'
                          : payload?.classification === 'cold'
                            ? 'Cold'
                            : 'Nominal',
                      ];
                    }}
                    labelFormatter={(label) =>
                      `${ballPool === 'white' ? 'White Ball' : analytics.summary.config.bonusName} #${String(label)}`
                    }
                  />
                  <ReferenceLine
                    y={expectedLine}
                    stroke="#64748B"
                    strokeDasharray="4 4"
                    label={{
                      value: 'Expected Mean',
                      position: 'insideTopRight',
                      fill: '#94A3B8',
                      fontSize: 10,
                    }}
                  />
                  <Bar dataKey="count" radius={[3, 3, 0, 0]} maxBarSize={20}>
                    {activeStats.map((entry) => (
                      <Cell
                        key={entry.number}
                        fill={
                          entry.classification === 'hot'
                            ? accentHex
                            : entry.classification === 'cold'
                              ? '#334155'
                              : '#475569'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Hot & Cold Tables */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <div className="flex items-baseline justify-between mb-3">
                <h4 className="text-sm font-semibold text-slate-200">Hottest Numbers</h4>
                <span className="text-xs text-slate-400">Most frequent appearances</span>
              </div>
              <div className="border border-slate-800/80 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Ball</th>
                      <th className="py-2.5 px-3 font-medium text-right">Count</th>
                      <th className="py-2.5 px-3 font-medium text-right">Rate</th>
                      <th className="py-2.5 px-3 font-medium text-right">vs. Mean</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(ballPool === 'white' ? analytics.hotWhiteBalls : analytics.hotBonusBalls)
                      .slice(0, 6)
                      .map((item) => (
                        <tr key={item.number} className="hover:bg-slate-800/30 transition-colors">
                          <td className="py-2 px-3">
                            <LotteryBall
                              number={item.number}
                              variant={ballPool === 'white' ? 'white' : bonusVariant}
                              size="xs"
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-100">
                            {item.count}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                            {item.percentage.toFixed(1)}%
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-400">
                            {item.deviation >= 0 ? `+${item.deviation}` : item.deviation}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between mb-3">
                <h4 className="text-sm font-semibold text-slate-200">Coldest Numbers</h4>
                <span className="text-xs text-slate-400">Fewest appearances</span>
              </div>
              <div className="border border-slate-800/80 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Ball</th>
                      <th className="py-2.5 px-3 font-medium text-right">Count</th>
                      <th className="py-2.5 px-3 font-medium text-right">Rate</th>
                      <th className="py-2.5 px-3 font-medium text-right">vs. Mean</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {(ballPool === 'white'
                      ? analytics.coldWhiteBalls
                      : [...analytics.bonusBallStats].sort((a, b) => a.count - b.count)
                    )
                      .slice(0, 6)
                      .map((item) => (
                        <tr key={item.number} className="hover:bg-slate-800/30 transition-colors">
                          <td className="py-2 px-3">
                            <LotteryBall
                              number={item.number}
                              variant={ballPool === 'white' ? 'white' : bonusVariant}
                              size="xs"
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-100">
                            {item.count}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                            {item.percentage.toFixed(1)}%
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                            {item.deviation >= 0 ? `+${item.deviation}` : item.deviation}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: OVERDUE GAPS */}
      {activeTab === 'overdue' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6">
            <div className="flex items-baseline justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-200">Longest Current Draw Gaps</h4>
              <span className="text-xs text-slate-400">Draws elapsed since last drawn</span>
            </div>
            <div className="h-72 w-full bg-[#0D131F] border border-slate-800/80 rounded-lg p-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={overdueChartData}
                  layout="vertical"
                  margin={{ top: 6, right: 16, left: 0, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fill: '#94A3B8', fontSize: 10, fontFamily: 'JetBrains Mono' }}
                    axisLine={{ stroke: '#1E293B' }}
                    tickLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="ball"
                    tick={{ fill: '#E2E8F0', fontSize: 11, fontFamily: 'JetBrains Mono' }}
                    axisLine={false}
                    tickLine={false}
                    width={32}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F1F5F9',
                    }}
                    formatter={(val: unknown, name: unknown) => [
                      `${String(val)} draws`,
                      name === 'overdueGap' ? 'Current Gap' : 'Historical Avg Gap',
                    ]}
                  />
                  <Bar dataKey="overdueGap" fill={accentHex} radius={[0, 3, 3, 0]} barSize={14} />
                  <Bar dataKey="averageGap" fill="#334155" radius={[0, 3, 3, 0]} barSize={8} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="flex items-baseline justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-200">Overdue Breakdown</h4>
              <span className="text-xs text-slate-400">Current gap vs. average interval</span>
            </div>
            <div className="border border-slate-800/80 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Ball</th>
                    <th className="py-2.5 px-3 font-medium text-right">Draws Missed</th>
                    <th className="py-2.5 px-3 font-medium text-right">Avg Gap</th>
                    <th className="py-2.5 px-3 font-medium text-right">Gap Ratio</th>
                    <th className="py-2.5 px-3 font-medium text-right">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {(ballPool === 'white' ? analytics.overdueWhiteBalls : analytics.overdueBonusBalls)
                    .slice(0, 8)
                    .map((item) => (
                      <tr key={item.number} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-2 px-3">
                          <LotteryBall
                            number={item.number}
                            variant={ballPool === 'white' ? 'white' : bonusVariant}
                            size="xs"
                          />
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                          {item.overdueGap}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                          {item.averageGap}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-400">
                          {item.overdueRatio.toFixed(2)}x
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                          {item.lastSeenDate ?? '—'}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PAIRS & TRIPLETS CO-OCCURRENCE */}
      {activeTab === 'cooccurrence' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <div className="flex items-baseline justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-200">Top White-Ball Pairs</h4>
              <span className="text-xs text-slate-400">Most frequent 2-number co-occurrences</span>
            </div>
            <div className="border border-slate-800/80 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Pair</th>
                    <th className="py-2.5 px-3 font-medium text-right">Co-Occurrences</th>
                    <th className="py-2.5 px-3 font-medium text-right">Share</th>
                    <th className="py-2.5 px-3 font-medium text-right">Last Drawn</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {analytics.topPairs.slice(0, 8).map((pair) => (
                    <tr
                      key={pair.numbers.join('-')}
                      className="hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-1.5">
                          <LotteryBall number={pair.numbers[0]} size="xs" />
                          <LotteryBall number={pair.numbers[1]} size="xs" />
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                        {pair.count}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                        {pair.percentage.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                        {pair.lastSeenDate}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between mb-3">
              <h4 className="text-sm font-semibold text-slate-200">Top White-Ball Triplets</h4>
              <span className="text-xs text-slate-400">Most frequent 3-number co-occurrences</span>
            </div>
            <div className="border border-slate-800/80 rounded-lg overflow-hidden">
              {analytics.topTriplets.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No repeating 3-number triplets within the selected lookback window. Switch to &ldquo;All Draws&rdquo; for deeper co-occurrence history.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Triplet</th>
                      <th className="py-2.5 px-3 font-medium text-right">Co-Occurrences</th>
                      <th className="py-2.5 px-3 font-medium text-right">Share</th>
                      <th className="py-2.5 px-3 font-medium text-right">Last Drawn</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {analytics.topTriplets.slice(0, 8).map((trip) => (
                      <tr
                        key={trip.numbers.join('-')}
                        className="hover:bg-slate-800/30 transition-colors"
                      >
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1.5">
                            <LotteryBall number={trip.numbers[0]} size="xs" />
                            <LotteryBall number={trip.numbers[1]} size="xs" />
                            <LotteryBall number={trip.numbers[2]} size="xs" />
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-100">
                          {trip.count}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                          {trip.percentage.toFixed(2)}%
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                          {trip.lastSeenDate}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: POSITIONAL & MARKOV PATTERNS */}
      {activeTab === 'patterns' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Sorted Position Tendencies */}
            <div className="lg:col-span-7">
              <div className="flex items-baseline justify-between mb-3">
                <h4 className="text-sm font-semibold text-slate-200">Sorted Positional Distribution</h4>
                <span className="text-xs text-slate-400">Empirical range across sorted Ball 1–5 slots</span>
              </div>
              <div className="border border-slate-800/80 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Slot</th>
                      <th className="py-2.5 px-3 font-medium text-right">Mean</th>
                      <th className="py-2.5 px-3 font-medium text-right">Median</th>
                      <th className="py-2.5 px-3 font-medium text-right">Range</th>
                      <th className="py-2.5 px-3 font-medium text-right">Most Common</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {analytics.positionalStats.map((pos) => (
                      <tr key={pos.position} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-2.5 px-3 font-medium text-slate-200">
                          Position {pos.position}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-100">
                          {pos.mean}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                          {pos.median}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                          {pos.minObserved}–{pos.maxObserved}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">
                          {pos.topNumbers
                            .slice(0, 3)
                            .map((t) => `#${t.number}`)
                            .join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Markov Transition Candidates */}
            <div className="lg:col-span-5">
              <div className="flex items-baseline justify-between mb-3">
                <h4 className="text-sm font-semibold text-slate-200">Markov Transition Index</h4>
                <span className="text-xs text-slate-400">Conditioned on latest draw</span>
              </div>
              <div className="border border-slate-800/80 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2.5 px-3 font-medium">Candidate</th>
                      <th className="py-2.5 px-3 font-medium text-right">Rel. Index</th>
                      <th className="py-2.5 px-3 font-medium text-right">Follows</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {analytics.markovTopCandidates.slice(0, 6).map((item) => (
                      <tr key={item.number} className="hover:bg-slate-800/30 transition-colors">
                        <td className="py-2 px-3">
                          <LotteryBall number={item.number} size="xs" />
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-100">
                          {item.score.toFixed(2)}x
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                          {item.triggeredBy.length > 0
                            ? item.triggeredBy.slice(0, 3).map((n) => `#${n}`).join(', ')
                            : 'Broad mix'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Sum & Odd/Even Distribution */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <h4 className="text-sm font-semibold text-slate-200 mb-3">White-Ball Sum Distribution</h4>
              <div className="space-y-2.5">
                {analytics.sumDistribution.map((bucket) => (
                  <div key={bucket.rangeLabel} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300 font-mono tabular-nums">{bucket.rangeLabel}</span>
                      <span className="text-slate-400 font-mono tabular-nums">
                        {bucket.count} ({bucket.percentage}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.min(100, bucket.percentage * 2.2)}%`,
                          backgroundColor: accentHex,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold text-slate-200 mb-3">Odd / Even Parity Distribution</h4>
              <div className="space-y-2.5">
                {analytics.oddEvenSplit.map((row) => (
                  <div key={row.label} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-slate-300">{row.label}</span>
                      <span className="text-slate-400 font-mono tabular-nums">
                        {row.count} ({row.percentage}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-slate-400 transition-all duration-300"
                        style={{ width: `${Math.min(100, row.percentage * 2.2)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
