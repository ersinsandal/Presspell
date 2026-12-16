import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);
const compose = ['compose', '--project-directory', root];
const image = 'postgres:17.6-bookworm';
const dbUser = 'presspell';
const snapshotQuery = `SELECT json_build_object(
  'migrations', (SELECT coalesce(json_agg(migration_name ORDER BY migration_name), '[]') FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
  'articles', (SELECT count(*) FROM "Article"),
  'jobs', (SELECT count(*) FROM "PublishJob"),
  'assets', (SELECT coalesce(json_agg(json_build_object('path', "storageKey", 'sha256', sha256, 'bytes', bytes) ORDER BY "storageKey"), '[]') FROM "MediaAsset")
)`;
const psql = ['psql', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', dbUser];

async function docker(args) {
  const { stdout } = await run('docker', args, { cwd: root, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

async function dockerStream(args, path, direction) {
  const child = spawn('docker', args, {
    cwd: root,
    windowsHide: true,
    stdio: direction === 'out' ? ['ignore', 'pipe', 'inherit'] : ['pipe', 'ignore', 'inherit'],
  });
  const finished = new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolveExit() : reject(new Error(`Docker işlem kodu: ${code}`)));
  });
  await Promise.all([
    finished,
    direction === 'out'
      ? pipeline(child.stdout, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
      : pipeline(createReadStream(path), child.stdin),
  ]);
}

async function hashFile(path) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error('Yedekte normal bir dosya bekleniyordu.');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return { sha256: digest.digest('hex'), bytes: info.size };
}

async function mediaManifest(directory, prefix = '') {
  const info = await lstat(directory);
  if (!info.isDirectory()) throw new Error('Medya dizini geçersiz.');
  const files = [];
  for (const name of (await readdir(directory)).sort()) {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}$/.test(name)) throw new Error('Desteklenmeyen medya dosyası adı.');
    const file = join(directory, name);
    const path = prefix ? `${prefix}/${name}` : name;
    if ((await lstat(file)).isDirectory()) files.push(...await mediaManifest(file, path));
    else files.push({ path, ...await hashFile(file) });
  }
  return files;
}

function sameFile(actual, expected) {
  return Boolean(actual && actual.sha256 === expected.sha256 && actual.bytes === expected.bytes);
}

function matchAssets(database, media) {
  const byPath = new Map(media.map(file => [file.path, file]));
  for (const asset of database.assets) {
    if (!sameFile(byPath.get(asset.path), asset)) throw new Error('Veritabanındaki bir medya kaydı ile dosya özeti eşleşmiyor.');
  }
}

async function backup(directory) {
  const running = (await docker([...compose, 'ps', '--status', 'running', '--services'])).split(/\r?\n/);
  if (!running.includes('db')) throw new Error('Compose PostgreSQL çalışmıyor.');
  const writers = ['web', 'worker'].filter(service => running.includes(service));
  const services = (await docker([...compose, 'ps', '--all', '--services'])).split(/\r?\n/);
  const mediaService = services.includes('worker') ? 'worker' : services.includes('web') ? 'web' : null;
  if (!mediaService) throw new Error('Medya volume bağlı bir web veya worker konteyneri bulunamadı.');
  const parent = resolve(directory);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const lock = join(parent, '.presspell-backup-running');
  await mkdir(lock, { mode: 0o700 });
  const stamp = new Date().toISOString().slice(0, 10);
  const name = `presspell-${stamp}-${randomUUID()}`;
  const staging = join(parent, `.${name}.partial`);
  const result = join(parent, name);
  try {
    await mkdir(staging, { mode: 0o700 });
    const mediaDirectory = join(staging, 'media');
    await mkdir(mediaDirectory, { mode: 0o700 });
    const dump = join(staging, 'database.dump');
    let database;
    try {
      if (writers.length) {
        console.log('Tutarlı yedek için çalışan web ve worker servisleri geçici olarak durduruluyor.');
        await docker([...compose, 'stop', '--timeout', '180', ...writers]);
      }
      database = JSON.parse(await docker([...compose, 'exec', '-T', 'db', ...psql, '-d', 'presspell', '-c', snapshotQuery]));
      await dockerStream([...compose, 'exec', '-T', 'db', 'pg_dump', '-U', dbUser, '-d', 'presspell', '-Fc', '--no-owner', '--no-privileges'], dump, 'out');
      await docker([...compose, 'cp', `${mediaService}:/app/data/media/.`, mediaDirectory]);
    } finally {
      if (writers.length) await docker([...compose, 'start', ...writers]);
    }
    const media = await mediaManifest(mediaDirectory);
    matchAssets(database, media);
    const manifest = { format: 1, createdAt: new Date().toISOString(), database, dump: await hashFile(dump), media };
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(staging, result);
    console.log(`Yedek doğrulandı: ${result}`);
  } finally {
    await rmdir(lock);
  }
}

async function verify(directory) {
  const folder = resolve(directory);
  const metadata = join(folder, 'manifest.json');
  const info = await lstat(metadata);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Yedek manifesti geçersiz.');
  const manifest = JSON.parse(await readFile(metadata, 'utf8'));
  if (manifest.format !== 1 || !Array.isArray(manifest.media) || !Array.isArray(manifest.database?.assets) || !manifest.dump) throw new Error('Yedek manifesti geçersiz.');
  const dump = join(folder, 'database.dump');
  if (!sameFile(await hashFile(dump), manifest.dump)) throw new Error('Veritabanı yedeğinin özeti eşleşmiyor.');
  const files = await mediaManifest(join(folder, 'media'));
  const expected = new Map(manifest.media.map(file => [file.path, file]));
  if (files.length !== expected.size || files.some(file => !expected.has(file.path) || !sameFile(file, expected.get(file.path)))) throw new Error('Yedekteki medya dosyaları eksik veya değişmiş.');
  matchAssets(manifest.database, files);
  return { dump, manifest };
}

async function restoreTest(directory) {
  const { dump, manifest } = await verify(directory);
  const name = `presspell-restore-${randomUUID()}`;
  const database = 'presspell_restore';
  // The archive runs on a disposable, network-isolated server with no host mounts.
  await docker(['run', '--detach', '--rm', '--network', 'none', '--name', name, '--tmpfs', '/var/lib/postgresql/data:rw,size=1g', '-e', `POSTGRES_USER=${dbUser}`, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', `POSTGRES_DB=${database}`, image]);
  try {
    let ready = false;
    for (let attempt = 0; attempt < 30 && !ready; attempt++) {
      try { await docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', dbUser, '-d', database]); ready = true; }
      catch { await new Promise(wait => setTimeout(wait, 1000)); }
    }
    if (!ready) throw new Error('İzole geri yükleme veritabanı başlatılamadı.');
    await dockerStream(['exec', '-i', name, 'pg_restore', '-U', dbUser, '-d', database, '--exit-on-error', '--no-owner', '--no-privileges', '--single-transaction'], dump, 'in');
    const restored = JSON.parse(await docker(['exec', name, ...psql, '-d', database, '-c', snapshotQuery]));
    if (JSON.stringify(restored) !== JSON.stringify(manifest.database)) throw new Error('Geri yüklenen şema, sayımlar veya medya kayıtları yedekle eşleşmiyor.');
    await docker(['exec', name, ...psql, '-d', database, '-c', 'UPDATE "Workspace" SET "liveEnabled" = false, "masterPaused" = true;']);
    console.log(`İzole geri yükleme geçti. Haber: ${restored.articles}, iş: ${restored.jobs}, medya: ${restored.assets.length}.`);
  } finally {
    await docker(['stop', name]);
  }
}

const backupName = /^presspell-(\d{4}-\d{2}-\d{2})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const samePath = (a, b) => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** A caller must name an existing directory; neither the root nor its ancestors may be links. */
async function retentionRoot(directory) {
  if (!directory) throw new Error('Saklama işlemi için açık bir yedek kök dizini gereklidir.');
  const absolute = resolve(directory);
  const info = await lstat(absolute);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(absolute, await realpath(absolute))) throw new Error('Yedek kökü gerçek bir dizin olmalı; sembolik bağlantı veya junction kullanılamaz.');
  return absolute;
}

function weekKey(dateText) {
  const day = new Date(`${dateText}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

async function inventory(path, prefix = '') {
  const entries = [];
  for (const name of (await readdir(path)).sort()) {
    const relative = prefix ? `${prefix}/${name}` : name; const full = join(path, name); const info = await lstat(full);
    if (info.isSymbolicLink() || !samePath(full, await realpath(full))) throw new Error('LINK_OR_PATH');
    if (info.isDirectory()) { entries.push(`D:${relative}`); entries.push(...await inventory(full, relative)); }
    else if (info.isFile()) entries.push(`F:${relative}`);
    else throw new Error('UNSUPPORTED_FILE');
  }
  return entries;
}

async function recognizeBackup(parent, name, now) {
  const match = backupName.exec(name);
  if (!match) throw new Error('NAME');
  const path = resolve(parent, name);
  if (!samePath(dirname(path), parent)) throw new Error('PATH');
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(path, await realpath(path))) throw new Error('LINK_OR_PATH');
  const top = (await readdir(path)).sort();
  if (JSON.stringify(top) !== JSON.stringify(['database.dump', 'manifest.json', 'media'])) throw new Error('UNEXPECTED_FILES');
  const { dump, manifest } = await verify(path);
  const created = new Date(manifest.createdAt);
  if (typeof manifest.createdAt !== 'string' || !Number.isFinite(created.getTime()) || created.toISOString() !== manifest.createdAt || manifest.createdAt.slice(0, 10) !== match[1] || created.getTime() > now.getTime()) throw new Error('DATE');
  const handle = await open(dump, 'r');
  try { const header = Buffer.alloc(5); const { bytesRead } = await handle.read(header, 0, 5, 0); if (bytesRead !== 5 || header.toString('ascii') !== 'PGDMP') throw new Error('DUMP_FORMAT'); }
  finally { await handle.close(); }
  return { name, date: match[1], createdAt: manifest.createdAt, manifestHash: (await hashFile(join(path, 'manifest.json'))).sha256, entries: await inventory(path) };
}

/** Verify before planning: seven most recent distinct days plus four older distinct ISO weeks. */
async function retentionPlan(parent, now = new Date()) {
  const candidates = []; const ignored = [];
  for (const name of await readdir(parent)) {
    if (!backupName.test(name)) continue;
    try { candidates.push(await recognizeBackup(parent, name, now)); }
    catch { ignored.push({ name, reason: 'Doğrulanamadı veya beklenmeyen dosya/bağlantı içeriyor; korunuyor.' }); }
  }
  candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name));
  const keep = new Set(); const days = new Set();
  for (const candidate of candidates) if (days.size < 7 && !days.has(candidate.date)) { days.add(candidate.date); keep.add(candidate.name); }
  const coveredWeeks = new Set([...days].map(weekKey)); const weeklyWeeks = new Set();
  for (const candidate of candidates) {
    const week = weekKey(candidate.date);
    if (weeklyWeeks.size < 4 && !coveredWeeks.has(week) && !weeklyWeeks.has(week)) { weeklyWeeks.add(week); keep.add(candidate.name); }
  }
  return { keep: candidates.filter(item => keep.has(item.name)), remove: candidates.filter(item => !keep.has(item.name)), ignored };
}

/** No recursive rm: every entry is checked again and only regular files/directories are removed. */
async function removeVerifiedTree(path, parent, expectedEntries, expectedHashes, prefix = '') {
  const actual = await realpath(path);
  if (!samePath(path, actual) || !actual.toLowerCase().startsWith((parent + sep).toLowerCase())) throw new Error('Yedek yolu kök dizin dışına çıkıyor.');
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Yedek dizini değişti.');
  for (const name of await readdir(path)) {
    const entry = join(path, name); const relative = prefix ? `${prefix}/${name}` : name; const child = await lstat(entry);
    if (child.isSymbolicLink()) throw new Error('Yedekte sembolik bağlantı bulundu.');
    if (child.isDirectory()) {
      if (!expectedEntries.has(`D:${relative}`)) throw new Error('Yedekte yeni bir dizin bulundu; temizlik durduruldu.');
      await removeVerifiedTree(entry, parent, expectedEntries, expectedHashes, relative);
    }
    else if (child.isFile()) {
      if (!expectedEntries.has(`F:${relative}`) || !samePath(entry, await realpath(entry)) || (await hashFile(entry)).sha256 !== expectedHashes.get(relative)) throw new Error('Yedek dosyası değişti; temizlik durduruldu.');
      await unlink(entry);
    } else throw new Error('Yedekte desteklenmeyen dosya türü bulundu.');
  }
  await rmdir(path);
}

async function retention(directory, prune = false) {
  const parent = await retentionRoot(directory);
  const lock = join(parent, '.presspell-backup-running');
  if (prune) await mkdir(lock, { mode: 0o700 });
  try {
    const plan = await retentionPlan(parent);
    const deleted = [];
    if (prune) for (const item of plan.remove) {
      if (!samePath(parent, await realpath(parent))) throw new Error('Yedek kökü değişti; temizlik durduruldu.');
      const original = join(parent, item.name);
      // Recheck immediately before the atomic same-directory rename.
      const checked = await recognizeBackup(parent, item.name, new Date());
      if (checked.manifestHash !== item.manifestHash || JSON.stringify(checked.entries) !== JSON.stringify(item.entries)) throw new Error('Yedek planlama sonrasında değişti; temizlik durduruldu.');
      const quarantine = join(parent, `.presspell-prune-${randomUUID()}`);
      await rename(original, quarantine);
      try {
        if (!samePath(quarantine, await realpath(quarantine))) throw new Error('Yedek yolu değişti.');
        const { manifest } = await verify(quarantine);
        if ((await hashFile(join(quarantine, 'manifest.json'))).sha256 !== item.manifestHash) throw new Error('Yedek içeriği değişti.');
        if (JSON.stringify(await inventory(quarantine)) !== JSON.stringify(item.entries)) throw new Error('Yedek içeriği değişti.');
        const expectedHashes = new Map([['manifest.json', item.manifestHash], ['database.dump', manifest.dump.sha256], ...manifest.media.map(file => [`media/${file.path}`, file.sha256])]);
        await removeVerifiedTree(quarantine, parent, new Set(item.entries), expectedHashes);
        deleted.push(item.name);
      } catch (error) {
        // Preserve the quarantine if restoration is impossible; never delete it recursively.
        await rename(quarantine, original).catch(() => undefined);
        throw error;
      }
    }
    console.log(JSON.stringify({ mode: prune ? 'prune' : 'plan', kept: plan.keep.map(item => item.name), candidates: plan.remove.map(item => item.name), ignored: plan.ignored, deleted }, null, 2));
  } finally { if (prune) await rmdir(lock); }
}

async function daily(directory, prune) {
  const parent = await retentionRoot(directory);
  const plan = await retentionPlan(parent);
  const today = new Date().toISOString().slice(0, 10);
  if ([...plan.keep, ...plan.remove].some(item => item.date === today)) console.log('Bugün için doğrulanmış yedek zaten var.');
  else await backup(parent);
  await retention(parent, prune);
}

const [action, directory, ...extra] = process.argv.slice(2);
const prune = extra.length === 1 && extra[0] === '--prune';
const retentionAction = action === 'retention' || action === 'daily';
if (!['create', 'verify', 'restore-test', 'retention', 'daily'].includes(action) || (action !== 'create' && !directory) || (retentionAction ? extra.length > 0 && !prune : extra.length > 0) || directory?.startsWith('--')) {
  console.error('Kullanım: node scripts/backup.mjs create [dizin] | verify <yedek> | restore-test <yedek> | retention <yedek-kökü> [--prune] | daily <yedek-kökü> [--prune]');
  process.exitCode = 1;
} else {
  try {
    if (action === 'create') await backup(directory || join(root, 'backups'));
    if (action === 'verify') { await verify(directory); console.log('Yedek dosyalarının özetleri doğrulandı.'); }
    if (action === 'restore-test') await restoreTest(directory);
    if (action === 'retention') await retention(directory, prune);
    if (action === 'daily') await daily(directory, prune);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
