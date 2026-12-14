import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { rateLimit } from 'express-rate-limit';

import { seriesRouter } from './routes/seriesRoutes.js';
import { animeRouter } from './routes/animeRoutes.js';
import { scheduleRouter } from './routes/scheduleRoutes.js';
import { trailerRouter } from './routes/trailerRoutes.js';
import { newsRouter } from './routes/newsRoutes.js';
import { genreRouter, filterRouter } from './routes/genreRoutes.js';
import { searchRouter } from './routes/searchRoutes.js';
import { seasonRouter } from './routes/seasonRoutes.js';
import { topRouter } from './routes/topRoutes.js';
import { awardRouter } from './routes/awardRoutes.js';
import { characterRouter } from './routes/characterRoutes.js';
import { staffRouter } from './routes/staffRoutes.js';
import { mangaRouter } from './routes/mangaRoutes.js';
import { studioRouter } from './routes/studioRoutes.js';
import { requestIdMiddleware } from './utils/requestId.js';
import { smartCacheMiddleware } from './utils/cache.js';
import { getVaultHealthStatus } from './config/database.js';
import { openApiSpec } from './config/openapi.js';

export const app: Application = express();

// Enable reverse proxy support (Render.com / Cloudflare real client IP)
app.set('trust proxy', 1);

// Standard Request Tracing & HTTP Caching
app.use(requestIdMiddleware);
app.use(smartCacheMiddleware);

// Security & Optimization Middlewares
app.use(helmet());
app.use(cors());
app.use(compression());
app.use(express.json());

// Public API Rate Limiter: 90 requests per minute per IP
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute window
  limit: 90, // Limit each client IP to 90 requests per minute
  standardHeaders: 'draft-7', // Return modern RateLimit headers (RateLimit: limit=90, remaining=89)
  legacyHeaders: true, // Return X-RateLimit-* headers (X-RateLimit-Limit: 90, X-RateLimit-Remaining)
  validate: { trustProxy: false },
  message: {
    status: 429,
    error: 'Too Many Requests',
    message: 'Rate limit exceeded: Maximum 90 requests per minute allowed. Please try again after 60 seconds.',
    retryAfterSeconds: 60,
  },
  skip: (req: Request) => {
    const internalKey = process.env.ANINEXUS_INTERNAL_KEY;
    if (internalKey && req.headers['x-aninexus-internal-key'] === internalKey) return true;
    return (
      req.path === '/health' ||
      req.path === '/health/detailed' ||
      req.path === '/' ||
      req.path === '/openapi.json' ||
      req.path === '/api/v1/openapi.json'
    );
  },
});

// Apply rate limiter to all API routes
app.use(apiLimiter);

// Root & Health Verification
app.get('/', (_req: Request, res: Response) => {
  res.json({
    status: 'online',
    name: 'AniNexus API',
    tagline: 'Enterprise-grade Anime Metadata & Intelligence API',
    version: '1.0.0',
    rateLimit: '90 requests per minute per IP',
    documentation: {
      health: '/health',
      healthDetailed: '/health/detailed',
      openApi: '/openapi.json',
      series: '/api/v1/series/:slug',
      timeline: '/api/v1/series/:slug/timeline',
      episodes: '/api/v1/series/:slug/episodes',
      seriesThemes: '/api/v1/series/:slug/themes',
      seriesCharacters: '/api/v1/series/:slug/characters',
      seriesStaff: '/api/v1/series/:slug/staff',
      seriesAdaptations: '/api/v1/series/:slug/adaptations',
      anime: '/api/v1/anime/:idOrSlug',
      languages: '/api/v1/anime/:idOrSlug/languages',
      seriesReviews: '/api/v1/series/:slug/reviews',
      seriesRecommendations: '/api/v1/series/:slug/recommendations',
      studios: '/api/v1/studios',
      studioDetails: '/api/v1/studios/:slug',
      schedule: '/api/v1/schedule',
      trailers: '/api/v1/trailers',
      news: '/api/v1/news',
      articles: '/api/v1/articles',
      genres: '/api/v1/genres',
      genreEntries: '/api/v1/genres/:slug',
      filter: '/api/v1/filter?genre=action&year=2024',
      seasonsNow: '/api/v1/seasons/now',
      seasonsUpcoming: '/api/v1/seasons/upcoming',
      seasonsArchive: '/api/v1/seasons/:year/:season',
      top: '/api/v1/top?type={trending|latest|updated|airing|upcoming|favourites|popular|rated|movies}&source={combined|mal|anilist}&isAdult={false|true|all}',
      awards: '/api/v1/awards',
      awardsLatest: '/api/v1/awards/latest',
      awardsYear: '/api/v1/awards/:year',
      awardsCommunity: '/api/v1/awards/:year/community',
      awardsCategory: '/api/v1/awards/category/:categorySlug',
      characters: '/api/v1/characters/:idOrSlug',
      charactersSearch: '/api/v1/characters/search?q={name}',
      staff: '/api/v1/staff/:idOrSlug',
      staffSearch: '/api/v1/staff/search?q={name}',
      search: '/api/v1/search?q={title}',
      searchSuggest: '/api/v1/search/suggest?q={title}',
      manga: '/api/v1/manga?isAdult={false|true|all}',
      mangaTop: '/api/v1/manga/top?type={popular|rated|manhwa|novels}&isAdult={false|true|all}',
      mangaManhwa: '/api/v1/manga/manhwa',
      mangaTypes: '/api/v1/manga/types',
      mangaExternalSearch: '/api/v1/manga/external/search?q={title}',
      mangaEnrichment: '/api/v1/manga/:idOrSlug/enrichment',
      mangaEntry: '/api/v1/manga/:idOrSlug',
      mangaAdaptations: '/api/v1/manga/:idOrSlug/adaptations',
      mangaCharacters: '/api/v1/manga/:idOrSlug/characters',
      mangaChapters: '/api/v1/manga/:idOrSlug/chapters',
      mangaReviews: '/api/v1/manga/:idOrSlug/reviews',
      mangaRecommendations: '/api/v1/manga/:idOrSlug/recommendations',
    },
    features: [
      'Master Franchise Document (All seasons, movies, OVAs unified)',
      'Seasonal Hub (Now Airing, Upcoming, Winter/Spring/Summer/Fall Archives)',
      'Curated Top Collections (Trending, Popular, Awards/Highest Rated, Movies)',
      'Anime Awards Hub (Current year + past 5 years with auto-purge 6th-year rolling retention)',
      '3-Tier Titles (English primary, Romaji, Kanji, Synonyms)',
      'Dual Community Consensus Scores (Verified global 10-point scale + 100% rating scale side-by-side)',
      'Verified Dub & Sub Matrix (Zero hallucination, derived from voice cast)',
      'Official OTT Legal Licensing Links (Crunchyroll, Netflix, Prime Video)',
      'Auto-Purging 60-Day News & Article Feed with TTL Index',
      'Fair-Use Rate Limiter (90 requests/minute per client IP with standard RateLimit headers)',
    ],
  });
});

app.get('/health', (req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    requestId: req.id,
  });
});

app.get('/health/detailed', (req: Request, res: Response) => {
  const memory = process.memoryUsage();
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    requestId: req.id,
    vaults: getVaultHealthStatus(),
    system: {
      memoryMB: +(memory.rss / (1024 * 1024)).toFixed(2),
      heapUsedMB: +(memory.heapUsed / (1024 * 1024)).toFixed(2),
      nodeVersion: process.version,
    },
    rateLimiting: {
      windowMs: 60000,
      maxPerMinute: 90,
      standard: 'IETF draft-7 RateLimit + legacy X-RateLimit',
    },
  });
});

app.get('/openapi.json', (_req: Request, res: Response) => {
  res.json(openApiSpec);
});

app.get('/api/v1/openapi.json', (_req: Request, res: Response) => {
  res.json(openApiSpec);
});

// Mount API Endpoints
app.use('/api/v1/series', seriesRouter);
app.use('/api/v1/anime', animeRouter);
app.use('/api/v1/schedule', scheduleRouter);
app.use('/api/v1/trailers', trailerRouter);
app.use('/api/v1', newsRouter); // handles /api/v1/news, /api/v1/articles, /api/v1/sync
app.use('/api/v1/genres', genreRouter);
app.use('/api/v1/filter', filterRouter);
app.use('/api/v1/seasons', seasonRouter);
app.use('/api/v1/top', topRouter);
app.use('/api/v1/awards', awardRouter);
app.use('/api/v1/characters', characterRouter);
app.use('/api/v1/staff', staffRouter);
app.use('/api/v1/search', searchRouter);
app.use('/api/v1/manga', mangaRouter);
app.use('/api/v1/studios', studioRouter);

// 404 Handler
app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: `Endpoint not found: ${req.method} ${req.originalUrl}`,
    requestId: req.id,
  });
});

// Global Error Handler
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  console.error(`[AniNexus Global Error][${req.id}]:`, err);
  res.status(500).json({
    success: false,
    error: err.message || 'Internal Server Error',
    requestId: req.id,
  });
});
