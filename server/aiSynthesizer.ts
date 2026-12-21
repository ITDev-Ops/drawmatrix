import { Type, type Schema } from '@google/genai';
import type {
  AiBallNote,
  AiPeriodSynthesisResult,
  GameId,
  LookbackWindow,
  LotteryDatabase,
} from '../src/types/lottery.ts';
import { generateStructuredJsonWithFallback } from './aiModelResolver.ts';
import { computeGameAnalytics, getCurrentPeriodKey } from './analyticsEngine.ts';
import { GAME_CONFIGS, persistDatabase } from './lotteryData.ts';

const PERIOD_LABELS: Record<LookbackWindow, string> = {
  all: 'All Historical Draws',
  '200': 'Last 200 Draws',
  '50': 'Last 50 Draws',
};

interface RawAiSynthesisJson {
  whiteBalls: number[];
  bonusBall: number;
  headline: string;
  methodologySummary: string;
  whiteBallNotes: Array<{ number: number; rationale: string }>;
  bonusBallRationale: string;
}

export async function synthesizePeriodSetWithAi(
  db: LotteryDatabase,
  gameId: GameId,
  window: LookbackWindow
): Promise<AiPeriodSynthesisResult> {
  const config = GAME_CONFIGS[gameId];
  const entry = db.games[gameId];
  const periodKey = getCurrentPeriodKey(db, gameId);
  const storageKey = `${periodKey}:${window}`;

  if (!entry.aiPeriodPicks) {
    entry.aiPeriodPicks = {};
  }

  // Strictly lock to one AI-synthesized set per draw period until a new official draw is synced
  const existingLocked = entry.aiPeriodPicks[storageKey];
  if (existingLocked) {
    return { ...existingLocked, cached: true };
  }

  const analytics = computeGameAnalytics(db, gameId, window);
  const latestDrawDate = analytics.summary.lastDraw?.drawDate ?? null;

  // Build compact, high-signal empirical dossier from all computed statistical tools
  const modalSumBucket = [...analytics.sumDistribution].sort((a, b) => b.count - a.count)[0];
  const modalParity = [...analytics.oddEvenSplit].sort((a, b) => b.count - a.count)[0];

  const statisticalDossier = {
    game: config.name,
    period: PERIOD_LABELS[window],
    drawsAnalyzed: analytics.summary.totalDrawsAnalyzed,
    latestDraw: analytics.summary.lastDraw,
    validRanges: {
      whiteBalls: `5 distinct integers between 1 and ${config.whiteBallMax}`,
      bonusBall: `1 integer between 1 and ${config.bonusBallMax}`,
    },
    fixedTrueJackpotOdds: config.jackpotOdds,
    topHotWhiteBalls: analytics.hotWhiteBalls.slice(0, 10).map((s) => ({
      n: s.number,
      count: s.count,
      deviation: s.deviation,
      gap: s.overdueGap,
    })),
    topOverdueWhiteBalls: analytics.overdueWhiteBalls.slice(0, 10).map((s) => ({
      n: s.number,
      gap: s.overdueGap,
      avgGap: s.averageGap,
      ratio: s.overdueRatio,
      count: s.count,
    })),
    topHotBonusBalls: analytics.hotBonusBalls.slice(0, 6).map((s) => ({
      n: s.number,
      count: s.count,
      gap: s.overdueGap,
    })),
    topOverdueBonusBalls: analytics.overdueBonusBalls.slice(0, 6).map((s) => ({
      n: s.number,
      gap: s.overdueGap,
      avgGap: s.averageGap,
      ratio: s.overdueRatio,
    })),
    topPairs: analytics.topPairs.slice(0, 8).map((p) => ({
      pair: p.numbers,
      count: p.count,
    })),
    topTriplets: analytics.topTriplets.slice(0, 5).map((t) => ({
      triplet: t.numbers,
      count: t.count,
    })),
    positionalMediansAndTop: analytics.positionalStats.map((pos) => ({
      slot: pos.position,
      median: pos.median,
      mean: pos.mean,
      top: pos.topNumbers.slice(0, 3).map((t) => t.number),
    })),
    markovTopCandidates: analytics.markovTopCandidates.slice(0, 10).map((m) => ({
      n: m.number,
      index: m.score,
      follows: m.triggeredBy.slice(0, 3),
    })),
    empiricalModalSumRange: modalSumBucket?.rangeLabel ?? '140 – 179',
    empiricalModalParity: modalParity?.label ?? '3 Odd / 2 Even',
    patternRecognition: {
      topDeltaSpacings: analytics.patternProfile.topDeltaSpacings.slice(0, 6),
      modalHighLowSplit: analytics.patternProfile.modalHighLowSplit,
      modalDecadeSpread: analytics.patternProfile.modalDecadeSpread,
      consecutivePairRatePct: analytics.patternProfile.consecutivePairRate,
      repeatFromPrevDrawRatePct: analytics.patternProfile.repeatFromPrevDrawRate,
      avgUniqueLastDigits: analytics.patternProfile.avgUniqueLastDigits,
      bonusMarkovTop: analytics.patternProfile.bonusMarkovTop,
    },
  };

  const systemInstruction = [
    'You are a rigorous quantitative statistician analyzing historical US lottery draw datasets for educational exploration.',
    'Given the empirical statistical dossier for a specific lookback period, synthesize EXACTLY ONE single combination of 5 unique sorted white balls and 1 bonus ball that best represents the empirical convergence of that period (balancing frequency, overdue gap ratios, co-occurring pairs, sorted positional medians, Markov transition indices, and the empirical modal sum and odd/even parity).',
    'STRICT ACCURACY RULES:',
    '1. Every white ball MUST be a unique integer within the specified valid white-ball range, sorted strictly ascending.',
    '2. The bonus ball MUST be an integer within the specified valid bonus-ball range.',
    '3. Never claim or imply that this combination increases real-world winning probability, beats the house, or predicts future draws. Always frame the selection strictly as historical empirical alignment for the chosen lookback period.',
    '4. Keep headline under 12 words, methodologySummary to 2 concise sentences, and each ball rationale under 14 words citing concrete metrics from the dossier.',
  ].join('\n');

  const geminiResponseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      whiteBalls: {
        type: Type.ARRAY,
        items: { type: Type.INTEGER },
        description: `Exactly 5 unique ascending white ball integers between 1 and ${config.whiteBallMax}.`,
      },
      bonusBall: {
        type: Type.INTEGER,
        description: `Single ${config.bonusName} integer between 1 and ${config.bonusBallMax}.`,
      },
      headline: {
        type: Type.STRING,
        description: 'Concise summary title of the historical synthesis for this period.',
      },
      methodologySummary: {
        type: Type.STRING,
        description:
          'Two concise sentences explaining how this single set aligns with the period frequency, gap, pair, positional, and Markov statistics.',
      },
      whiteBallNotes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            number: { type: Type.INTEGER },
            rationale: { type: Type.STRING },
          },
          required: ['number', 'rationale'],
        },
        description: 'One concise statistical rationale per chosen white ball.',
      },
      bonusBallRationale: {
        type: Type.STRING,
        description: 'Concise statistical rationale for the chosen bonus ball.',
      },
    },
    required: [
      'whiteBalls',
      'bonusBall',
      'headline',
      'methodologySummary',
      'whiteBallNotes',
      'bonusBallRationale',
    ],
  };

  const openAiJsonSchema: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
      whiteBalls: {
        type: 'array',
        items: { type: 'integer' },
        description: `Exactly 5 unique ascending white ball integers between 1 and ${config.whiteBallMax}.`,
      },
      bonusBall: {
        type: 'integer',
        description: `Single ${config.bonusName} integer between 1 and ${config.bonusBallMax}.`,
      },
      headline: {
        type: 'string',
        description: 'Concise summary title of the historical synthesis for this period.',
      },
      methodologySummary: {
        type: 'string',
        description:
          'Two concise sentences explaining how this single set aligns with the period frequency, gap, pair, positional, and Markov statistics.',
      },
      whiteBallNotes: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            number: { type: 'integer' },
            rationale: { type: 'string' },
          },
          required: ['number', 'rationale'],
        },
        description: 'One concise statistical rationale per chosen white ball.',
      },
      bonusBallRationale: {
        type: 'string',
        description: 'Concise statistical rationale for the chosen bonus ball.',
      },
    },
    required: [
      'whiteBalls',
      'bonusBall',
      'headline',
      'methodologySummary',
      'whiteBallNotes',
      'bonusBallRationale',
    ],
  };

  const aiResponse = await generateStructuredJsonWithFallback({
    systemInstruction,
    userPrompt: `Analyze this historical ${config.name} statistical dossier for the "${PERIOD_LABELS[window]}" period and return one empirically synthesized 5+1 number set:\n${JSON.stringify(statisticalDossier)}`,
    geminiResponseSchema,
    openAiJsonSchema,
  });

  const model = `${aiResponse.provider}:${aiResponse.model}`;
  const rawText = aiResponse.text.trim();
  if (!rawText) {
    throw new Error('AI model returned an empty synthesis response.');
  }

  let parsed: RawAiSynthesisJson;
  try {
    parsed = JSON.parse(rawText) as RawAiSynthesisJson;
  } catch {
    throw new Error('AI model returned malformed JSON output.');
  }

  // Strictly validate generated ball bounds and uniqueness
  const uniqueWhite = Array.from(
    new Set(
      (Array.isArray(parsed.whiteBalls) ? parsed.whiteBalls : [])
        .map((n) => Math.round(Number(n)))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= config.whiteBallMax)
    )
  ).sort((a, b) => a - b);

  const bonusBall = Math.round(Number(parsed.bonusBall));
  if (
    uniqueWhite.length !== 5 ||
    !Number.isInteger(bonusBall) ||
    bonusBall < 1 ||
    bonusBall > config.bonusBallMax
  ) {
    throw new Error(
      `AI synthesis returned out-of-range or duplicate balls for ${config.name}. Please re-run synthesis.`
    );
  }

  const whiteStatMap = new Map(analytics.whiteBallStats.map((s) => [s.number, s]));
  const bonusStatMap = new Map(analytics.bonusBallStats.map((s) => [s.number, s]));
  const whiteNoteMap = new Map(
    (Array.isArray(parsed.whiteBallNotes) ? parsed.whiteBallNotes : []).map((item) => [
      Math.round(Number(item.number)),
      String(item.rationale ?? '').trim(),
    ])
  );

  const perBallNotes: AiBallNote[] = [
    ...uniqueWhite.map((num) => {
      const stat = whiteStatMap.get(num);
      return {
        number: num,
        isBonus: false,
        historicalCount: stat?.count ?? 0,
        overdueGap: stat?.overdueGap ?? 0,
        rationale:
          whiteNoteMap.get(num) ||
          `${stat?.count ?? 0} appearances in period · ${stat?.overdueGap ?? 0}-draw gap`,
      };
    }),
    {
      number: bonusBall,
      isBonus: true,
      historicalCount: bonusStatMap.get(bonusBall)?.count ?? 0,
      overdueGap: bonusStatMap.get(bonusBall)?.overdueGap ?? 0,
      rationale:
        String(parsed.bonusBallRationale ?? '').trim() ||
        `${bonusStatMap.get(bonusBall)?.count ?? 0} appearances in period`,
    },
  ];

  const sum = uniqueWhite.reduce((acc, n) => acc + n, 0);
  const oddCount = uniqueWhite.filter((n) => n % 2 === 1).length;

  const result: AiPeriodSynthesisResult = {
    gameId,
    window,
    periodLabel: PERIOD_LABELS[window],
    drawsAnalyzed: analytics.summary.totalDrawsAnalyzed,
    latestDrawDate,
    targetDrawDate: analytics.nextDrawDate,
    whiteBalls: uniqueWhite,
    bonusBall,
    sum,
    oddCount,
    evenCount: 5 - oddCount,
    headline: String(parsed.headline ?? `${PERIOD_LABELS[window]} Empirical Synthesis`).trim(),
    methodologySummary: String(parsed.methodologySummary ?? '').trim(),
    perBallNotes,
    probabilityRealityNote: `Historical pattern alignment for ${analytics.nextDrawDate ? `the ${analytics.nextDrawDate} draw` : 'the upcoming draw'} (${PERIOD_LABELS[window]}). Every valid ${config.name} ticket holds identical uniform odds (${config.jackpotOdds}) — AI and historical statistics cannot predict draws or increase true winning probability.`,
    model,
    generatedAt: new Date().toISOString(),
    cached: false,
  };

  entry.aiPeriodPicks[storageKey] = result;
  await persistDatabase(db);
  return result;
}
