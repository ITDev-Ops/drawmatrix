import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  GameConfig,
  GameDatabaseEntry,
  GameId,
  JackpotInfo,
  LotteryDatabase,
  LotteryDraw,
} from '../src/types/lottery.ts';

// Strictly hardcoded, allowlisted official public data endpoints (no user-supplied URLs).
const OFFICIAL_ENDPOINTS = {
  megamillionsDraws:
    'https://data.ny.gov/resource/5xaw-6ayf.json?$limit=1500&$order=draw_date%20DESC',
  powerballDraws:
    'https://data.ny.gov/resource/d6yy-54nr.json?$limit=1500&$order=draw_date%20DESC',
  megamillionsJackpot:
    'https://www.megamillions.com/cmspages/utilservice.asmx/GetLatestDrawData',
  powerballSite: 'https://www.powerball.com/',
} as const;

export const GAME_CONFIGS: Record<GameId, GameConfig> = {
  megamillions: {
    id: 'megamillions',
    name: 'Mega Millions',
    bonusName: 'Mega Ball',
    whiteBallMax: 70,
    bonusBallMax: 24, // Current official Mega Millions matrix (effective April 2025)
    whiteBallCount: 5,
    drawsPerWeek: 2,
    drawDays: 'Tuesday & Friday · 11:00 PM ET (2 draws/wk)',
    jackpotOdds: '1 in 290,472,336',
    overallOdds: '1 in 23',
    sourceLabel: 'NY State Gaming Commission (SODA 5xaw-6ayf)',
  },
  powerball: {
    id: 'powerball',
    name: 'Powerball',
    bonusName: 'Powerball',
    whiteBallMax: 69,
    bonusBallMax: 26,
    whiteBallCount: 5,
    drawsPerWeek: 3,
    drawDays: 'Monday, Wednesday & Saturday · 10:59 PM ET (3 draws/wk)',
    jackpotOdds: '1 in 292,201,338',
    overallOdds: '1 in 24.9',
    sourceLabel: 'NY State Gaming Commission (SODA d6yy-54nr)',
  },
};

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE_PATH = path.resolve(DATA_DIR, 'lottery-db.json');

// Runs at 05:00 UTC after every official draw night:
// Powerball (Mon/Wed/Sat ET -> Tue/Thu/Sun UTC) & Mega Millions (Tue/Fri ET -> Wed/Sat UTC)
export const WEEKLY_CRON_EXPRESSION = '0 5 * * 0,2,3,4,6';
export const WEEKLY_CRON_DESCRIPTION = 'Per-Draw Sync · 2x/wk MM (Tue/Fri) & 3x/wk PB (Mon/Wed/Sat)';

let cachedDb: LotteryDatabase | null = null;
let syncInFlight: Promise<SyncResult> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

export interface SyncResult {
  syncedAt: string;
  addedDraws: Record<GameId, number>;
  totalDraws: Record<GameId, number>;
  warnings: string[];
}

function formatUsdCompact(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'Check Official Site';
  }
  if (amount >= 1_000_000_000) {
    const billions = amount / 1_000_000_000;
    return `$${billions.toFixed(billions % 1 === 0 ? 0 : 2)} Billion`;
  }
  if (amount >= 1_000_000) {
    const millions = amount / 1_000_000;
    return `$${millions % 1 === 0 ? millions.toFixed(0) : millions.toFixed(1)} Million`;
  }
  return `$${amount.toLocaleString('en-US')}`;
}

function normalizeIsoDate(rawDate: unknown): string | null {
  if (typeof rawDate !== 'string' || rawDate.length < 10) return null;
  const iso = rawDate.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : null;
}

function parseMegaMillionsRows(rows: unknown[]): LotteryDraw[] {
  const draws: LotteryDraw[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const drawDate = normalizeIsoDate(record.draw_date);
    if (!drawDate || typeof record.winning_numbers !== 'string') continue;

    const whiteBalls = record.winning_numbers
      .trim()
      .split(/\s+/)
      .map((n) => Number.parseInt(n, 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 75);

    const bonusBall = Number.parseInt(String(record.mega_ball ?? ''), 10);
    if (whiteBalls.length !== 5 || !Number.isInteger(bonusBall) || bonusBall < 1 || bonusBall > 25) {
      continue;
    }

    const multRaw = record.multiplier;
    const parsedMult =
      multRaw !== undefined && multRaw !== null ? Number.parseInt(String(multRaw), 10) : null;

    draws.push({
      drawDate,
      whiteBalls: [...whiteBalls].sort((a, b) => a - b),
      bonusBall,
      multiplier: Number.isInteger(parsedMult) && (parsedMult as number) > 0 ? parsedMult : null,
    });
  }
  return deduplicateAndSortDraws(draws);
}

function parsePowerballRows(rows: unknown[]): LotteryDraw[] {
  const draws: LotteryDraw[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    const drawDate = normalizeIsoDate(record.draw_date);
    if (!drawDate || typeof record.winning_numbers !== 'string') continue;

    const allNums = record.winning_numbers
      .trim()
      .split(/\s+/)
      .map((n) => Number.parseInt(n, 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 75);

    if (allNums.length < 6) continue;
    const whiteBalls = allNums.slice(0, 5);
    const bonusBall = allNums[5];
    if (bonusBall < 1 || bonusBall > 39) continue;

    const multRaw = record.multiplier;
    const parsedMult =
      multRaw !== undefined && multRaw !== null ? Number.parseInt(String(multRaw), 10) : null;

    draws.push({
      drawDate,
      whiteBalls: [...whiteBalls].sort((a, b) => a - b),
      bonusBall,
      multiplier: Number.isInteger(parsedMult) && (parsedMult as number) > 0 ? parsedMult : null,
    });
  }
  return deduplicateAndSortDraws(draws);
}

function deduplicateAndSortDraws(draws: LotteryDraw[]): LotteryDraw[] {
  const byDate = new Map<string, LotteryDraw>();
  for (const draw of draws) {
    byDate.set(draw.drawDate, draw);
  }
  return Array.from(byDate.values()).sort((a, b) => b.drawDate.localeCompare(a.drawDate));
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 10000): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'DrawMetrics/1.0 (Educational Lottery Analytics)',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
  }
  return response.json();
}

async function fetchMegaMillionsJackpot(): Promise<JackpotInfo | null> {
  try {
    const response = await fetch(OFFICIAL_ENDPOINTS.megamillionsJackpot, {
      headers: {
        'User-Agent': 'DrawMetrics/1.0 (Educational Lottery Analytics)',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const xmlText = await response.text();
    const jsonStart = xmlText.indexOf('{');
    const jsonEnd = xmlText.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd <= jsonStart) return null;

    const parsed = JSON.parse(xmlText.slice(jsonStart, jsonEnd + 1)) as {
      Jackpot?: { NextPrizePool?: number; NextCashValue?: number };
      NextDrawingDate?: string;
    };

    const nextPool = parsed.Jackpot?.NextPrizePool;
    const nextCash = parsed.Jackpot?.NextCashValue;
    if (typeof nextPool !== 'number' || !Number.isFinite(nextPool)) return null;

    return {
      estimatedJackpot: formatUsdCompact(nextPool),
      cashValue: typeof nextCash === 'number' && Number.isFinite(nextCash) ? formatUsdCompact(nextCash) : null,
      nextDrawingDate: normalizeIsoDate(parsed.NextDrawingDate),
      updatedAt: new Date().toISOString(),
      source: 'megamillions.com',
    };
  } catch {
    return null;
  }
}

async function fetchPowerballJackpot(): Promise<JackpotInfo | null> {
  try {
    const response = await fetch(OFFICIAL_ENDPOINTS.powerballSite, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const html = await response.text();
    const matches = html.match(/\$[0-9,.]+\s+(?:Million|Billion)/gi);
    if (!matches || matches.length === 0) return null;

    const estimatedJackpot = matches[0].replace(/\s+/g, ' ').trim();
    const cashValue = matches.length > 1 ? matches[1].replace(/\s+/g, ' ').trim() : null;

    return {
      estimatedJackpot,
      cashValue,
      nextDrawingDate: null,
      updatedAt: new Date().toISOString(),
      source: 'powerball.com',
    };
  } catch {
    return null;
  }
}

function createEmptyDatabase(): LotteryDatabase {
  const now = new Date().toISOString();
  const emptyEntry = (source: string): GameDatabaseEntry => ({
    draws: [],
    jackpot: {
      estimatedJackpot: 'Unavailable',
      cashValue: null,
      nextDrawingDate: null,
      updatedAt: now,
      source,
    },
    lastSyncedAt: '',
    totalFetched: 0,
    lockedPeriodPicks: {},
    aiPeriodPicks: {},
  });

  return {
    version: 1,
    lastWeeklyCronRun: null,
    cronSchedule: WEEKLY_CRON_EXPRESSION,
    games: {
      megamillions: emptyEntry('megamillions.com'),
      powerball: emptyEntry('powerball.com'),
    },
  };
}

async function saveDatabaseAtomically(db: LotteryDatabase): Promise<void> {
  const writeOp = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const tempFile = path.resolve(DATA_DIR, `lottery-db.${uniqueSuffix}.tmp.json`);
    // Enforce path confinement strictly inside DATA_DIR
    if (!tempFile.startsWith(DATA_DIR + path.sep) || !DB_FILE_PATH.startsWith(DATA_DIR + path.sep)) {
      throw new Error('Invalid database storage path');
    }
    try {
      await fs.writeFile(tempFile, JSON.stringify(db, null, 2), 'utf8');
      await fs.rename(tempFile, DB_FILE_PATH);
    } catch (err) {
      await fs.rm(tempFile, { force: true }).catch(() => {});
      throw err;
    }
  });
  writeQueue = writeOp.catch(() => {});
  return writeOp;
}

export async function persistDatabase(db: LotteryDatabase): Promise<void> {
  cachedDb = db;
  await saveDatabaseAtomically(db);
}

/**
 * Computes the upcoming target draw date for a game:
 * - Mega Millions: Tuesday (2) & Friday (5)
 * - Powerball: Monday (1), Wednesday (3), & Saturday (6)
 *
 * When `anchorToToday` is true (default), ensures the target draw date is never in the past
 * relative to the current date (US Eastern) while remaining strictly after `lastDrawDate`.
 */
export function computeNextDrawDate(
  gameId: GameId,
  lastDrawDate: string | null,
  officialNextDate?: string | null,
  options?: { anchorToToday?: boolean }
): string | null {
  const anchorToToday = options?.anchorToToday ?? true;
  const nowEtDate = new Date().toLocaleDateString('en-CA', {
    timeZone: 'America/New_York',
  }); // YYYY-MM-DD in ET

  if (
    officialNextDate &&
    (!lastDrawDate || officialNextDate > lastDrawDate) &&
    (!anchorToToday || officialNextDate >= nowEtDate)
  ) {
    return officialNextDate;
  }

  const drawWeekdays = gameId === 'megamillions' ? new Set([2, 5]) : new Set([1, 3, 6]);

  // Determine the earliest candidate date:
  // Always strictly after lastDrawDate (lastDrawDate + 1 day).
  // If anchorToToday is enabled and today (ET) is later, start from today (ET) so today's
  // draw is targeted if it hasn't been recorded yet.
  let startIso: string | null = null;
  if (lastDrawDate) {
    const [y, m, d] = lastDrawDate.split('-').map(Number);
    if (y && m && d) {
      const nextAfterLast = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
      startIso = anchorToToday && nowEtDate > nextAfterLast ? nowEtDate : nextAfterLast;
    }
  } else if (anchorToToday) {
    startIso = nowEtDate;
  }

  if (!startIso) return null;
  const [year, month, day] = startIso.split('-').map(Number);
  if (!year || !month || !day) return null;

  const cursor = new Date(Date.UTC(year, month - 1, day));
  for (let step = 0; step < 7; step++) {
    if (drawWeekdays.has(cursor.getUTCDay())) {
      return cursor.toISOString().slice(0, 10);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return null;
}

export async function loadDatabase(): Promise<LotteryDatabase> {
  if (cachedDb) return cachedDb;
  try {
    const raw = await fs.readFile(DB_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as LotteryDatabase;
    if (parsed && parsed.games && parsed.games.megamillions && parsed.games.powerball) {
      cachedDb = parsed;
      return cachedDb;
    }
  } catch {
    // Database does not exist yet; initialize empty structure and sync
  }
  cachedDb = createEmptyDatabase();
  return cachedDb;
}

export async function syncLotteryData(options?: { isWeeklyCron?: boolean }): Promise<SyncResult> {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const db = await loadDatabase();
    const warnings: string[] = [];
    const addedDraws: Record<GameId, number> = { megamillions: 0, powerball: 0 };
    const nowIso = new Date().toISOString();

    const [mmRowsResult, pbRowsResult, mmJackpotResult, pbJackpotResult] = await Promise.allSettled([
      fetchJsonWithTimeout(OFFICIAL_ENDPOINTS.megamillionsDraws),
      fetchJsonWithTimeout(OFFICIAL_ENDPOINTS.powerballDraws),
      fetchMegaMillionsJackpot(),
      fetchPowerballJackpot(),
    ]);

    if (mmRowsResult.status === 'fulfilled' && Array.isArray(mmRowsResult.value)) {
      const fetchedDraws = parseMegaMillionsRows(mmRowsResult.value);
      const existingDates = new Set(db.games.megamillions.draws.map((d) => d.drawDate));
      const newCount = fetchedDraws.filter((d) => !existingDates.has(d.drawDate)).length;
      addedDraws.megamillions = newCount;
      db.games.megamillions.draws = deduplicateAndSortDraws([
        ...db.games.megamillions.draws,
        ...fetchedDraws,
      ]);
      db.games.megamillions.lastSyncedAt = nowIso;
      db.games.megamillions.totalFetched = db.games.megamillions.draws.length;
    } else {
      warnings.push('Could not refresh Mega Millions draw history from NY Open Data.');
    }

    if (pbRowsResult.status === 'fulfilled' && Array.isArray(pbRowsResult.value)) {
      const fetchedDraws = parsePowerballRows(pbRowsResult.value);
      const existingDates = new Set(db.games.powerball.draws.map((d) => d.drawDate));
      const newCount = fetchedDraws.filter((d) => !existingDates.has(d.drawDate)).length;
      addedDraws.powerball = newCount;
      db.games.powerball.draws = deduplicateAndSortDraws([
        ...db.games.powerball.draws,
        ...fetchedDraws,
      ]);
      db.games.powerball.lastSyncedAt = nowIso;
      db.games.powerball.totalFetched = db.games.powerball.draws.length;
    } else {
      warnings.push('Could not refresh Powerball draw history from NY Open Data.');
    }

    if (mmJackpotResult.status === 'fulfilled' && mmJackpotResult.value) {
      db.games.megamillions.jackpot = mmJackpotResult.value;
    }
    if (pbJackpotResult.status === 'fulfilled' && pbJackpotResult.value) {
      db.games.powerball.jackpot = pbJackpotResult.value;
    }

    if (options?.isWeeklyCron) {
      db.lastWeeklyCronRun = nowIso;
    }

    cachedDb = db;
    await saveDatabaseAtomically(db);

    return {
      syncedAt: nowIso,
      addedDraws,
      totalDraws: {
        megamillions: db.games.megamillions.draws.length,
        powerball: db.games.powerball.draws.length,
      },
      warnings,
    };
  })();

  try {
    return await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

export async function ensureInitialDataLoaded(): Promise<LotteryDatabase> {
  const db = await loadDatabase();
  const hasDraws =
    db.games.megamillions.draws.length > 0 && db.games.powerball.draws.length > 0;
  const lastSyncMs = db.games.megamillions.lastSyncedAt
    ? Date.parse(db.games.megamillions.lastSyncedAt)
    : 0;
  const staleThresholdMs = 6 * 60 * 60 * 1000; // Refresh every 6 hours to catch each draw period promptly

  if (!hasDraws) {
    await syncLotteryData();
  } else if (Date.now() - lastSyncMs > staleThresholdMs) {
    // Refresh stale cache in the background so API requests stay fast and work offline
    syncLotteryData().catch((err) => {
      console.error(
        'Background lottery sync warning:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }
  return loadDatabase();
}
