import dotenv from 'dotenv';
import express from 'express';
import http from 'node:http';
import cron from 'node-cron';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';

dotenv.config({ path: ['.env.local', '.env'], quiet: true });
import { synthesizePeriodSetWithAi } from './server/aiSynthesizer.ts';
import {
  autoLockCurrentPeriods,
  buildGameSummary,
  computeGameAnalytics,
  getOrCreateLockedPeriodSelection,
} from './server/analyticsEngine.ts';
import {
  WEEKLY_CRON_DESCRIPTION,
  WEEKLY_CRON_EXPRESSION,
  ensureInitialDataLoaded,
  loadDatabase,
  syncLotteryData,
} from './server/lotteryData.ts';
import type {
  DrawsPageResponse,
  GameId,
  LookbackWindow,
  OverviewResponse,
} from './src/types/lottery.ts';

const PORT = Number(process.env.PORT) || 3000;
const VALID_GAMES = new Set<GameId>(['megamillions', 'powerball']);
const VALID_WINDOWS = new Set<LookbackWindow>(['all', '200', '50']);

function parseGameId(raw: string): GameId | null {
  return VALID_GAMES.has(raw as GameId) ? (raw as GameId) : null;
}

function parseWindow(raw: unknown): LookbackWindow {
  return typeof raw === 'string' && VALID_WINDOWS.has(raw as LookbackWindow)
    ? (raw as LookbackWindow)
    : 'all';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  // Ensure initial historical dataset is loaded on startup
  ensureInitialDataLoaded().catch((err) => {
    console.error('Initial lottery sync warning:', err instanceof Error ? err.message : String(err));
  });

  // Schedule per-draw-period background cron job (after every Tue/Fri MM & Mon/Wed/Sat PB draw)
  cron.schedule(
    WEEKLY_CRON_EXPRESSION,
    async () => {
      try {
        const result = await syncLotteryData({ isWeeklyCron: true });
        const db = await loadDatabase();
        await autoLockCurrentPeriods(db);
        console.log(
          `[Per-Draw Lottery Sync] Completed at ${result.syncedAt} (+${result.addedDraws.megamillions} MM, +${result.addedDraws.powerball} PB)`
        );
      } catch (err) {
        console.error('[Per-Draw Lottery Sync] Failed:', err instanceof Error ? err.message : String(err));
      }
    },
    { timezone: 'UTC' }
  );

  // GET /api/overview — Summary analytics cards for both games
  app.get('/api/overview', async (_req, res) => {
    try {
      const db = await ensureInitialDataLoaded();
      const payload: OverviewResponse = {
        megamillions: buildGameSummary(db, 'megamillions', 'all'),
        powerball: buildGameSummary(db, 'powerball', 'all'),
        cronSchedule: WEEKLY_CRON_EXPRESSION,
        cronDescription: WEEKLY_CRON_DESCRIPTION,
        lastWeeklyCronRun: db.lastWeeklyCronRun,
      };
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Unable to load lottery overview analytics.' });
    }
  });

  // GET /api/analytics/:game?window=all|200|50 — Full statistical breakdown
  app.get('/api/analytics/:game', async (req, res) => {
    const gameId = parseGameId(req.params.game);
    if (!gameId) {
      res.status(400).json({ error: 'Invalid game identifier. Expected megamillions or powerball.' });
      return;
    }

    const window = parseWindow(req.query.window);
    try {
      const db = await ensureInitialDataLoaded();
      const analytics = computeGameAnalytics(db, gameId, window);
      res.json(analytics);
    } catch {
      res.status(500).json({ error: 'Unable to compute statistical analytics.' });
    }
  });

  // POST /api/generate/:game — Deterministic single set locked for the current draw period
  app.post('/api/generate/:game', async (req, res) => {
    const gameId = parseGameId(req.params.game);
    if (!gameId) {
      res.status(400).json({ error: 'Invalid game identifier. Expected megamillions or powerball.' });
      return;
    }

    try {
      const db = await ensureInitialDataLoaded();
      const result = await getOrCreateLockedPeriodSelection(db, gameId);
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Unable to compute draw period selection.' });
    }
  });

  // GET /api/draws/:game?limit=50&offset=0&search= — Paginated historical archive
  app.get('/api/draws/:game', async (req, res) => {
    const gameId = parseGameId(req.params.game);
    if (!gameId) {
      res.status(400).json({ error: 'Invalid game identifier. Expected megamillions or powerball.' });
      return;
    }

    const limitParam = Number.parseInt(String(req.query.limit ?? '30'), 10);
    const offsetParam = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 40) : '';

    const limit = Number.isInteger(limitParam) ? Math.min(100, Math.max(1, limitParam)) : 30;
    const offset = Number.isInteger(offsetParam) ? Math.max(0, offsetParam) : 0;

    try {
      const db = await ensureInitialDataLoaded();
      let draws = db.games[gameId].draws;

      if (searchParam) {
        const numericQuery = Number.parseInt(searchParam, 10);
        const isPureNumber = /^\d{1,2}$/.test(searchParam) && Number.isInteger(numericQuery);
        draws = draws.filter((draw) => {
          if (draw.drawDate.includes(searchParam)) return true;
          if (isPureNumber) {
            return draw.whiteBalls.includes(numericQuery) || draw.bonusBall === numericQuery;
          }
          return false;
        });
      }

      const payload: DrawsPageResponse = {
        gameId,
        total: draws.length,
        limit,
        offset,
        draws: draws.slice(offset, offset + limit),
      };
      res.json(payload);
    } catch {
      res.status(500).json({ error: 'Unable to query historical draw archive.' });
    }
  });

  // POST /api/ai-synthesis/:game — Server-side Gemini statistical synthesis (one set per period)
  app.post('/api/ai-synthesis/:game', async (req, res) => {
    const gameId = parseGameId(req.params.game);
    if (!gameId) {
      res.status(400).json({ error: 'Invalid game identifier. Expected megamillions or powerball.' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const window = parseWindow(body.window);

    try {
      const db = await ensureInitialDataLoaded();
      const result = await synthesizePeriodSetWithAi(db, gameId, window);
      res.json(result);
    } catch (err) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: unknown }).statusCode)
          : typeof err === 'object' && err !== null && 'status' in err
            ? Number((err as { status?: unknown }).status)
            : 500;

      const rawMessage = err instanceof Error ? err.message : 'Unable to run AI period synthesis.';
      if (statusCode === 403 || rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
        res.status(403).json({
          error: 'AI API authentication failed. Please check GEMINI_API_KEY / OPENAI_API_KEY in .env.local or .env.',
        });
        return;
      }
      if (statusCode === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error: 'AI API rate limit reached across available models. Please wait a moment and try again.',
        });
        return;
      }
      res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
        error: rawMessage,
      });
    }
  });

  // POST /api/sync — On-demand refresh from official public lottery endpoints
  app.post('/api/sync', async (_req, res) => {
    try {
      const syncResult = await syncLotteryData();
      const db = await loadDatabase();
      await autoLockCurrentPeriods(db);
      res.json({
        ...syncResult,
        megamillions: buildGameSummary(db, 'megamillions', 'all'),
        powerball: buildGameSummary(db, 'powerball', 'all'),
      });
    } catch {
      res.status(500).json({ error: 'Failed to sync latest lottery results.' });
    }
  });

  const httpServer = http.createServer(app);

  // Mount Vite dev middleware or serve static production bundle
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const listenWithFallback = (initialPort: number, maxRetries = 20) => {
    let currentPort = initialPort;

    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && currentPort - initialPort < maxRetries) {
        console.warn(`Port ${currentPort} is already in use, trying port ${currentPort + 1}...`);
        currentPort += 1;
        httpServer.listen(currentPort, '0.0.0.0');
        return;
      }
      console.error(`Failed to bind server on port ${currentPort}:`, err.message);
      process.exit(1);
    };

    httpServer.on('error', onError);
    httpServer.once('listening', () => {
      httpServer.off('error', onError);
      console.log(`DrawMetrics server listening on http://localhost:${currentPort}`);
    });

    httpServer.listen(currentPort, '0.0.0.0');
  };

  listenWithFallback(PORT);
}

startServer();
