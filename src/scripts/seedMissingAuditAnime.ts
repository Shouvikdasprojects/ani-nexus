import { connectDatabase, getAllFranchiseModels } from '../config/database.js';
import { malService } from '../services/malService.js';
import { franchiseBuilder } from '../services/franchiseBuilder.js';
import { existsAcrossVaults } from '../utils/vaultQuery.js';

const MISSING_TITLES = [
  'Giant Killing',
  'Beyblade Metal Fury',
  'Shiki',
  'Naruto Shippuden The Lost Tower',
  'Moyashimon Returns',
  'Puella Magi Madoka Magica the Movie Rebellion',
  'A Silent Voice',
  'Napping Princess',
  'Planet With',
  'Kageki Shojo',
  'Demon Slayer Infinity Castle',
];

async function main() {
  await connectDatabase();
  const models = getAllFranchiseModels();
  let seeded = 0;
  let skipped = 0;
  let failed = 0;

  for (const title of MISSING_TITLES) {
    try {
      const results = await malService.searchAnime(title, 3);
      const top = Array.isArray(results) && results.length > 0 ? results[0] : null;
      if (!top?.id) {
        console.log(`⚠️ Not found on MAL: ${title}`);
        failed++;
        continue;
      }

      const malId = Number(top.id);
      const exists = await existsAcrossVaults(models, { 'timeline.ids.malId': malId });
      if (exists) {
        console.log(`✅ Already in Vaults: ${title} (MAL ${malId})`);
        skipped++;
        continue;
      }

      console.log(`⏳ Seeding: ${title} -> MAL ${malId} (${top.title})...`);
      const doc = await franchiseBuilder.buildFromMalId(malId);
      if (doc) {
        console.log(`🎉 Seeded: ${doc.slug} (MAL ${malId})`);
        seeded++;
      } else {
        console.log(`❌ Failed to build: ${title} (MAL ${malId})`);
        failed++;
      }
      await new Promise((r) => setTimeout(r, 1500));
    } catch (err: any) {
      console.warn(`❌ Error seeding ${title}:`, err.message);
      failed++;
    }
  }

  console.log(`\nDone! Seeded: ${seeded}, Already Present: ${skipped}, Failed: ${failed}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
