import { Router, Request, Response } from 'express';
import { Genre } from '../models/Genre.js';
import { getAllFranchiseModels } from '../config/database.js';
import { escapeRegex, findMergedAcrossVaults } from '../utils/vaultQuery.js';

export const genreRouter = Router();
export const filterRouter = Router();

// Master Catalog of 50+ Genres, Themes, Demographics, and Adult classifications
export const DEFAULT_GENRE_CATALOG = [
  // 1. Core Action & Adventure
  { name: 'Action', slug: 'action', type: 'genre', icon: '⚔️', description: 'Fast-paced, physical challenges and combat.' },
  { name: 'Adventure', slug: 'adventure', type: 'genre', icon: '🗺️', description: 'Journeys, explorations, and epic quests.' },
  { name: 'Fantasy', slug: 'fantasy', type: 'genre', icon: '🧙‍♂️', description: 'Magic, mythical creatures, and wondrous realms.' },
  { name: 'Sci-Fi', slug: 'sci-fi', type: 'genre', icon: '🚀', description: 'Futuristic science, space travel, and technology.' },
  { name: 'Supernatural', slug: 'supernatural', type: 'genre', icon: '👻', description: 'Ghosts, spirits, and paranormal phenomena.' },
  { name: 'Mystery', slug: 'mystery', type: 'genre', icon: '🔍', description: 'Puzzles, detective work, and secret uncovering.' },

  // 2. Emotion & Slice of Life
  { name: 'Comedy', slug: 'comedy', type: 'genre', icon: '😂', description: 'Humorous, amusing, and lighthearted stories.' },
  { name: 'Drama', slug: 'drama', type: 'genre', icon: '🎭', description: 'Emotional conflicts and human relationships.' },
  { name: 'Romance', slug: 'romance', type: 'genre', icon: '💖', description: 'Love, affection, and romantic bonds.' },
  { name: 'Slice of Life', slug: 'slice-of-life', type: 'genre', icon: '🍵', description: 'Everyday mundane realities and heartwarming moments.' },
  { name: 'Sports', slug: 'sports', type: 'genre', icon: '⚽', description: 'Athletic competitions, teamwork, and passion.' },
  { name: 'Music', slug: 'music', type: 'genre', icon: '🎵', description: 'Singing, musical instruments, and idol bands.' },

  // 3. Thrills & Psychology
  { name: 'Horror', slug: 'horror', type: 'genre', icon: '🧟', description: 'Dread, fear, and terrifying encounters.' },
  { name: 'Psychological', slug: 'psychological', type: 'genre', icon: '🧠', description: 'Mind games, mental battles, and deeper motives.' },
  { name: 'Suspense', slug: 'suspense', type: 'genre', icon: '⏱️', description: 'High-tension situations and cliffhangers.' },
  { name: 'Thriller', slug: 'thriller', type: 'genre', icon: '🔪', description: 'Intense, pulse-pounding suspense and danger.' },
  { name: 'Avant Garde', slug: 'avant-garde', type: 'genre', icon: '🎨', description: 'Experimental, artistic, and boundary-pushing storytelling.' },
  { name: 'Award Winning', slug: 'award-winning', type: 'genre', icon: '🏆', description: 'Critically acclaimed and award-winning series.' },
  { name: 'Gourmet', slug: 'gourmet', type: 'genre', icon: '🍜', description: 'Cooking, culinary battles, and food culture.' },
  { name: 'Mahou Shoujo', slug: 'mahou-shoujo', type: 'genre', icon: '✨', description: 'Magical girls, transformations, and heroic battles.' },
  { name: 'Boys Love', slug: 'boys-love', type: 'genre', icon: '💙', description: 'Romantic stories centered on male relationships.' },
  { name: 'Girls Love', slug: 'girls-love', type: 'genre', icon: '💗', description: 'Romantic stories centered on female relationships.' },

  // 4. Themes (Full MAL + AniList Coverage)
  { name: 'Isekai', slug: 'isekai', type: 'theme', icon: '🌀', description: 'Transported or reincarnated into another universe.' },
  { name: 'Mecha', slug: 'mecha', type: 'theme', icon: '🤖', description: 'Giant pilotable robots and cybernetic wars.' },
  { name: 'Time Travel', slug: 'time-travel', type: 'theme', icon: '⏳', description: 'Moving across different timelines and temporal loops.' },
  { name: 'School', slug: 'school', type: 'theme', icon: '🏫', description: 'Campus life, clubs, and student relationships.' },
  { name: 'Historical', slug: 'historical', type: 'theme', icon: '🏯', description: 'Feudal eras, samurai periods, or real-world history.' },
  { name: 'Military', slug: 'military', type: 'theme', icon: '🎖️', description: 'Warfare, army tactics, and geopolitical conflict.' },
  { name: 'Martial Arts', slug: 'martial-arts', type: 'theme', icon: '🥋', description: 'Hand-to-hand combat styles, dojos, and martial philosophy.' },
  { name: 'Mythology', slug: 'mythology', type: 'theme', icon: '⚡', description: 'Gods, folklore, and ancient legends.' },
  { name: 'Parody', slug: 'parody', type: 'theme', icon: '🃏', description: 'Satirical spoofs and comical meta-commentary.' },
  { name: 'Space', slug: 'space', type: 'theme', icon: '🌌', description: 'Interstellar voyages and planetary systems.' },
  { name: 'Cyberpunk', slug: 'cyberpunk', type: 'theme', icon: '🏙️', description: 'High tech, low life dystopian neon futures.' },
  { name: 'Post-Apocalyptic', slug: 'post-apocalyptic', type: 'theme', icon: '🌋', description: 'Surviving in the ruins of civilization.' },
  { name: 'Gore', slug: 'gore', type: 'theme', icon: '🩸', description: 'Graphic violence and brutal survival drama.' },
  { name: 'Harem', slug: 'harem', type: 'theme', icon: '💕', description: 'Multiple romantic interests revolving around one protagonist.' },
  { name: 'Reverse Harem', slug: 'reverse-harem', type: 'theme', icon: '💐', description: 'Multiple male romantic interests around a female lead.' },
  { name: 'Reincarnation', slug: 'reincarnation', type: 'theme', icon: '♻️', description: 'Reborn into a new life with past memories.' },
  { name: 'Samurai', slug: 'samurai', type: 'theme', icon: '🗡️', description: 'Warriors, bushido, and feudal Japan.' },
  { name: 'Vampire', slug: 'vampire', type: 'theme', icon: '🧛', description: 'Immortal blood-drinking legends and gothic drama.' },
  { name: 'Villainess', slug: 'villainess', type: 'theme', icon: '👑', description: 'Leads rewriting their fate as aristocratic antagonists.' },
  { name: 'Detective', slug: 'detective', type: 'theme', icon: '🕵️', description: 'Investigations, deductions, and crime solving.' },
  { name: 'Survival', slug: 'survival', type: 'theme', icon: '🧭', description: 'High-stakes struggles to stay alive.' },
  { name: 'Strategy Game', slug: 'strategy-game', type: 'theme', icon: '♟️', description: 'Board games, tactical battles, and clever outplays.' },
  { name: 'Team Sports', slug: 'team-sports', type: 'theme', icon: '🏀', description: 'Competitive team athletics and tournaments.' },
  { name: 'Combat Sports', slug: 'combat-sports', type: 'theme', icon: '🥊', description: 'Boxing, MMA, and ring combat.' },
  { name: 'Video Game', slug: 'video-game', type: 'theme', icon: '🎮', description: 'MMOs, VR worlds, and gaming competitions.' },
  { name: 'Urban Fantasy', slug: 'urban-fantasy', type: 'theme', icon: '🌆', description: 'Magic and supernatural forces hidden in modern cities.' },
  { name: 'Workplace', slug: 'workplace', type: 'theme', icon: '💼', description: 'Professional careers, offices, and daily work life.' },
  { name: 'Iyashikei', slug: 'iyashikei', type: 'theme', icon: '🌿', description: 'Soothing, healing, and peaceful atmospheres.' },
  { name: 'CGDCT', slug: 'cgdct', type: 'theme', icon: '🧁', description: 'Cheerful slice-of-life clubs and friendships.' },
  { name: 'Gag Humor', slug: 'gag-humor', type: 'theme', icon: '🤣', description: 'Rapid-fire absurd and slapstick comedy.' },
  { name: 'Idols', slug: 'idols', type: 'theme', icon: '🎤', description: 'Pop idols, stages, and music careers.' },
  { name: 'Racing', slug: 'racing', type: 'theme', icon: '🏎️', description: 'High-speed motorsport and street racing.' },
  { name: 'Medical', slug: 'medical', type: 'theme', icon: '🩺', description: 'Doctors, hospitals, and medical mysteries.' },
  { name: 'Otaku Culture', slug: 'otaku-culture', type: 'theme', icon: '📚', description: 'Anime, manga, cosplay, and fandom life.' },
  { name: 'Performing Arts', slug: 'performing-arts', type: 'theme', icon: '🎬', description: 'Acting, theatre, dance, and stage craft.' },
  { name: 'Visual Arts', slug: 'visual-arts', type: 'theme', icon: '🖌️', description: 'Painting, illustration, and creative studios.' },
  { name: 'Adult Cast', slug: 'adult-cast', type: 'theme', icon: '🧑', description: 'Stories focusing on mature working-age characters.' },
  { name: 'Anthropomorphic', slug: 'anthropomorphic', type: 'theme', icon: '🐾', description: 'Human-like animals and non-human societies.' },
  { name: 'Delinquents', slug: 'delinquents', type: 'theme', icon: '⚡', description: 'Rebellious students, gangs, and street honor.' },
  { name: 'High Stakes Game', slug: 'high-stakes-game', type: 'theme', icon: '🎲', description: 'Gambling, death games, and intense wagers.' },
  { name: 'Love Polygon', slug: 'love-polygon', type: 'theme', icon: '💞', description: 'Complex romantic triangles and rivalries.' },
  { name: 'Organized Crime', slug: 'organized-crime', type: 'theme', icon: '🕶️', description: 'Yakuza, mafia, and criminal underworlds.' },
  { name: 'Childcare', slug: 'childcare', type: 'theme', icon: '🍼', description: 'Raising kids, found families, and parenting.' },
  { name: 'Crossdressing', slug: 'crossdressing', type: 'theme', icon: '👗', description: 'Gender-bending fashion and comedic disguises.' },
  { name: 'Educational', slug: 'educational', type: 'theme', icon: '📖', description: 'Learning science, history, and real-world skills.' },
  { name: 'Pets', slug: 'pets', type: 'theme', icon: '🐱', description: 'Heartwarming bonds with animal companions.' },
  { name: 'Showbiz', slug: 'showbiz', type: 'theme', icon: '🌟', description: 'Entertainment industry, talent agencies, and fame.' },
  { name: 'Memoir', slug: 'memoir', type: 'theme', icon: '📝', description: 'Autobiographical and reflective life stories.' },

  // 5. Demographics
  { name: 'Shounen', slug: 'shounen', type: 'demographic', icon: '🔥', description: 'Aimed primarily at young male audiences.' },
  { name: 'Seinen', slug: 'seinen', type: 'demographic', icon: '🍷', description: 'Aimed primarily at mature adult male audiences.' },
  { name: 'Shoujo', slug: 'shoujo', type: 'demographic', icon: '🌸', description: 'Aimed primarily at young female audiences.' },
  { name: 'Josei', slug: 'josei', type: 'demographic', icon: '👠', description: 'Aimed primarily at mature adult female audiences.' },
  { name: 'Kids', slug: 'kids', type: 'demographic', icon: '🧸', description: 'Aimed at young children and families.' },

  // 6. Adult & 18+ Classification
  { name: 'Ecchi', slug: 'ecchi', type: 'adult', icon: '🔞', description: 'Playful fanservice and mild adult comedy.' },
  { name: 'Erotica', slug: 'erotica', type: 'adult', icon: '💋', description: 'Mature romantic and sensual themes (18+).' },
  { name: 'Hentai', slug: 'hentai', type: 'adult', icon: '🚫', description: 'Explicit adult entertainment (Strictly 18+).' },
];

/**
 * Shared Multi-Criteria Filter Logic
 */
export async function handleAnimeFilter(req: Request, res: Response): Promise<void> {
  try {
    const { genre, theme, demographic, year, season, format, status, country, source, dub, isAdult, sort } = req.query;
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const skip = (page - 1) * limit;

    const mongoQuery: any = {};

    if (genre) {
      const gSlug = String(genre).toLowerCase().trim().replace(/\s+/g, '-');
      mongoQuery['$or'] = [
        { 'classification.genres.slug': gSlug },
        { 'classification.themes.slug': gSlug },
        { 'classification.demographic.slug': gSlug },
      ];
    }
    if (theme) {
      mongoQuery['classification.themes.slug'] = String(theme).toLowerCase().trim().replace(/\s+/g, '-');
    }
    if (demographic) {
      mongoQuery['classification.demographic.slug'] = String(demographic).toLowerCase().trim().replace(/\s+/g, '-');
    }
    if (year) {
      mongoQuery['timeline.year'] = Number(year);
    }
    if (season) {
      const sUpper = String(season).toUpperCase();
      const monthMap: Record<string, string> = {
        WINTER: '-(01|02|03)-',
        SPRING: '-(04|05|06)-',
        SUMMER: '-(07|08|09)-',
        FALL: '-(10|11|12)-',
      };
      const seasonOr: any[] = [{ 'timeline.season': sUpper }];
      if (monthMap[sUpper]) {
        seasonOr.push({ 'timeline.releaseDate': new RegExp(monthMap[sUpper]) });
      }
      if (year) {
        const yNum = Number(year);
        seasonOr.push({ 'timeline.year': yNum, 'timeline.0.status': { $in: ['RELEASING', 'NOT_YET_RELEASED'] } });
      }
      if (Array.isArray(mongoQuery.$and)) mongoQuery.$and.push({ $or: seasonOr });
      else mongoQuery.$and = [{ $or: seasonOr }];
    }
    if (format) {
      mongoQuery['timeline.format'] = String(format).toUpperCase();
    }
    if (status) {
      mongoQuery['timeline.0.status'] = String(status).toUpperCase();
    }
    if (country) {
      mongoQuery['classification.countryOfOrigin'] = String(country).toUpperCase();
    }
    if (source) {
      mongoQuery['timeline.source'] = new RegExp(escapeRegex(String(source)), 'i');
    }
    if (dub) {
      mongoQuery['timeline.languages.audioDubs'] = new RegExp(`^${escapeRegex(String(dub))}$`, 'i');
    }
    const isAdultMode = String(isAdult ?? 'false').toLowerCase();
    if (isAdultMode === 'true') {
      mongoQuery['contentRating.isAdult'] = true;
    } else if (isAdultMode !== 'all') {
      mongoQuery['contentRating.isAdult'] = { $ne: true };
    }

    const sortKey = String(sort || 'score').toLowerCase();
    let sortObj: any = { 'timeline.0.scores.combinedAverage': -1 };
    if (sortKey === 'popularity' || sortKey === 'popular') {
      sortObj = { 'timeline.0.scores.mal.popularity': 1 };
    } else if (sortKey === 'newest' || sortKey === 'latest' || sortKey === 'start_date_desc') {
      sortObj = { 'timeline.0.year': -1, updatedAt: -1 };
    } else if (sortKey === 'updated' || sortKey === 'updated_at_desc') {
      sortObj = { updatedAt: -1, 'timeline.0.year': -1 };
    } else if (sortKey === 'trending') {
      sortObj = { 'timeline.0.scores.anilist.popularity': -1, 'timeline.0.year': -1 };
    } else if (sortKey === 'favourites' || sortKey === 'favorites') {
      sortObj = { 'timeline.0.scores.anilist.favorites': -1 };
    }

    const { total, results } = await findMergedAcrossVaults(getAllFranchiseModels(), {
      filter: mongoQuery,
      projection: {
        titles: 1,
        slug: 1,
        images: 1,
        classification: 1,
        contentRating: 1,
        'timeline.scores': 1,
        'timeline.languages': 1,
        'timeline.year': 1,
        totalEpisodes: 1,
      },
      sort: sortObj,
      skip,
      limit,
      dedupeKey: 'slug',
    });

    res.json({
      success: true,
      data: {
        total,
        page,
        results,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
}

/**
 * GET /api/v1/genres
 * Returns all 50+ available genres, themes, and demographics
 */
genreRouter.get('/', async (_req: Request, res: Response): Promise<void> => {
  try {
    let dbGenres = await Genre.find().sort({ type: 1, name: 1 }).lean();

    // Auto-upsert any newly added official AniList/MAL genres, themes, or demographics
    if (dbGenres.length < DEFAULT_GENRE_CATALOG.length) {
      const existingSlugs = new Set(dbGenres.map((g: any) => g.slug));
      const missing = DEFAULT_GENRE_CATALOG.filter((g) => !existingSlugs.has(g.slug));
      if (missing.length > 0) {
        await Genre.bulkWrite(
          missing.map((g) => ({
            updateOne: {
              filter: { slug: g.slug },
              update: {
                $setOnInsert: {
                  ...g,
                  type: g.type as 'genre' | 'theme' | 'demographic' | 'adult',
                },
              },
              upsert: true,
            },
          }))
        ).catch(() => {});
        dbGenres = await Genre.find().sort({ type: 1, name: 1 }).lean();
      }
    }

    res.json({
      success: true,
      data: {
        total: dbGenres.length,
        genres: dbGenres,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Mount filter handlers
genreRouter.get('/filter', handleAnimeFilter);
filterRouter.get('/', handleAnimeFilter);

/**
 * GET /api/v1/genres/:slug
 * Retrieve franchises belonging to a specific genre across Vault 1 & Vault 1B
 */
genreRouter.get('/:slug', async (req: Request, res: Response): Promise<void> => {
  try {
    const slug = String(req.params.slug);
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const skip = (page - 1) * limit;

    const query = {
      $or: [
        { 'classification.genres.slug': slug },
        { 'classification.themes.slug': slug },
        { 'classification.demographic.slug': slug },
      ],
    };

    const { total, results: franchises } = await findMergedAcrossVaults(getAllFranchiseModels(), {
      filter: query,
      projection: {
        titles: 1,
        slug: 1,
        images: 1,
        classification: 1,
        totalEpisodes: 1,
        'timeline.scores': 1,
      },
      sort: { 'timeline.0.scores.combinedAverage': -1 },
      skip,
      limit,
      dedupeKey: 'slug',
    });

    res.json({
      success: true,
      data: {
        genreSlug: slug,
        total,
        page,
        franchises,
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
