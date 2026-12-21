import crypto from 'node:crypto';
import type {
  AiPeriodSynthesisResult,
  CoOccurrencePair,
  CoOccurrenceTriplet,
  DrawAccuracyMetrics,
  GameAnalytics,
  GameId,
  GameSummaryCardData,
  GenerateResponse,
  LockedPeriodSelection,
  LookbackWindow,
  LotteryDatabase,
  LotteryDraw,
  MarkovTransition,
  NextDrawAccuracyReport,
  NumberStat,
  PatternRecognitionProfile,
  PeriodHistoryEntry,
  PositionalStat,
  SumDistributionBucket,
  WalkForwardAccuracySummary,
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
  'This single set is generated and locked specifically for this upcoming draw based on historical empirical alignment across all tracked metrics. Every valid ticket still holds identical uniform mathematical odds—lottery drawings remain independent random events.';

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
  tripletCountMap: Map<string, number>;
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

  return {
    topPairs,
    topTriplets,
    pairCountMap,
    tripletCountMap: new Map(
      Array.from(tripletCounts.entries()).map(([k, v]) => [k, v.count])
    ),
  };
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

/**
 * Returns the unique key for the upcoming draw (the target draw date YYYY-MM-DD),
 * ensuring each generated draw is tied to its specific drawing rather than a broader period,
 * and automatically resets for the next draw once the draw passes or is synced.
 */
export function getCurrentPeriodKey(db: LotteryDatabase, gameId: GameId): string {
  const entry = db.games[gameId];
  const lastDrawDate = entry.draws[0]?.drawDate ?? null;
  const nextDrawDate = computeNextDrawDate(gameId, lastDrawDate, entry.jackpot.nextDrawingDate);
  return nextDrawDate ?? lastDrawDate ?? 'initial';
}

function findLockedPickForDraw(
  entry: LotteryDatabase['games'][GameId],
  targetDrawKey: string
): LockedPeriodSelection | null {
  const picks = entry.lockedPeriodPicks ?? {};
  if (picks[targetDrawKey]) {
    return picks[targetDrawKey];
  }
  for (const pick of Object.values(picks)) {
    if (pick.nextDrawDate === targetDrawKey) {
      return pick;
    }
  }
  return null;
}

function getPrizeTierLabel(
  gameId: GameId,
  matchedWhite: number,
  matchedBonus: boolean
): string {
  if (matchedWhite === 5 && matchedBonus) return 'Jackpot';
  if (matchedWhite === 5) return '2nd Prize (5 White)';
  if (matchedWhite === 4 && matchedBonus) return '3rd Prize (4 + Bonus)';
  if (matchedWhite === 4) return '4th Prize (4 White)';
  if (matchedWhite === 3 && matchedBonus) return '5th Prize (3 + Bonus)';
  if (matchedWhite === 3) return '6th Prize (3 White)';
  if (matchedWhite === 2 && matchedBonus) return '7th Prize (2 + Bonus)';
  if (matchedWhite === 1 && matchedBonus) return '8th Prize (1 + Bonus)';
  if (matchedBonus) return gameId === 'megamillions' ? 'Bonus Match (MB)' : 'Bonus Match (PB)';
  if (matchedWhite >= 1) return `${matchedWhite} White (Non-Prize)`;
  return 'No Match';
}

export function evaluateDrawAccuracy(
  gameId: GameId,
  predictedWhite: number[],
  predictedBonus: number,
  actualDraw: LotteryDraw
): DrawAccuracyMetrics {
  const config = GAME_CONFIGS[gameId];
  const actualSet = new Set(actualDraw.whiteBalls);
  const matchedWhiteBalls = predictedWhite.filter((n) => actualSet.has(n)).sort((a, b) => a - b);
  const matchedWhiteCount = matchedWhiteBalls.length;
  const matchedBonus = predictedBonus === actualDraw.bonusBall;

  let nearMissWhiteCount = 0;
  for (const ball of predictedWhite) {
    if (actualSet.has(ball)) continue;
    if (actualSet.has(ball - 1) || actualSet.has(ball + 1)) {
      nearMissWhiteCount += 1;
    }
  }

  const predictedSum = predictedWhite.reduce((acc, n) => acc + n, 0);
  const actualSum = actualDraw.whiteBalls.reduce((acc, n) => acc + n, 0);
  const sumError = Math.abs(predictedSum - actualSum);

  const predictedOddCount = predictedWhite.filter((n) => n % 2 === 1).length;
  const actualOddCount = actualDraw.whiteBalls.filter((n) => n % 2 === 1).length;
  const parityMatch = predictedOddCount === actualOddCount;

  const lowMidpoint = Math.floor(config.whiteBallMax / 2);
  const predictedLow = predictedWhite.filter((n) => n <= lowMidpoint).length;
  const actualLow = actualDraw.whiteBalls.filter((n) => n <= lowMidpoint).length;
  const highLowMatch = predictedLow === actualLow;

  const ballAccuracyPct = Number(
    (((matchedWhiteCount + (matchedBonus ? 1 : 0)) / 6) * 100).toFixed(1)
  );

  return {
    matchedWhiteBalls,
    matchedWhiteCount,
    matchedBonus,
    nearMissWhiteCount,
    predictedSum,
    actualSum,
    sumError,
    predictedOddCount,
    actualOddCount,
    parityMatch,
    highLowMatch,
    prizeTier: getPrizeTierLabel(gameId, matchedWhiteCount, matchedBonus),
    ballAccuracyPct,
  };
}

interface PatternRecognitionInternal {
  profile: PatternRecognitionProfile;
  whiteEwma: number[];
  bonusEwma: number[];
  bonusMarkovScores: number[];
  deltaDensity: Map<number, number>;
  maxDeltaDensity: number;
  highLowProb: Map<number, number>; // key = lowCount (0..5)
  decadeProb: Map<number, number>; // key = distinct decades (1..5)
}

function computePatternRecognition(
  draws: LotteryDraw[],
  maxWhite: number,
  maxBonus: number
): PatternRecognitionInternal {
  const totalDraws = Math.max(draws.length, 1);
  const halfLife = 18;
  const decay = Math.pow(0.5, 1 / halfLife); // ~0.9622 per draw

  const whiteEwma = new Array<number>(maxWhite + 1).fill(0);
  const bonusEwma = new Array<number>(maxBonus + 1).fill(0);
  const deltaCounts = new Map<number, number>();
  const highLowCounts = new Map<number, number>();
  const decadeCounts = new Map<number, number>();

  const lowMidpoint = Math.floor(maxWhite / 2);
  let consecutiveDraws = 0;
  let repeatDraws = 0;
  let uniqueLastDigitTotal = 0;
  let totalDeltas = 0;

  // Bonus-ball 1st-order Markov transition matrix
  const bonusTransitions = new Map<number, Map<number, number>>();
  const bonusSourceTotals = new Map<number, number>();

  for (let i = 0; i < draws.length; i++) {
    const draw = draws[i];
    const weight = Math.pow(decay, i);
    const sorted = draw.whiteBalls
      .filter((n) => n >= 1 && n <= maxWhite)
      .sort((a, b) => a - b);

    for (const num of sorted) {
      whiteEwma[num] += weight;
    }
    if (draw.bonusBall >= 1 && draw.bonusBall <= maxBonus) {
      bonusEwma[draw.bonusBall] += weight;
    }

    if (sorted.length === 5) {
      // Delta spacing & consecutive-pair check
      let hasConsecutive = false;
      for (let j = 0; j < 4; j++) {
        const delta = sorted[j + 1] - sorted[j];
        deltaCounts.set(delta, (deltaCounts.get(delta) ?? 0) + 1);
        totalDeltas += 1;
        if (delta === 1) hasConsecutive = true;
      }
      if (hasConsecutive) consecutiveDraws += 1;

      // High / Low split
      const lowCount = sorted.filter((n) => n <= lowMidpoint).length;
      highLowCounts.set(lowCount, (highLowCounts.get(lowCount) ?? 0) + 1);

      // Decade spread (1-10, 11-20, ..., 61-70)
      const decades = new Set(sorted.map((n) => Math.floor((n - 1) / 10))).size;
      decadeCounts.set(decades, (decadeCounts.get(decades) ?? 0) + 1);

      // Last-digit diversity
      const uniqueEndings = new Set(sorted.map((n) => n % 10)).size;
      uniqueLastDigitTotal += uniqueEndings;
    }

    // Repeat from immediately preceding draw + bonus Markov transitions
    if (i < draws.length - 1) {
      const prevDraw = draws[i + 1];
      const prevSet = new Set(prevDraw.whiteBalls);
      if (sorted.some((n) => prevSet.has(n))) {
        repeatDraws += 1;
      }

      const prevBonus = prevDraw.bonusBall;
      const nextBonus = draw.bonusBall;
      if (prevBonus >= 1 && prevBonus <= maxBonus && nextBonus >= 1 && nextBonus <= maxBonus) {
        bonusSourceTotals.set(prevBonus, (bonusSourceTotals.get(prevBonus) ?? 0) + 1);
        let nextMap = bonusTransitions.get(prevBonus);
        if (!nextMap) {
          nextMap = new Map<number, number>();
          bonusTransitions.set(prevBonus, nextMap);
        }
        nextMap.set(nextBonus, (nextMap.get(nextBonus) ?? 0) + 1);
      }
    }
  }

  // Compute bonus Markov probabilities conditioned on latest draw's bonus ball
  const bonusMarkovRaw = new Array<number>(maxBonus + 1).fill(0);
  if (draws.length >= 2) {
    const latestBonus = draws[0].bonusBall;
    const nextMap = bonusTransitions.get(latestBonus);
    const totalFromLatest = bonusSourceTotals.get(latestBonus) ?? 0;
    if (nextMap && totalFromLatest > 0) {
      for (const [cand, cnt] of nextMap.entries()) {
        bonusMarkovRaw[cand] = cnt / totalFromLatest;
      }
    }
  }
  const bonusMarkovSum = bonusMarkovRaw.reduce((a, b) => a + b, 0);
  const bonusMarkovScores = bonusMarkovRaw.map((v) =>
    bonusMarkovSum > 0 ? (v / bonusMarkovSum) * maxBonus : 1
  );

  const bonusMarkovTop = Array.from({ length: maxBonus }, (_, idx) => ({
    number: idx + 1,
    score: Number(bonusMarkovScores[idx + 1].toFixed(3)),
  }))
    .sort((a, b) => b.score - a.score || a.number - b.number)
    .slice(0, 6);

  // Delta density map
  const deltaDenom = Math.max(totalDeltas, 1);
  const deltaDensity = new Map<number, number>();
  let maxDeltaDensity = 0.001;
  for (const [delta, count] of deltaCounts.entries()) {
    const p = count / deltaDenom;
    deltaDensity.set(delta, p);
    if (p > maxDeltaDensity) maxDeltaDensity = p;
  }

  const topDeltaSpacings = Array.from(deltaCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, 8)
    .map(([delta, count]) => ({
      delta,
      count,
      percentage: Number(((count / deltaDenom) * 100).toFixed(1)),
    }));

  // High / Low distribution
  const highLowProb = new Map<number, number>();
  const highLowDistribution: Array<{ label: string; count: number; percentage: number }> = [];
  let modalHighLowSplit = '3 Low / 2 High';
  let modalHighLowCount = -1;
  for (let low = 5; low >= 0; low--) {
    const count = highLowCounts.get(low) ?? 0;
    const high = 5 - low;
    const label = `${low} Low / ${high} High`;
    highLowProb.set(low, count / totalDraws);
    highLowDistribution.push({
      label,
      count,
      percentage: Number(((count / totalDraws) * 100).toFixed(1)),
    });
    if (count > modalHighLowCount) {
      modalHighLowCount = count;
      modalHighLowSplit = label;
    }
  }

  // Decade spread distribution
  const decadeProb = new Map<number, number>();
  const decadeSpreadDistribution: Array<{ decades: number; count: number; percentage: number }> = [];
  let modalDecadeSpread = 4;
  let modalDecadeCount = -1;
  for (let dec = 1; dec <= 5; dec++) {
    const count = decadeCounts.get(dec) ?? 0;
    decadeProb.set(dec, count / totalDraws);
    decadeSpreadDistribution.push({
      decades: dec,
      count,
      percentage: Number(((count / totalDraws) * 100).toFixed(1)),
    });
    if (count > modalDecadeCount) {
      modalDecadeCount = count;
      modalDecadeSpread = dec;
    }
  }

  const transitionsCount = Math.max(draws.length - 1, 1);

  return {
    profile: {
      ewmaHalfLifeDraws: halfLife,
      topDeltaSpacings,
      modalHighLowSplit,
      highLowDistribution,
      modalDecadeSpread,
      decadeSpreadDistribution,
      consecutivePairRate: Number(((consecutiveDraws / totalDraws) * 100).toFixed(1)),
      repeatFromPrevDrawRate: Number(((repeatDraws / transitionsCount) * 100).toFixed(1)),
      avgUniqueLastDigits: Number((uniqueLastDigitTotal / totalDraws).toFixed(2)),
      bonusMarkovTop,
    },
    whiteEwma,
    bonusEwma,
    bonusMarkovScores,
    deltaDensity,
    maxDeltaDensity,
    highLowProb,
    decadeProb,
  };
}

function buildPeriodPickHistory(db: LotteryDatabase, gameId: GameId): PeriodHistoryEntry[] {
  const entry = db.games[gameId];
  const picks = entry.lockedPeriodPicks ?? {};
  const drawsByDate = new Map(entry.draws.map((d) => [d.drawDate, d]));

  return Object.values(picks)
    .map((pick) => {
      const targetDate =
        pick.nextDrawDate ??
        computeNextDrawDate(gameId, pick.basedOnDrawDate ?? pick.periodKey, null, {
          anchorToToday: false,
        });
      const actualDraw = targetDate ? (drawsByDate.get(targetDate) ?? null) : null;
      const accuracy = actualDraw
        ? evaluateDrawAccuracy(gameId, pick.whiteBalls, pick.bonusBall, actualDraw)
        : null;
      return {
        periodKey: pick.periodKey,
        basedOnDrawDate: pick.basedOnDrawDate,
        targetDrawDate: targetDate,
        drawsAnalyzed: pick.drawsAnalyzed,
        whiteBalls: pick.whiteBalls,
        bonusBall: pick.bonusBall,
        empiricalAlignmentScore: pick.empiricalAlignmentScore,
        generatedAt: pick.generatedAt,
        actualDraw,
        matchedWhiteCount: accuracy?.matchedWhiteCount,
        matchedBonus: accuracy?.matchedBonus,
        accuracy,
      };
    })
    .sort((a, b) =>
      (b.targetDrawDate ?? b.periodKey).localeCompare(a.targetDrawDate ?? a.periodKey)
    )
    .slice(0, 12);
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
  const { profile: patternProfile } = computePatternRecognition(
    draws,
    config.whiteBallMax,
    config.bonusBallMax
  );

  const currentPeriodKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    entry.draws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );

  const lockedPeriodSelection = findLockedPickForDraw(entry, currentPeriodKey);
  const periodPickHistory = buildPeriodPickHistory(db, gameId);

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
    patternProfile,
    recentDraws: entry.draws.slice(0, 20),
    currentPeriodKey,
    nextDrawDate,
    lockedPeriodSelection,
    periodPickHistory,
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
 * Deterministic Multi-Layer Pattern Recognition Period Optimizer:
 * Evaluates every active ball across all previous historical draws using:
 *   1. Full-history frequency + EWMA recency decay (half-life 18 draws) + Last-200 momentum
 *   2. Overdue gap ratio + 1st-order Markov transition probabilities + pair centrality
 * Then exhaustively scores all C(18, 5) = 8,568 zone-balanced combinations for:
 *   - Individual composite score, Pair & Triplet co-occurrence synergy
 *   - Empirical Delta-Spacing density (adjacent gaps d1..d4)
 *   - Sorted positional medians, Decade-group spread, High/Low balance
 *   - Modal sum distribution, Odd/Even parity, Last-digit diversity
 *   - Calibrated consecutive-pair and repeat-from-previous-draw affinity
 * Locks strictly ONE optimal combination per official draw period (2x/wk MM, 3x/wk PB).
 */
function computeDeterministicSelectionFromDraws(
  gameId: GameId,
  allDraws: LotteryDraw[],
  periodKey: string,
  nextDrawDate: string | null
): LockedPeriodSelection {
  const config = GAME_CONFIGS[gameId];
  const recentDraws = allDraws.slice(0, 200);
  const basedOnDrawDate = allDraws[0]?.drawDate ?? undefined;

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

  const { pairCountMap, tripletCountMap } = computeCoOccurrences(allDraws, config.whiteBallMax);
  const positionalStats = computePositionalStats(allDraws, config.whiteBallMax);
  const { scores: markovScores } = computeMarkovScores(allDraws, config.whiteBallMax);
  const pattern = computePatternRecognition(allDraws, config.whiteBallMax, config.bonusBallMax);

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
  const ewmaNorm = minMaxNormalize(whiteAll.map((s) => pattern.whiteEwma[s.number] ?? 0));
  const overdueNorm = minMaxNormalize(whiteAll.map((s) => Math.min(s.overdueRatio, 3.0)));
  const markovNorm = minMaxNormalize(whiteAll.map((s) => markovScores[s.number] ?? 1));
  const centralityNorm = minMaxNormalize(whiteAll.map((s) => pairDegree[s.number]));

  const whiteComposite = new Map<number, number>();
  const scoredWhite = whiteAll.map((stat, idx) => {
    const score =
      0.22 * allFreqNorm[idx] +
      0.16 * recentFreqNorm[idx] +
      0.16 * ewmaNorm[idx] +
      0.18 * overdueNorm[idx] +
      0.17 * markovNorm[idx] +
      0.11 * centralityNorm[idx];
    whiteComposite.set(stat.number, score);
    return { number: stat.number, score, stat };
  });

  // Select a diverse deterministic top-18 candidate pool spanning all 5 positional zones
  const sortedByScore = [...scoredWhite].sort((a, b) => b.score - a.score || a.number - b.number);
  const candidateSet = new Set<number>();

  const zoneSize = Math.ceil(config.whiteBallMax / 5);
  for (let z = 0; z < 5; z++) {
    const zMin = z * zoneSize + 1;
    const zMax = Math.min(config.whiteBallMax, (z + 1) * zoneSize);
    const topInZone = sortedByScore
      .filter((item) => item.number >= zMin && item.number <= zMax)
      .slice(0, 3);
    for (const item of topInZone) candidateSet.add(item.number);
  }
  for (const item of sortedByScore) {
    if (candidateSet.size >= 18) break;
    candidateSet.add(item.number);
  }

  const candidates = Array.from(candidateSet).sort((a, b) => a - b);
  const posMedians = positionalStats.map((p) => p.median);
  const expectedSumCenter = (config.whiteBallMax + 1) * 2.5;
  const lowMidpoint = Math.floor(config.whiteBallMax / 2);
  const maxPairObserved = Math.max(1, ...pairCountMap.values());
  const maxTripletObserved = Math.max(1, ...tripletCountMap.values());
  const maxHighLowProb = Math.max(0.01, ...pattern.highLowProb.values());
  const maxDecadeProb = Math.max(0.01, ...pattern.decadeProb.values());
  const latestWhiteSet = new Set(allDraws[0]?.whiteBalls ?? []);

  let bestCombo: number[] = candidates.slice(0, 5);
  let bestScore = -Infinity;

  const n = candidates.length;
  for (let i = 0; i < n - 4; i++) {
    for (let j = i + 1; j < n - 3; j++) {
      for (let k = j + 1; k < n - 2; k++) {
        for (let l = k + 1; l < n - 1; l++) {
          for (let m = l + 1; m < n; m++) {
            const combo = [candidates[i], candidates[j], candidates[k], candidates[l], candidates[m]];

            // 1. Individual composite scores (frequency + EWMA + overdue + Markov + centrality)
            const indMean =
              combo.reduce((acc, num) => acc + (whiteComposite.get(num) ?? 0), 0) / 5;

            // 2. Pair & Triplet co-occurrence synergy
            let pairSum = 0;
            let tripletSum = 0;
            for (let a = 0; a < 5; a++) {
              for (let b = a + 1; b < 5; b++) {
                pairSum += pairCountMap.get(`${combo[a]}-${combo[b]}`) ?? 0;
                for (let c = b + 1; c < 5; c++) {
                  tripletSum += tripletCountMap.get(`${combo[a]}-${combo[b]}-${combo[c]}`) ?? 0;
                }
              }
            }
            const coOccurScore =
              0.7 * (pairSum / (10 * maxPairObserved)) +
              0.3 * (tripletSum / (10 * maxTripletObserved));

            // 3. Delta-spacing pattern density (adjacent sorted gaps d1..d4)
            let deltaScoreSum = 0;
            let consecutiveCount = 0;
            for (let p = 0; p < 4; p++) {
              const delta = combo[p + 1] - combo[p];
              if (delta === 1) consecutiveCount += 1;
              deltaScoreSum += (pattern.deltaDensity.get(delta) ?? 0) / pattern.maxDeltaDensity;
            }
            const deltaScore = deltaScoreSum / 4;

            // 4. Sorted positional median alignment
            let posErr = 0;
            for (let p = 0; p < 5; p++) {
              posErr += Math.abs(combo[p] - posMedians[p]) / config.whiteBallMax;
            }
            const posScore = Math.max(0, 1 - posErr / 1.5);

            // 5. Sum distribution alignment
            const sum = combo[0] + combo[1] + combo[2] + combo[3] + combo[4];
            const sumScore = Math.max(0, 1 - Math.abs(sum - expectedSumCenter) / 85);

            // 6. Odd/Even parity + High/Low balance
            let oddCount = 0;
            let lowCount = 0;
            for (const num of combo) {
              if (num % 2 === 1) oddCount += 1;
              if (num <= lowMidpoint) lowCount += 1;
            }
            const parityScore =
              oddCount === 2 || oddCount === 3 ? 1 : oddCount === 1 || oddCount === 4 ? 0.55 : 0.15;
            const highLowScore = (pattern.highLowProb.get(lowCount) ?? 0) / maxHighLowProb;

            // 7. Decade spread + Last-digit diversity + Repeat/Consecutive calibration
            const distinctDecades = new Set(combo.map((num) => Math.floor((num - 1) / 10))).size;
            const decadeScore = (pattern.decadeProb.get(distinctDecades) ?? 0) / maxDecadeProb;

            const uniqueLastDigits = new Set(combo.map((num) => num % 10)).size;
            const lastDigitScore = uniqueLastDigits >= 4 ? 1 : uniqueLastDigits === 3 ? 0.6 : 0.2;

            // Penalize extreme clustering (>=2 consecutive pairs or >=3 repeats from previous draw)
            const repeatCount = combo.filter((num) => latestWhiteSet.has(num)).length;
            const structurePenalty =
              (consecutiveCount >= 2 ? 0.12 : 0) + (repeatCount >= 3 ? 0.1 : 0);

            const total =
              0.34 * indMean +
              0.12 * coOccurScore +
              0.12 * deltaScore +
              0.11 * posScore +
              0.09 * sumScore +
              0.07 * parityScore +
              0.06 * highLowScore +
              0.05 * decadeScore +
              0.04 * lastDigitScore -
              structurePenalty;

            if (total > bestScore) {
              bestScore = total;
              bestCombo = combo;
            }
          }
        }
      }
    }
  }

  // Deterministic top-scoring bonus ball (frequency + EWMA + recent momentum + overdue + bonus Markov)
  const bAllNorm = minMaxNormalize(bonusAll.map((s) => s.count));
  const bRecentNorm = minMaxNormalize(bonusRecent.map((s) => s.count));
  const bEwmaNorm = minMaxNormalize(bonusAll.map((s) => pattern.bonusEwma[s.number] ?? 0));
  const bOverdueNorm = minMaxNormalize(bonusAll.map((s) => Math.min(s.overdueRatio, 3.0)));
  const bMarkovNorm = minMaxNormalize(bonusAll.map((s) => pattern.bonusMarkovScores[s.number] ?? 1));

  let bestBonus = 1;
  let bestBonusScore = -Infinity;
  const bonusComposite = new Map<number, number>();
  bonusAll.forEach((stat, idx) => {
    const score =
      0.26 * bAllNorm[idx] +
      0.18 * bRecentNorm[idx] +
      0.18 * bEwmaNorm[idx] +
      0.2 * bOverdueNorm[idx] +
      0.18 * bMarkovNorm[idx];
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
    basedOnDrawDate,
    nextDrawDate,
    whiteBalls: bestCombo,
    bonusBall: bestBonus,
    sum,
    oddCount,
    evenCount: 5 - oddCount,
    drawsAnalyzed: allDraws.length,
    empiricalAlignmentScore: alignmentIndex,
    signalsUsed: [
      'Full-History Frequency & EWMA Recency Decay',
      'Overdue Gap Ratio & 1st-Order Markov (White + Bonus)',
      'Pair & Triplet Co-Occurrence Synergy',
      'Delta-Spacing Density & Decade Spread',
      'Positional Medians, High/Low & Odd/Even Parity',
      'Last-Digit Diversity & Repeat Calibration',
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

function computeDeterministicPeriodSelection(
  db: LotteryDatabase,
  gameId: GameId
): LockedPeriodSelection {
  const entry = db.games[gameId];
  const periodKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    entry.draws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );
  return computeDeterministicSelectionFromDraws(gameId, entry.draws, periodKey, nextDrawDate);
}

/**
 * Generates (once) and locks a single deterministic set specifically for the upcoming draw
 * (`targetDrawDate`). Once that draw completes or the next draw arrives, the target key
 * advances automatically and the Generate button resets for the next draw.
 */
export async function getOrCreateLockedPeriodSelection(
  db: LotteryDatabase,
  gameId: GameId
): Promise<GenerateResponse> {
  const entry = db.games[gameId];
  const targetDrawKey = getCurrentPeriodKey(db, gameId);
  const nextDrawDate = computeNextDrawDate(
    gameId,
    entry.draws[0]?.drawDate ?? null,
    entry.jackpot.nextDrawingDate
  );

  if (!entry.lockedPeriodPicks) {
    entry.lockedPeriodPicks = {};
  }

  const existing = findLockedPickForDraw(entry, targetDrawKey);
  if (existing) {
    return {
      gameId,
      periodKey: targetDrawKey,
      nextDrawDate: existing.nextDrawDate ?? nextDrawDate,
      alreadyLocked: true,
      selection: existing,
      lockStatusMessage: nextDrawDate
        ? `Locked for the ${nextDrawDate} draw. The Generate button will automatically reset for the following draw.`
        : 'Locked for the upcoming draw. The Generate button will reset for the next draw.',
      randomnessNote: RANDOMNESS_NOTE,
    };
  }

  const selection = computeDeterministicPeriodSelection(db, gameId);
  entry.lockedPeriodPicks[targetDrawKey] = selection;
  await persistDatabase(db);

  return {
    gameId,
    periodKey: targetDrawKey,
    nextDrawDate,
    alreadyLocked: false,
    selection,
    lockStatusMessage: nextDrawDate
      ? `Generated and locked for the ${nextDrawDate} draw. The Generate button will automatically reset for the next draw.`
      : 'Generated and locked for the upcoming draw. The Generate button will reset for the next draw.',
    randomnessNote: RANDOMNESS_NOTE,
  };
}

// In-memory cache for walk-forward per-draw accuracy reports (deterministic for a given draw history)
const accuracyReportCache = new Map<string, NextDrawAccuracyReport>();
const walkForwardSummaryCache = new Map<string, WalkForwardAccuracySummary>();

/**
 * Given any recorded draw (`asOfDrawDate`), computes the next generated draw using strictly
 * historical draws up to and including `asOfDrawDate` (zero future leakage), and evaluates
 * its exact accuracy against the actual next official draw (if that draw has already occurred).
 */
export function computeNextDrawAccuracyForDraw(
  db: LotteryDatabase,
  gameId: GameId,
  asOfDrawDate: string
): NextDrawAccuracyReport | null {
  const entry = db.games[gameId];
  const idx = entry.draws.findIndex((d) => d.drawDate === asOfDrawDate);
  if (idx === -1) return null;

  const priorDraws = entry.draws.slice(idx);
  if (priorDraws.length === 0) return null;

  const actualNextDraw = idx > 0 ? entry.draws[idx - 1] : null;
  const targetDrawDate = actualNextDraw
    ? actualNextDraw.drawDate
    : computeNextDrawDate(gameId, asOfDrawDate, entry.jackpot.nextDrawingDate);

  const lockedPick = targetDrawDate ? findLockedPickForDraw(entry, targetDrawDate) : null;
  const cacheKey = `${gameId}:${asOfDrawDate}:${entry.draws.length}:${actualNextDraw?.drawDate ?? 'pending'}:${lockedPick?.id ?? 'model'}`;
  const cached = accuracyReportCache.get(cacheKey);
  if (cached) return cached;

  let generatedDraw: NextDrawAccuracyReport['generatedDraw'];
  if (lockedPick) {
    generatedDraw = {
      whiteBalls: lockedPick.whiteBalls,
      bonusBall: lockedPick.bonusBall,
      sum: lockedPick.sum,
      oddCount: lockedPick.oddCount,
      evenCount: lockedPick.evenCount,
      empiricalAlignmentScore: lockedPick.empiricalAlignmentScore,
      source: 'locked_user_pick',
    };
  } else {
    const simulated = computeDeterministicSelectionFromDraws(
      gameId,
      priorDraws,
      targetDrawDate ?? asOfDrawDate,
      targetDrawDate
    );
    generatedDraw = {
      whiteBalls: simulated.whiteBalls,
      bonusBall: simulated.bonusBall,
      sum: simulated.sum,
      oddCount: simulated.oddCount,
      evenCount: simulated.evenCount,
      empiricalAlignmentScore: simulated.empiricalAlignmentScore,
      source: 'walk_forward_model',
    };
  }

  const accuracy = actualNextDraw
    ? evaluateDrawAccuracy(gameId, generatedDraw.whiteBalls, generatedDraw.bonusBall, actualNextDraw)
    : null;

  const report: NextDrawAccuracyReport = {
    gameId,
    asOfDrawDate,
    targetDrawDate,
    drawsUsedForModel: priorDraws.length,
    generatedDraw,
    actualNextDraw,
    accuracy,
    status: actualNextDraw ? 'evaluated' : 'pending',
  };

  if (accuracyReportCache.size > 400) {
    accuracyReportCache.clear();
  }
  accuracyReportCache.set(cacheKey, report);
  return report;
}

/**
 * Computes a rolling out-of-sample walk-forward accuracy summary over the last `lookbackCount`
 * completed drawings, comparing each generated next draw against the actual official result
 * and against the theoretical uniform random baseline.
 */
export function computeWalkForwardAccuracySummary(
  db: LotteryDatabase,
  gameId: GameId,
  lookbackCount = 10
): WalkForwardAccuracySummary {
  const entry = db.games[gameId];
  const config = GAME_CONFIGS[gameId];
  const count = Math.min(Math.max(1, lookbackCount), Math.max(0, entry.draws.length - 1), 25);
  const latestDate = entry.draws[0]?.drawDate ?? 'none';
  const lockedCount = Object.keys(entry.lockedPeriodPicks ?? {}).length;
  const cacheKey = `${gameId}:${latestDate}:${entry.draws.length}:${count}:${lockedCount}`;

  const cached = walkForwardSummaryCache.get(cacheKey);
  if (cached) return cached;

  const recentEvaluations: NextDrawAccuracyReport[] = [];
  for (let i = 1; i <= count; i++) {
    const asOfDate = entry.draws[i]?.drawDate;
    if (!asOfDate) break;
    const report = computeNextDrawAccuracyForDraw(db, gameId, asOfDate);
    if (report && report.accuracy) {
      recentEvaluations.push(report);
    }
  }

  const evaluatedDraws = recentEvaluations.length;
  const denom = Math.max(evaluatedDraws, 1);

  let whiteSum = 0;
  let bonusHits = 0;
  let atLeastOne = 0;
  let nearMissSum = 0;
  let sumErrTotal = 0;
  let parityMatches = 0;
  let bestWhiteMatch = 0;

  for (const ev of recentEvaluations) {
    const acc = ev.accuracy!;
    whiteSum += acc.matchedWhiteCount;
    if (acc.matchedBonus) bonusHits += 1;
    if (acc.matchedWhiteCount >= 1 || acc.matchedBonus) atLeastOne += 1;
    nearMissSum += acc.nearMissWhiteCount;
    sumErrTotal += acc.sumError;
    if (acc.parityMatch) parityMatches += 1;
    if (acc.matchedWhiteCount > bestWhiteMatch) bestWhiteMatch = acc.matchedWhiteCount;
  }

  const summary: WalkForwardAccuracySummary = {
    gameId,
    evaluatedDraws,
    avgWhiteMatches: Number((whiteSum / denom).toFixed(2)),
    randomExpectedWhiteMatches: Number(((5 * 5) / config.whiteBallMax).toFixed(2)),
    bonusHitRatePct: Number(((bonusHits / denom) * 100).toFixed(1)),
    randomExpectedBonusHitRatePct: Number((100 / config.bonusBallMax).toFixed(1)),
    atLeastOneMatchRatePct: Number(((atLeastOne / denom) * 100).toFixed(1)),
    avgNearMisses: Number((nearMissSum / denom).toFixed(2)),
    avgSumError: Number((sumErrTotal / denom).toFixed(1)),
    parityMatchRatePct: Number(((parityMatches / denom) * 100).toFixed(1)),
    bestWhiteMatch,
    recentEvaluations,
  };

  if (walkForwardSummaryCache.size > 40) {
    walkForwardSummaryCache.clear();
  }
  walkForwardSummaryCache.set(cacheKey, summary);
  return summary;
}
