import { Router, Request, Response } from 'express';
import { getCharacterModel, getVault1BCharacterModel } from '../config/database.js';
import { characterStaffService } from '../services/characterStaffService.js';
import { escapeRegex } from '../utils/vaultQuery.js';

export const characterRouter = Router();

const enrichedCharCooldown = new Map<number, number>();
const CHAR_ENRICH_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * GET /api/v1/characters/search?q={query}&limit=20
 * Search characters across entire universal archive
 */
characterRouter.get('/search', async (req: Request, res: Response): Promise<void> => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Number(req.query.limit) || 20, 50);

    if (!q) {
      res.status(400).json({ success: false, error: 'Query parameter ?q= is required.' });
      return;
    }

    const characters = await characterStaffService.searchCharacters(q, limit);

    res.json({
      success: true,
      query: q,
      total: characters.length,
      data: characters,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/characters/:idOrSlug
 * Retrieve comprehensive character dossier with all voice actors and anime appearances
 */
characterRouter.get('/:idOrSlug', async (req: Request, res: Response): Promise<void> => {
  try {
    const idOrSlug = String(req.params.idOrSlug).trim();
    const CharacterModel = getCharacterModel();
    const Vault1BCharModel = getVault1BCharacterModel();

    let character: any = null;
    const numericId = Number(idOrSlug);

    if (!isNaN(numericId)) {
      character = await CharacterModel.findOne({
        $or: [{ characterId: numericId }, { malId: numericId }],
      }).lean();
      if (!character && Vault1BCharModel) {
        character = await Vault1BCharModel.findOne({
          $or: [{ characterId: numericId }, { malId: numericId }],
        }).lean();
      }
    } else {
      const safeSlugPrefix = escapeRegex(idOrSlug);
      character = await CharacterModel.findOne({
        $or: [
          { slug: idOrSlug },
          { slug: new RegExp(`^${safeSlugPrefix}`, 'i') },
        ],
      }).lean();
      if (!character && Vault1BCharModel) {
        character = await Vault1BCharModel.findOne({
          $or: [
            { slug: idOrSlug },
            { slug: new RegExp(`^${safeSlugPrefix}`, 'i') },
          ],
        }).lean();
      }
    }

    // On-Demand Ingestion or Enrichment: if missing OR stub record lacks description/appearances, fetch full dossier from AniList
    const targetCharId = !isNaN(numericId) ? numericId : character?.characterId;
    const isStubChar =
      character &&
      !character.description &&
      !character.about &&
      (!Array.isArray(character.mediaAppearances) || character.mediaAppearances.length === 0) &&
      (!Array.isArray(character.appearances) || character.appearances.length === 0);

    if (
      targetCharId &&
      (!character || isStubChar) &&
      Date.now() - (enrichedCharCooldown.get(targetCharId) || 0) > CHAR_ENRICH_COOLDOWN_MS
    ) {
      enrichedCharCooldown.set(targetCharId, Date.now());
      const rawChar = await characterStaffService.fetchCharacterFromAniList(targetCharId);
      if (rawChar) {
        const saved = await characterStaffService.saveCharacter(rawChar);
        if (saved) character = saved.toObject();
      }
    }

    if (!character) {
      res.status(404).json({
        success: false,
        error: `Character '${idOrSlug}' not found in AniNexus archives.`,
      });
      return;
    }

    res.json({
      success: true,
      data: character,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});
