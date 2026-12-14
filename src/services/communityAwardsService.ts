import { anilistService } from './anilistService.js';
import { getScheduleSnapshotModel } from '../config/database.js';

const RAM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const FIELDS = `
  id
  idMal
  title { romaji english native }
  coverImage { extraLarge large }
  bannerImage
  description(asHtml: false)
  averageScore
  genres
  episodes
  format
  seasonYear
`;

const COMMUNITY_AWARDS_QUERY = `
  query YearlyAwards($year: Int!) {
    overall: Page(perPage: 3) {
      media(type: ANIME, seasonYear: $year, sort: SCORE_DESC, format_in: [TV, ONA], isAdult: false, averageScore_greater: 1) {
        ${FIELDS}
      }
    }
    action: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Action", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    romance: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Romance", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    fantasy: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Fantasy", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    comedy: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Comedy", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    drama: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Drama", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    psychological: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Psychological", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT, MOVIE], isAdult: false) {
        ${FIELDS}
      }
    }
    movie: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, sort: SCORE_DESC, format_in: [MOVIE], isAdult: false) {
        ${FIELDS}
      }
    }
    scifi: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Sci-Fi", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT, MOVIE], isAdult: false) {
        ${FIELDS}
      }
    }
    sliceoflife: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Slice of Life", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    horror: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Horror", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT, MOVIE], isAdult: false) {
        ${FIELDS}
      }
    }
    supernatural: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Supernatural", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
    adventure: Page(perPage: 1) {
      media(type: ANIME, seasonYear: $year, genre: "Adventure", sort: SCORE_DESC, format_in: [TV, ONA, TV_SHORT], isAdult: false) {
        ${FIELDS}
      }
    }
  }
`;

export interface CommunityAwardEntry {
  aniId: number;
  malId: number | null;
  title: string;
  romajiTitle: string | null;
  coverImage: string | null;
  bannerImage: string | null;
  averageScore: number | null;
  genres: string[];
  episodes: number | null;
  format: string | null;
  description: string | null;
}

export interface CommunityYearAwards {
  year: number;
  awardType: 'community-anilist';
  overall: CommunityAwardEntry[];
  categories: Array<{
    key: string;
    name: string;
    winner: CommunityAwardEntry | null;
  }>;
}

const MAX_RAM_CACHE = 30;
const ramCache = new Map<number, { data: CommunityYearAwards; fetchedAt: number }>();

function mapEntry(m: any): CommunityAwardEntry | null {
  if (!m?.id) return null;
  return {
    aniId: Number(m.id),
    malId: m.idMal ? Number(m.idMal) : null,
    title: m.title?.english || m.title?.romaji || 'Untitled',
    romajiTitle: m.title?.romaji || null,
    coverImage: m.coverImage?.extraLarge || m.coverImage?.large || null,
    bannerImage: m.bannerImage || null,
    averageScore: typeof m.averageScore === 'number' ? m.averageScore : null,
    genres: Array.isArray(m.genres) ? m.genres : [],
    episodes: typeof m.episodes === 'number' ? m.episodes : null,
    format: m.format || null,
    description: typeof m.description === 'string' ? m.description.replace(/<[^>]*>?/g, '').trim() : null,
  };
}

export async function getCommunityAwardsByYear(
  year: number,
  forceLive = false
): Promise<{ data: CommunityYearAwards | null; source: 'ram' | 'vault3-snapshot' | 'anilist-live' }> {
  if (!forceLive) {
    const cached = ramCache.get(year);
    if (cached && Date.now() - cached.fetchedAt < RAM_TTL_MS) {
      return { data: cached.data, source: 'ram' };
    }

    try {
      const snap = await getScheduleSnapshotModel()
        .findOne({ snapshotId: `community_awards_${year}` })
        .lean();
      if (
        snap?.data &&
        Date.now() - new Date(snap.cachedAt).getTime() < SNAPSHOT_TTL_MS
      ) {
        const d = snap.data as CommunityYearAwards;
        ramCache.set(year, { data: d, fetchedAt: Date.now() });
        return { data: d, source: 'vault3-snapshot' };
      }
    } catch {}
  }

  const raw = await anilistService.queryRaw(COMMUNITY_AWARDS_QUERY, { year });
  if (!raw) return { data: null, source: 'anilist-live' };

  const overall = (raw.overall?.media || []).map(mapEntry).filter(Boolean) as CommunityAwardEntry[];
  const categoryDefs: Array<[string, string]> = [
    ['action', 'Best Action'],
    ['romance', 'Best Romance'],
    ['fantasy', 'Best Fantasy'],
    ['comedy', 'Best Comedy'],
    ['drama', 'Best Drama'],
    ['psychological', 'Best Psychological'],
    ['movie', 'Best Movie'],
    ['scifi', 'Best Sci-Fi'],
    ['sliceoflife', 'Best Slice of Life'],
    ['horror', 'Best Horror'],
    ['supernatural', 'Best Supernatural'],
    ['adventure', 'Best Adventure'],
  ];

  const categories = categoryDefs.map(([key, name]) => ({
    key,
    name,
    winner: mapEntry(raw[key]?.media?.[0]) || null,
  }));

  const payload: CommunityYearAwards = {
    year,
    awardType: 'community-anilist',
    overall,
    categories,
  };

  if (ramCache.size >= MAX_RAM_CACHE) {
    const oldest = ramCache.keys().next().value;
    if (oldest !== undefined) ramCache.delete(oldest);
  }
  ramCache.set(year, { data: payload, fetchedAt: Date.now() });
  getScheduleSnapshotModel()
    .findOneAndUpdate(
      { snapshotId: `community_awards_${year}` },
      {
        snapshotId: `community_awards_${year}`,
        data: payload,
        totalAiringThisWeek: categories.filter((c) => Boolean(c.winner)).length,
        cachedAt: new Date(),
      },
      { upsert: true }
    )
    .catch(() => {});

  return { data: payload, source: 'anilist-live' };
}
