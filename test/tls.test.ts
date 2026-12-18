import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultClient, VaultUnreachable } from '../src/vault/client.ts';

// Certificates are generated into a temp dir at test time and never kept.
const selfSigned = (dir: string, name: string) => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, `${name}.key`), '-out', join(dir, `${name}.pem`),
    '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
};

test('a cert the configured CA did not sign is refused even with NODE_TLS_REJECT_UNAUTHORIZED=0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vtbx-tls-'));
  const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const server = createServer({ key: '', cert: '' }, (_q, r) => r.end('{}'));
  try {
    selfSigned(dir, 'server');
    selfSigned(dir, 'other');
    server.setSecureContext({ key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, 'server.pem')) });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    const c = new VaultClient(addr, { addrs: [addr], caCert: join(dir, 'other.pem'), timeoutMs: 2000, retries: 0 });
    await assert.rejects(c.get('/v1/sys/health'), (e: unknown) => e instanceof VaultUnreachable);
  } finally {
    if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved;
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
