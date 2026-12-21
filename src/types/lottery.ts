export type GameId = 'megamillions' | 'powerball';

export type LookbackWindow = 'all' | '200' | '50';

export type GenerationStrategy =
  | 'balanced_ensemble'
  | 'hot_frequency'
  | 'overdue_gap'
  | 'markov_positional'
  | 'uniform_random';

export interface GameConfig {
  id: GameId;
  name: string;
  bonusName: string;
  whiteBallMax: number;
  bonusBallMax: number;
  whiteBallCount: number;
  drawsPerWeek: number;
  drawDays: string;
  jackpotOdds: string;
  overallOdds: string;
  sourceLabel: string;
}

export interface LotteryDraw {
  drawDate: string; // ISO YYYY-MM-DD
  whiteBalls: number[]; // Sorted ascending, length 5
  bonusBall: number;
  multiplier?: number | null;
}

export interface JackpotInfo {
  estimatedJackpot: string;
  cashValue: string | null;
  nextDrawingDate: string | null;
  updatedAt: string;
  source: string;
}

export interface GameDatabaseEntry {
  draws: LotteryDraw[];
  jackpot: JackpotInfo;
  lastSyncedAt: string;
  totalFetched: number;
  lockedPeriodPicks?: Record<string, LockedPeriodSelection>;
  aiPeriodPicks?: Record<string, AiPeriodSynthesisResult>;
}

export interface LotteryDatabase {
  version: number;
  lastWeeklyCronRun: string | null;
  cronSchedule: string;
  games: Record<GameId, GameDatabaseEntry>;
}

export interface NumberStat {
  number: number;
  count: number;
  percentage: number;
  expectedCount: number;
  deviation: number;
  overdueGap: number; // Number of draws since last seen (0 = appeared in most recent draw)
  averageGap: number;
  overdueRatio: number; // overdueGap / averageGap
  lastSeenDate: string | null;
  classification: 'hot' | 'neutral' | 'cold';
}

export interface CoOccurrencePair {
  numbers: [number, number];
  count: number;
  percentage: number;
  lastSeenDate: string;
}

export interface CoOccurrenceTriplet {
  numbers: [number, number, number];
  count: number;
  percentage: number;
  lastSeenDate: string;
}

export interface PositionalStat {
  position: number; // 1 to 5
  minObserved: number;
  maxObserved: number;
  mean: number;
  median: number;
  topNumbers: Array<{ number: number; count: number; percentage: number }>;
}

export interface MarkovTransition {
  number: number;
  score: number; // Normalized transition likelihood conditioned on latest draw
  triggeredBy: number[];
}

export interface SumDistributionBucket {
  rangeLabel: string;
  count: number;
  percentage: number;
}

export interface GameSummaryCardData {
  gameId: GameId;
  config: GameConfig;
  totalDrawsAnalyzed: number;
  totalDrawsStored: number;
  lastDraw: LotteryDraw | null;
  jackpot: JackpotInfo;
  mostOverdueWhite: NumberStat | null;
  mostOverdueBonus: NumberStat | null;
  hottestWhite: NumberStat | null;
  hottestBonus: NumberStat | null;
  coldestWhite: NumberStat | null;
  lastSyncedAt: string;
}

export interface PatternRecognitionProfile {
  ewmaHalfLifeDraws: number;
  topDeltaSpacings: Array<{ delta: number; count: number; percentage: number }>;
  modalHighLowSplit: string;
  highLowDistribution: Array<{ label: string; count: number; percentage: number }>;
  modalDecadeSpread: number;
  decadeSpreadDistribution: Array<{ decades: number; count: number; percentage: number }>;
  consecutivePairRate: number; // % of draws containing at least one consecutive pair
  repeatFromPrevDrawRate: number; // % of draws repeating >= 1 white ball from previous draw
  avgUniqueLastDigits: number;
  bonusMarkovTop: Array<{ number: number; score: number }>;
}

export interface DrawAccuracyMetrics {
  matchedWhiteBalls: number[];
  matchedWhiteCount: number;
  matchedBonus: boolean;
  nearMissWhiteCount: number; // Generated white balls within ±1 of an actual white ball (excluding exact matches)
  predictedSum: number;
  actualSum: number;
  sumError: number;
  predictedOddCount: number;
  actualOddCount: number;
  parityMatch: boolean;
  highLowMatch: boolean;
  prizeTier: string;
  ballAccuracyPct: number; // (matchedWhiteCount + (matchedBonus ? 1 : 0)) / 6 * 100
}

export interface NextDrawAccuracyReport {
  gameId: GameId;
  asOfDrawDate: string; // The historical draw date used as the cutoff
  targetDrawDate: string | null; // The next draw date being predicted
  drawsUsedForModel: number;
  generatedDraw: {
    whiteBalls: number[];
    bonusBall: number;
    sum: number;
    oddCount: number;
    evenCount: number;
    empiricalAlignmentScore: number;
    source: 'locked_user_pick' | 'walk_forward_model';
  };
  actualNextDraw: LotteryDraw | null;
  accuracy: DrawAccuracyMetrics | null;
  status: 'evaluated' | 'pending';
}

export interface WalkForwardAccuracySummary {
  gameId: GameId;
  evaluatedDraws: number;
  avgWhiteMatches: number;
  randomExpectedWhiteMatches: number;
  bonusHitRatePct: number;
  randomExpectedBonusHitRatePct: number;
  atLeastOneMatchRatePct: number;
  avgNearMisses: number;
  avgSumError: number;
  parityMatchRatePct: number;
  bestWhiteMatch: number;
  recentEvaluations: NextDrawAccuracyReport[];
}

export interface PeriodHistoryEntry {
  periodKey: string;
  basedOnDrawDate?: string;
  targetDrawDate: string | null;
  drawsAnalyzed: number;
  whiteBalls: number[];
  bonusBall: number;
  empiricalAlignmentScore: number;
  generatedAt: string;
  actualDraw?: LotteryDraw | null;
  matchedWhiteCount?: number;
  matchedBonus?: boolean;
  accuracy?: DrawAccuracyMetrics | null;
}

export interface GameAnalytics {
  summary: GameSummaryCardData;
  window: LookbackWindow;
  whiteBallStats: NumberStat[];
  bonusBallStats: NumberStat[];
  hotWhiteBalls: NumberStat[];
  coldWhiteBalls: NumberStat[];
  overdueWhiteBalls: NumberStat[];
  hotBonusBalls: NumberStat[];
  overdueBonusBalls: NumberStat[];
  topPairs: CoOccurrencePair[];
  topTriplets: CoOccurrenceTriplet[];
  positionalStats: PositionalStat[];
  markovTopCandidates: MarkovTransition[];
  sumDistribution: SumDistributionBucket[];
  oddEvenSplit: Array<{ label: string; count: number; percentage: number }>;
  patternProfile: PatternRecognitionProfile;
  recentDraws: LotteryDraw[];
  currentPeriodKey: string;
  nextDrawDate: string | null;
  lockedPeriodSelection: LockedPeriodSelection | null;
  periodPickHistory: PeriodHistoryEntry[];
  lockedAiSyntheses: Partial<Record<LookbackWindow, AiPeriodSynthesisResult>>;
}

export interface LockedPeriodSelection {
  id: string;
  gameId: GameId;
  periodKey: string; // Target draw date (YYYY-MM-DD) for this generated draw
  basedOnDrawDate?: string; // Latest official draw date used as input
  nextDrawDate: string | null; // Target upcoming draw date (YYYY-MM-DD)
  whiteBalls: number[];
  bonusBall: number;
  sum: number;
  oddCount: number;
  evenCount: number;
  drawsAnalyzed: number;
  empiricalAlignmentScore: number; // Normalized 0-100 historical alignment index (not win probability)
  signalsUsed: string[];
  ballInsights: Array<{
    number: number;
    isBonus: boolean;
    historicalCount: number;
    overdueGap: number;
    compositeScore: number;
  }>;
  generatedAt: string;
}

export interface GenerateResponse {
  gameId: GameId;
  periodKey: string;
  nextDrawDate: string | null;
  alreadyLocked: boolean;
  selection: LockedPeriodSelection;
  lockStatusMessage: string;
  randomnessNote: string;
}

export interface OverviewResponse {
  megamillions: GameSummaryCardData;
  powerball: GameSummaryCardData;
  cronSchedule: string;
  cronDescription: string;
  lastWeeklyCronRun: string | null;
}

export interface DrawsPageResponse {
  gameId: GameId;
  total: number;
  limit: number;
  offset: number;
  draws: LotteryDraw[];
}

export interface AiBallNote {
  number: number;
  isBonus: boolean;
  historicalCount: number;
  overdueGap: number;
  rationale: string;
}

export interface AiPeriodSynthesisResult {
  gameId: GameId;
  window: LookbackWindow;
  periodLabel: string;
  drawsAnalyzed: number;
  latestDrawDate: string | null;
  targetDrawDate?: string | null;
  whiteBalls: number[];
  bonusBall: number;
  sum: number;
  oddCount: number;
  evenCount: number;
  headline: string;
  methodologySummary: string;
  perBallNotes: AiBallNote[];
  probabilityRealityNote: string;
  model: string;
  generatedAt: string;
  cached: boolean;
}

