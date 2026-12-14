import { Router, Request, Response } from 'express';
import { getAllFranchiseModels } from '../config/database.js';
import { findMergedAcrossVaults } from '../utils/vaultQuery.js';
import {
  getLiveRankingIds,
  resolveFranchisesInOrder,
  RankingKey,
} from '../services/liveRankingService.js';

export const topRouter = Router();

const TOP_PROJECTION = {
  titles: 1,
  slug: 1,
  images: 1,
  classification: 1,
  contentRating: 1,
  'timeline.ids': 1,
  'timeline.scores': 1,
  'timeline.languages': 1,
  'timeline.year': 1,
  'timeline.season': 1,
  'timeline.format': 1,
  'timeline.status': 1,
  'timeline.trailer': 1,
  totalEpisodes: 1,
  totalParts: 1,
};

function dedupeFranchises(rawResults: any[], limit: number, existingKeys = new Set<string>()): any[] {
  const results: any[] = [];
  for (const item of rawResults) {
    const normTitle = String(item.titles?.primary || item.titles?.english || item.slug || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    const malId = item.timeline?.[0]?.ids?.malId;
    const malKey = malId ? `mal:${malId}` : '';
    if ((normTitle && existingKeys.has(normTitle)) || (malKey && existingKeys.has(malKey))) {
      continue;
    }
    if (normTitle) existingKeys.add(normTitle);
    if (malKey) existingKeys.add(malKey);
    results.push(item);
    if (results.length >= limit) break;
  }
  return results;
}

/**
 * GET /api/v1/top
 * Curated Top Collections across all Franchise Vaults synced with Live AniList & MAL rankings.
 * Query params:
 *   ?type=trending | latest | airing | upcoming | favourites | popular | rated | movies
 *   ?source=combined | mal | anilist
 *   ?isAdult=false | true | all
 */
topRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const rawType = String(req.query.type || 'popular').toLowerCase();
    const type =
      rawType === 'favorites'
        ? 'favourites'
        : rawType === 'top' || rawType === 'top-rated'
        ? 'rated'
        : rawType;
    const source = String(req.query.source || 'combined').toLowerCase();
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const skip = (page - 1) * limit;
    const isAdultMode = String(req.query.isAdult ?? 'false').toLowerCase();

    const mongoQuery: any = {};
    let sortObj: any = { 'timeline.0.scores.combinedAverage': -1 };
    let liveKey: RankingKey | null = null;
    let requiredPrimaryStatus: string | undefined;

    switch (type) {
      case 'trending':
        liveKey = 'anilist_trending';
        sortObj = { 'timeline.0.scores.anilist.popularity': -1, 'timeline.0.year': -1 };
        break;

      case 'latest':
        liveKey = 'anilist_latest';
        sortObj = { 'timeline.0.year': -1, updatedAt: -1, 'timeline.0.scores.combinedAverage': -1 };
        break;

      case 'updated':
        liveKey = 'anilist_updated';
        sortObj = { updatedAt: -1, 'timeline.0.year': -1 };
        break;

      case 'airing':
        liveKey = source === 'anilist' ? 'anilist_season_now' : 'mal_airing';
        requiredPrimaryStatus = 'RELEASING';
        mongoQuery['timeline.0.status'] = 'RELEASING';
        sortObj = { 'timeline.0.year': -1, 'timeline.0.scores.combinedAverage': -1 };
        break;

      case 'upcoming':
        liveKey = source === 'anilist' ? 'anilist_upcoming' : 'mal_upcoming';
        requiredPrimaryStatus = 'NOT_YET_RELEASED';
        mongoQuery['timeline.0.status'] = 'NOT_YET_RELEASED';
        sortObj = { 'timeline.0.year': 1, 'timeline.0.scores.anilist.popularity': -1 };
        break;

      case 'favourites':
        liveKey = source === 'mal' ? 'mal_favorite' : 'anilist_favourites';
        sortObj = { 'timeline.0.scores.anilist.favorites': -1, 'timeline.0.scores.combinedAverage': -1 };
        break;

      case 'rated':
        if (source === 'mal') {
          liveKey = 'mal_top';
          mongoQuery['timeline.0.scores.mal.score'] = { $gt: 0 };
          sortObj = { 'timeline.0.scores.mal.score': -1 };
        } else if (source === 'anilist') {
          liveKey = 'anilist_top';
          mongoQuery['timeline.0.scores.anilist.score'] = { $gt: 0 };
          sortObj = { 'timeline.0.scores.anilist.score': -1 };
        } else {
          mongoQuery['timeline.0.scores.combinedAverage'] = { $gt: 0 };
          sortObj = { 'timeline.0.scores.combinedAverage': -1 };
        }
        break;

      case 'movies':
        mongoQuery['timeline.0.format'] = new RegExp('^movie$', 'i');
        sortObj =
          source === 'mal'
            ? { 'timeline.0.scores.mal.score': -1 }
            : source === 'anilist'
            ? { 'timeline.0.scores.anilist.score': -1 }
            : { 'timeline.0.scores.combinedAverage': -1 };
        break;

      case 'popular':
      default:
        if (source === 'anilist') {
          liveKey = 'anilist_popular';
          mongoQuery['timeline.0.scores.anilist.popularity'] = { $gt: 0 };
          sortObj = { 'timeline.0.scores.anilist.popularity': -1 };
        } else {
          liveKey = 'mal_popular';
          mongoQuery['timeline.0.scores.mal.popularity'] = { $gt: 0 };
          sortObj = { 'timeline.0.scores.mal.popularity': 1, 'timeline.0.scores.combinedAverage': -1 };
        }
        break;
    }

    if (isAdultMode === 'true') {
      mongoQuery['contentRating.isAdult'] = true;
    } else if (isAdultMode !== 'all') {
      mongoQuery['contentRating.isAdult'] = { $ne: true };
    }

    // 1. Live AniList / MAL ranked ordering on page 1 (when SFW default)
    let liveSynced = false;
    let combinedResults: any[] = [];
    const seenKeys = new Set<string>();

    if (liveKey && page === 1 && isAdultMode !== 'true') {
      try {
        const liveEntries = await getLiveRankingIds(liveKey);
        if (liveEntries.length > 0) {
          const ordered = await resolveFranchisesInOrder(
            liveEntries,
            TOP_PROJECTION,
            isAdultMode,
            requiredPrimaryStatus
          );
          if (ordered.length > 0) {
            combinedResults = dedupeFranchises(ordered, limit, seenKeys);
            liveSynced = true;
          }
        }
      } catch (err: any) {
        console.warn(`[TopRoute LiveSync ${liveKey}] Warning:`, err.message);
      }
    }

    // 2. Fill remaining slots (or paginate) from MongoDB Vaults
    const fetchLimit = Math.min(limit + 15, 65);
    const { total, results: vaultRaw } = await findMergedAcrossVaults(getAllFranchiseModels(), {
      filter: mongoQuery,
      projection: TOP_PROJECTION,
      sort: sortObj,
      skip: combinedResults.length > 0 ? 0 : skip,
      limit: fetchLimit,
      dedupeKey: 'slug',
    });

    if (combinedResults.length < limit) {
      const extra = dedupeFranchises(vaultRaw, limit - combinedResults.length, seenKeys);
      combinedResults = [...combinedResults, ...extra];
    }

    res.json({
      success: true,
      data: {
        collectionType: type,
        source,
        liveSynced,
        total,
        page,
        count: combinedResults.length,
        franchises: combinedResults,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
