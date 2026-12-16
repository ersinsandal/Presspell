import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const destination = new URL('../.env', import.meta.url);
const template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const secret = () => randomBytes(32).toString('hex');
const dbPassword = randomBytes(24).toString('hex');
let result = template.replace('CHANGE_ME', dbPassword);
result = result.replace('ALLOW_INSECURE_LOCALHOST=false', 'ALLOW_INSECURE_LOCALHOST=true');
for (const key of ['APP_SECRET', 'TOKEN_ENCRYPTION_KEY', 'MEDIA_SIGNING_KEY', 'BOOTSTRAP_TOKEN']) result = result.replace(`${key}=`, `${key}=${secret()}`);
result += `\nPOSTGRES_PASSWORD=${dbPassword}\n`;
try {
  await writeFile(destination, result, { flag: 'wx', mode: 0o600 });
  console.log('.env oluşturuldu. BOOTSTRAP_TOKEN değerini kurulum ekranında kullanın; dosyayı gizli tutun.');
} catch (error) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') console.error('.env zaten var; üzerine yazılmadı.');
  else throw error;
  process.exitCode = 1;
}
