import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';

const root = '/capture-jobs';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(id) {
  for (let i = 0; i < 300; i++) {
    for (const suffix of ['ready.json', 'error.json']) {
      try { return { suffix, value: JSON.parse(await readFile(`${root}/${id}.${suffix}`, 'utf8')) }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await pause(100);
  }
  throw new Error('SMOKE_TIMEOUT');
}
async function submit(input) {
  const id = randomUUID(); const temp = `${root}/.${id}.input`;
  await writeFile(temp, input, { flag: 'wx', mode: 0o600 });
  await rename(temp, `${root}/${id}.request.json`);
  return { id, result: await waitFor(id) };
}
const heartbeat = JSON.parse(await readFile(`${root}/heartbeat.json`, 'utf8'));
assert.ok(Date.now() - Date.parse(heartbeat.updatedAt) < 30_000);
const syntheticPng = 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAKElEQVQ4jWPwd3tKFcQwapD/aBj5j6Yjt9Es4jZajDwdLSGfDmQtAgCty1Ku5c/zAwAAAABJRU5ErkJggg==';
const success = await submit(JSON.stringify({ version: 1, html: `<!doctype html><html lang="tr"><head><style>body{font:22px sans-serif}</style></head><body><h1>Sentetik haber</h1><p>Gerçek yayın verisi içermez.</p><img alt="sentetik" src="data:image/png;base64,${syntheticPng}"></body></html>` }));
assert.equal(success.result.suffix, 'ready.json');
const png = await readFile(`${root}/${success.id}.png`);
assert.equal(createHash('sha256').update(png).digest('hex'), success.result.value.sha256);
assert.equal(png.length, success.result.value.bytes);
assert.equal(png.readUInt32BE(16), 1080); assert.equal(png.readUInt32BE(20), 1920);
const tagged = await submit(JSON.stringify({ version: 1, requireArticle: true, html: `<html><body><h1 data-presspell-capture-heading>Sentetik başlık</h1><img data-presspell-capture-lead width="200" height="150" alt="sentetik" src="data:image/png;base64,${syntheticPng}"></body></html>` }));
assert.equal(tagged.result.suffix, 'ready.json'); assert.equal(tagged.result.value.articleVerified, true);
const overflow = await submit(JSON.stringify({ version: 1, requireArticle: true, html: `<!DOCTYPE html><html lang="tr"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{min-width:1200px}</style></head><body><h1 data-presspell-capture-heading>Sentetik başlık</h1><img data-presspell-capture-lead width="200" height="150" src="data:image/png;base64,${syntheticPng}"></body></html>` }));
assert.equal(overflow.result.suffix, 'error.json'); assert.equal(overflow.result.value.code, 'ARTICLE_NOT_VISIBLE');
const clippedPhoto = await submit(JSON.stringify({ version: 1, requireArticle: true, html: `<html><body><h1 data-presspell-capture-heading>Sentetik başlık</h1><img data-presspell-capture-lead width="200" height="1200" src="data:image/png;base64,${syntheticPng}"></body></html>` }));
assert.equal(clippedPhoto.result.suffix, 'error.json'); assert.equal(clippedPhoto.result.value.code, 'ARTICLE_NOT_VISIBLE');
const lowHeading = await submit(JSON.stringify({ version: 1, requireArticle: true, html: `<!DOCTYPE html><html><head><style>body{margin:0}.preamble{height:800px}h1{margin:0;height:60px}.after{height:1200px}</style></head><body><div class="preamble"></div><h1 data-presspell-capture-heading>Sentetik başlık</h1><img data-presspell-capture-lead width="200" height="150" src="data:image/png;base64,${syntheticPng}"><div class="after"></div></body></html>` }));
assert.equal(lowHeading.result.suffix, 'ready.json'); assert.equal(lowHeading.result.value.articleVerified, true);
const hidden = await submit(JSON.stringify({ version: 1, requireArticle: true, html: `<html><body><h1 data-presspell-capture-heading style="display:none">Gizli başlık</h1><img data-presspell-capture-lead src="data:image/png;base64,${syntheticPng}"></body></html>` }));
assert.equal(hidden.result.suffix, 'error.json');
const broken = await submit(JSON.stringify({ version: 1, requireArticle: true, html: '<html><body><h1 data-presspell-capture-heading>Başlık</h1><img data-presspell-capture-lead src="data:image/png;base64,AAAA"></body></html>' }));
assert.equal(broken.result.suffix, 'error.json'); assert.equal(broken.result.value.code, 'ARTICLE_NOT_VISIBLE');
const remote = await submit(JSON.stringify({ version: 1, html: '<html><body><img src="http://127.0.0.1:12345/secret"></body></html>' }));
assert.equal(remote.result.suffix, 'error.json'); assert.equal(remote.result.value.code, 'RESOURCE_BLOCKED');
const big = await submit(JSON.stringify({ version: 1, html: 'x'.repeat(2 * 1024 * 1024) }));
assert.equal(big.result.suffix, 'error.json'); assert.equal(big.result.value.code, 'INVALID_REQUEST');
const id = randomUUID(); await symlink('/etc/passwd', `${root}/${id}.request.json`);
const invalid = await waitFor(id); assert.equal(invalid.suffix, 'error.json');
console.log(JSON.stringify({ syntheticPngBytes: png.length, width: 1080, height: 1920, articleVerified: true, overflowRejected: true, clippedPhotoRejected: true, lowHeadingAndImageVisible: true, hiddenRejected: true, brokenImageRejected: true, remoteBlocked: true, oversizedRejected: true, symlinkRejected: true, heartbeat: true }));

