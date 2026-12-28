// Export dát administrácie z NAS pre presun na webhosting s MySQL / MariaDB.
// Dáta na NAS iba číta, nič nemení – administrácia aj zariadenia môžu ďalej bežať z NAS.
//
// V kontajneri administrácie (Container Manager → Kontajner → tvdisplay-admin → Podrobnosti → Terminál → Vytvoriť, príkaz sh):
//   node server/export-hosting.js
// Výsledok je v /data/export-hosting, na NAS teda v priečinku admin-data/export-hosting:
//   laudate.sql        – tabuľky a dáta (import cez phpMyAdmin na hostingu)
//   media/<kostol>/…   – obrázky, prezentácie a nahrávky sprievodu (nahrať cez FTP)
//   NAVOD.txt          – postup a prehľad, čo sa exportovalo
//
// Voľby: --data=/data  --churches=/churches  --out=/data/export-hosting  --share=tvdisplay
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CATEGORY_NAMES, categoryOrder, jksCategory } from './jksCategories.js';
import { countPdfPages } from './presentations.js';
import { cleanFeatures } from './features.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([\w-]+)=(.*)$/.exec(a);
  return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true];
}));
const dataDir = path.resolve(args.data || process.env.ADMIN_DATA_DIR || '/data');
const churchesDir = path.resolve(args.churches || process.env.ADMIN_CHURCHES_DIR || path.join(dataDir, 'churches'));
const shareName = String(args.share || process.env.ADMIN_SHARE_NAME || 'tvdisplay').replace(/^\/+|\/+$/g, '');
const outDir = path.resolve(args.out || path.join(dataDir, 'export-hosting'));

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const DATA_URL_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const OWN_CATEGORY = { id: 'vlastne', name: 'Vlastné' };
const warnings = [];
const warn = (msg) => { warnings.push(msg); console.warn(`⚠️  ${msg}`); };

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const visible = (name) => !/^[.@#]/.test(name);
const shortHash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
const slug = (text) => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'kategoria';
// "143 Názov.txt" -> { number: '143', title: 'Názov' } (rovnako ako na zariadeniach)
function parseTextName(fileName) {
  const stem = fileName.replace(/\.[^.]+$/, '').trim();
  const match = /^(\d{1,3})(?:\.\s*|\s+-\s+|\s+)(.+)$/.exec(stem);
  return match ? { number: match[1], title: match[2].trim() } : { title: stem };
}

// --- SQL -------------------------------------------------------------------

function sqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/[\0\n\r\x1a'"\\]/g, (c) => ({ '\0': '\\0', '\n': '\\n', '\r': '\\r', '\x1a': '\\Z' }[c] || `\\${c}`))}'`;
}

// INSERT po dávkach do ~400 kB (bežný limit max_allowed_packet na hostingu je 1 MB a viac)
function inserts(table, columns, rows) {
  const out = [];
  let batch = [];
  let size = 0;
  const flush = () => {
    if (batch.length) out.push(`INSERT INTO \`${table}\` (${columns.map((c) => `\`${c}\``).join(', ')}) VALUES\n${batch.join(',\n')};`);
    batch = [];
    size = 0;
  };
  for (const row of rows) {
    const line = `(${columns.map((c) => sqlValue(row[c])).join(', ')})`;
    if (size + line.length > 400_000) flush();
    batch.push(line);
    size += line.length;
  }
  flush();
  return out.join('\n');
}

const SCHEMA = `
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS \`media\`, \`images\`, \`songs\`, \`categories\`, \`users\`, \`churches\`;

-- Kostoly; features = zapnuté funkcie zariadení (JSON ako features.json), NULL = predvolené
CREATE TABLE \`churches\` (
  \`id\` VARCHAR(60) NOT NULL,
  \`name\` VARCHAR(200) NOT NULL,
  \`features\` TEXT NULL,
  \`position\` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Používatelia administrácie; heslá sú hash scrypt ("scrypt$soľ$hash", N=16384, r=8, p=1, 64 B)
CREATE TABLE \`users\` (
  \`id\` VARCHAR(40) NOT NULL,
  \`username\` VARCHAR(100) NOT NULL,
  \`password_hash\` VARCHAR(255) NOT NULL,
  \`role\` ENUM('admin','editor') NOT NULL DEFAULT 'editor',
  \`church_id\` VARCHAR(60) NULL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`username\` (\`username\`),
  KEY \`church_id\` (\`church_id\`),
  CONSTRAINT \`users_church\` FOREIGN KEY (\`church_id\`) REFERENCES \`churches\` (\`id\`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE \`categories\` (
  \`church_id\` VARCHAR(60) NOT NULL,
  \`id\` VARCHAR(60) NOT NULL,
  \`name\` VARCHAR(200) NOT NULL,
  \`position\` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (\`church_id\`, \`id\`),
  CONSTRAINT \`categories_church\` FOREIGN KEY (\`church_id\`) REFERENCES \`churches\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Piesne a texty (type='text') aj prezentácie (type='pdf'), ako songs.json
-- *_file = názov súboru v media/<kostol>/; from_file = pôvodne súbor v priečinku texty/ alebo prezentacie/
-- extra = ostatné polia položky (JSON), aby sa nič nestratilo
CREATE TABLE \`songs\` (
  \`church_id\` VARCHAR(60) NOT NULL,
  \`id\` VARCHAR(60) NOT NULL,
  \`type\` ENUM('text','pdf') NOT NULL DEFAULT 'text',
  \`number\` VARCHAR(20) NULL,
  \`title\` VARCHAR(300) NOT NULL,
  \`category\` VARCHAR(60) NULL,
  \`lyrics\` MEDIUMTEXT NULL,
  \`pdf_file\` VARCHAR(200) NULL,
  \`page_count\` INT NULL,
  \`audio_file\` VARCHAR(200) NULL,
  \`audio_starts\` TEXT NULL,
  \`from_file\` TINYINT(1) NOT NULL DEFAULT 0,
  \`position\` INT NOT NULL DEFAULT 0,
  \`extra\` TEXT NULL,
  PRIMARY KEY (\`church_id\`, \`id\`),
  KEY \`church_number\` (\`church_id\`, \`number\`),
  KEY \`church_category\` (\`church_id\`, \`category\`),
  FULLTEXT KEY \`search\` (\`title\`, \`lyrics\`),
  CONSTRAINT \`songs_church\` FOREIGN KEY (\`church_id\`) REFERENCES \`churches\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE \`images\` (
  \`church_id\` VARCHAR(60) NOT NULL,
  \`id\` VARCHAR(60) NOT NULL,
  \`title\` VARCHAR(300) NOT NULL,
  \`image_file\` VARCHAR(200) NULL,
  \`from_file\` TINYINT(1) NOT NULL DEFAULT 0,
  \`position\` INT NOT NULL DEFAULT 0,
  \`extra\` TEXT NULL,
  PRIMARY KEY (\`church_id\`, \`id\`),
  CONSTRAINT \`images_church\` FOREIGN KEY (\`church_id\`) REFERENCES \`churches\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Súbory v media/<kostol>/ na kontrolu po nahratí cez FTP
CREATE TABLE \`media\` (
  \`church_id\` VARCHAR(60) NOT NULL,
  \`name\` VARCHAR(200) NOT NULL,
  \`size\` BIGINT NOT NULL,
  \`sha256\` CHAR(64) NOT NULL,
  PRIMARY KEY (\`church_id\`, \`name\`),
  CONSTRAINT \`media_church\` FOREIGN KEY (\`church_id\`) REFERENCES \`churches\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

// --- Zber dát ---------------------------------------------------------------

function listChurches() {
  const listed = readJson(path.join(dataDir, 'churches.json'), []);
  const folders = isDir(churchesDir)
    ? fs.readdirSync(churchesDir, { withFileTypes: true }).filter((d) => d.isDirectory() && visible(d.name)).map((d) => d.name)
    : [];
  return [
    ...listed.filter((c) => folders.includes(c.id)),
    ...folders.filter((f) => !listed.some((c) => c.id === f)).map((f) => ({ id: f, name: f })),
  ];
}

async function exportChurch(church, position, rows) {
  const dir = path.join(churchesDir, church.id);
  const mediaOut = path.join(outDir, 'media', church.id);
  fs.mkdirSync(mediaOut, { recursive: true });
  const copied = new Map(); // názov -> { size, sha256 }

  const saveMedia = (name, buffer) => {
    fs.writeFileSync(path.join(mediaOut, name), buffer);
    copied.set(name, { size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex') });
    return name;
  };
  // Odkaz "media/x" (administrácia) alebo "/nas-media/x" (zariadenie) -> skopírovaný súbor x
  const mediaLink = (link, what) => {
    if (typeof link !== 'string' || !link) return null;
    if (link.startsWith('data:')) {
      const m = /^data:([a-z0-9.+/-]+);base64,(.*)$/is.exec(link);
      const ext = m && DATA_URL_EXT[m[1].toLowerCase()];
      if (!ext) { warn(`${church.id}: ${what} má nepodporovaný vložený obrázok – vynechaný`); return null; }
      const buffer = Buffer.from(m[2], 'base64');
      return saveMedia(`${shortHash(m[2])}${ext}`, buffer);
    }
    const m = /^(?:media\/|\/nas-media\/)([^/]+)$/.exec(link);
    if (!m) { warn(`${church.id}: ${what} odkazuje na ${link.slice(0, 80)} – mimo priečinka media, ponechaný odkaz v extra`); return null; }
    const name = decodeURIComponent(m[1]);
    if (copied.has(name)) return name;
    const src = path.join(dir, 'media', name);
    if (!fs.existsSync(src)) { warn(`${church.id}: chýba súbor media/${name} (${what})`); return name; }
    return saveMedia(name, fs.readFileSync(src));
  };
  const extraOf = (item, known) => {
    const rest = Object.fromEntries(Object.entries(item).filter(([k]) => !known.includes(k)));
    return Object.keys(rest).length ? JSON.stringify(rest) : null;
  };

  const features = readJson(path.join(dir, 'features.json'), null);
  rows.churches.push({
    id: church.id,
    name: church.name || church.id,
    features: features && typeof features === 'object' && !Array.isArray(features) ? JSON.stringify(cleanFeatures(features)) : null,
    position,
  });

  // Kategórie: categories.json + tie, ktoré používajú piesne
  const categories = readJson(path.join(dir, 'categories.json'), []).filter((c) => c && c.id);
  const known = categories.length; // poradie z administrácie ostáva, chýbajúce sa doplnia v poradí spevníka
  const addCategory = (id, name) => {
    if (id && !categories.some((c) => c.id === id)) categories.push({ id, name: name || CATEGORY_NAMES[id] || id });
  };
  const sortMissing = () => categories.splice(known, Infinity, ...categories.slice(known).sort((a, b) => categoryOrder(a.id) - categoryOrder(b.id)));

  // Piesne a prezentácie zo songs.json
  const songs = readJson(path.join(dir, 'songs.json'), []);
  const SONG_KEYS = ['id', 'type', 'number', 'title', 'category', 'lyrics', 'pdfUrl', 'pageCount', 'audioUrl', 'audioStarts', 'fromFile'];
  const seen = new Set();
  let pos = 0;
  for (const s of songs) {
    if (!s || !s.id || seen.has(s.id)) continue;
    seen.add(s.id);
    const isPdf = s.type === 'pdf';
    rows.songs.push({
      church_id: church.id,
      id: String(s.id),
      type: isPdf ? 'pdf' : 'text',
      number: s.number != null && s.number !== '' ? String(s.number) : null,
      title: String(s.title || s.id),
      category: isPdf ? null : s.category || null,
      lyrics: isPdf ? null : s.lyrics ?? '',
      pdf_file: isPdf ? mediaLink(s.pdfUrl, `prezentácia „${s.title}“`) : null,
      page_count: Number.isFinite(s.pageCount) ? s.pageCount : null,
      audio_file: s.audioUrl ? mediaLink(s.audioUrl, `sprievod „${s.title}“`) : null,
      audio_starts: Array.isArray(s.audioStarts) ? JSON.stringify(s.audioStarts) : null,
      from_file: 0,
      position: pos++,
      extra: extraOf(s, SONG_KEYS),
    });
    if (!isPdf) addCategory(s.category);
  }

  // Texty vložené ako súbory: texty/*.txt a texty/<kategória>/*.txt
  const textsDir = path.join(dir, 'texty');
  const textFiles = [];
  if (isDir(textsDir)) {
    for (const entry of fs.readdirSync(textsDir, { withFileTypes: true }).filter((d) => visible(d.name))) {
      if (entry.isDirectory()) {
        for (const inner of fs.readdirSync(path.join(textsDir, entry.name)).filter(visible)) {
          textFiles.push({ category: entry.name, name: inner, file: path.join(textsDir, entry.name, inner), rel: `texty/${entry.name}/${inner}` });
        }
      } else {
        textFiles.push({ category: null, name: entry.name, file: path.join(textsDir, entry.name), rel: `texty/${entry.name}` });
      }
    }
  }
  for (const t of textFiles) {
    if (path.extname(t.name).toLowerCase() !== '.txt') continue;
    // rovnaké id ako na zariadení (podľa cesty v zdieľanom priečinku), aby poradia piesní sedeli
    const id = `nas-${shortHash(`/${shareName}/${church.id}/${t.rel}`)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const lyrics = fs.readFileSync(t.file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    const { number, title } = parseTextName(t.name);
    const category = t.category ? slug(t.category) : jksCategory(number) || OWN_CATEGORY.id;
    addCategory(category, t.category || (category === OWN_CATEGORY.id ? OWN_CATEGORY.name : null));
    rows.songs.push({
      church_id: church.id, id, type: 'text', number: number || null, title, category, lyrics,
      pdf_file: null, page_count: null, audio_file: null, audio_starts: null, from_file: 1, position: pos++, extra: null,
    });
  }

  // Prezentácie vložené ako súbory: prezentacie/*.pdf
  const presDir = path.join(dir, 'prezentacie');
  if (isDir(presDir)) {
    for (const name of fs.readdirSync(presDir).filter(visible)) {
      const ext = path.extname(name).toLowerCase();
      if (ext !== '.pdf') {
        if (ext) warn(`${church.id}: prezentacie/${name} nie je PDF – vynechaná (ulož ju ako PDF)`);
        continue;
      }
      const buffer = fs.readFileSync(path.join(presDir, name));
      let pageCount = null;
      try { pageCount = await countPdfPages(buffer); } catch { warn(`${church.id}: prezentacie/${name} – nepodarilo sa zistiť počet strán`); }
      rows.songs.push({
        church_id: church.id, id: `nas-${shortHash(`/${shareName}/${church.id}/prezentacie/${name}`)}`, type: 'pdf', number: null,
        title: name.replace(/\.[^.]+$/, ''), category: null, lyrics: null,
        pdf_file: saveMedia(`f-${shortHash(`prezentacie/${name}`)}.pdf`, buffer), page_count: pageCount,
        audio_file: null, audio_starts: null, from_file: 1, position: pos++, extra: null,
      });
    }
  }

  // Obrázky z images.json a z priečinka obrazky/
  const IMAGE_KEYS = ['id', 'title', 'imageUrl', 'fromFile'];
  let imgPos = 0;
  for (const img of readJson(path.join(dir, 'images.json'), [])) {
    if (!img || !img.id) continue;
    const file = mediaLink(img.imageUrl, `obrázok „${img.title}“`);
    rows.images.push({
      church_id: church.id, id: String(img.id), title: String(img.title || img.id), image_file: file, from_file: 0,
      position: imgPos++, extra: extraOf(img, file || !img.imageUrl ? IMAGE_KEYS : IMAGE_KEYS.filter((k) => k !== 'imageUrl')),
    });
  }
  const imgDir = path.join(dir, 'obrazky');
  if (isDir(imgDir)) {
    for (const name of fs.readdirSync(imgDir).filter(visible)) {
      const ext = path.extname(name).toLowerCase();
      if (!IMAGE_EXT.has(ext)) continue;
      rows.images.push({
        church_id: church.id, id: `nas-${shortHash(`/${shareName}/${church.id}/obrazky/${name}`)}`, title: name.replace(/\.[^.]+$/, ''),
        image_file: saveMedia(`f-${shortHash(`obrazky/${name}`)}${ext === '.jpeg' ? '.jpg' : ext}`, fs.readFileSync(path.join(imgDir, name))),
        from_file: 1, position: imgPos++, extra: null,
      });
    }
  }

  sortMissing();
  categories.forEach((c, i) => rows.categories.push({ church_id: church.id, id: c.id, name: c.name || c.id, position: i }));
  for (const [name, info] of copied) rows.media.push({ church_id: church.id, name, ...info });

  return {
    id: church.id,
    name: church.name || church.id,
    songs: rows.songs.filter((s) => s.church_id === church.id && s.type === 'text').length,
    pdfs: rows.songs.filter((s) => s.church_id === church.id && s.type === 'pdf').length,
    images: rows.images.filter((i) => i.church_id === church.id).length,
    media: copied.size,
    bytes: [...copied.values()].reduce((sum, m) => sum + m.size, 0),
  };
}

// --- Beh --------------------------------------------------------------------

const churches = listChurches();
if (!churches.length) {
  console.error(`Nenašiel som žiadny kostol v ${churchesDir}. Použi --churches=/cesta/k/tvdisplay`);
  process.exit(1);
}
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const rows = { churches: [], users: [], categories: [], songs: [], images: [], media: [] };
const summary = [];
for (const [i, church] of churches.entries()) {
  console.log(`⛪ ${church.name || church.id}…`);
  summary.push(await exportChurch(church, i, rows));
}
const churchIds = new Set(rows.churches.map((c) => c.id));
for (const u of readJson(path.join(dataDir, 'users.json'), [])) {
  if (!u?.id || !u.username) continue;
  const churchId = u.churchId && churchIds.has(u.churchId) ? u.churchId : null;
  if (u.churchId && !churchId) warn(`používateľ ${u.username}: kostol ${u.churchId} neexistuje`);
  rows.users.push({ id: u.id, username: u.username, password_hash: u.passwordHash || '', role: u.role === 'admin' ? 'admin' : 'editor', church_id: churchId });
}

const sql = [
  `-- Laudate – export z NAS pre webhosting (MySQL 5.7+ / MariaDB 10.3+), ${new Date().toISOString()}`,
  '-- Import: phpMyAdmin → vyber databázu → Import → laudate.sql (kódovanie utf-8).',
  '-- Pozor: tabuľky churches, users, categories, songs, images a media sa vytvoria nanovo.',
  SCHEMA,
  inserts('churches', ['id', 'name', 'features', 'position'], rows.churches),
  inserts('users', ['id', 'username', 'password_hash', 'role', 'church_id'], rows.users),
  inserts('categories', ['church_id', 'id', 'name', 'position'], rows.categories),
  inserts('songs', ['church_id', 'id', 'type', 'number', 'title', 'category', 'lyrics', 'pdf_file', 'page_count', 'audio_file', 'audio_starts', 'from_file', 'position', 'extra'], rows.songs),
  inserts('images', ['church_id', 'id', 'title', 'image_file', 'from_file', 'position', 'extra'], rows.images),
  inserts('media', ['church_id', 'name', 'size', 'sha256'], rows.media),
  'SET FOREIGN_KEY_CHECKS = 1;',
  '',
].filter(Boolean).join('\n\n');
fs.writeFileSync(path.join(outDir, 'laudate.sql'), sql);

const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const totalBytes = summary.reduce((s, c) => s + c.bytes, 0);
const navod = `LAUDATE – PRESUN Z NAS NA WEBHOSTING
Vytvorené: ${new Date().toLocaleString('sk-SK')}

Dáta na NAS sa exportom nezmenili. Administrácia aj zariadenia v kostoloch môžu ďalej bežať z NAS.

ČO JE V PRIEČINKU
  laudate.sql      databáza (${mb(Buffer.byteLength(sql))})
  media/<kostol>/  obrázky, prezentácie a nahrávky (${mb(totalBytes)})

PREHĽAD
${summary.map((c) => `  ${c.name} (${c.id}): ${c.songs} piesní a textov, ${c.pdfs} prezentácií, ${c.images} obrázkov, ${c.media} súborov (${mb(c.bytes)})`).join('\n')}
  Používatelia: ${rows.users.length} (${rows.users.filter((u) => u.role === 'admin').length} administrátor/i)

POSTUP NA HOSTINGU (napr. Websupport)
  1. V správe hostingu vytvor novú databázu MySQL/MariaDB (kódovanie utf8mb4), oddelenú od Drupalu.
  2. Otvor phpMyAdmin → vyber túto databázu → Import → súbor laudate.sql → Vykonať.
     Ak phpMyAdmin hlási príliš veľký súbor, zabaľ laudate.sql do ZIP a nahraj ZIP.
  3. Priečinok media/ nahraj cez FTP na hosting, mimo priečinka stránky Drupalu
     (napr. vedľa www/ ako laudate-media/), aby sa súbory nedali stiahnuť priamo cez web.
  4. Kontrola: tabuľka media obsahuje každý súbor s veľkosťou a odtlačkom SHA-256.

POZNÁMKY
  - Heslá používateľov sú uložené ako hash (scrypt), nie ako text. Prihlásenie na hostingu bude fungovať,
    až keď tam pobeží administrácia, ktorá vie tento hash overiť.
  - Piesne zo súborov (texty/, prezentacie/, obrazky/) sú v databáze s from_file = 1.
  - Export môžeš spustiť znova kedykoľvek; priečinok export-hosting sa vždy vytvorí nanovo.
${warnings.length ? `\nUPOZORNENIA (${warnings.length})\n${warnings.map((w) => `  - ${w}`).join('\n')}\n` : ''}`;
fs.writeFileSync(path.join(outDir, 'NAVOD.txt'), navod);

console.log(`\n✅ Hotovo: ${outDir}`);
console.log(navod.split('PREHĽAD')[1].split('POSTUP')[0].trimEnd());
if (warnings.length) console.log(`\n⚠️  Upozornení: ${warnings.length} (pozri NAVOD.txt)`);
