const MU_BASE_URL = 'https://api.mangaupdates.com/v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export interface MangaUpdatesEnrichment {
  seriesId: number;
  url: string;
  title: string;
  type: string;
  year: string | null;
  licensed: boolean;
  statusText: string | null;
  latestChapter: number | null;
  publishers: Array<{ name: string; type: string | null }>;
  genres: string[];
  categories: string[];
  bayesianRating: number | null;
  ratingVotes: number | null;
  description: string | null;
  imageUrl: string | null;
  source: 'MangaUpdates';
}

const MAX_SEARCH_CACHE = 200;
const MAX_DETAIL_CACHE = 300;
const searchCache = new Map<string, { data: any[]; fetchedAt: number }>();
const detailCache = new Map<number, { data: MangaUpdatesEnrichment; fetchedAt: number }>();

function setBounded<K, V>(map: Map<K, V>, key: K, val: V, max: number) {
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

function normalizeTitle(str: string): string {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

class MangaUpdatesService {
  async searchSeries(query: string, perPage = 5): Promise<any[]> {
    const clean = String(query || '').trim();
    if (!clean) return [];

    const cacheKey = `${clean.toLowerCase()}:${perPage}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const res = await fetch(`${MU_BASE_URL}/series/search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'AniNexus/1.0',
        },
        body: JSON.stringify({
          search: clean,
          perpage: Math.min(Math.max(perPage, 1), 20),
        }),
        signal: AbortSignal.timeout(6000),
      });

      if (!res.ok) return [];
      const json: any = await res.json();
      const results = Array.isArray(json?.results) ? json.results : [];
      const mapped = results
        .map((r: any) => r?.record)
        .filter(Boolean)
        .map((rec: any) => ({
          seriesId: rec.series_id,
          title: rec.title || '',
          type: rec.type || 'Manga',
          year: rec.year || null,
          url: rec.url || null,
          description: rec.description || null,
          bayesianRating: typeof rec.bayesian_rating === 'number' ? rec.bayesian_rating : null,
          ratingVotes: typeof rec.rating_votes === 'number' ? rec.rating_votes : null,
          genres: Array.isArray(rec.genres) ? rec.genres.map((g: any) => g?.genre).filter(Boolean) : [],
          imageUrl: rec.image?.url?.original || rec.image?.url?.thumb || null,
        }));

      setBounded(searchCache, cacheKey, { data: mapped, fetchedAt: Date.now() }, MAX_SEARCH_CACHE);
      return mapped;
    } catch (err: any) {
      console.warn('[MangaUpdates Search Warning]:', err.message);
      return [];
    }
  }

  async getSeriesDetails(seriesId: number): Promise<MangaUpdatesEnrichment | null> {
    if (!seriesId || Number.isNaN(Number(seriesId))) return null;

    const cached = detailCache.get(seriesId);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.data;
    }

    try {
      const res = await fetch(`${MU_BASE_URL}/series/${seriesId}`, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'AniNexus/1.0',
        },
        signal: AbortSignal.timeout(6000),
      });

      if (!res.ok) return null;
      const d: any = await res.json();
      if (!d?.series_id) return null;

      const enriched: MangaUpdatesEnrichment = {
        seriesId: Number(d.series_id),
        url: d.url || `https://www.mangaupdates.com/series.html?id=${d.series_id}`,
        title: d.title || '',
        type: d.type || 'Manga',
        year: d.year || null,
        licensed: Boolean(d.licensed),
        statusText: d.status || null,
        latestChapter: typeof d.latest_chapter === 'number' ? d.latest_chapter : null,
        publishers: Array.isArray(d.publishers)
          ? d.publishers
              .map((p: any) => ({
                name: p?.publisher_name || '',
                type: p?.type || null,
              }))
              .filter((p: any) => p.name)
          : [],
        genres: Array.isArray(d.genres)
          ? d.genres.map((g: any) => g?.genre).filter(Boolean)
          : [],
        categories: Array.isArray(d.categories)
          ? d.categories
              .slice(0, 20)
              .map((c: any) => c?.category)
              .filter(Boolean)
          : [],
        bayesianRating: typeof d.bayesian_rating === 'number' ? d.bayesian_rating : null,
        ratingVotes: typeof d.rating_votes === 'number' ? d.rating_votes : null,
        description: d.description || null,
        imageUrl: d.image?.url?.original || d.image?.url?.thumb || null,
        source: 'MangaUpdates',
      };

      setBounded(detailCache, seriesId, { data: enriched, fetchedAt: Date.now() }, MAX_DETAIL_CACHE);
      return enriched;
    } catch (err: any) {
      console.warn('[MangaUpdates Detail Warning]:', err.message);
      return null;
    }
  }

  async enrichByTitle(title: string, preferredType?: string): Promise<MangaUpdatesEnrichment | null> {
    const list = await this.searchSeries(title, 5);
    if (list.length === 0) return null;

    const targetNorm = normalizeTitle(title);
    const typeNorm = String(preferredType || '').toLowerCase().replace(/_/g, ' ');

    const exact = list.find((r) => normalizeTitle(r.title) === targetNorm);
    const strongPartial =
      targetNorm.length >= 4
        ? list.find((r) => {
            const cand = normalizeTitle(r.title);
            const matchesText = cand.includes(targetNorm) || targetNorm.includes(cand);
            const matchesType = !typeNorm || String(r.type || '').toLowerCase().includes(typeNorm);
            return matchesText && matchesType;
          })
        : null;

    const picked = exact || strongPartial || null;
    if (!picked?.seriesId) return null;

    return this.getSeriesDetails(Number(picked.seriesId));
  }
}

export const mangaUpdatesService = new MangaUpdatesService();
