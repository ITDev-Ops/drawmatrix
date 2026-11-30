import crypto from 'node:crypto';
import type {
  AiPeriodSynthesisResult,
  CoOccurrencePair,
  CoOccurrenceTriplet,
  GameAnalytics,
  GameId,
  GameSummaryCardData,
  GenerateResponse,
  LockedPeriodSelection,
  LookbackWindow,
  LotteryDatabase,
  LotteryDraw,
  MarkovTransition,
  NumberStat,
  PositionalStat,
  SumDistributionBucket,
} from '../src/types/lottery.ts';
import { computeNextDrawDate, GAME_CONFIGS, persistDatabase } from './lotteryData.ts';

/**
 * STATISTICAL & PROBABILITY NOTE:
 * Mega Millions and Powerball drawings are independent random events conducted with
 * audited mechanical ball machines. Historical draw frequencies, overdue gaps,
 * pair co-occurrences, positional medians, and Markov transition patterns DO NOT
 * change the mathematical odds of any future drawing (every valid combination has
 * the exact same uniform probability).
 *
 * For educational exploration, this engine computes a deterministic, single top-scoring
 * historical alignment combination for each draw period using all computed empirical
 * metrics and locks that single selection until the next official drawing result is synced.
 */
const RANDOMNESS_NOTE =
  'This single set is locked for the current draw period based on historical empirical alignment across all tracked metrics. Every valid ticket still holds identical uniform mathematical odds—lottery drawings remain independent random events.';

function getDrawsForWindow(allDraws: LotteryDraw[], window: LookbackWindow): LotteryDraw[] {
  if (window === '50') return allDraws.slice(0, 50);
  if (window === '200') return allDraws.slice(0, 200);
  return allDraws;
}

function computeBallStats(
  draws: LotteryDraw[],
  maxBall: number,
  ballsPerDraw: number,
  extractor: (draw: LotteryDraw) => number[]
): NumberStat[] {
  const totalDraws = draws.length;
  const counts = new Array<number>(maxBall + 1).fill(0);
  const firstSeenIndex = new Array<number>(maxBall + 1).fill(-1);
  const lastSeenDate = new Array<string | null>(maxBall + 1).fill(null);
  const appearanceIndices: number[][] = Array.from({ length: maxBall + 1 }, () => []);

  for (let i = 0; i < draws.length; i++) {
    const draw = draws[i];
    const nums = extractor(draw);
    for (const num of nums) {
      if (num >= 1 && num <= maxBall) {
        counts[num] += 1;
        appearanceIndices[num].push(i);
        if (firstSeenIndex[num] === -1) {
          firstSeenIndex[num] = i;
          lastSeenDate[num] = draw.drawDate;
        }
      }
    }
  }

  const expectedCount = totalDraws > 0 ? (totalDraws * ballsPerDraw) / maxBall : 0;
  const stdDev =
    totalDraws > 0
      ? Math.sqrt(totalDraws * (ballsPerDraw / maxBall) * (1 - ballsPerDraw / maxBall))
      : 1;

  const stats: NumberStat[] = [];
  for (let num = 1; num <= maxBall; num++) {
    const count = counts[num];
    const overdueGap = firstSeenIndex[num] === -1 ? totalDraws : firstSeenIndex[num];
    const indices = appearanceIndices[num];

    let averageGap = maxBall / ballsPerDraw;
    if (indices.length >= 2) {
      let gapSum = 0;
      for (let j = 1; j < indices.length; j++) {
        gapSum += indices[j] - indices[j - 1];
      }
      averageGap = gapSum / (indices.length - 1);
    }

    const deviation = count - expectedCount;
    const zScore = stdDev > 0 ? deviation / stdDev : 0;
    const classification: 'hot' | 'neutral' | 'cold' =
      zScore >= 0.75 ? 'hot' : zScore <= -0.75 ? 'cold' : 'neutral';

    stats.push({
      number: num,
      count,
      percentage: totalDraws > 0 ? Number(((count / totalDraws) * 100).toFixed(2)) : 0,
      expectedCount: Number(expectedCount.toFixed(1)),
      deviation: Number(deviation.toFixed(1)),
      overdueGap,
      averageGap: Number(averageGap.toFixed(1)),
      overdueRatio: averageGap > 0 ? Number((overdueGap / averageGap).toFixed(2)) : 0,
      lastSeenDate: lastSeenDate[num],
      classification,
    });
  }

  return stats;
}

function computeCoOccurrences(
  draws: LotteryDraw[],
  maxWhite: number
): {
  topPairs: CoOccurrencePair[];
  topTriplets: CoOccurrenceTriplet[];
  pairCountMap: Map<string, number>;
} {
  const pairCounts = new Map<
    string,
    { numbers: [number, number]; count: number; lastSeenDate: string }
  >();
  const tripletCounts = new Map<
    string,
    { numbers: [number, number, number]; count: number; lastSeenDate: string }
  >();

  for (const draw of draws) {
    const valid = draw.whiteBalls.filter((n) => n >= 1 && n <= maxWhite).sort((a, b) => a - b);
    const len = valid.length;
    for (let i = 0; i < len; i++) {
      for (let j = i + 1; j < len; j++) {
        const pairKey = `${valid[i]}-${valid[j]}`;
        const existingPair = pairCounts.get(pairKey);
        if (existingPair) {
          existingPair.count += 1;
        } else {
          pairCounts.set(pairKey, {
            numbers: [valid[i], valid[j]],
            count: 1,
            lastSeenDate: draw.drawDate,
          });
        }

        for (let k = j + 1; k < len; k++) {
          const tripKey = `${valid[i]}-${valid[j]}-${valid[k]}`;
          const existingTrip = tripletCounts.get(tripKey);
          if (existingTrip) {
            existingTrip.count += 1;
          } else {
            tripletCounts.set(tripKey, {
              numbers: [valid[i], valid[j], valid[k]],
              count: 1,
              lastSeenDate: draw.drawDate,
            });
          }
        }
      }
    }
  }

  const totalDraws = Math.max(draws.length, 1);
  const pairCountMap = new Map<string, number>();
  for (const [k, v] of pairCounts.entries()) {
    pairCountMap.set(k, v.count);
  }

  const topPairs: CoOccurrencePair[] = Array.from(pairCounts.values())
    .sort((a, b) => b.count - a.count || b.lastSeenDate.localeCompare(a.lastSeenDate))
    .slice(0, 15)
    .map((item) => ({
      numbers: item.numbers,
      count: item.count,
      percentage: Number(((item.count / totalDraws) * 100).toFixed(2)),
      lastSeenDate: item.lastSeenDate,
    }));

  const topTriplets: CoOccurrenceTriplet[] = Array.from(tripletCounts.values())
    .filter((item) => item.count >= 2)
    .sort((a, b) => b.count - a.count || b.lastSeenDate.localeCompare(a.lastSeenDate))
    .slice(0, 12)
    .map((item) => ({
      numbers: item.numbers,
      count: item.count,
      percentage: Number(((item.count / totalDraws) * 100).toFixed(2)),
      lastSeenDate: item.lastSeenDate,
    }));

  return { topPairs, topTriplets, pairCountMap };
}

function computePositionalStats(draws: LotteryDraw[], maxWhite: number): PositionalStat[] {
  const buckets: number[][] = [[], [], [], [], []];
  const freqMaps: Array<Map<number, number>> = Array.from({ length: 5 }, () => new Map());

  for (const draw of draws) {
    const valid = draw.whiteBalls.filter((n) => n >= 1 && n <= maxWhite).sort((a, b) => a - b);
    if (valid.length !== 5) continue;
    for (let pos = 0; pos < 5; pos++) {
      const val = valid[pos];
      buckets[pos].push(val);
      freqMaps[pos].set(val, (freqMaps[pos].get(val) ?? 0) + 1);
    }
  }

  return buckets.map((values, posIdx) => {
    const sorted = [...values].sort((a, b) => a - b);
    const total = sorted.length;
    const mean = total > 0 ? sorted.reduce((acc, v) => acc + v, 0) / total : 0;
    const median =
      total > 0
        ? total % 2 === 1
          ? sorted[Math.floor(total / 2)]
          : (sorted[total / 2 - 1] + sorted[total / 2]) / 2
        : 0;

    const topNumbers = Array.from(freqMaps[posIdx].entries())
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, 5)
      .map(([num, count]) => ({
        number: num,
        count,
        percentage: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
      }));

    return {
      position: posIdx + 1,
      minObserved: total > 0 ? sorted[0] : 0,
      maxObserved: total > 0 ? sorted[total - 1] : 0,
      mean: Number(mean.toFixed(1)),
      median: Number(median.toFixed(1)),
      topNumbers,
    };
  });
}

function computeMarkovScores(
  draws: LotteryDraw[],
  maxWhite: number
): { scores: number[]; topCandidates: MarkovTransition[] } {
  const scores = new Array<number>(maxWhite + 1).fill(0);
  if (draws.length < 2) {
    return { scores, topCandidates: [] };
  }

  const transitions = new Map<number, Map<number, number>>();
  const sourceTotals = new Map<number, number>();

  for (let i = 0; i < draws.length - 1; i++) {
    const nextDraw = draws[i].whiteBalls.filter((n) => n >= 1 && n <= maxWhite);
    const prevDraw = draws[i + 1].whiteBalls.filter((n) => n >= 1 && n <= maxWhite);

    for (const prevNum of prevDraw) {
      sourceTotals.set(prevNum, (sourceTotals.get(prevNum) ?? 0) + 1);
      let nextMap = transitions.get(prevNum);
      if (!nextMap) {
        nextMap = new Map<number, number>();
        transitions.set(prevNum, nextMap);
      }
      for (const nextNum of nextDraw) {
        nextMap.set(nextNum, (nextMap.get(nextNum) ?? 0) + 1);
      }
    }
  }

  const latestWhite = draws[0].whiteBalls.filter((n) => n >= 1 && n <= maxWhite);
  const triggersByCandidate = new Map<number, number[]>();

  for (const prevNum of latestWhite) {
    const nextMap = transitions.get(prevNum);
    const totalFromPrev = sourceTotals.get(prevNum) ?? 0;
    if (!nextMap || totalFromPrev === 0) continue;

    for (const [candidate, count] of nextMap.entries()) {
      const prob = count / totalFromPrev;
      scores[candidate] += prob;
      if (prob > 0.08) {
        const list = triggersByCandidate.get(candidate) ?? [];
        list.push(prevNum);
        triggersByCandidate.set(candidate, list);
      }
    }
  }

  const totalScore = scores.reduce((acc, v) => acc + v, 0);
  const normalized = scores.map((v) => (totalScore > 0 ? (v / totalScore) * maxWhite : 1));

  const topCandidates: MarkovTransition[] = [];
  for (let num = 1; num <= maxWhite; num++) {
    topCandidates.push({
      number: num,
      score: Number(normalized[num].toFixed(3)),
      triggeredBy: triggersByCandidate.get(num) ?? [],
    });
  }

  topCandidates.sort((a, b) => b.score - a.score || a.number - b.number);

  return {
    scores: normalized,
    topCandidates: topCandidates.slice(0, 12),
  };
}

function computeSumAndParity(draws: LotteryDraw[]): {
  sumDistribution: SumDistributionBucket[];
  oddEvenSplit: Array<{ label: string; count: number; percentage: number }>;
} {
  const sumBuckets = [
    { label: 'Under 100', min: 0, max: 99, count: 0 },
    { label: '100 – 139', min: 100, max: 139, count: 0 },
    { label: '140 – 179', min: 140, max: 179, count: 0 },
    { label: '180 – 219', min: 180, max: 219, count: 0 },
    { label: '220 – 259', min: 220, max: 259, count: 0 },
    { label: '260+', min: 260, max: 1000, count: 0 },
  ];

  const parityMap = new Map<string, number>([
    ['5 Odd / 0 Even', 0],
    ['4 Odd / 1 Even', 0],
    ['3 Odd / 2 Even', 0],
    ['2 Odd / 3 Even', 0],
    ['1 Odd / 4 Even', 0],
    ['0 Odd / 5 Even', 0],
  ]);

  for (const draw of draws) {
    const sum = draw.whiteBalls.reduce((acc, n) => acc + n, 0);
    for (const bucket of sumBuckets) {
      if (sum >= bucket.min && sum <= bucket.max) {
        bucket.count += 1;
        break;
      }
    }
    const oddCount = draw.whiteBalls.filter((n) => n % 2 === 1).length;
    const key = `${oddCount} Odd / ${5 - oddCount} Even`;
    parityMap.set(key, (parityMap.get(key) ?? 0) + 1);
  }

  const total = Math.max(draws.length, 1);

  return {
    sumDistribution: sumBuckets.map((b) => ({
      rangeLabel: b.label,
      count: b.count,
      percentage: Number(((b.count / total) * 100).toFixed(1)),
    })),
    oddEvenSplit: Array.from(parityMap.entries()).map(([label, count]) => ({
      label,
      count,
      percentage: Number(((count / total) * 100).toFixed(1)),
    })),
  };
}

export function getCurrentPeriodKey(db: LotteryDatabase, gameId: GameId): string {
  return db.games[gameId].draws[0]?.drawDate ?? 'initial';
}

export function buildGameSummary(
  db: LotteryDatabase,
  gameId: GameId,
  window: LookbackWindow = 'all'
): GameSummaryCardData {
  const config = GAME_CONFIGS[gameId];
  const entry = db.games[gameId];
  const draws = getDrawsForWindow(entry.draws, window);

  const whiteStats = computeBallStats(
    draws,
    config.whiteBallMax,
    config.whiteBallCount,
    (d) => d.whiteBalls
  );
  const bonusStats = computeBallStats(draws, config.bonusBallMax, 1, (d) => [d.bonusBall]);

  const mostOverdueWhite =
    [...whiteStats].sort((a, b) => b.overdueGap - a.overdueGap || a.number - b.number)[0] ?? null;
  const mostOverdueBonus =
    [...bonusStats].sort((a, b) => b.overdueGap - a.overdueGap || a.number - b.number)[0] ?? null;
  const hottestWhite =
    [...whiteStats].sort((a, b) => b.count - a.count || a.number - b.number)[0] ?? null;
  const hottestBonus =
    [...bonusStats].sort((a, b) => b.count - a.count || a.number - b.number)[0] ?? null;
  const coldestWhite =
    [...whiteStats].sort((a, b) => a.count - b.count || a.number - b.number)[0] ?? null;

  return {
    gameId,
    config,
    totalDrawsAnalyzed: draws.length,
    totalDrawsStored: entry.draws.length,
    lastDraw: entry.draws[0] ?? null,
    jackpot: entry.jackpot,
    mostOverdueWhite,
    mostOverdueBonus,
    hottestWhite,
    hottestBonus,
    coldestWhite,
    lastSyncedAt: entry.lastSyncedAt,
  };
}

export function computeGameAnalytics(
  db: LotteryDatabase,
  gameId: GameId,
  window: LookbackWindow = 'all'
): GameAnalytics {
  const config = GAME_CONFIGS[gameId];
  const entry = db.games[gameId];
  const draws = getDrawsForWindow(entry.draws, window);

  const whiteBallStats = computeBallStats(
    draws,
    config.whiteBallMax,
    config.whiteBallCount,
    (d) => d.whiteBalls
  );
  const bonusBallStats = computeBallStats(draws, config.bonusBallMax, 1, (d) => [d.bonusBall]);

  const hotWhiteBalls = [...whiteBallStats]
    .sort((a, b) => b.count - a.count || a.number - b.number)
    .slice(0, 10);
  const coldWhiteBalls = [...whiteBallStats]
    .sort((a, b) => a.count - b.count || a.number - b.number)
    .slice(0, 10);
  const overdueWhiteBalls = [...whiteBallStats]
    .sort((a, b) => b.overdueGap - a.overdueGap || a.number - b.number)
    .slice(0, 10);

  const hotBonusBalls = [...bonusBallStats]
    .sort((a, b) => b.count - a.count || a.number - b.number)
    .slice(0, 8);
  const overdueBonusBalls = [...bonusBallStats]
    .sort((a, b) => b.overdueGap - a.overdueGap || a.number - b.number)
    .slice(0, 8);

  const { topPairs, topTriplets } = computeCoOccurrences(draws, config.whiteBallMax);
  const positionalStats = computePositionalStats(draws, config.whiteBallMax);
  const { topCandidates: markovTopCandidates } = computeMarkovScores(draws, config.whiteBallMax);
  const { sumDistribution, oddEvenSplit } = computeSumAndParity(draws);

  const currentPeriodKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    entry.draws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );

  const lockedPeriodSelection = entry.lockedPeriodPicks?.[currentPeriodKey] ?? null;

  const lockedAiSyntheses: Partial<Record<LookbackWindow, AiPeriodSynthesisResult>> = {};
  const aiMap = entry.aiPeriodPicks ?? {};
  for (const w of ['all', '200', '50'] as const) {
    const aiPick = aiMap[`${currentPeriodKey}:${w}`];
    if (aiPick) {
      lockedAiSyntheses[w] = aiPick;
    }
  }

  return {
    summary: buildGameSummary(db, gameId, window),
    window,
    whiteBallStats,
    bonusBallStats,
    hotWhiteBalls,
    coldWhiteBalls,
    overdueWhiteBalls,
    hotBonusBalls,
    overdueBonusBalls,
    topPairs,
    topTriplets,
    positionalStats,
    markovTopCandidates,
    sumDistribution,
    oddEvenSplit,
    recentDraws: entry.draws.slice(0, 20),
    currentPeriodKey,
    nextDrawDate,
    lockedPeriodSelection,
    lockedAiSyntheses,
  };
}

function minMaxNormalize(values: number[]): number[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max - min <= 1e-9) return values.map(() => 0.5);
  return values.map((v) => (v - min) / (max - min));
}

/**
 * Deterministic Multi-Signal Period Optimizer:
 * Evaluates every active ball across all statistical tools (historical frequency,
 * recent-200 momentum, overdue gap ratio, Markov transition index from latest draw,
 * and pair co-occurrence centrality), then exhaustively scores all C(16, 5) = 4,368
 * candidate 5-ball sets for pair synergy, sorted positional median fit, modal sum window,
 * and odd/even balance to produce ONE deterministic combination per draw period.
 */
function computeDeterministicPeriodSelection(
  db: LotteryDatabase,
  gameId: GameId
): LockedPeriodSelection {
  const config = GAME_CONFIGS[gameId];
  const entry = db.games[gameId];
  const allDraws = entry.draws;
  const recentDraws = allDraws.slice(0, 200);
  const periodKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    allDraws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );

  const whiteAll = computeBallStats(
    allDraws,
    config.whiteBallMax,
    config.whiteBallCount,
    (d) => d.whiteBalls
  );
  const whiteRecent = computeBallStats(
    recentDraws,
    config.whiteBallMax,
    config.whiteBallCount,
    (d) => d.whiteBalls
  );
  const bonusAll = computeBallStats(allDraws, config.bonusBallMax, 1, (d) => [d.bonusBall]);
  const bonusRecent = computeBallStats(recentDraws, config.bonusBallMax, 1, (d) => [d.bonusBall]);

  const { pairCountMap } = computeCoOccurrences(allDraws, config.whiteBallMax);
  const positionalStats = computePositionalStats(allDraws, config.whiteBallMax);
  const { scores: markovScores } = computeMarkovScores(allDraws, config.whiteBallMax);

  // Pair centrality per white ball
  const pairDegree = new Array<number>(config.whiteBallMax + 1).fill(0);
  for (const [key, count] of pairCountMap.entries()) {
    const [aStr, bStr] = key.split('-');
    const a = Number(aStr);
    const b = Number(bStr);
    if (a >= 1 && a <= config.whiteBallMax) pairDegree[a] += count;
    if (b >= 1 && b <= config.whiteBallMax) pairDegree[b] += count;
  }

  const allFreqNorm = minMaxNormalize(whiteAll.map((s) => s.count));
  const recentFreqNorm = minMaxNormalize(whiteRecent.map((s) => s.count));
  // Cap overdue ratio smoothly at 3.0 so extreme anomalies don't overwhelm balanced alignment
  const overdueNorm = minMaxNormalize(whiteAll.map((s) => Math.min(s.overdueRatio, 3.0)));
  const markovNorm = minMaxNormalize(whiteAll.map((s) => markovScores[s.number] ?? 1));
  const centralityNorm = minMaxNormalize(whiteAll.map((s) => pairDegree[s.number]));

  const whiteComposite = new Map<number, number>();
  const scoredWhite = whiteAll.map((stat, idx) => {
    const score =
      0.3 * allFreqNorm[idx] +
      0.2 * recentFreqNorm[idx] +
      0.2 * overdueNorm[idx] +
      0.18 * markovNorm[idx] +
      0.12 * centralityNorm[idx];
    whiteComposite.set(stat.number, score);
    return { number: stat.number, score, stat };
  });

  // Select a diverse deterministic top-16 candidate pool spanning all positional buckets
  const sortedByScore = [...scoredWhite].sort((a, b) => b.score - a.score || a.number - b.number);
  const candidateSet = new Set<number>();

  // Guarantee coverage across all 5 positional zones (low to high)
  const zoneSize = Math.ceil(config.whiteBallMax / 5);
  for (let z = 0; z < 5; z++) {
    const zMin = z * zoneSize + 1;
    const zMax = Math.min(config.whiteBallMax, (z + 1) * zoneSize);
    const topInZone = sortedByScore
      .filter((item) => item.number >= zMin && item.number <= zMax)
      .slice(0, 2);
    for (const item of topInZone) candidateSet.add(item.number);
  }
  for (const item of sortedByScore) {
    if (candidateSet.size >= 16) break;
    candidateSet.add(item.number);
  }

  const candidates = Array.from(candidateSet).sort((a, b) => a - b);
  const posMedians = positionalStats.map((p) => p.median);
  const expectedSumCenter = (config.whiteBallMax + 1) * 2.5; // Empirical bell-curve center (~177.5)
  const maxPairObserved = Math.max(1, ...pairCountMap.values());

  let bestCombo: number[] = candidates.slice(0, 5);
  let bestScore = -Infinity;

  const n = candidates.length;
  for (let i = 0; i < n - 4; i++) {
    for (let j = i + 1; j < n - 3; j++) {
      for (let k = j + 1; k < n - 2; k++) {
        for (let l = k + 1; l < n - 1; l++) {
          for (let m = l + 1; m < n; m++) {
            const combo = [candidates[i], candidates[j], candidates[k], candidates[l], candidates[m]];

            // 1. Individual composite scores (mean in [0, 1])
            const indMean =
              combo.reduce((acc, num) => acc + (whiteComposite.get(num) ?? 0), 0) / 5;

            // 2. Pair co-occurrence synergy across all 10 pairs in the 5-ball set
            let pairSum = 0;
            for (let a = 0; a < 5; a++) {
              for (let b = a + 1; b < 5; b++) {
                pairSum += pairCountMap.get(`${combo[a]}-${combo[b]}`) ?? 0;
              }
            }
            const pairScore = pairSum / (10 * maxPairObserved);

            // 3. Sorted positional median alignment (1 = exact median match, decays smoothly)
            let posErr = 0;
            for (let p = 0; p < 5; p++) {
              posErr += Math.abs(combo[p] - posMedians[p]) / config.whiteBallMax;
            }
            const posScore = Math.max(0, 1 - posErr / 1.5);

            // 4. Sum distribution alignment (peak near empirical bell-curve center)
            const sum = combo[0] + combo[1] + combo[2] + combo[3] + combo[4];
            const sumScore = Math.max(0, 1 - Math.abs(sum - expectedSumCenter) / 85);

            // 5. Odd/Even parity alignment (3O/2E or 2O/3E accounts for ~65% of historical draws)
            let oddCount = 0;
            for (const num of combo) if (num % 2 === 1) oddCount += 1;
            const parityScore = oddCount === 2 || oddCount === 3 ? 1 : oddCount === 1 || oddCount === 4 ? 0.55 : 0.15;

            const total =
              0.46 * indMean +
              0.16 * pairScore +
              0.16 * posScore +
              0.12 * sumScore +
              0.1 * parityScore;

            if (total > bestScore) {
              bestScore = total;
              bestCombo = combo;
            }
          }
        }
      }
    }
  }

  // Deterministic top-scoring bonus ball (frequency + recent momentum + overdue gap ratio)
  const bAllNorm = minMaxNormalize(bonusAll.map((s) => s.count));
  const bRecentNorm = minMaxNormalize(bonusRecent.map((s) => s.count));
  const bOverdueNorm = minMaxNormalize(bonusAll.map((s) => Math.min(s.overdueRatio, 3.0)));

  let bestBonus = 1;
  let bestBonusScore = -Infinity;
  const bonusComposite = new Map<number, number>();
  bonusAll.forEach((stat, idx) => {
    const score = 0.4 * bAllNorm[idx] + 0.3 * bRecentNorm[idx] + 0.3 * bOverdueNorm[idx];
    bonusComposite.set(stat.number, score);
    if (score > bestBonusScore) {
      bestBonusScore = score;
      bestBonus = stat.number;
    }
  });

  const whiteStatMap = new Map(whiteAll.map((s) => [s.number, s]));
  const bonusStatMap = new Map(bonusAll.map((s) => [s.number, s]));

  const sum = bestCombo.reduce((acc, v) => acc + v, 0);
  const oddCount = bestCombo.filter((v) => v % 2 === 1).length;
  const alignmentIndex = Number(
    Math.min(99.9, Math.max(50, (0.75 * bestScore + 0.25 * bestBonusScore) * 100)).toFixed(1)
  );

  return {
    id: crypto.randomUUID(),
    gameId,
    periodKey,
    nextDrawDate,
    whiteBalls: bestCombo,
    bonusBall: bestBonus,
    sum,
    oddCount,
    evenCount: 5 - oddCount,
    drawsAnalyzed: allDraws.length,
    empiricalAlignmentScore: alignmentIndex,
    signalsUsed: [
      'Full-History Frequency',
      'Last-200 Momentum',
      'Overdue Gap Ratio',
      'Markov Transitions',
      'Pair Co-Occurrence',
      'Positional Medians & Sum Parity',
    ],
    ballInsights: [
      ...bestCombo.map((num) => {
        const stat = whiteStatMap.get(num);
        return {
          number: num,
          isBonus: false,
          historicalCount: stat?.count ?? 0,
          overdueGap: stat?.overdueGap ?? 0,
          compositeScore: Number(((whiteComposite.get(num) ?? 0) * 100).toFixed(1)),
        };
      }),
      {
        number: bestBonus,
        isBonus: true,
        historicalCount: bonusStatMap.get(bestBonus)?.count ?? 0,
        overdueGap: bonusStatMap.get(bestBonus)?.overdueGap ?? 0,
        compositeScore: Number(((bonusComposite.get(bestBonus) ?? 0) * 100).toFixed(1)),
      },
    ],
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Generates (once) and permanently locks a single deterministic set for the current
 * draw period. Subsequent calls within the same draw period always return the exact
 * same locked selection without generating new numbers until a new official draw is synced.
 */
export async function getOrCreateLockedPeriodSelection(
  db: LotteryDatabase,
  gameId: GameId
): Promise<GenerateResponse> {
  const entry = db.games[gameId];
  const periodKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    entry.draws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );

  if (!entry.lockedPeriodPicks) {
    entry.lockedPeriodPicks = {};
  }

  const existing = entry.lockedPeriodPicks[periodKey];
  if (existing) {
    return {
      gameId,
      periodKey,
      nextDrawDate: existing.nextDrawDate ?? nextDrawDate,
      alreadyLocked: true,
      selection: existing,
      lockStatusMessage: nextDrawDate
        ? `Locked for the ${nextDrawDate} drawing period. A new set can only be generated after the next official drawing is recorded.`
        : 'Locked for the current drawing period until the next official drawing result is synced.',
      randomnessNote: RANDOMNESS_NOTE,
    };
  }

  const selection = computeDeterministicPeriodSelection(db, gameId);
  entry.lockedPeriodPicks[periodKey] = selection;
  await persistDatabase(db);

  return {
    gameId,
    periodKey,
    nextDrawDate,
    alreadyLocked: false,
    selection,
    lockStatusMessage: nextDrawDate
      ? `Generated and locked for the ${nextDrawDate} drawing period. No other numbers will be generated until the next draw period.`
      : 'Generated and locked for the current drawing period until the next official draw.',
    randomnessNote: RANDOMNESS_NOTE,
  };
}
