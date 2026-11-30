import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import type { DrawsPageResponse, GameId } from '../types/lottery';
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
        <table className="w-full text-left text-xs min-w-[600px]">
          <thead className="bg-[#0D131F] text-slate-400 border-b border-slate-800/80">
            <tr>
              <th className="py-3 px-4 font-medium">Draw Date</th>
              <th className="py-3 px-4 font-medium">Winning Numbers</th>
              <th className="py-3 px-4 font-medium text-right">Sum</th>
              <th className="py-3 px-4 font-medium text-right">Odd / Even</th>
              <th className="py-3 px-4 font-medium text-right">Multiplier</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {loading && !data ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx}>
                  <td colSpan={5} className="py-3 px-4">
                    <div className="h-6 bg-slate-800/60 rounded animate-pulse" />
                  </td>
                </tr>
              ))
            ) : error ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-rose-400">
                  {error}
                </td>
              </tr>
            ) : !data || data.draws.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-slate-400">
                  No historical drawings matched &ldquo;{debouncedSearch}&rdquo;.
                </td>
              </tr>
            ) : (
              data.draws.map((draw) => {
                const sum = draw.whiteBalls.reduce((a, b) => a + b, 0);
                const oddCount = draw.whiteBalls.filter((n) => n % 2 === 1).length;
                return (
                  <tr
                    key={`${gameId}-${draw.drawDate}`}
                    className="hover:bg-slate-800/30 transition-colors"
                  >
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
                  </tr>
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
