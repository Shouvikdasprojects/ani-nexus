import { anilistService } from './anilistService.js';
import { getAllFranchiseModels, getScheduleSnapshotModel } from '../config/database.js';

const ANIME_FORMATS = new Set(['TV', 'TV_SHORT', 'MOVIE', 'OVA', 'ONA', 'SPECIAL']);
const ALLOWED_RELATIONS = new Set([
  'PREQUEL',
  'SEQUEL',
  'SIDE_STORY',
  'SUMMARY',
  'PARENT',
]);

const MAX_DEPTH = 5;
const MAX_NODES = 45;
const RAM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface TimelinePartNode {
  order: number;
  partName: string;
  title: {
    english: string | null;
    romaji: string | null;
    native: string | null;
  };
  slug: string;
  ids: {
    malId: number | null;
    aniId: number;
  };
  format: string;
  status: string;
  year: number | null;
  season: string | null;
  releaseDate: string | null;
  episodeCount: number | null;
  duration: number | null;
  score: number | null;
  isCurrent: boolean;
  isCanon: boolean;
  relationType: string;
  images: {
    poster: string | null;
    banner: string | null;
  };
}

const MAX_RAM_CACHE = 250;
const ramCache = new Map<string, { data: TimelinePartNode[]; fetchedAt: number }>();

function slugify(name: string): string {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function formatDate(d?: { year?: number | null; month?: number | null; day?: number | null }): string | null {
  if (!d?.year) return null;
  const y = String(d.year).padStart(4, '0');
  const m = String(d.month || 1).padStart(2, '0');
  const day = String(d.day || 1).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateSortKey(d?: { year?: number | null; month?: number | null; day?: number | null }): number {
  if (!d?.year) return 99999999;
  const y = d.year;
  const m = d.month || 12;
  const day = d.day || 31;
  return y * 10000 + m * 100 + day;
}

const BATCH_QUERY = `
  query ($ids: [Int]) {
    Page(page: 1, perPage: 50) {
      media(id_in: $ids, type: ANIME) {
        id
        idMal
        format
        status
        episodes
        duration
        season
        seasonYear
        averageScore
        title {
          english
          romaji
          native
        }
        startDate {
          year
          month
          day
        }
        coverImage {
          extraLarge
          large
        }
        bannerImage
        relations {
          edges {
            relationType
            node {
              id
              idMal
              type
              format
            }
          }
        }
      }
    }
  }
`;

const SEED_BY_MAL_QUERY = `
  query ($malId: Int) {
    Media(idMal: $malId, type: ANIME) {
      id
    }
  }
`;

export async function buildRecursiveFranchiseTimeline(opts: {
  slug: string;
  malId?: number | null;
  aniId?: number | null;
  forceRefresh?: boolean;
}): Promise<{ timeline: TimelinePartNode[]; source: 'ram' | 'snapshot' | 'bfs-graph' }> {
  const { slug, forceRefresh = false } = opts;
  const cacheKey = opts.aniId
    ? `ani:${opts.aniId}`
    : opts.malId
    ? `mal:${opts.malId}`
    : `slug:${slug}`;
  const snapshotId = `timeline_bfs_${slug}`;

  // 1. RAM Cache
  if (!forceRefresh) {
    const cached = ramCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < RAM_TTL_MS && cached.data.length > 0) {
      return { timeline: cached.data, source: 'ram' };
    }

    // 2. Vault 3 Snapshot Cache
    try {
      const snap = await getScheduleSnapshotModel().findOne({ snapshotId }).lean();
      if (
        snap?.data &&
        Array.isArray(snap.data) &&
        snap.data.length > 0 &&
        Date.now() - new Date(snap.cachedAt).getTime() < SNAPSHOT_TTL_MS
      ) {
        const list = snap.data as TimelinePartNode[];
        ramCache.set(cacheKey, { data: list, fetchedAt: Date.now() });
        return { timeline: list, source: 'snapshot' };
      }
    } catch {}
  }

  // 3. Resolve seed AniList ID
  let seedAniId = opts.aniId ? Number(opts.aniId) : null;
  if (!seedAniId && opts.malId) {
    try {
      const seedRes = await anilistService.queryRaw(SEED_BY_MAL_QUERY, { malId: Number(opts.malId) });
      if (seedRes?.Media?.id) seedAniId = Number(seedRes.Media.id);
    } catch {}
  }

  if (!seedAniId) {
    return { timeline: [], source: 'bfs-graph' };
  }

  // 4. Batched BFS across AniList relations (anime-only, no MUSIC / MANGA / NOVEL)
  const visited = new Set<number>([seedAniId]);
  const nodesMap = new Map<number, any>();
  const relationHint = new Map<number, string>([[seedAniId, 'CURRENT']]);
  let frontier: number[] = [seedAniId];
  let depth = 0;

  while (frontier.length > 0 && depth <= MAX_DEPTH && nodesMap.size < MAX_NODES) {
    const currentLevel = frontier;
    frontier = [];
    const nextLevelSet = new Set<number>();

    for (let i = 0; i < currentLevel.length; i += 50) {
      if (nodesMap.size >= MAX_NODES) break;
      const batch = currentLevel.slice(i, i + 50);
      const data = await anilistService.queryRaw(BATCH_QUERY, { ids: batch });
      const mediaList: any[] = Array.isArray(data?.Page?.media) ? data.Page.media : [];

      for (const m of mediaList) {
        if (!m?.id) continue;
        const fmt = String(m.format || '').toUpperCase();
        if (!ANIME_FORMATS.has(fmt)) continue;
        if (nodesMap.size >= MAX_NODES) break;

        nodesMap.set(Number(m.id), m);

        const edges: any[] = Array.isArray(m.relations?.edges) ? m.relations.edges : [];
        for (const edge of edges) {
          const relType = String(edge?.relationType || '').toUpperCase();
          const node = edge?.node;
          if (!node?.id || String(node.type || '').toUpperCase() !== 'ANIME') continue;
          if (!ALLOWED_RELATIONS.has(relType)) continue;
          const nFmt = String(node.format || '').toUpperCase();
          if (!ANIME_FORMATS.has(nFmt)) continue;

          const nextId = Number(node.id);
          if (!visited.has(nextId) && visited.size < MAX_NODES) {
            visited.add(nextId);
            relationHint.set(nextId, relType);
            nextLevelSet.add(nextId);
          }
        }
      }
    }

    if (nextLevelSet.size > 0) {
      frontier = Array.from(nextLevelSet);
    }
    depth++;
  }

  if (nodesMap.size === 0) {
    return { timeline: [], source: 'bfs-graph' };
  }

  // 5. Resolve real slugs from our MongoDB Vaults (so frontend links hit existing DB docs!)
  const allMalIds = Array.from(nodesMap.values())
    .map((m) => (m.idMal ? Number(m.idMal) : null))
    .filter((id): id is number => Boolean(id));

  const vaultSlugByMal = new Map<number, string>();
  if (allMalIds.length > 0) {
    try {
      const vaultDocs = (
        await Promise.all(
          getAllFranchiseModels().map((model) =>
            model
              .find(
                { 'timeline.0.ids.malId': { $in: allMalIds } },
                { slug: 1, 'timeline.0.ids.malId': 1 }
              )
              .lean()
              .catch(() => [])
          )
        )
      ).flat();

      for (const d of vaultDocs) {
        const mId = d.timeline?.[0]?.ids?.malId ? Number(d.timeline[0].ids.malId) : null;
        if (mId && d.slug && !vaultSlugByMal.has(mId)) {
          vaultSlugByMal.set(mId, d.slug);
        }
      }
    } catch {}
  }

  // 6. Strictly sort chronologically by startDate (year/month/day)
  const sorted = Array.from(nodesMap.values()).sort((a, b) => {
    const ka = dateSortKey(a.startDate);
    const kb = dateSortKey(b.startDate);
    if (ka !== kb) return ka - kb;
    return Number(a.id) - Number(b.id);
  });

  const timeline: TimelinePartNode[] = sorted.map((m, idx) => {
    const primaryTitle = m.title?.english || m.title?.romaji || m.title?.native || `Part ${idx + 1}`;
    const malId = m.idMal ? Number(m.idMal) : null;
    const aniId = Number(m.id);
    const fmt = String(m.format || 'TV').toUpperCase();
    const rel = relationHint.get(aniId) || 'SEQUEL';
    const isCurrent =
      aniId === seedAniId || (Boolean(opts.malId) && malId === Number(opts.malId));
    const resolvedSlug =
      (malId ? vaultSlugByMal.get(malId) : null) ||
      (isCurrent ? slug : slugify(primaryTitle) || String(malId || aniId));

    return {
      order: idx + 1,
      partName: primaryTitle,
      title: {
        english: m.title?.english || null,
        romaji: m.title?.romaji || null,
        native: m.title?.native || null,
      },
      slug: resolvedSlug,
      ids: { malId, aniId },
      format: fmt,
      status: String(m.status || 'FINISHED').toUpperCase(),
      year: m.seasonYear || m.startDate?.year || null,
      season: m.season || null,
      releaseDate: formatDate(m.startDate),
      episodeCount: m.episodes ?? null,
      duration: m.duration ?? null,
      score: typeof m.averageScore === 'number' ? m.averageScore : null,
      isCurrent,
      isCanon: rel !== 'SIDE_STORY' && rel !== 'SUMMARY',
      relationType: isCurrent ? 'CURRENT' : rel,
      images: {
        poster: m.coverImage?.extraLarge || m.coverImage?.large || null,
        banner: m.bannerImage || null,
      },
    };
  });

  // 7. Persist in RAM + Vault 3 Snapshot
  if (ramCache.size >= MAX_RAM_CACHE) {
    const oldest = ramCache.keys().next().value;
    if (oldest !== undefined) ramCache.delete(oldest);
  }
  ramCache.set(cacheKey, { data: timeline, fetchedAt: Date.now() });
  getScheduleSnapshotModel()
    .findOneAndUpdate(
      { snapshotId },
      {
        snapshotId,
        data: timeline,
        totalAiringThisWeek: timeline.length,
        cachedAt: new Date(),
      },
      { upsert: true }
    )
    .catch(() => {});

  return { timeline, source: 'bfs-graph' };
}
