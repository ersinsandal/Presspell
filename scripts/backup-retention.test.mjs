import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./backup.mjs', import.meta.url));
const digest = data => createHash('sha256').update(data).digest('hex');
const invoke = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });

async function fixture(parent, dayOffset, suffix = randomUUID()) {
  const date = new Date(Date.now() - dayOffset * 86400000).toISOString().slice(0, 10);
  const name = `presspell-${date}-${suffix}`; const folder = join(parent, name);
  await mkdir(join(folder, 'media'), { recursive: true });
  const dump = Buffer.from(`PGDMP synthetic ${suffix}`); await writeFile(join(folder, 'database.dump'), dump);
  const manifest = { format: 1, createdAt: `${date}T00:00:00.000Z`, database: { migrations: [], articles: 0, jobs: 0, assets: [] }, dump: { sha256: digest(dump), bytes: dump.length }, media: [] };
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest));
  return { name, folder, manifest };
}

test('plans seven daily and four weekly snapshots; pruning touches only verified synthetic backups', async () => {
  const tempParent = await realpath(tmpdir());
  const sandbox = await mkdtemp(join(tempParent, 'presspell-retention-test-'));
  const parent = join(sandbox, 'backups'); const external = join(sandbox, 'external');
  try {
    await mkdir(parent); await mkdir(external); await writeFile(join(external, 'keep.txt'), 'do not remove');
    const snapshots = [];
    for (let i = 0; i < 45; i++) snapshots.push(await fixture(parent, i));
    const extra = await fixture(parent, 48); await writeFile(join(extra.folder, 'operator-notes.txt'), 'preserve');
    const corrupted = await fixture(parent, 49); await writeFile(join(corrupted.folder, 'database.dump'), 'not a valid dump');
    const linked = await fixture(parent, 50);
    let linksAvailable = true;
    try { await symlink(external, join(linked.folder, 'media', 'junction'), process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) { if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) linksAvailable = false; else throw error; }
    if (!linksAvailable) await writeFile(join(linked.folder, 'operator-notes.txt'), 'preserve');
    const before = (await readdir(parent)).sort();
    const plan = JSON.parse(invoke('retention', parent));
    assert.equal(plan.mode, 'plan'); assert.equal(plan.kept.length, 11); assert.equal(plan.candidates.length, 34);
    for (const daily of snapshots.slice(0, 7)) assert.ok(plan.kept.includes(daily.name));
    const olderWeeks = plan.kept.filter(name => !snapshots.slice(0, 7).some(daily => daily.name === name));
    assert.equal(olderWeeks.length, 4);
    assert.equal(plan.ignored.length, 3); assert.deepEqual((await readdir(parent)).sort(), before);
    assert.match(invoke('daily', parent), /Bugün için doğrulanmış yedek zaten var/);
    const result = JSON.parse(invoke('retention', parent, '--prune'));
    assert.equal(result.deleted.length, 34); assert.deepEqual(new Set(result.deleted), new Set(plan.candidates));
    const remaining = await readdir(parent);
    assert.equal(remaining.length, 14);
    for (const name of [...plan.kept, extra.name, corrupted.name, linked.name]) assert.ok(remaining.includes(name));
    assert.equal(await readFile(join(external, 'keep.txt'), 'utf8'), 'do not remove');
    const second = JSON.parse(invoke('retention', parent)); assert.equal(second.candidates.length, 0);
    if (linksAvailable) {
      const rootLink = join(sandbox, 'linked-root'); await symlink(parent, rootLink, process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(() => invoke('retention', rootLink), /junction|bağlantı/i);
    }
  } finally {
    const actual = await realpath(sandbox);
    assert.equal(resolve(actual), resolve(sandbox));
    assert.ok(actual.startsWith(tempParent + sep));
    assert.match(actual.slice(tempParent.length + 1), /^presspell-retention-test-/);
    await rm(actual, { recursive: true, force: true });
  }
});
