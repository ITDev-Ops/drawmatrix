import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, Search, Target } from 'lucide-react';
import type { DrawsPageResponse, GameId, NextDrawAccuracyReport } from '../types/lottery';
import { LotteryBall } from './LotteryBall';

interface DrawArchiveProps {
  syncVersion: number;
}

const PAGE_SIZE = 15;

export const DrawArchive: React.FC<DrawArchiveProps> = ({ syncVersion }) => {
  const [gameId, setGameId] = useState<GameId>('megamillions');
  const [search, setSearch] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);
  const [data, setData] = useState<DrawsPageResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [accuracyByKey, setAccuracyByKey] = useState<Record<string, NextDrawAccuracyReport>>({});
  const [loadingAccuracyDate, setLoadingAccuracyDate] = useState<string | null>(null);
  const [accuracyError, setAccuracyError] = useState<string | null>(null);

  const handleToggleAccuracy = async (drawDate: string) => {
    if (expandedDate === drawDate) {
      setExpandedDate(null);
      return;
    }
    setExpandedDate(drawDate);
    setAccuracyError(null);
    const cacheKey = `${gameId}:${drawDate}`;
    if (accuracyByKey[cacheKey]) return;

    setLoadingAccuracyDate(drawDate);
    try {
      const res = await fetch(`/api/accuracy/${gameId}?asOfDate=${encodeURIComponent(drawDate)}`);
      if (!res.ok) throw new Error('Accuracy fetch failed');
      const report = (await res.json()) as NextDrawAccuracyReport;
      setAccuracyByKey((prev) => ({ ...prev, [cacheKey]: report }));
    } catch {
      setAccuracyError('Unable to compute next-draw accuracy for this draw.');
    } finally {
      setLoadingAccuracyDate(null);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setOffset(0);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    const loadDraws = async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          offset: String(offset),
        });
        if (debouncedSearch) {
          params.set('search', debouncedSearch);
        }
        const res = await fetch(`/api/draws/${gameId}?${params.toString()}`);
        if (!res.ok) throw new Error('Failed to load draw archive');
        const json = (await res.json()) as DrawsPageResponse;
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError('Unable to load historical draws.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadDraws();
    return () => {
      cancelled = true;
    };
  }, [gameId, offset, debouncedSearch, syncVersion]);

  const handleExportCsv = () => {
    if (!data || data.draws.length === 0) return;
    const bonusHeader = gameId === 'megamillions' ? 'MegaBall' : 'Powerball';
    const header = `DrawDate,Ball1,Ball2,Ball3,Ball4,Ball5,${bonusHeader},Multiplier`;
    const rows = data.draws.map(
      (d) =>
        `${d.drawDate},${d.whiteBalls.join(',')},${d.bonusBall},${d.multiplier ?? ''}`
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${gameId}-draws-page.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const total = data?.total ?? 0;
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const bonusVariant = gameId === 'megamillions' ? 'mega' : 'power';

  return (
    <section
      id="archive"
      className="scroll-mt-24 rounded-xl bg-[#111827] border border-slate-800/80 p-6 sm:p-8 space-y-6"
    >
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div className="space-y-1">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-50">
            Historical Draw Archive
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            Search official drawing records stored in the local database by ball number or date (YYYY-MM).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0D131F] border border-slate-800/90">
            <button
              type="button"
              onClick={() => {
                setGameId('megamillions');
                setOffset(0);
                setExpandedDate(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                gameId === 'megamillions'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mega Millions
            </button>
            <button
              type="button"
              onClick={() => {
                setGameId('powerball');
                setOffset(0);
                setExpandedDate(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                gameId === 'powerball'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Powerball
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!data || data.draws.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white border border-slate-700/80 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            Download CSV
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by date (2026-11) or ball number (19)"
            aria-label="Filter historical draws"
            className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#0D131F] border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-slate-600"
          />
        </div>
        <p className="text-xs text-slate-400 font-mono tabular-nums">
          {total.toLocaleString()} matching records
        </p>
      </div>

      {/* Table */}
      <div className="border border-slate-800/80 rounded-lg overflow-x-auto">
        <table className="w-full text-left text-xs min-w-[700px]">
          <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
            <tr>
              <th className="py-3 px-4 font-medium">Draw Date</th>
              <th className="py-3 px-4 font-medium">Winning Numbers</th>
              <th className="py-3 px-4 font-medium text-right">Sum</th>
              <th className="py-3 px-4 font-medium text-right">Odd / Even</th>
              <th className="py-3 px-4 font-medium text-right">Multiplier</th>
              <th className="py-3 px-4 font-medium text-right">Next Draw Accuracy</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {loading && !data ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx}>
                  <td colSpan={6} className="py-3 px-4">
                    <div className="h-6 bg-slate-800/60 rounded animate-pulse" />
                  </td>
                </tr>
              ))
            ) : error ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-rose-400">
                  {error}
                </td>
              </tr>
            ) : !data || data.draws.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-400">
                  No historical drawings matched &ldquo;{debouncedSearch}&rdquo;.
                </td>
              </tr>
            ) : (
              data.draws.map((draw) => {
                const sum = draw.whiteBalls.reduce((a, b) => a + b, 0);
                const oddCount = draw.whiteBalls.filter((n) => n % 2 === 1).length;
                const isExpanded = expandedDate === draw.drawDate;
                const report = accuracyByKey[`${gameId}:${draw.drawDate}`];
                const isFetchingReport = loadingAccuracyDate === draw.drawDate;
                const matchedSet = new Set(report?.accuracy?.matchedWhiteBalls ?? []);

                return (
                  <React.Fragment key={`${gameId}-${draw.drawDate}`}>
                    <tr className="hover:bg-slate-800/30 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {draw.drawDate}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-1.5">
                          {draw.whiteBalls.map((n) => (
                            <LotteryBall key={n} number={n} size="xs" />
                          ))}
                          <span className="text-slate-600 font-mono px-0.5">+</span>
                          <LotteryBall number={draw.bonusBall} variant={bonusVariant} size="xs" />
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {sum}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-400">
                        {oddCount}O / {5 - oddCount}E
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                        {draw.multiplier ? `${draw.multiplier}x` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleAccuracy(draw.drawDate)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-700/80 text-xs text-slate-200 hover:text-white hover:border-slate-500 transition-colors cursor-pointer"
                        >
                          <Target className="w-3 h-3 text-emerald-400" />
                          {isExpanded ? 'Hide' : 'Assess Next Draw'}
                          {isExpanded ? (
                            <ChevronUp className="w-3 h-3" />
                          ) : (
                            <ChevronDown className="w-3 h-3" />
                          )}
                        </button>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-[#0D131F]">
                        <td colSpan={6} className="p-4 border-t border-slate-800/80">
                          {isFetchingReport ? (
                            <p className="text-xs text-slate-400 animate-pulse">
                              Computing walk-forward next generated draw from {draw.drawDate}...
                            </p>
                          ) : accuracyError && !report ? (
                            <p className="text-xs text-rose-400">{accuracyError}</p>
                          ) : report ? (
                            <div className="space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <p className="text-slate-300">
                                  <span className="font-semibold text-slate-100">
                                    Next Generated Draw Accuracy
                                  </span>
                                  {' · '}
                                  Model trained on{' '}
                                  <span className="font-mono text-slate-200">
                                    {report.drawsUsedForModel.toLocaleString()}
                                  </span>{' '}
                                  draws through{' '}
                                  <span className="font-mono text-slate-200">
                                    {report.asOfDrawDate}
                                  </span>{' '}
                                  → Target{' '}
                                  <span className="font-mono text-slate-100">
                                    {report.targetDrawDate ?? 'Next Draw'}
                                  </span>
                                </p>
                                <span className="font-mono text-[11px] text-slate-400">
                                  Alignment {report.generatedDraw.empiricalAlignmentScore}/100
                                </span>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div className="rounded-md bg-[#111827] border border-slate-800 p-3 space-y-2">
                                  <p className="text-[11px] font-medium text-slate-400">
                                    Generated Next Draw ({report.generatedDraw.source === 'locked_user_pick' ? 'Saved Pick' : 'Walk-Forward Model'})
                                  </p>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    {report.generatedDraw.whiteBalls.map((n) => (
                                      <LotteryBall
                                        key={n}
                                        number={n}
                                        size="xs"
                                        matched={matchedSet.has(n)}
                                      />
                                    ))}
                                    <span className="text-slate-600 font-mono px-0.5">+</span>
                                    <LotteryBall
                                      number={report.generatedDraw.bonusBall}
                                      variant={bonusVariant}
                                      size="xs"
                                      matched={report.accuracy?.matchedBonus ?? false}
                                    />
                                    <span className="ml-2 text-[11px] font-mono text-slate-400">
                                      Sum {report.generatedDraw.sum} · {report.generatedDraw.oddCount}O/{report.generatedDraw.evenCount}E
                                    </span>
                                  </div>
                                </div>

                                <div className="rounded-md bg-[#111827] border border-slate-800 p-3 space-y-2">
                                  <p className="text-[11px] font-medium text-slate-400">
                                    Actual Official Next Draw ({report.actualNextDraw?.drawDate ?? 'Upcoming / Pending'})
                                  </p>
                                  {report.actualNextDraw ? (
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {report.actualNextDraw.whiteBalls.map((n) => (
                                        <LotteryBall key={n} number={n} size="xs" />
                                      ))}
                                      <span className="text-slate-600 font-mono px-0.5">+</span>
                                      <LotteryBall
                                        number={report.actualNextDraw.bonusBall}
                                        variant={bonusVariant}
                                        size="xs"
                                      />
                                      <span className="ml-2 text-[11px] font-mono text-slate-400">
                                        Sum {report.accuracy?.actualSum} · {report.accuracy?.actualOddCount}O/{5 - (report.accuracy?.actualOddCount ?? 0)}E
                                      </span>
                                    </div>
                                  ) : (
                                    <p className="text-xs text-slate-400">
                                      Official draw for {report.targetDrawDate ?? 'this target'} has not been recorded yet.
                                    </p>
                                  )}
                                </div>
                              </div>

                              {report.accuracy && (
                                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">White Matches</p>
                                    <p className={`font-mono font-semibold mt-0.5 ${report.accuracy.matchedWhiteCount > 0 ? 'text-emerald-400' : 'text-slate-200'}`}>
                                      {report.accuracy.matchedWhiteCount} / 5
                                    </p>
                                  </div>
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">Bonus Ball</p>
                                    <p className={`font-mono font-semibold mt-0.5 ${report.accuracy.matchedBonus ? 'text-emerald-400' : 'text-slate-200'}`}>
                                      {report.accuracy.matchedBonus ? 'Hit' : 'Miss'}
                                    </p>
                                  </div>
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">Ball Accuracy</p>
                                    <p className="font-mono font-semibold text-slate-100 mt-0.5">
                                      {report.accuracy.ballAccuracyPct}%
                                    </p>
                                  </div>
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">Near-Miss (±1)</p>
                                    <p className="font-mono font-semibold text-slate-100 mt-0.5">
                                      {report.accuracy.nearMissWhiteCount} balls
                                    </p>
                                  </div>
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">Sum Δ / Parity</p>
                                    <p className="font-mono font-semibold text-slate-100 mt-0.5">
                                      ±{report.accuracy.sumError} · {report.accuracy.parityMatch ? '✓' : '✗'}
                                    </p>
                                  </div>
                                  <div className="rounded bg-[#111827] border border-slate-800 px-2.5 py-1.5">
                                    <p className="text-[10px] text-slate-400">Outcome Tier</p>
                                    <p className="font-mono font-semibold text-slate-100 mt-0.5 truncate" title={report.accuracy.prizeTier}>
                                      {report.accuracy.prizeTier}
                                    </p>
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between gap-4 pt-1">
        <p className="text-xs text-slate-400 font-mono tabular-nums">
          Page {currentPage} of {totalPages}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={offset === 0 || loading}
            onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 cursor-pointer transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Previous
          </button>
          <button
            type="button"
            disabled={offset + PAGE_SIZE >= total || loading}
            onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 cursor-pointer transition-colors"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
};
