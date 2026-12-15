import 'dotenv/config';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { upsertPersona } from '../src/personaStore.js';
import { pgPool, redis, pubClient, subClient } from '../src/clients.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SEED_PATH = path.resolve(__dirname, '../data/personasSeed.json');

const ACCENTS = [
  '#4a3514',
  '#3e2c1c',
  '#3a2a1d',
  '#4f3222',
  '#2f3b2c',
  '#2c3448',
  '#4a2c38',
  '#3c2f4a',
];

function makeAvatarSvg(name, accent) {
  const initials = name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#141519"/>
        <stop offset="100%" stop-color="${accent}"/>
      </linearGradient>
    </defs>
    <rect width="256" height="256" rx="32" fill="url(#g)"/>
    <circle cx="128" cy="108" r="46" fill="#0e0f14" opacity="0.45"/>
    <text x="128" y="122" text-anchor="middle" fill="#fae066" font-family="sans-serif" font-size="38" font-weight="bold">${initials}</text>
    <text x="128" y="212" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-size="18" font-weight="600">${name}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

async function main() {
  const raw = await fs.readFile(SEED_PATH, 'utf8');
  const items = JSON.parse(raw);

  // Remove all existing personas & clear Redis persona caches
  await pgPool.query('DELETE FROM personas');
  const oldKeys = await redis.keys('persona:*');
  if (oldKeys.length > 0) {
    await redis.del(...oldKeys);
  }
  await redis.del('personas:active_list');

  for (let i = 0; i < items.length; i += 1) {
    const p = items[i];
    const fullName = [p.name, p.surname].filter(Boolean).join(' ').trim();
    const firstName = String(p.name || fullName).split(/\s+/)[0] || fullName;
    const slug = fullName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const accent = ACCENTS[i % ACCENTS.length];
    const languageStyle = p.language === 'English' ? 'English' : 'Hinglish';
    const personalityTags = Array.isArray(p.personality) ? p.personality : [];

    const findLocalFile = (prefix) => {
      for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
        const rel = `/uploads/personas/${slug}/${prefix}.${ext}`;
        if (existsSync(path.resolve(__dirname, '../public', rel.slice(1)))) {
          return rel;
        }
      }
      return null;
    };

    const detectedProfile = findLocalFile(`${slug}-profile`);
    const avatarUrl =
      (p.avatar_url && !String(p.avatar_url).startsWith('data:') ? p.avatar_url : null) ||
      detectedProfile ||
      makeAvatarSvg(fullName, accent);
    const faceRefUrl =
      (p.face_ref_url && !String(p.face_ref_url).startsWith('data:') ? p.face_ref_url : null) ||
      avatarUrl;

    let starterGallery = Array.isArray(p.starter_gallery) && p.starter_gallery.length > 0
      ? p.starter_gallery
      : [];
    if (starterGallery.length === 0) {
      const baseTags = personalityTags.map((t) => String(t).toLowerCase());
      const tags = [...new Set([...baseTags, 'selfie', 'photo', 'pic'])];
      for (let gIdx = 1; gIdx <= 12; gIdx += 1) {
        const galUrl = findLocalFile(`${slug}-gallery-${gIdx}`);
        if (galUrl) {
          starterGallery.push({
            url: galUrl,
            tags,
            label: `${firstName} • Photo ${gIdx}`,
            summary: `${firstName} portrait ${gIdx}`,
          });
        }
      }
    }

    await upsertPersona({
      id: p.id,
      name: fullName,
      age: Number(p.age) >= 18 ? Number(p.age) : 24,
      language_style: languageStyle,
      personality_tags: personalityTags,
      coins_per_msg: 2,
      coins_per_image: 15,
      avatar_url: avatarUrl,
      face_ref_url: faceRefUrl,
      visual_dna: p.appearance || p.bio || fullName,
      bio: p.bio || '',
      gender: p.gender || 'female',
      greeting: p.greeting || '',
      system_prompt: p.prompt || `You are ${fullName}.`,
      starter_gallery: starterGallery,
      is_online: true,
      is_active: p.is_active !== false,
      sort_order: i + 1,
    });
  }

  console.log(`Replaced existing personas and seeded ${items.length} new personas.`);
  await Promise.all([pgPool.end(), redis.quit(), pubClient.quit(), subClient.quit()]);
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
