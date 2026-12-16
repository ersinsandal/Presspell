import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Key is an independent 256-bit hex secret; context binds a ciphertext to its tenant and purpose. */
function encryptionKey(): Buffer {
  const value = process.env.TOKEN_ENCRYPTION_KEY ?? '';
  if (!/^[a-f\d]{64}$/i.test(value)) throw new Error('TOKEN_ENCRYPTION_KEY_INVALID');
  return Buffer.from(value, 'hex');
}
export function encryptSecret(value: string, context: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const cipherText = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { cipherText: Uint8Array.from(cipherText), nonce: Uint8Array.from(nonce), authTag: Uint8Array.from(cipher.getAuthTag()), keyVersion: 1 };
}
export function decryptSecret(value: { cipherText: Uint8Array; nonce: Uint8Array; authTag: Uint8Array; keyVersion: number }, context: string): string {
  if (value.keyVersion !== 1) throw new Error('SECRET_KEY_VERSION_UNSUPPORTED');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), value.nonce);
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(Buffer.from(value.authTag));
  return Buffer.concat([decipher.update(value.cipherText), decipher.final()]).toString('utf8');
}
