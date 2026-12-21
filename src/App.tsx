import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { DrawArchive } from './components/DrawArchive';
import { GameSection } from './components/GameSection';
import type { GameAnalytics, LookbackWindow, OverviewResponse } from './types/lottery';

function formatSyncTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Not yet synced';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Recently updated';
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function App() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [megaAnalytics, setMegaAnalytics] = useState<GameAnalytics | null>(null);
  const [powerAnalytics, setPowerAnalytics] = useState<GameAnalytics | null>(null);
  const [megaWindow, setMegaWindow] = useState<LookbackWindow>('all');
  const [powerWindow, setPowerWindow] = useState<LookbackWindow>('all');
  const [loadingMega, setLoadingMega] = useState<boolean>(true);
  const [loadingPower, setLoadingPower] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncVersion, setSyncVersion] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch('/api/overview');
      if (!res.ok) throw new Error('Overview fetch failed');
      const data = (await res.json()) as OverviewResponse;
      setOverview(data);
    } catch {
      setError('Unable to reach the lottery analytics server.');
    }
  }, []);

  const fetchGameAnalytics = useCallback(
    async (game: 'megamillions' | 'powerball', win: LookbackWindow) => {
      if (game === 'megamillions') setLoadingMega(true);
      else setLoadingPower(true);
      try {
        const res = await fetch(`/api/analytics/${game}?window=${win}`);
        if (!res.ok) throw new Error(`Analytics fetch failed for ${game}`);
        const data = (await res.json()) as GameAnalytics;
        if (game === 'megamillions') setMegaAnalytics(data);
        else setPowerAnalytics(data);
        setError(null);
      } catch {
        setError('Unable to load statistical draw analytics.');
      } finally {
        if (game === 'megamillions') setLoadingMega(false);
        else setLoadingPower(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview, syncVersion]);

  useEffect(() => {
    fetchGameAnalytics('megamillions', megaWindow);
  }, [fetchGameAnalytics, megaWindow, syncVersion]);

  useEffect(() => {
    fetchGameAnalytics('powerball', powerWindow);
  }, [fetchGameAnalytics, powerWindow, syncVersion]);

  const handleManualSync = async () => {
    setSyncing(true);
    setSyncNotice(null);
    try {
      const res = await fetch('/api/sync', { method: 'POST' });
      if (!res.ok) throw new Error('Sync request failed');
      const payload = (await res.json()) as {
        addedDraws: { megamillions: number; powerball: number };
        totalDraws: { megamillions: number; powerball: number };
      };
      setSyncVersion((v) => v + 1);
      const totalAdded = payload.addedDraws.megamillions + payload.addedDraws.powerball;
      setSyncNotice(
        totalAdded > 0
          ? `Added ${totalAdded} new official draw${totalAdded === 1 ? '' : 's'}.`
          : `Database up to date (${(
              payload.totalDraws.megamillions + payload.totalDraws.powerball
            ).toLocaleString()} total draws).`
      );
    } catch {
      setSyncNotice('Could not reach official lottery feeds right now.');
    } finally {
      setSyncing(false);
    }
  };

  const totalStoredDraws =
    (overview?.megamillions.totalDrawsStored ?? 0) + (overview?.powerball.totalDrawsStored ?? 0);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0B0F17]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#overview"
            className="text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            DrawMetrics
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-400"
          >
            <a
              href="#overview"
              className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Overview
            </a>
            <a
              href="#megamillions"
              className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Mega Millions
            </a>
            <a
              href="#powerball"
              className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Powerball
            </a>
            <a
              href="#archive"
              className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Draw Archive
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-100 text-slate-950 hover:bg-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync Latest Draws'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main id="overview" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-10">
        {/* Intro Header & Pipeline Metadata */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-2">
          <div className="space-y-2.5 max-w-2xl">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-50 text-balance">
              Historical Lottery Analytics &amp; Weighted Generator
            </h1>
            <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
              Statistical analysis across official Mega Millions and Powerball drawings, combining
              appearance frequencies, overdue draw gaps, co-occurring pairs and triplets, positional
              tendencies, and Markov transition distributions with uniform random sampling.
            </p>
          </div>

          <div className="text-xs text-slate-400 space-y-1 lg:text-right font-mono tabular-nums shrink-0">
            <p className="text-slate-300">
              {totalStoredDraws > 0
                ? `${totalStoredDraws.toLocaleString()} official draws indexed`
                : 'Loading official draws...'}
            </p>
            <p>
              {overview?.cronDescription ?? 'Weekly · Sundays at 08:00 UTC'}
              {' · '}
              Synced {formatSyncTimestamp(overview?.megamillions.lastSyncedAt)}
            </p>
            {syncNotice && <p className="text-emerald-400">{syncNotice}</p>}
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-900/60 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        {/* Section 1: Mega Millions */}
        <GameSection
          gameId="megamillions"
          analytics={megaAnalytics}
          loading={loadingMega}
          windowValue={megaWindow}
          onWindowChange={setMegaWindow}
          onRefreshAnalytics={() => fetchGameAnalytics('megamillions', megaWindow)}
          onSyncLatest={handleManualSync}
        />

        {/* Section 2: Powerball */}
        <GameSection
          gameId="powerball"
          analytics={powerAnalytics}
          loading={loadingPower}
          windowValue={powerWindow}
          onWindowChange={setPowerWindow}
          onRefreshAnalytics={() => fetchGameAnalytics('powerball', powerWindow)}
          onSyncLatest={handleManualSync}
        />

        {/* Section 3: Historical Draw Archive */}
        <DrawArchive syncVersion={syncVersion} />
      </main>

      {/* Quiet Grounded Footer */}
      <footer className="border-t border-slate-800/80 mt-14">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-400">
          <p className="text-slate-300">
            For educational and entertainment purposes only. Lottery drawings are random games of chance.
          </p>
          <p className="text-slate-500 whitespace-nowrap">
            Data: NY State Open Data (SODA API) · Weekly automated sync
          </p>
        </div>
      </footer>
    </div>
  );
}
