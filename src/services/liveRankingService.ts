import { anilistService } from './anilistService.js';
import { malService } from './malService.js';
import { franchiseBuilder } from './franchiseBuilder.js';
import { getAllFranchiseModels, getScheduleSnapshotModel } from '../config/database.js';
import { existsAcrossVaults } from '../utils/vaultQuery.js';

export type RankingKey =
  | 'anilist_trending'
  | 'anilist_season_now'
  | 'anilist_upcoming'
  | 'anilist_latest'
  | 'anilist_updated'
  | 'anilist_favourites'
  | 'anilist_popular'
  | 'anilist_top'
  | 'mal_airing'
  | 'mal_upcoming'
  | 'mal_popular'
  | 'mal_favorite'
  | 'mal_top';

export interface LiveRankEntry {
  rank: number;
  malId: number | null;
  aniId: number | null;
}

const RAM_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours
const AUTO_SEED_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes per MAL ID
const MAX_AUTO_SEEDS_PER_REFRESH = 3;

const ramCache = new Map<RankingKey, { entries: LiveRankEntry[]; fetchedAt: number }>();
const inFlight = new Map<RankingKey, Promise<LiveRankEntry[]>>();
const seedCooldown = new Map<number, number>();

export function getSeasonDetails(date = new Date()): { season: 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL'; year: number } {
  const month = date.getUTCMonth() + 1;
  const year = date.getUTCFullYear();
  if (month >= 1 && month <= 3) return { season: 'WINTER', year };
  if (month >= 4 && month <= 6) return { season: 'SPRING', year };
  if (month >= 7 && month <= 9) return { season: 'SUMMER', year };
  return { season: 'FALL', year };
}

export function getNextSeasonDetails(date = new Date()): { season: 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL'; year: number } {
  const curr = getSeasonDetails(date);
  if (curr.season === 'WINTER') return { season: 'SPRING', year: curr.year };
  if (curr.season === 'SPRING') return { season: 'SUMMER', year: curr.year };
  if (curr.season === 'SUMMER') return { season: 'FALL', year: curr.year };
  return { season: 'WINTER', year: curr.year + 1 };
}

async function fetchAniListRanking(key: RankingKey): Promise<LiveRankEntry[]> {
  const curr = getSeasonDetails();
  const next = getNextSeasonDetails();

  let args = 'type: ANIME, isAdult: false, sort: [TRENDING_DESC]';
  let variables: Record<string, any> = { perPage: 50 };
  let varDecl = '$perPage: Int';

  switch (key) {
    case 'anilist_trending':
      args = 'type: ANIME, isAdult: false, sort: [TRENDING_DESC, POPULARITY_DESC]';
      break;
    case 'anilist_season_now':
      varDecl = '$perPage: Int, $season: MediaSeason, $year: Int';
      variables = { perPage: 50, season: curr.season, year: curr.year };
      args = 'type: ANIME, isAdult: false, season: $season, seasonYear: $year, sort: [POPULARITY_DESC]';
      break;
    case 'anilist_upcoming':
      varDecl = '$perPage: Int, $season: MediaSeason, $year: Int';
      variables = { perPage: 50, season: next.season, year: next.year };
      args = 'type: ANIME, isAdult: false, season: $season, seasonYear: $year, status: NOT_YET_RELEASED, sort: [POPULARITY_DESC]';
      break;
    case 'anilist_latest':
      args = 'type: ANIME, isAdult: false, status_in: [RELEASING, FINISHED], sort: [START_DATE_DESC]';
      break;
    case 'anilist_updated':
      args = 'type: ANIME, isAdult: false, sort: [UPDATED_AT_DESC]';
      break;
    case 'anilist_favourites':
      args = 'type: ANIME, isAdult: false, sort: [FAVOURITES_DESC]';
      break;
    case 'anilist_popular':
      args = 'type: ANIME, isAdult: false, sort: [POPULARITY_DESC]';
      break;
    case 'anilist_top':
      args = 'type: ANIME, isAdult: false, sort: [SCORE_DESC]';
      break;
    default:
      return [];
  }

  const query = `
    query (${varDecl}) {
      Page(page: 1, perPage: $perPage) {
        media(${args}) {
          id
          idMal
        }
      }
    }
  `;

  const data = await anilistService.queryRaw(query, variables);
  const media = Array.isArray(data?.Page?.media) ? data.Page.media : [];
  return media
    .filter((m: any) => m && (m.id || m.idMal))
    .map((m: any, idx: number) => ({
      rank: idx + 1,
      malId: m.idMal ? Number(m.idMal) : null,
      aniId: m.id ? Number(m.id) : null,
    }));
}

async function fetchMalRanking(key: RankingKey): Promise<LiveRankEntry[]> {
  const typeMap: Record<string, string> = {
    mal_airing: 'airing',
    mal_upcoming: 'upcoming',
    mal_popular: 'bypopularity',
    mal_favorite: 'favorite',
    mal_top: 'all',
  };
  const rankingType = typeMap[key];
  if (!rankingType) return [];

  const json = await malService.fetchFromMAL(`/anime/ranking?ranking_type=${rankingType}&limit=50`);
  const list = Array.isArray(json?.data) ? json.data : [];
  return list
    .filter((entry: any) => entry?.node?.id)
    .map((entry: any, idx: number) => ({
      rank: entry.ranking?.rank || idx + 1,
      malId: Number(entry.node.id),
      aniId: null,
    }));
}

function scheduleBackgroundAutoSeed(entries: LiveRankEntry[]): void {
  const now = Date.now();
  const candidates = entries
    .slice(0, 20)
    .map((e) => e.malId)
    .filter((id): id is number => Boolean(id && id > 0))
    .filter((id) => now - (seedCooldown.get(id) || 0) > AUTO_SEED_COOLDOWN_MS);

  if (candidates.length === 0) return;

  setImmediate(async () => {
    const models = getAllFranchiseModels();
    let seeded = 0;
    for (const malId of candidates) {
      if (seeded >= MAX_AUTO_SEEDS_PER_REFRESH) break;
      try {
        if (seedCooldown.size >= 500) {
          const oldest = seedCooldown.keys().next().value;
          if (oldest !== undefined) seedCooldown.delete(oldest);
        }
        seedCooldown.set(malId, Date.now());
        const exists = await existsAcrossVaults(models, { 'timeline.ids.malId': malId });
        if (!exists) {
          await franchiseBuilder.buildFromMalId(malId);
          seeded++;
        }
      } catch (err: any) {
        console.warn(`[LiveRanking Auto-Seed] MAL ${malId} failed:`, err.message);
      }
    }
  });
}

/**
 * Fetches ordered live ranking IDs from AniList or MAL with:
 * 1) 15-min RAM cache
 * 2) 6-hr Vault 3 Snapshot fallback (cold-boot resilient)
 * 3) Non-blocking auto-seed for top missing titles
 */
export async function getLiveRankingIds(key: RankingKey): Promise<LiveRankEntry[]> {
  const cached = ramCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < RAM_TTL_MS && cached.entries.length > 0) {
    return cached.entries;
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<LiveRankEntry[]> => {
    // Try Vault 3 snapshot if RAM cache is cold
    const snapshotId = `ranking_${key}`;
    if (!cached) {
      try {
        const snap = await getScheduleSnapshotModel().findOne({ snapshotId }).lean();
        if (
          snap?.data &&
          Array.isArray(snap.data) &&
          snap.data.length > 0 &&
          Date.now() - new Date(snap.cachedAt).getTime() < SNAPSHOT_MAX_AGE_MS
        ) {
          const snapEntries = snap.data as LiveRankEntry[];
          ramCache.set(key, { entries: snapEntries, fetchedAt: Date.now() });
          return snapEntries;
        }
      } catch {}
    }

    const entries = key.startsWith('anilist_')
      ? await fetchAniListRanking(key)
      : await fetchMalRanking(key);

    if (entries.length > 0) {
      ramCache.set(key, { entries, fetchedAt: Date.now() });
      getScheduleSnapshotModel()
        .findOneAndUpdate(
          { snapshotId },
          {
            snapshotId,
            data: entries,
            totalAiringThisWeek: entries.length,
            cachedAt: new Date(),
          },
          { upsert: true }
        )
        .catch(() => {});
      scheduleBackgroundAutoSeed(entries);
      return entries;
    }

    return cached?.entries || [];
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

/**
 * Resolves live-ranked entries from our MongoDB vaults preserving exact live order.
 */
export async function resolveFranchisesInOrder(
  entries: LiveRankEntry[],
  projection: Record<string, any>,
  isAdultMode: string,
  requiredPrimaryStatus?: string
): Promise<any[]> {
  if (entries.length === 0) return [];

  const malIds = entries.map((e) => e.malId).filter((id): id is number => Boolean(id));
  const aniIds = entries.map((e) => e.aniId).filter((id): id is number => Boolean(id));
  const orClauses: any[] = [];
  if (malIds.length > 0) orClauses.push({ 'timeline.0.ids.malId': { $in: malIds } });
  if (aniIds.length > 0) orClauses.push({ 'timeline.0.ids.aniId': { $in: aniIds } });
  if (orClauses.length === 0) return [];

  const filter: any = { $or: orClauses };
  if (isAdultMode === 'true') filter['contentRating.isAdult'] = true;
  else if (isAdultMode !== 'all') filter['contentRating.isAdult'] = { $ne: true };
  if (requiredPrimaryStatus) {
    filter['timeline.0.status'] = requiredPrimaryStatus;
  }

  const models = getAllFranchiseModels();
  const docs = (
    await Promise.all(
      models.map((m) =>
        m
          .find(filter, projection)
          .lean()
          .catch(() => [])
      )
    )
  ).flat();

  const byMal = new Map<number, any>();
  const byAni = new Map<number, any>();
  for (const doc of docs) {
    const primary = doc.timeline?.[0];
    const mId = primary?.ids?.malId ? Number(primary.ids.malId) : null;
    const aId = primary?.ids?.aniId ? Number(primary.ids.aniId) : null;
    if (mId && !byMal.has(mId)) byMal.set(mId, doc);
    if (aId && !byAni.has(aId)) byAni.set(aId, doc);
  }

  const seenSlugs = new Set<string>();
  const ordered: any[] = [];
  for (const entry of entries) {
    const found =
      (entry.malId ? byMal.get(entry.malId) : null) ||
      (entry.aniId ? byAni.get(entry.aniId) : null);
    if (!found) continue;
    const key = found.slug || String(found._id);
    if (seenSlugs.has(key)) continue;
    seenSlugs.add(key);
    ordered.push({ ...found, liveRank: entry.rank });
  }

  return ordered;
}
