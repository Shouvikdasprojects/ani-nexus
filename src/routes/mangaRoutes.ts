import { Router, Request, Response } from 'express';
import { getAllMangaModels, getScheduleSnapshotModel } from '../config/database.js';
import { escapeRegex, findOneAcrossVaults, findMergedAcrossVaults, countAcrossVaults } from '../utils/vaultQuery.js';
import { mangaBuilder } from '../services/mangaBuilder.js';
import { mangadexService } from '../services/mangadexService.js';
import { anilistService } from '../services/anilistService.js';
import { mangaUpdatesService } from '../services/mangaUpdatesService.js';

export const mangaRouter = Router();

// In-memory cooldown to prevent repeated background AniList+MAL refreshes for the same slug
const recentMangaRefresh = new Map<string, number>();
const REFRESH_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
const STALE_DOC_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Applies MAL / AniList style adult filtering:
 * - isAdult=all  -> returns both SFW and 18+ titles
 * - isAdult=true -> returns strictly 18+ titles
 * - default / false -> excludes explicit 18+ (SFW default)
 */
function applyMangaAdultFilter(filter: any, isAdultParam: any) {
  const mode = String(isAdultParam ?? 'false').toLowerCase();
  if (mode === 'all') return;
  if (mode === 'true') {
    filter.isAdult = true;
  } else {
    filter.isAdult = { $ne: true };
  }
}

/**
 * GET /api/v1/manga
 * Omni-search & Filter across Vault 2 & Vault 2B spillover
 * Query params: ?q=name &type=MANGA|MANHWA|MANHUA|LIGHT_NOVEL &status=RELEASING|FINISHED &genre=action &isAdult=false|true|all &limit=20 &page=1
 */
mangaRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const q = req.query.q ? String(req.query.q).trim() : '';
    const type = req.query.type ? String(req.query.type).toUpperCase() : '';
    const country = req.query.country ? String(req.query.country).toUpperCase() : '';
    const status = req.query.status ? String(req.query.status).toUpperCase() : '';
    const genre = req.query.genre ? String(req.query.genre).trim() : '';
    const sortParam = req.query.sort ? String(req.query.sort).trim().toLowerCase() : 'popular';
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const skip = (page - 1) * limit;

    let mongoSort: Record<string, 1 | -1> = { 'scores.popularity': -1, 'scores.weightedAverage': -1 };
    if (sortParam === 'rating' || sortParam === 'score' || sortParam === 'top-rated') {
      mongoSort = { 'scores.weightedAverage': -1, 'scores.popularity': -1 };
    } else if (sortParam === 'newest' || sortParam === 'latest') {
      mongoSort = { releaseYear: -1, 'scores.popularity': -1 };
    } else if (sortParam === 'favourites' || sortParam === 'favorites') {
      mongoSort = { 'scores.favorites': -1, 'scores.weightedAverage': -1 };
    } else if (sortParam === 'trending') {
      mongoSort = { 'scores.popularity': -1, releaseYear: -1 };
    }

    const filter: any = {};

    if (q) {
      const safeRegex = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { 'titles.primary': safeRegex },
        { 'titles.english': safeRegex },
        { 'titles.romaji': safeRegex },
        { 'titles.native': safeRegex },
        { slug: safeRegex },
      ];
    }

    if (type) {
      if (['WEB_NOVEL', 'NOVEL', 'NOVELS', 'LIGHT_NOVEL', 'LN'].includes(type)) {
        filter.type = { $in: ['LIGHT_NOVEL', 'NOVEL', 'WEB_NOVEL'] };
      } else {
        filter.type = type;
      }
    }

    if (country) {
      filter.countryOfOrigin = country;
    }

    if (status) {
      filter.status = status;
    }

    if (genre) {
      filter['genres.slug'] = new RegExp(escapeRegex(genre), 'i');
    }

    applyMangaAdultFilter(filter, req.query.isAdult);

    let total = 0;
    let items: any[] = [];

    // Fast path: Use MongoDB $text index when q >= 3 chars before regex fallback
    if (q && q.length >= 3) {
      try {
        const textFilter: any = { ...filter, $text: { $search: q } };
        delete textFilter.$or;
        const textRes = await findMergedAcrossVaults(getAllMangaModels(), {
          filter: textFilter,
          sort: mongoSort,
          skip,
          limit,
          dedupeKey: 'slug',
        });
        if (textRes.results.length > 0) {
          total = textRes.total;
          items = textRes.results;
        }
      } catch {}
    }

    if (items.length === 0) {
      const regexRes = await findMergedAcrossVaults(getAllMangaModels(), {
        filter,
        sort: mongoSort,
        skip,
        limit,
        dedupeKey: 'slug',
      });
      total = regexRes.total;
      items = regexRes.results;
    }

    // Auto-seed from AniList + MAL if a text search returns 0 items in Vault 2/2B
    if (q && q.length >= 3 && items.length === 0 && !status && !genre) {
      try {
        const aniMatches = await anilistService.searchManga(q, country || undefined);
        const seeded: any[] = [];
        for (const m of (aniMatches || []).slice(0, 3)) {
          if (m?.id) {
            const built = await mangaBuilder.buildAndSaveManga({ aniId: m.id, malId: m.idMal }).catch(() => null);
            if (built) seeded.push(built.toObject ? built.toObject() : built);
          }
        }
        if (seeded.length > 0) {
          items = seeded;
          total = seeded.length;
        }
      } catch {}
    }

    res.json({
      success: true,
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/top
 * Curated Top Manga, Manhwa & Light Novels across Vault 2 & Vault 2B
 * Query params: ?type=popular | rated | manhwa | novels &isAdult=false|true|all
 */
mangaRouter.get('/top', async (req: Request, res: Response): Promise<void> => {
  try {
    const type = String(req.query.type || 'popular').toLowerCase();
    const limit = Math.min(Number(req.query.limit) || 20, 50);

    let filter: any = {};
    let sortObj: any = { 'scores.popularity': -1 };

    switch (type) {
      case 'rated':
        filter['scores.weightedAverage'] = { $gt: 0 };
        filter['scores.popularity'] = { $gte: 5000 }; // Exclude obscure low-count outliers from top rankings
        sortObj = { 'scores.weightedAverage': -1, 'scores.popularity': -1 };
        break;

      case 'manhwa':
        filter.type = 'MANHWA';
        sortObj = { 'scores.popularity': -1, 'scores.weightedAverage': -1 };
        break;

      case 'manhua':
        filter.type = 'MANHUA';
        sortObj = { 'scores.popularity': -1, 'scores.weightedAverage': -1 };
        break;

      case 'novels':
        filter.type = { $in: ['LIGHT_NOVEL', 'WEB_NOVEL'] };
        sortObj = { 'scores.popularity': -1, 'scores.weightedAverage': -1 };
        break;

      case 'popular':
      default:
        sortObj = { 'scores.popularity': -1, 'scores.weightedAverage': -1 };
        break;
    }

    applyMangaAdultFilter(filter, req.query.isAdult);

    const { results: items } = await findMergedAcrossVaults(getAllMangaModels(), {
      filter,
      sort: sortObj,
      skip: 0,
      limit,
      dedupeKey: 'slug',
    });

    res.json({
      success: true,
      data: items,
      total: items.length,
      collection: type,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/types
 * Category breakdowns with active counts across Vault 2 & Vault 2B
 */
mangaRouter.get('/types', async (req: Request, res: Response): Promise<void> => {
  try {
    const mangaModels = getAllMangaModels();
    const types = ['MANGA', 'MANHWA', 'MANHUA', 'LIGHT_NOVEL', 'WEB_NOVEL', 'ONE_SHOT'];

    const counts = await Promise.all(
      types.map(async (t) => {
        const f: any = { type: t };
        applyMangaAdultFilter(f, req.query.isAdult ?? 'all');
        return {
          type: t,
          count: await countAcrossVaults(mangaModels, f),
        };
      })
    );

    res.json({
      success: true,
      data: counts,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/manhwa
 * Dedicated Korean Webtoons endpoint across Vault 2 & Vault 2B
 */
mangaRouter.get('/manhwa', async (req: Request, res: Response): Promise<void> => {
  try {
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const filter: any = { type: 'MANHWA' };
    applyMangaAdultFilter(filter, req.query.isAdult);
    const { results: items } = await findMergedAcrossVaults(getAllMangaModels(), {
      filter,
      sort: { 'scores.popularity': -1, 'scores.weightedAverage': -1 },
      skip: 0,
      limit,
      dedupeKey: 'slug',
    });

    res.json({
      success: true,
      data: items,
      total: items.length,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/external/search?q={title}&limit=10
 * Live MangaUpdates v1 search (great for Web Novels, Light Novels, Manhwa & Manhua)
 */
mangaRouter.get('/external/search', async (req: Request, res: Response): Promise<void> => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Number(req.query.limit) || 10, 20);
    if (!q) {
      res.status(400).json({ success: false, error: 'Query parameter ?q= is required.' });
      return;
    }

    const results = await mangaUpdatesService.searchSeries(q, limit);
    res.json({
      success: true,
      source: 'MangaUpdates',
      total: results.length,
      data: results,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/enrichment
 * Fetches & caches deep MangaUpdates v1 metadata (publishers, license status, detailed chapters, tags)
 */
mangaRouter.get('/:idOrSlug/enrichment', async (req: Request, res: Response): Promise<void> => {
  try {
    const idOrSlug = String(req.params.idOrSlug).trim();
    const manga = await findMangaAcrossVaults(idOrSlug);
    if (!manga) {
      res.status(404).json({ success: false, error: `Reading entry '${idOrSlug}' not found.` });
      return;
    }

    const snapshotId = `mu_enrich_${manga.slug || idOrSlug}`;
    const forceLive = req.query.live === 'true';

    if (!forceLive) {
      try {
        const snap = await getScheduleSnapshotModel().findOne({ snapshotId }).lean();
        if (
          snap?.data &&
          Date.now() - new Date(snap.cachedAt).getTime() < 7 * 24 * 60 * 60 * 1000
        ) {
          res.json({
            success: true,
            source: 'vault3-snapshot',
            data: snap.data,
          });
          return;
        }
      } catch {}
    }

    const title = manga.titles?.english || manga.titles?.primary || manga.titles?.romaji || '';
    const enriched = await mangaUpdatesService.enrichByTitle(title, manga.type);

    if (enriched) {
      getScheduleSnapshotModel()
        .findOneAndUpdate(
          { snapshotId },
          {
            snapshotId,
            data: enriched,
            totalAiringThisWeek: 1,
            cachedAt: new Date(),
          },
          { upsert: true }
        )
        .catch(() => {});
    }

    res.json({
      success: true,
      source: enriched ? 'MangaUpdates-live' : 'none',
      data: enriched,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Shared single-manga lookup across Vault 2 & Vault 2B
 */
async function findMangaAcrossVaults(idOrSlug: string) {
  const isNumeric = /^[0-9]+$/.test(idOrSlug);
  const filter = isNumeric
    ? { $or: [{ 'ids.aniId': parseInt(idOrSlug, 10) }, { 'ids.malId': parseInt(idOrSlug, 10) }] }
    : { slug: idOrSlug.toLowerCase() };
  return findOneAcrossVaults(getAllMangaModels(), filter);
}

/**
 * GET /api/v1/manga/:idOrSlug
 * Full Entry with On-Demand Dynamic Ingestion
 */
mangaRouter.get('/:idOrSlug', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const isNumeric = /^[0-9]+$/.test(param);

    let doc: any = await findMangaAcrossVaults(param);

    if (!doc && isNumeric) {
      const built = await mangaBuilder.buildAndSaveManga({ aniId: parseInt(param, 10) });
      if (built) doc = built.toObject ? built.toObject() : built;
    }

    if (!doc) {
      res.status(404).json({
        success: false,
        error: `Manga/Novel entry '${param}' not found in Reading Archives (Vault 2 / 2B).`,
      });
      return;
    }

    // Background AniList + MAL auto-refresh if stale (>7d) or missing externalLinks/adaptations
    const aniId = doc?.ids?.aniId;
    const malId = doc?.ids?.malId;
    if (aniId || malId) {
      const updatedMs = doc.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
      const isStale = !updatedMs || Date.now() - updatedMs > STALE_DOC_AGE_MS;
      const isIncomplete = !Array.isArray(doc.externalLinks) || doc.externalLinks.length === 0;
      const lastRefresh = recentMangaRefresh.get(doc.slug) || 0;

      if ((isStale || isIncomplete) && Date.now() - lastRefresh > REFRESH_COOLDOWN_MS) {
        recentMangaRefresh.set(doc.slug, Date.now());
        void mangaBuilder.buildAndSaveManga({ aniId, malId }).catch(() => {});
      }
    }

    res.json({
      success: true,
      data: doc,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/adaptations
 * Cross-Media Adaptations (Anime & Series links)
 */
mangaRouter.get('/:idOrSlug/adaptations', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const doc = await findMangaAcrossVaults(param);

    if (!doc) {
      res.status(404).json({ success: false, error: `Manga '${param}' not found.` });
      return;
    }

    res.json({
      success: true,
      data: {
        slug: doc.slug,
        title: doc.titles.primary,
        type: doc.type,
        totalAdaptations: doc.adaptations?.length || 0,
        adaptations: doc.adaptations || [],
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/characters
 * Characters in this Manga / Novel
 */
mangaRouter.get('/:idOrSlug/characters', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const doc = await findMangaAcrossVaults(param);

    if (!doc) {
      res.status(404).json({ success: false, error: `Manga '${param}' not found.` });
      return;
    }

    res.json({
      success: true,
      data: {
        slug: doc.slug,
        title: doc.titles.primary,
        characters: doc.characters || [],
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/chapters
 * Live Chapter Index, Release Dates & Official Legal Reading Sources (Powered by MangaDex API)
 * Query params: ?limit=50 &page=1 &language=en
 */
mangaRouter.get('/:idOrSlug/chapters', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const offset = (page - 1) * limit;
    const language = String(req.query.language || 'en').toLowerCase();

    const doc = await findMangaAcrossVaults(param);

    if (!doc) {
      res.status(404).json({ success: false, error: `Manga '${param}' not found in Vault 2.` });
      return;
    }

    // Resolve Manga on MangaDex
    const mdManga = await mangadexService.findManga({
      title: doc.titles.english || doc.titles.romaji || doc.titles.primary,
      aniId: doc.ids?.aniId,
      malId: doc.ids?.malId,
    });

    if (!mdManga) {
      res.json({
        success: true,
        data: {
          slug: doc.slug,
          title: doc.titles.primary,
          totalChapters: doc.chapters || 0,
          source: 'vault-metadata',
          officialReadingUrl: doc.licensing?.officialReadingUrl || null,
          chapters: [],
          notice: 'Detailed live chapter index is not indexed on MangaDex yet.',
        },
      });
      return;
    }

    const { total, chapters } = await mangadexService.getChapters(mdManga.mangadexId, {
      language,
      limit,
      offset,
    });

    res.json({
      success: true,
      data: {
        slug: doc.slug,
        title: doc.titles.primary,
        mangadexId: mdManga.mangadexId,
        status: mdManga.status,
        officialReadingUrl: mdManga.officialReadingUrl || doc.licensing?.officialReadingUrl || null,
        rawUrl: mdManga.rawUrl || null,
        language,
        totalChapters: total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
        chapters,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/reviews
 * Community reviews fetched dynamically via AniList ID
 */
mangaRouter.get('/:idOrSlug/reviews', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const doc = await findMangaAcrossVaults(param);
    if (!doc) {
      res.status(404).json({ success: false, error: `Manga '${param}' not found.` });
      return;
    }

    const aniId = doc.ids?.aniId;
    const reviews = aniId ? await anilistService.getMediaReviews(aniId, 10) : [];
    res.json({ success: true, data: { slug: doc.slug, reviews } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/manga/:idOrSlug/recommendations
 * Stored paired recommendations, or genre-matched top manga fallback
 */
mangaRouter.get('/:idOrSlug/recommendations', async (req: Request, res: Response): Promise<void> => {
  try {
    const param = String(req.params.idOrSlug).trim();
    const doc = await findMangaAcrossVaults(param);
    if (!doc) {
      res.status(404).json({ success: false, error: `Manga '${param}' not found.` });
      return;
    }

    let recs = (doc.recommendations || []).map((r: any, idx: number) => ({
      id: `${doc.slug}-rec-${idx}`,
      sourceSlug: doc.slug,
      targetSlug: r.targetSlug,
      targetTitle: r.targetTitle,
      targetPoster: r.targetPoster || '/placeholder.svg',
      targetFormat: r.targetFormat,
      targetScore: r.targetScore,
      reason: 'Recommended by readers with similar taste.',
      votes: r.votes || 1,
    }));

    if (recs.length === 0 && doc.genres?.length) {
      const genreSlugs = doc.genres.slice(0, 2).map((g: any) => g.slug);
      const { results: similar } = await findMergedAcrossVaults(getAllMangaModels(), {
        filter: { slug: { $ne: doc.slug }, isAdult: { $ne: true }, 'genres.slug': { $in: genreSlugs } },
        projection: { slug: 1, 'titles.primary': 1, 'images.cover': 1, type: 1, 'scores.weightedAverage': 1 },
        sort: { 'scores.popularity': -1 },
        skip: 0,
        limit: 6,
        dedupeKey: 'slug',
      });
      recs = similar.map((s: any, idx: number) => ({
        id: `${doc.slug}-genre-rec-${idx}`,
        sourceSlug: doc.slug,
        targetSlug: s.slug,
        targetTitle: s.titles?.primary || s.slug,
        targetPoster: s.images?.cover || '/placeholder.svg',
        targetFormat: s.type,
        targetScore: s.scores?.weightedAverage,
        reason: `Shares core genres (${genreSlugs.join(', ')}) and reader appeal.`,
        votes: 1,
      }));
    }

    res.json({ success: true, data: { slug: doc.slug, recommendations: recs } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

