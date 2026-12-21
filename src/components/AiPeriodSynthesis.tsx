import React, { useEffect, useState } from 'react';
import { Check, Copy, Lock, RefreshCw, Sparkles } from 'lucide-react';
import type { AiPeriodSynthesisResult, GameId, LookbackWindow } from '../types/lottery';
import { LotteryBall } from './LotteryBall';

interface AiPeriodSynthesisProps {
  gameId: GameId;
  activeWindow: LookbackWindow;
  onWindowChange: (window: LookbackWindow) => void;
  initialLockedSyntheses?: Partial<Record<LookbackWindow, AiPeriodSynthesisResult>>;
  nextDrawDate?: string | null;
}

const PERIOD_OPTIONS: Array<{ id: LookbackWindow; label: string }> = [
  { id: 'all', label: 'All Draws' },
  { id: '200', label: 'Last 200 Draws' },
  { id: '50', label: 'Last 50 Draws' },
];

export const AiPeriodSynthesis: React.FC<AiPeriodSynthesisProps> = ({
  gameId,
  activeWindow,
  onWindowChange,
  initialLockedSyntheses,
  nextDrawDate,
}) => {
  const [resultsByPeriod, setResultsByPeriod] = useState<
    Partial<Record<LookbackWindow, AiPeriodSynthesisResult>>
  >(initialLockedSyntheses ?? {});
  const [loadingWindow, setLoadingWindow] = useState<LookbackWindow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setResultsByPeriod(initialLockedSyntheses ?? {});
  }, [initialLockedSyntheses, nextDrawDate]);

  const isMega = gameId === 'megamillions';
  const bonusVariant = isMega ? 'mega' : 'power';
  const gameName = isMega ? 'Mega Millions' : 'Powerball';
  const currentResult = resultsByPeriod[activeWindow] ?? null;

  const runSynthesisForPeriod = async (targetWindow: LookbackWindow) => {
    if (resultsByPeriod[targetWindow]) return;
    setLoadingWindow(targetWindow);
    setError(null);
    try {
      const response = await fetch(`/api/ai-synthesis/${gameId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ window: targetWindow }),
      });
      const data = (await response.json()) as AiPeriodSynthesisResult & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'AI synthesis failed.');
      }
      setResultsByPeriod((prev) => ({ ...prev, [targetWindow]: data }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to complete AI statistical synthesis.'
      );
    } finally {
      setLoadingWindow(null);
    }
  };

  const handleCopy = async (res: AiPeriodSynthesisResult) => {
    const label = isMega ? 'MB' : 'PB';
    const text = `${gameName} AI Synthesis (${res.periodLabel}): ${res.whiteBalls
      .map((n) => String(n).padStart(2, '0'))
      .join(' ')} | ${label} ${String(res.bonusBall).padStart(2, '0')}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(`${res.window}-${res.generatedAt}`);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const isBusy = loadingWindow !== null;
  const currentLocked = Boolean(currentResult);
  const activePeriodLabel = PERIOD_OPTIONS.find((p) => p.id === activeWindow)?.label ?? 'All Draws';
  const synthesizedPeriods = PERIOD_OPTIONS.filter((p) => Boolean(resultsByPeriod[p.id]));

  return (
    <div className="rounded-lg bg-[#0D131F] border border-slate-800/80 p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <h3 className="text-base font-semibold text-slate-100">
            AI Next-Draw Statistical Synthesis
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Uses Gemini AI to synthesize one locked {gameName} combination for the upcoming draw
            using the selected lookback window—resets automatically for the next draw.
          </p>
        </div>

        <button
          type="button"
          disabled={isBusy || currentLocked}
          onClick={() => runSynthesisForPeriod(activeWindow)}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            currentLocked
              ? 'bg-slate-800 text-slate-300 border border-slate-700 cursor-not-allowed'
              : 'bg-slate-100 text-slate-950 hover:bg-white cursor-pointer disabled:opacity-50'
          }`}
        >
          {loadingWindow === activeWindow ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : currentLocked ? (
            <Lock className="w-3.5 h-3.5" />
          ) : (
            <Sparkles className="w-3.5 h-3.5" />
          )}
          {loadingWindow === activeWindow
            ? 'Synthesizing...'
            : currentLocked
              ? `${activePeriodLabel} Locked`
              : `Synthesize ${activePeriodLabel} with AI`}
        </button>
      </div>

      {/* Lookback Window Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-4">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111827] border border-slate-800">
          {PERIOD_OPTIONS.map((period) => {
            const hasData = Boolean(resultsByPeriod[period.id]);
            const isActive = activeWindow === period.id;
            return (
              <button
                key={period.id}
                type="button"
                onClick={() => onWindowChange(period.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {period.label}
                {hasData ? ' · Locked' : ''}
              </button>
            );
          })}
        </div>

        <p className="text-xs text-slate-400 font-mono tabular-nums">
          {nextDrawDate ? `Draw lock: ${nextDrawDate} · resets next draw` : 'Locked per draw · resets next draw'}
          {synthesizedPeriods.length > 0 ? ` · ${synthesizedPeriods.length}/3 lenses generated` : ''}
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-900/60 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {currentResult ? (
        <div className="space-y-4 pt-1">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 rounded-lg bg-[#111827] border border-slate-800/80">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="font-semibold text-slate-200">{currentResult.periodLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {currentResult.drawsAnalyzed.toLocaleString()} draws analyzed
                </span>
                <span aria-hidden="true">·</span>
                <span>{currentResult.headline}</span>
                {currentResult.model && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-500">{currentResult.model}</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap">
                {currentResult.whiteBalls.map((ball) => {
                  const note = currentResult.perBallNotes.find(
                    (b) => !b.isBonus && b.number === ball
                  );
                  return (
                    <LotteryBall
                      key={ball}
                      number={ball}
                      variant="white"
                      size="lg"
                      sublabel={note ? `${note.historicalCount}x` : undefined}
                    />
                  );
                })}
                <span className="text-slate-600 font-mono text-sm px-0.5" aria-hidden="true">
                  +
                </span>
                {(() => {
                  const bonusNote = currentResult.perBallNotes.find((b) => b.isBonus);
                  return (
                    <LotteryBall
                      number={currentResult.bonusBall}
                      variant={bonusVariant}
                      size="lg"
                      sublabel={bonusNote ? `${bonusNote.historicalCount}x` : undefined}
                    />
                  );
                })()}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 shrink-0">
              <div className="flex items-center gap-3 font-mono tabular-nums">
                <span>Sum {currentResult.sum}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {currentResult.oddCount}O / {currentResult.evenCount}E
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(currentResult)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700/80 text-slate-300 hover:text-white hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === `${currentResult.window}-${currentResult.generatedAt}` ? (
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

          <p className="text-xs text-slate-300 leading-relaxed">
            {currentResult.methodologySummary}
          </p>

          <div className="border border-slate-800/80 rounded-lg overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#111827] text-slate-400 border-b border-slate-800/80">
                <tr>
                  <th className="py-2 px-3 font-medium">Ball</th>
                  <th className="py-2 px-3 font-medium text-right">Appearances</th>
                  <th className="py-2 px-3 font-medium text-right">Current Gap</th>
                  <th className="py-2 px-3 font-medium">Period Statistical Basis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {currentResult.perBallNotes.map((note) => (
                  <tr
                    key={`${note.isBonus ? 'b' : 'w'}-${note.number}`}
                    className="hover:bg-slate-800/25 transition-colors"
                  >
                    <td className="py-2 px-3">
                      <LotteryBall
                        number={note.number}
                        variant={note.isBonus ? bonusVariant : 'white'}
                        size="xs"
                      />
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-200">
                      {note.historicalCount}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-400">
                      {note.overdueGap} draws
                    </td>
                    <td className="py-2 px-3 text-slate-300">{note.rationale}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-xs text-slate-500">{currentResult.probabilityRealityNote}</p>
        </div>
      ) : (
        <p className="text-xs text-slate-500">
          Synthesize once to lock an AI-analyzed combination for the upcoming draw. Resets automatically for the next draw.
        </p>
      )}
    </div>
  );
};
