/** Integration suites create/delete records. Never accept a remote or non-test database. */
export function isolatedIntegrationDatabase(flag: string | undefined, connection: string | undefined): boolean {
  if (flag !== 'true') return false;
  let url: URL;
  try { url = new URL(connection || ''); } catch { throw new Error('An isolated local integration database is required.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/presspell_integration_[a-z0-9_]+$/.test(url.pathname)) throw new Error('An isolated local presspell_integration_* database is required.');
  return true;
}
