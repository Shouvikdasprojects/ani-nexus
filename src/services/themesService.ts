import { config } from '../config/index.js';
import { malService } from './malService.js';

export interface IAnimeSong {
  title: string;
  artist: string;
  episodes?: string;
  videoUrl?: string | null;
  audioUrl?: string | null;
}

export interface IThemeSongSet {
  openings: IAnimeSong[];
  endings: IAnimeSong[];
}

function parseMalThemeText(rawText: string, type: 'OP' | 'ED', idx: number): IAnimeSong {
  const cleaned = String(rawText || '').trim();
  const seqMatch = cleaned.match(/^#?(\d+)\s*:\s*/);
  const rest = seqMatch ? cleaned.slice(seqMatch[0].length) : cleaned;

  const epMatch = rest.match(/\(\s*(eps?\.?\s*[^)]+)\)\s*$/i);
  const episodes = epMatch ? epMatch[1].trim() : undefined;
  const withoutEps = epMatch ? rest.slice(0, epMatch.index).trim() : rest;

  const quotedMatch = withoutEps.match(/^"([^"]+)"\s*(?:by\s+(.+))?$/i);
  let title = withoutEps;
  let artist = 'Unknown Artist';
  if (quotedMatch) {
    title = quotedMatch[1].trim();
    if (quotedMatch[2]) artist = quotedMatch[2].trim();
  } else {
    const byParts = withoutEps.split(/\s+by\s+/i);
    if (byParts.length >= 2) {
      title = byParts[0].replace(/^"|"$/g, '').trim();
      artist = byParts.slice(1).join(' by ').trim();
    }
  }

  return {
    title: title || `${type} ${idx + 1}`,
    artist: artist || 'Unknown Artist',
    episodes,
    videoUrl: null,
    audioUrl: null,
  };
}

class ThemesService {
  private baseUrl: string;

  constructor() {
    this.baseUrl = config.animethemes.baseUrl;
  }

  async getAnimeThemes(malId?: number | null, slugOrTitle?: string): Promise<IThemeSongSet> {
    const result: IThemeSongSet = {
      openings: [],
      endings: [],
    };

    if (!malId && !slugOrTitle) return result;

    // 1. Primary: AnimeThemes API (with video/audio streams when available)
    try {
      let queryUrl = '';
      if (malId) {
        queryUrl = `${this.baseUrl}/anime?filter[has]=resources&filter[site]=MyAnimeList&filter[external_id]=${malId}&include=animethemes.animethemeentries.videos,animethemes.song.artists`;
      } else if (slugOrTitle) {
        const query = encodeURIComponent(slugOrTitle);
        queryUrl = `${this.baseUrl}/anime?q=${query}&include=animethemes.animethemeentries.videos,animethemes.song.artists`;
      }

      const res = await fetch(queryUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'AniNexus/1.0' },
        signal: AbortSignal.timeout(4500),
      });

      if (res.ok) {
        const data: any = await res.json();
        const anime = data?.anime?.[0];
        if (anime && Array.isArray(anime.animethemes) && anime.animethemes.length > 0) {
          for (const theme of anime.animethemes) {
            const type = theme.type; // 'OP' or 'ED'
            const songTitle = theme.song?.title || 'Unknown Title';
            const artistsList = Array.isArray(theme.song?.artists)
              ? theme.song.artists.map((a: any) => a?.name).filter(Boolean)
              : [];
            const artist = artistsList.join(', ') || theme.song?.artist || 'Unknown Artist';
            const videoEntry = theme.animethemeentries?.[0]?.videos?.[0];

            const songObj: IAnimeSong = {
              title: songTitle,
              artist,
              videoUrl: videoEntry?.link || null,
              audioUrl: videoEntry?.audio?.link || null,
            };

            if (type === 'OP') result.openings.push(songObj);
            else if (type === 'ED') result.endings.push(songObj);
          }
          if (result.openings.length > 0 || result.endings.length > 0) {
            return result;
          }
        }
      }
    } catch {
      // Fall through to Official MyAnimeList v2
    }

    // 2. Reliable fallback: Official MyAnimeList API v2 opening_themes & ending_themes
    if (malId && !Number.isNaN(Number(malId))) {
      try {
        const malData = await malService.fetchFromMAL(
          `/anime/${malId}?fields=opening_themes,ending_themes`
        );
        if (malData) {
          if (Array.isArray(malData.opening_themes)) {
            result.openings = malData.opening_themes.map((t: any, idx: number) =>
              parseMalThemeText(t?.text || String(t), 'OP', idx)
            );
          }
          if (Array.isArray(malData.ending_themes)) {
            result.endings = malData.ending_themes.map((t: any, idx: number) =>
              parseMalThemeText(t?.text || String(t), 'ED', idx)
            );
          }
        }
      } catch (err: any) {
        console.warn(`[ThemesService MAL Fallback] MAL ${malId} failed:`, err?.message || err);
      }
    }

    return result;
  }
}

export const themesService = new ThemesService();
