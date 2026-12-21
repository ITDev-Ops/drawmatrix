import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Lock, RefreshCw, Sparkles, Target } from 'lucide-react';
import type {
  DrawAccuracyMetrics,
  GameAnalytics,
  GameId,
  GenerateResponse,
  LockedPeriodSelection,
  LookbackWindow,
  WalkForwardAccuracySummary,
} from '../types/lottery';
import { AiPeriodSynthesis } from './AiPeriodSynthesis';
import { GameAnalyticsPanel } from './GameAnalyticsPanel';
import { LotteryBall } from './LotteryBall';

interface GameSectionProps {
  gameId: GameId;
  analytics: GameAnalytics | null;
  loading: boolean;
  windowValue: LookbackWindow;
  onWindowChange: (window: LookbackWindow) => void;
  onRefreshAnalytics?: () => void;
  onSyncLatest?: () => Promise<void> | void;
}

function formatDateReadable(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) return isoDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDateWithWeekday(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) return isoDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDaysUntil(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(year, month - 1, day);
  const diffDays = Math.round((targetUtc - todayUtc) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return 'Drawing today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays > 1) return `In ${diffDays} days`;
  return 'Awaiting official results';
}

export const GameSection: React.FC<GameSectionProps> = ({
  gameId,
  analytics,
  loading,
  windowValue,
  onWindowChange,
  onRefreshAnalytics,
  onSyncLatest,
}) => {
  const [lockedSelection, setLockedSelection] = useState<LockedPeriodSelection | null>(null);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [randomnessNote, setRandomnessNote] = useState<string | null>(null);
  const [generating, setGenerating] = useState<boolean>(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  // Per-draw accuracy state
  const [accuracySummary, setAccuracySummary] = useState<WalkForwardAccuracySummary | null>(null);
  const [accuracyLoading, setAccuracyLoading] = useState<boolean>(false);
  const [historyTab, setHistoryTab] = useState<'walkforward' | 'generated'>('walkforward');
  const [showAccuracyChecker, setShowAccuracyChecker] = useState<boolean>(false);
  const [customWhiteInput, setCustomWhiteInput] = useState<string>('');
  const [customBonusInput, setCustomBonusInput] = useState<string>('');
  const [customEvalResult, setCustomEvalResult] = useState<DrawAccuracyMetrics | null>(null);
  const [customEvalError, setCustomEvalError] = useState<string | null>(null);
  const [checkingCustom, setCheckingCustom] = useState<boolean>(false);

  const isMega = gameId === 'megamillions';
  const sectionTitle = isMega ? 'Mega Millions' : 'Powerball';
  const buttonLabel = isMega ? 'Generate Mega Millions' : 'Generate Powerball';
  const bonusVariant = isMega ? 'mega' : 'power';

  // Hydrate persisted per-draw lock whenever analytics loads or target draw advances (auto-resets button for next draw)
  useEffect(() => {
    if (!analytics) return;
    if (analytics.lockedPeriodSelection) {
      setLockedSelection(analytics.lockedPeriodSelection);
      setLockMessage(
        analytics.nextDrawDate
          ? `Locked for the ${formatDateWithWeekday(analytics.nextDrawDate)} draw. The Generate button will automatically reset for the next draw.`
          : 'Locked for the upcoming draw. The Generate button will reset for the next draw.'
      );
    } else {
      setLockedSelection(null);
      setLockMessage(null);
      setRandomnessNote(null);
      setCustomEvalResult(null);
      setShowAccuracyChecker(false);
    }
  }, [analytics]);

  // Load walk-forward next-draw accuracy benchmark for this game
  useEffect(() => {
    if (!analytics) return;
    let cancelled = false;
    const loadAccuracy = async () => {
      setAccuracyLoading(true);
      try {
        const res = await fetch(`/api/accuracy/${gameId}?lookback=10`);
        if (!res.ok) return;
        const data = (await res.json()) as WalkForwardAccuracySummary;
        if (!cancelled) setAccuracySummary(data);
      } catch {
        // Non-blocking accuracy panel
      } finally {
        if (!cancelled) setAccuracyLoading(false);
      }
    };
    loadAccuracy();
    return () => {
      cancelled = true;
    };
  }, [gameId, analytics?.summary.lastDraw?.drawDate, analytics?.currentPeriodKey]);

  const handleGenerate = async () => {
    setGenerating(true);
    setGenError(null);
    try {
      const response = await fetch(`/api/generate/${gameId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) {
        throw new Error('Generation request failed');
      }
      const data = (await response.json()) as GenerateResponse;
      setLockedSelection(data.selection);
      setLockMessage(data.lockStatusMessage);
      setRandomnessNote(data.randomnessNote);
      onRefreshAnalytics?.();
    } catch {
      setGenError('Could not compute draw selection right now. Please try again.');
    } finally {
      setGenerating(false);
    }
  };

  const handleEvaluateCustomDraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lockedSelection) return;
    setCustomEvalError(null);

    const whiteMax = analytics?.summary.config.whiteBallMax ?? (isMega ? 70 : 69);
    const bonusMax = analytics?.summary.config.bonusBallMax ?? (isMega ? 24 : 26);

    const parsedWhites = customWhiteInput
      .split(/[\s,]+/)
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= whiteMax);
    const uniqueWhites = Array.from(new Set(parsedWhites));
    const parsedBonus = Number.parseInt(customBonusInput.trim(), 10);

    if (uniqueWhites.length !== 5) {
      setCustomEvalError(`Enter 5 unique white balls between 1 and ${whiteMax} (e.g. 04 19 28 45 62).`);
      return;
    }
    if (!Number.isInteger(parsedBonus) || parsedBonus < 1 || parsedBonus > bonusMax) {
      setCustomEvalError(`Enter a valid ${analytics?.summary.config.bonusName ?? 'Bonus Ball'} between 1 and ${bonusMax}.`);
      return;
    }

    setCheckingCustom(true);
    try {
      const res = await fetch(`/api/accuracy/${gameId}/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          predictedWhite: lockedSelection.whiteBalls,
          predictedBonus: lockedSelection.bonusBall,
          actualWhite: uniqueWhites,
          actualBonus: parsedBonus,
          drawDate: lockedSelection.nextDrawDate ?? undefined,
        }),
      });
      if (!res.ok) throw new Error('Evaluation failed');
      const metrics = (await res.json()) as DrawAccuracyMetrics;
      setCustomEvalResult(metrics);
    } catch {
      setCustomEvalError('Unable to evaluate accuracy right now.');
    } finally {
      setCheckingCustom(false);
    }
  };

  const handleCopyTicket = async (whiteBalls: number[], bonusBall: number) => {
    const label = isMega ? 'MB' : 'PB';
    const text = `${sectionTitle}: ${whiteBalls.map((n) => String(n).padStart(2, '0')).join(' ')} | ${label} ${String(bonusBall).padStart(2, '0')}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  if (loading && !analytics) {
    return (
      <section
        id={gameId}
        className="rounded-xl bg-[#111827] border border-slate-800/80 p-6 sm:p-8 space-y-6"
      >
        <div className="h-7 w-48 bg-slate-800 rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {[1, 2, 3, 4, 5].map((idx) => (
            <div
              key={idx}
              className="h-24 rounded-lg bg-[#0D131F] border border-slate-800/80 animate-pulse"
            />
          ))}
        </div>
        <div className="h-44 rounded-lg bg-[#0D131F] border border-slate-800/80 animate-pulse" />
      </section>
    );
  }

  if (!analytics) {
    return null;
  }

  const { summary, nextDrawDate, patternProfile, periodPickHistory } = analytics;
  const isPeriodLocked = Boolean(lockedSelection);
  const drawsPerWeek = summary.config.drawsPerWeek ?? (isMega ? 2 : 3);

  return (
    <section
      id={gameId}
      className="scroll-mt-24 rounded-xl bg-[#111827] border border-slate-800/80 p-6 sm:p-8 space-y-7"
    >
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div className="space-y-1">
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-50">
            {sectionTitle}
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            <span>{summary.config.drawDays}</span>
            <span className="mx-2 text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="font-mono tabular-nums">Jackpot odds {summary.config.jackpotOdds}</span>
            <span className="mx-2 text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="font-mono tabular-nums">
              {summary.totalDrawsAnalyzed.toLocaleString()} draws analyzed
            </span>
          </p>
        </div>

        {/* Lookback Window Control */}
        <div
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0D131F] border border-slate-800/90"
          role="group"
          aria-label={`${sectionTitle} historical lookback window`}
        >
          {(
            [
              { id: 'all', label: 'All Draws' },
              { id: '200', label: 'Last 200' },
              { id: '50', label: 'Last 50' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              onClick={() => onWindowChange(opt.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                windowValue === opt.id
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Summary Analytics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
        {/* Card 1: Last Drawing Date & Winning Numbers */}
        <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <p className="text-xs font-medium text-slate-400">Last Drawing Date</p>
            <p className="text-lg font-semibold text-slate-50 font-mono tabular-nums">
              {formatDateReadable(summary.lastDraw?.drawDate)}
            </p>
          </div>
          {summary.lastDraw ? (
            <div className="flex items-center gap-1 flex-wrap">
              {summary.lastDraw.whiteBalls.map((n) => (
                <LotteryBall key={n} number={n} size="xs" />
              ))}
              <LotteryBall number={summary.lastDraw.bonusBall} variant={bonusVariant} size="xs" />
            </div>
          ) : (
            <p className="text-xs text-slate-500">No draws recorded</p>
          )}
        </div>

        {/* Card 2: Next Drawing Date */}
        <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-4 flex flex-col justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Next Drawing Date</p>
          <p className="text-lg font-semibold text-slate-50 font-mono tabular-nums">
            {formatDateWithWeekday(nextDrawDate)}
          </p>
          <p className="text-xs text-slate-400 font-mono tabular-nums">
            {formatDaysUntil(nextDrawDate) ? `${formatDaysUntil(nextDrawDate)} · ` : ''}
            {isMega ? '11:00 PM ET' : '10:59 PM ET'}
          </p>
        </div>

        {/* Card 3: Current Estimated Jackpot */}
        <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-4 flex flex-col justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Current Estimated Jackpot</p>
          <p
            className={`text-2xl font-bold tracking-tight font-mono tabular-nums ${
              isMega ? 'text-amber-400' : 'text-rose-400'
            }`}
          >
            {summary.jackpot.estimatedJackpot}
          </p>
          <p className="text-xs text-slate-400 font-mono tabular-nums">
            {summary.jackpot.cashValue
              ? `Cash option ${summary.jackpot.cashValue}`
              : `Source: ${summary.jackpot.source}`}
          </p>
        </div>

        {/* Card 3: Most Overdue Number */}
        <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-4 flex flex-col justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Most Overdue Number</p>
          <div className="flex items-center gap-3">
            {summary.mostOverdueWhite && (
              <LotteryBall number={summary.mostOverdueWhite.number} size="md" />
            )}
            <div>
              <p className="text-base font-semibold text-slate-100 font-mono tabular-nums">
                {summary.mostOverdueWhite?.overdueGap ?? 0} draws ago
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {summary.config.bonusName}: #{summary.mostOverdueBonus?.number ?? '—'} (
                {summary.mostOverdueBonus?.overdueGap ?? 0} draws)
              </p>
            </div>
          </div>
        </div>

        {/* Card 4: Most Frequent Number */}
        <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-4 flex flex-col justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Most Frequent Number</p>
          <div className="flex items-center gap-3">
            {summary.hottestWhite && <LotteryBall number={summary.hottestWhite.number} size="md" />}
            <div>
              <p className="text-base font-semibold text-slate-100 font-mono tabular-nums">
                {summary.hottestWhite?.count ?? 0} times ({summary.hottestWhite?.percentage.toFixed(1)}%)
              </p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                {summary.config.bonusName}: #{summary.hottestBonus?.number ?? '—'} (
                {summary.hottestBonus?.count ?? 0} times)
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Per-Draw Single-Set Generator Block */}
      <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h3 className="text-base font-semibold text-slate-100">
              Next Draw Selection {nextDrawDate ? `— ${formatDateWithWeekday(nextDrawDate)}` : ''}
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              Pattern-recognition optimizer combining full-history frequency, EWMA recency decay,
              overdue gap ratio, white &amp; bonus Markov transitions, pair &amp; triplet synergy,
              delta-spacing density, decade spread, high/low balance, and last-digit diversity across
              all previous draws. Generates 1 dedicated set for each individual draw (
              {isMega ? 'Tue & Fri' : 'Mon, Wed & Sat'}) and automatically resets the Generate button
              for the next draw.
            </p>
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums text-left sm:text-right shrink-0 space-y-0.5">
            <p className="text-slate-200">
              {nextDrawDate ? `Target Draw: ${formatDateReadable(nextDrawDate)}` : 'Upcoming Draw'}
            </p>
            <p>
              {isPeriodLocked ? 'Status: Generated for this draw' : 'Status: Ready to generate'}
            </p>
          </div>
        </div>

        {/* Prominent Generate CTA Button */}
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating || isPeriodLocked}
            className={`inline-flex items-center justify-center gap-2.5 px-6 py-3 rounded-lg text-sm font-semibold tracking-tight transition-all duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 ${
              isPeriodLocked
                ? 'bg-slate-800 text-slate-300 border border-slate-700 cursor-not-allowed'
                : isMega
                  ? 'bg-amber-400 hover:bg-amber-300 active:scale-[0.99] text-slate-950 focus-visible:outline-amber-400 cursor-pointer'
                  : 'bg-rose-600 hover:bg-rose-500 active:scale-[0.99] text-white focus-visible:outline-rose-500 cursor-pointer'
            }`}
          >
            {isPeriodLocked ? <Lock className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
            {generating
              ? 'Generating Draw Set...'
              : isPeriodLocked
                ? nextDrawDate
                  ? `Generated for ${formatDateReadable(nextDrawDate)}`
                  : `${buttonLabel} (Generated)`
                : buttonLabel}
          </button>

          <p className="text-xs text-slate-400">
            {isPeriodLocked
              ? nextDrawDate
                ? `Locked for the ${formatDateReadable(nextDrawDate)} draw · button resets automatically for the next draw`
                : 'Locked for this draw · button resets automatically for the next draw'
              : nextDrawDate
                ? `Generates 1 dedicated set for the ${formatDateWithWeekday(nextDrawDate)} draw`
                : 'Generates 1 dedicated set for the upcoming draw'}
          </p>
        </div>

        {genError && <p className="text-xs text-rose-400">{genError}</p>}

        {/* Locked Single-Set Output Directly Below Button */}
        {lockedSelection && (
          <div className="pt-5 border-t border-slate-800/80 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 py-4 px-4 rounded-lg bg-[#111827] border border-slate-800/80">
              <div className="flex items-center gap-2.5 sm:gap-3.5 flex-wrap">
                {lockedSelection.whiteBalls.map((ball) => {
                  const insight = lockedSelection.ballInsights.find(
                    (b) => !b.isBonus && b.number === ball
                  );
                  const isMatched = customEvalResult?.matchedWhiteBalls.includes(ball) ?? false;
                  return (
                    <LotteryBall
                      key={ball}
                      number={ball}
                      variant="white"
                      size="lg"
                      matched={isMatched}
                      sublabel={insight ? `${insight.historicalCount}x` : undefined}
                    />
                  );
                })}
                <span className="text-slate-600 font-mono text-sm px-0.5" aria-hidden="true">
                  +
                </span>
                {(() => {
                  const bonusInsight = lockedSelection.ballInsights.find((b) => b.isBonus);
                  return (
                    <LotteryBall
                      number={lockedSelection.bonusBall}
                      variant={bonusVariant}
                      size="lg"
                      matched={customEvalResult?.matchedBonus ?? false}
                      sublabel={bonusInsight ? `${bonusInsight.historicalCount}x` : undefined}
                    />
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <div className="flex items-center gap-3 font-mono tabular-nums">
                  <span>Sum {lockedSelection.sum}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {lockedSelection.oddCount}O / {lockedSelection.evenCount}E
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Alignment {lockedSelection.empiricalAlignmentScore}/100</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAccuracyChecker((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700/80 text-slate-200 hover:text-white hover:border-slate-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Target className="w-3.5 h-3.5 text-emerald-400" />
                  Assess Accuracy
                  {showAccuracyChecker ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyTicket(lockedSelection.whiteBalls, lockedSelection.bonusBall)
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700/80 text-slate-300 hover:text-white hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Interactive Accuracy Checker for This Generated Draw */}
            {showAccuracyChecker && (
              <div className="rounded-lg bg-[#111827] border border-slate-800/90 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-200">
                      Check Accuracy Against Actual Draw Numbers
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Enter the official numbers once drawn (or sync official feeds) to score exact matches, near-misses (±1), and structural accuracy.
                    </p>
                  </div>
                  {onSyncLatest && (
                    <button
                      type="button"
                      onClick={() => onSyncLatest()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Sync Official Result
                    </button>
                  )}
                </div>

                <form onSubmit={handleEvaluateCustomDraw} className="flex flex-wrap items-end gap-3">
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      5 Actual White Balls (1–{summary.config.whiteBallMax}, space or comma separated)
                    </label>
                    <input
                      type="text"
                      value={customWhiteInput}
                      onChange={(e) => setCustomWhiteInput(e.target.value)}
                      placeholder="e.g. 04 19 28 45 62"
                      className="w-full px-3 py-1.5 rounded-md bg-[#0D131F] border border-slate-700 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-slate-500"
                    />
                  </div>
                  <div className="w-32">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      {summary.config.bonusName} (1–{summary.config.bonusBallMax})
                    </label>
                    <input
                      type="text"
                      value={customBonusInput}
                      onChange={(e) => setCustomBonusInput(e.target.value)}
                      placeholder="e.g. 12"
                      className="w-full px-3 py-1.5 rounded-md bg-[#0D131F] border border-slate-700 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-slate-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={checkingCustom}
                    className="px-4 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {checkingCustom ? 'Evaluating...' : 'Evaluate Accuracy'}
                  </button>
                </form>

                {customEvalError && <p className="text-xs text-rose-400">{customEvalError}</p>}

                {customEvalResult && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 border-t border-slate-800/80 text-xs">
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">White Matches</p>
                      <p className="font-mono font-semibold text-emerald-400 mt-0.5">
                        {customEvalResult.matchedWhiteCount} / 5
                      </p>
                    </div>
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">{summary.config.bonusName}</p>
                      <p className={`font-mono font-semibold mt-0.5 ${customEvalResult.matchedBonus ? 'text-emerald-400' : 'text-slate-300'}`}>
                        {customEvalResult.matchedBonus ? 'Hit' : 'Miss'}
                      </p>
                    </div>
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">Ball Accuracy</p>
                      <p className="font-mono font-semibold text-slate-100 mt-0.5">
                        {customEvalResult.ballAccuracyPct}%
                      </p>
                    </div>
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">Near-Miss (±1)</p>
                      <p className="font-mono font-semibold text-slate-100 mt-0.5">
                        {customEvalResult.nearMissWhiteCount} balls
                      </p>
                    </div>
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">Sum Delta</p>
                      <p className="font-mono font-semibold text-slate-100 mt-0.5">
                        ±{customEvalResult.sumError} ({customEvalResult.parityMatch ? 'Parity ✓' : 'Parity ✗'})
                      </p>
                    </div>
                    <div className="rounded bg-[#0D131F] border border-slate-800 px-2.5 py-2">
                      <p className="text-[11px] text-slate-400">Tier</p>
                      <p className="font-mono font-semibold text-slate-100 mt-0.5 truncate" title={customEvalResult.prizeTier}>
                        {customEvalResult.prizeTier}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {lockMessage && (
              <p className="text-xs text-slate-300">{lockMessage}</p>
            )}

            <p className="text-xs text-slate-500">
              {randomnessNote ??
                `Generated and locked for this specific draw based on historical statistical alignment across ${lockedSelection.drawsAnalyzed.toLocaleString()} prior draws. Every valid ticket still carries identical uniform odds (${summary.config.jackpotOdds}) because lottery drawings are independent random events.`}
            </p>
          </div>
        )}

        {/* Pattern Recognition Profile Strip */}
        {patternProfile && (
          <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
            <p className="text-xs font-medium text-slate-300">
              Active Pattern Recognition Profile (all {summary.totalDrawsAnalyzed.toLocaleString()} analyzed draws)
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Top Delta Gaps</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.topDeltaSpacings
                    .slice(0, 4)
                    .map((d) => `+${d.delta}`)
                    .join(', ')}
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Modal High / Low</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.modalHighLowSplit}
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Decade Spread</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.modalDecadeSpread} decades
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Consecutive Rate</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.consecutivePairRate}%
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Prev-Draw Repeat</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.repeatFromPrevDrawRate}%
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Avg Last Digits</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {patternProfile.avgUniqueLastDigits} / 5 unique
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Per-Draw Next-Draw Accuracy & Outcomes */}
        <div className="pt-4 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-200">
                Per-Draw Next-Generated-Draw Accuracy ({drawsPerWeek} draws/week)
              </p>
              <p className="text-[11px] text-slate-400">
                Out-of-sample evaluation: each draw uses only strictly prior draws to generate the next draw and compares against the actual official result.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800">
              <button
                type="button"
                onClick={() => setHistoryTab('walkforward')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  historyTab === 'walkforward'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Walk-Forward (Last {accuracySummary?.evaluatedDraws ?? 10})
              </button>
              <button
                type="button"
                onClick={() => setHistoryTab('generated')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  historyTab === 'generated'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Saved Draws ({periodPickHistory.length})
              </button>
            </div>
          </div>

          {/* Rolling Walk-Forward Accuracy KPI Strip */}
          {accuracySummary && accuracySummary.evaluatedDraws > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Avg White Matches</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {accuracySummary.avgWhiteMatches} / 5
                  <span className="text-[10px] text-slate-500 ml-1">
                    (rand {accuracySummary.randomExpectedWhiteMatches})
                  </span>
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">{summary.config.bonusName} Hit Rate</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {accuracySummary.bonusHitRatePct}%
                  <span className="text-[10px] text-slate-500 ml-1">
                    (rand {accuracySummary.randomExpectedBonusHitRatePct}%)
                  </span>
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Draws w/ ≥1 Match</p>
                <p className="font-mono font-semibold text-emerald-400 tabular-nums mt-0.5">
                  {accuracySummary.atLeastOneMatchRatePct}%
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Avg Near-Miss (±1)</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {accuracySummary.avgNearMisses} / draw
                </p>
              </div>
              <div className="rounded-md bg-[#111827] border border-slate-800/80 px-3 py-2">
                <p className="text-slate-400">Parity / Sum Error</p>
                <p className="font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                  {accuracySummary.parityMatchRatePct}% · ±{accuracySummary.avgSumError}
                </p>
              </div>
            </div>
          )}

          {historyTab === 'walkforward' ? (
            accuracyLoading && !accuracySummary ? (
              <div className="h-24 rounded-lg bg-[#111827] border border-slate-800/80 animate-pulse" />
            ) : accuracySummary && accuracySummary.recentEvaluations.length > 0 ? (
              <div className="border border-slate-800/80 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[680px]">
                  <thead className="bg-[#111827] text-slate-400 border-b border-slate-800/80">
                    <tr>
                      <th className="py-2 px-3 font-medium">Target Draw</th>
                      <th className="py-2 px-3 font-medium">Next Generated Draw</th>
                      <th className="py-2 px-3 font-medium">Actual Official Draw</th>
                      <th className="py-2 px-3 font-medium text-right">Matches</th>
                      <th className="py-2 px-3 font-medium text-right">Near (±1)</th>
                      <th className="py-2 px-3 font-medium text-right">Sum Δ / Parity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {accuracySummary.recentEvaluations.map((ev) => {
                      const matchedSet = new Set(ev.accuracy?.matchedWhiteBalls ?? []);
                      return (
                        <tr key={ev.asOfDrawDate} className="hover:bg-slate-800/25">
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                            <div>{formatDateWithWeekday(ev.targetDrawDate)}</div>
                            <div className="text-[10px] text-slate-500">
                              from {ev.asOfDrawDate}
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1">
                              {ev.generatedDraw.whiteBalls.map((n) => (
                                <LotteryBall
                                  key={n}
                                  number={n}
                                  size="xs"
                                  matched={matchedSet.has(n)}
                                />
                              ))}
                              <span className="text-slate-600 font-mono px-0.5">+</span>
                              <LotteryBall
                                number={ev.generatedDraw.bonusBall}
                                variant={bonusVariant}
                                size="xs"
                                matched={ev.accuracy?.matchedBonus ?? false}
                              />
                            </div>
                          </td>
                          <td className="py-2 px-3">
                            {ev.actualNextDraw ? (
                              <div className="flex items-center gap-1">
                                {ev.actualNextDraw.whiteBalls.map((n) => (
                                  <LotteryBall key={n} number={n} size="xs" />
                                ))}
                                <span className="text-slate-600 font-mono px-0.5">+</span>
                                <LotteryBall
                                  number={ev.actualNextDraw.bonusBall}
                                  variant={bonusVariant}
                                  size="xs"
                                />
                              </div>
                            ) : (
                              <span className="text-slate-500">Pending</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            {ev.accuracy ? (
                              <span
                                className={
                                  ev.accuracy.matchedWhiteCount > 0 || ev.accuracy.matchedBonus
                                    ? 'text-emerald-400 font-semibold'
                                    : 'text-slate-400'
                                }
                              >
                                {ev.accuracy.matchedWhiteCount}/5
                                {ev.accuracy.matchedBonus ? ' + Bonus' : ''}
                                <span className="text-slate-500 ml-1">
                                  ({ev.accuracy.ballAccuracyPct}%)
                                </span>
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                            {ev.accuracy?.nearMissWhiteCount ?? 0}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                            {ev.accuracy
                              ? `±${ev.accuracy.sumError} · ${ev.accuracy.parityMatch ? 'Match' : 'Off'}`
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Not enough historical draws yet for walk-forward evaluation.</p>
            )
          ) : periodPickHistory && periodPickHistory.length > 0 ? (
            <div className="border border-slate-800/80 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[600px]">
                <thead className="bg-[#111827] text-slate-400 border-b border-slate-800/80">
                  <tr>
                    <th className="py-2 px-3 font-medium">Target Draw</th>
                    <th className="py-2 px-3 font-medium">Generated Set</th>
                    <th className="py-2 px-3 font-medium text-right">Prior Draws</th>
                    <th className="py-2 px-3 font-medium text-right">Alignment</th>
                    <th className="py-2 px-3 font-medium text-right">Accuracy / Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {periodPickHistory.slice(0, 8).map((item) => {
                    const matchedSet = new Set(item.accuracy?.matchedWhiteBalls ?? []);
                    return (
                      <tr key={`${item.periodKey}-${item.generatedAt}`} className="hover:bg-slate-800/25">
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                          {formatDateWithWeekday(item.targetDrawDate)}
                        </td>
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1">
                            {item.whiteBalls.map((n) => (
                              <LotteryBall
                                key={n}
                                number={n}
                                size="xs"
                                matched={matchedSet.has(n)}
                              />
                            ))}
                            <span className="text-slate-600 font-mono px-0.5">+</span>
                            <LotteryBall
                              number={item.bonusBall}
                              variant={bonusVariant}
                              size="xs"
                              matched={item.accuracy?.matchedBonus ?? false}
                            />
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                          {item.drawsAnalyzed.toLocaleString()}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                          {item.empiricalAlignmentScore}/100
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                          {item.accuracy ? (
                            <span
                              className={
                                item.accuracy.matchedWhiteCount > 0 || item.accuracy.matchedBonus
                                  ? 'text-emerald-400 font-semibold'
                                  : 'text-slate-300'
                              }
                            >
                              {item.accuracy.matchedWhiteCount}/5
                              {item.accuracy.matchedBonus ? ' + Bonus' : ''} ({item.accuracy.ballAccuracyPct}%)
                            </span>
                          ) : (
                            <span className="text-slate-400">Pending draw</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              No saved draws yet. Click &ldquo;{buttonLabel}&rdquo; above to generate and lock a set for the upcoming draw.
            </p>
          )}
        </div>
      </div>

      {/* AI Statistical Period Synthesis (One Locked Set Per Lookback Period) */}
      <AiPeriodSynthesis
        gameId={gameId}
        activeWindow={windowValue}
        onWindowChange={onWindowChange}
        initialLockedSyntheses={analytics.lockedAiSyntheses}
        nextDrawDate={nextDrawDate}
      />

      {/* Deep Statistical Analysis Tabs */}
      <GameAnalyticsPanel analytics={analytics} gameId={gameId} />
    </section>
  );
};
