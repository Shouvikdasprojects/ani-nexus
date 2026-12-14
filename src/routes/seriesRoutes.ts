import { Router, Request, Response } from 'express';
import {
  getAllFranchiseModels,
  getAllCharacterModels,
  getAllStaffModels,
  getAllMangaModels,
} from '../config/database.js';
import {
  escapeRegex,
  findOneAcrossVaults,
  findMergedAcrossVaults,
  findUnpaginatedMergedAcrossVaults,
} from '../utils/vaultQuery.js';
import { franchiseBuilder } from '../services/franchiseBuilder.js';
import { malService } from '../services/malService.js';
import { anilistService } from '../services/anilistService.js';
import { themesService } from '../services/themesService.js';
import { buildRecursiveFranchiseTimeline } from '../services/timelineGraphService.js';

export const seriesRouter = Router();

const seriesRefreshCooldown = new Map<string, number>();
const SERIES_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
const ACTIVE_STATUS_STALE_MS = 24 * 60 * 60 * 1000; // 24 hours for RELEASING / NOT_YET_RELEASED

/**
 * Helper to query seamlessly across Vault 1, Vault 1B & legacy fallback
 */
async function findFranchise(filter: any, projection?: any) {
  return findOneAcrossVaults(getAllFranchiseModels(), filter, projection);
}

/**
 * GET /api/v1/series/:slug
 * Retrieve complete Master Franchise Document.
 * Auto-populates on demand if not found in database!
 */
seriesRouter.get('/:slug', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    let franchise = await findFranchise({ slug });

    // On-Demand Ingestion: if not in database, attempt search & build
    if (!franchise) {
      // Try searching MAL for this title
      const cleanTitle = slug.replace(/-/g, ' ');
      const searchResults = await malService.searchAnime(cleanTitle, 1);

      if (searchResults && searchResults.length > 0) {
        const malId = searchResults[0].id;
        const newFranchise = await franchiseBuilder.buildFromMalId(malId);
        if (newFranchise) {
          franchise = newFranchise.toObject();
        }
      }
    } else {
      // Stale-While-Revalidate: refresh if expired, or RELEASING/NOT_YET_RELEASED older than 24h
      const nowMs = Date.now();
      const updatedMs = franchise.updatedAt ? new Date(franchise.updatedAt).getTime() : 0;
      const isExpired = franchise.revalidateAfter && new Date(franchise.revalidateAfter).getTime() < nowMs;
      const status = String(franchise.status || franchise.timeline?.[0]?.status || '').toUpperCase();
      const isActiveStale =
        (status === 'RELEASING' || status === 'NOT_YET_RELEASED') &&
        (!updatedMs || nowMs - updatedMs > ACTIVE_STATUS_STALE_MS);
      const lastRefresh = seriesRefreshCooldown.get(slug) || 0;

      if ((isExpired || isActiveStale) && nowMs - lastRefresh > SERIES_COOLDOWN_MS) {
        seriesRefreshCooldown.set(slug, nowMs);
        const malId = franchise.ids?.malId || franchise.timeline?.[0]?.ids?.malId;
        if (malId) {
          franchiseBuilder.buildFromMalId(malId).catch((err) => {
            console.warn(`[Background Revalidation] Failed for ${slug}:`, err.message);
          });
        }
      }
    }

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found in AniNexus database.`,
      });
      return;
    }

    const cleanTrailer = (tr: any) => {
      if (!tr || typeof tr !== 'object') return tr;
      return {
        ...tr,
        ...(typeof tr.id === 'string' ? { id: tr.id.trim() } : {}),
        ...(typeof tr.url === 'string' ? { url: tr.url.trim() } : {}),
        ...(typeof tr.embedUrl === 'string' ? { embedUrl: tr.embedUrl.trim() } : {}),
        ...(typeof tr.thumbnail === 'string' ? { thumbnail: tr.thumbnail.trim() } : {}),
      };
    };

    const sanitized = {
      ...franchise,
      ...(franchise.trailer ? { trailer: cleanTrailer(franchise.trailer) } : {}),
      ...(Array.isArray(franchise.timeline)
        ? {
            timeline: franchise.timeline.map((tl: any) =>
              tl?.trailer ? { ...tl, trailer: cleanTrailer(tl.trailer) } : tl
            ),
          }
        : {}),
    };

    res.json({
      success: true,
      data: sanitized,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/timeline
 * Complete Recursive Franchise Watch Order & Chronological Roadmap (Anime-Only, zero MUSIC/MANGA)
 */
seriesRouter.get('/:slug/timeline', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const forceRefresh = req.query.live === 'true';
    const franchise = await findFranchise({ slug }, { timeline: 1, titles: 1, images: 1 });

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found.`,
      });
      return;
    }

    const primaryIds = franchise.timeline?.[0]?.ids || {};
    const malId = primaryIds.malId ? Number(primaryIds.malId) : null;
    const aniId = primaryIds.aniId ? Number(primaryIds.aniId) : null;

    // 1. Complete Recursive BFS Franchise Graph (cached in RAM + Vault 3 Snapshot)
    try {
      const bfs = await buildRecursiveFranchiseTimeline({
        slug,
        malId,
        aniId,
        forceRefresh,
      });
      if (bfs.timeline.length > 0) {
        res.json({
          success: true,
          source: bfs.source,
          data: {
            franchise: franchise.titles?.primary,
            slug,
            currentMalId: malId,
            currentAniId: aniId,
            totalParts: bfs.timeline.length,
            images: franchise.images,
            timeline: bfs.timeline,
          },
        });
        return;
      }
    } catch (err: any) {
      console.warn(`[Timeline BFS Warning] ${slug}:`, err.message);
    }

    // 2. Resilient fallback: stored timeline filtered to anime-only & sorted chronologically
    const allowedFormats = new Set(['TV', 'TV_SHORT', 'MOVIE', 'OVA', 'ONA', 'SPECIAL']);
    const seasonOrder: Record<string, number> = { WINTER: 1, SPRING: 2, SUMMER: 3, FALL: 4 };
    const getSortKey = (part: any): number => {
      if (part.releaseDate) {
        const ts = Date.parse(part.releaseDate);
        if (!Number.isNaN(ts)) return ts;
      }
      const y = Number(part.year) || 9999;
      const s = seasonOrder[String(part.season || '').toUpperCase()] || 5;
      return y * 100 + s;
    };

    const timelineWithImages = (franchise.timeline || [])
      .filter((part: any) => {
        const fmt = String(part.format || 'TV').toUpperCase();
        return allowedFormats.has(fmt);
      })
      .map((part: any) => ({
        ...part,
        images: part.images?.poster ? part.images : franchise.images,
      }))
      .sort((a: any, b: any) => {
        const ka = getSortKey(a);
        const kb = getSortKey(b);
        if (ka !== kb) return ka - kb;
        return (Number(a.order) || 0) - (Number(b.order) || 0);
      })
      .map((part: any, idx: number) => ({ ...part, order: idx + 1 }));

    res.json({
      success: true,
      source: 'vault-sorted',
      data: {
        franchise: franchise.titles?.primary,
        slug,
        currentMalId: malId,
        currentAniId: aniId,
        totalParts: timelineWithImages.length,
        images: franchise.images,
        timeline: timelineWithImages,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/episodes
 * Complete Episode Breakdown with HD Stills and Synopses
 */
seriesRouter.get('/:slug/episodes', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const { season } = req.query;

    const franchise = await findFranchise({ slug }, { 'timeline.episodes': 1, 'timeline.partName': 1, titles: 1 });

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found.`,
      });
      return;
    }

    // Collect episodes from all timeline parts
    let allEpisodes: any[] = [];
    franchise.timeline?.forEach((part: any) => {
      if (part.episodes && Array.isArray(part.episodes)) {
        part.episodes.forEach((ep: any) => {
          allEpisodes.push({
            partName: part.partName,
            ...ep,
          });
        });
      }
    });

    if (season) {
      const seasonNum = Number(season);
      allEpisodes = allEpisodes.filter((e) => e.season === seasonNum);
    }

    res.json({
      success: true,
      data: {
        franchise: franchise.titles?.primary,
        slug,
        totalEpisodes: allEpisodes.length,
        episodes: allEpisodes,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/staff
 * Animation Studios & Production Staff with Verified Social Media Links
 */
seriesRouter.get('/:slug/staff', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise({ slug }, { studios: 1, staff: 1, titles: 1, timeline: 1 });

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found.`,
      });
      return;
    }

    // Query Staff collections across BOTH Vault 1 & Vault 1B for exhaustive credits
    const mediaIds = (franchise.timeline || []).map((t: any) => t.ids?.aniId).filter(Boolean);
    const detailedStaff = await findUnpaginatedMergedAcrossVaults(getAllStaffModels(), {
      filter: {
        $or: [
          { 'roles.slug': slug },
          { 'roles.mediaId': { $in: mediaIds } },
        ],
      },
      dedupeKey: 'staffId',
    });

    const staffList = detailedStaff.length > 0 ? detailedStaff : (franchise.staff || []);

    res.json({
      success: true,
      data: {
        franchise: franchise.titles?.primary,
        slug,
        studios: franchise.studios || [],
        totalStaff: staffList.length,
        staff: staffList,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/characters
 * Main & Supporting Characters with Multi-Lingual Voice Actors
 */
seriesRouter.get('/:slug/characters', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise({ slug }, { mainCharacters: 1, titles: 1, timeline: 1 });

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found.`,
      });
      return;
    }

    // Query Character collections across BOTH Vault 1 & Vault 1B for exhaustive cast
    const mediaIds = (franchise.timeline || []).map((t: any) => t.ids?.aniId).filter(Boolean);
    const detailedChars = await findUnpaginatedMergedAcrossVaults(getAllCharacterModels(), {
      filter: {
        $or: [
          { 'animeAppearances.slug': slug },
          { 'animeAppearances.mediaId': { $in: mediaIds } },
        ],
      },
      sort: { favourites: -1 },
      dedupeKey: 'characterId',
    });

    const charList = detailedChars.length > 0 ? detailedChars : (franchise.mainCharacters || []);

    res.json({
      success: true,
      data: {
        franchise: franchise.titles?.primary,
        slug,
        totalCharacters: charList.length,
        characters: charList,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/adaptations
 * Source Material & Reading Adaptations (Manga, Manhwa, Light Novel)
 */
seriesRouter.get('/:slug/adaptations', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise({ slug });

    if (!franchise) {
      res.status(404).json({
        success: false,
        error: `Franchise '${slug}' not found.`,
      });
      return;
    }

    // Query Vault 2 & Vault 2B for matching manga/novel by slug or adaptation link
    const safeTitle = franchise.titles?.primary ? escapeRegex(franchise.titles.primary) : '';
    const orFilters: any[] = [{ slug }, { 'adaptations.slug': slug }];
    if (safeTitle) {
      orFilters.push({ 'titles.primary': new RegExp(safeTitle, 'i') });
    }
    const matchingManga = await findUnpaginatedMergedAcrossVaults(getAllMangaModels(), {
      filter: {
        $or: orFilters,
      },
      dedupeKey: 'slug',
    });

    res.json({
      success: true,
      data: {
        franchise: franchise.titles?.primary,
        slug,
        totalAdaptations: matchingManga.length,
        sourceMaterials: matchingManga.map((m) => ({
          title: m.titles?.primary,
          slug: m.slug,
          type: m.type, // 'MANGA' | 'MANHWA' | 'LIGHT_NOVEL'
          status: m.status,
          chapters: m.chapters,
          volumes: m.volumes,
          score: m.scores?.weightedAverage,
          cover: m.images?.cover,
          creators: m.creators,
        })),
      },
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/v1/series/:slug/reviews
 * Community reviews fetched dynamically via AniList ID
 */
seriesRouter.get('/:slug/reviews', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise({ slug }, { slug: 1, 'timeline.ids': 1 });
    if (!franchise) {
      res.status(404).json({ success: false, error: `Franchise '${slug}' not found.` });
      return;
    }

    const aniId = franchise.timeline?.[0]?.ids?.aniId;
    const reviews = aniId ? await anilistService.getMediaReviews(aniId, 10) : [];
    res.json({ success: true, data: { slug, reviews } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/series/:slug/recommendations
 * Stored paired recommendations, or genre-matched top franchises across Vault 1 & 1B
 */
seriesRouter.get('/:slug/recommendations', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise(
      { slug },
      { slug: 1, recommendations: 1, 'classification.genres.slug': 1 }
    );
    if (!franchise) {
      res.status(404).json({ success: false, error: `Franchise '${slug}' not found.` });
      return;
    }

    let recs = (franchise.recommendations || []).map((r: any, idx: number) => ({
      id: `${slug}-rec-${idx}`,
      sourceSlug: slug,
      targetSlug: r.targetSlug,
      targetTitle: r.targetTitle,
      targetPoster: r.targetPoster || '/placeholder.jpg',
      targetFormat: r.targetFormat,
      targetScore: r.targetScore,
      reason: 'Recommended by fans who enjoyed similar themes and pacing.',
      votes: r.votes || 1,
    }));

    if (recs.length === 0 && franchise.classification?.genres?.length) {
      const genreSlugs = franchise.classification.genres.slice(0, 2).map((g: any) => g.slug);
      const { results: similar } = await findMergedAcrossVaults(getAllFranchiseModels(), {
        filter: { slug: { $ne: slug }, 'contentRating.isAdult': { $ne: true }, 'classification.genres.slug': { $in: genreSlugs } },
        projection: { slug: 1, 'titles.primary': 1, 'images.poster': 1, 'timeline.format': 1, 'timeline.scores.combinedAverage': 1 },
        sort: { 'timeline.0.scores.combinedAverage': -1 },
        skip: 0,
        limit: 6,
        dedupeKey: 'slug',
      });
      recs = similar.map((s: any, idx: number) => ({
        id: `${slug}-genre-rec-${idx}`,
        sourceSlug: slug,
        targetSlug: s.slug,
        targetTitle: s.titles?.primary || s.slug,
        targetPoster: s.images?.poster || '/placeholder.jpg',
        targetFormat: s.timeline?.[0]?.format || 'TV',
        targetScore: s.timeline?.[0]?.scores?.combinedAverage || undefined,
        reason: `Shares core genres (${genreSlugs.join(', ')}) and top community rating.`,
        votes: 1,
      }));
    }

    res.json({ success: true, data: { slug, recommendations: recs } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/series/:slug/themes
 * Returns OP & ED theme songs for a series.
 * If empty in DB, auto-enriches from AnimeThemes + Official MAL v2 and persists back to MongoDB.
 */
seriesRouter.get('/:slug/themes', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const franchise = await findFranchise(
      { slug },
      { slug: 1, titles: 1, songs: 1, 'timeline.0.ids': 1, 'timeline.0.songs': 1 }
    );
    if (!franchise) {
      res.status(404).json({ success: false, error: `Franchise '${slug}' not found.` });
      return;
    }

    const stored = franchise.songs || franchise.timeline?.[0]?.songs || null;
    const storedOps = Array.isArray(stored?.openings) ? stored.openings : [];
    const storedEds = Array.isArray(stored?.endings) ? stored.endings : [];

    if (storedOps.length > 0 || storedEds.length > 0) {
      res.json({
        success: true,
        source: 'vault',
        data: {
          slug,
          openings: storedOps,
          endings: storedEds,
          total: storedOps.length + storedEds.length,
        },
      });
      return;
    }

    const malId = franchise.timeline?.[0]?.ids?.malId || null;
    const title = franchise.titles?.primary || franchise.titles?.english || slug;
    const fetched = await themesService.getAnimeThemes(malId, title);

    if (fetched.openings.length > 0 || fetched.endings.length > 0) {
      // Persist asynchronously into the vault doc that owns this slug
      setImmediate(async () => {
        for (const model of getAllFranchiseModels()) {
          try {
            const upd = await model.updateOne(
              { slug },
              { $set: { 'timeline.0.songs': fetched } }
            );
            if (upd.matchedCount > 0) break;
          } catch {}
        }
      });
    }

    res.json({
      success: true,
      source: fetched.openings.length + fetched.endings.length > 0 ? 'live-enriched' : 'none',
      data: {
        slug,
        openings: fetched.openings,
        endings: fetched.endings,
        total: fetched.openings.length + fetched.endings.length,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
