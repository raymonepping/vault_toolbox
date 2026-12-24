// vtbx reader: the only command that writes to Vault. Exactly three writes: the policy, the role, the mint.
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, UsageError } from '../config.ts';
import { VaultUnreachable } from '../vault/client.ts';
import { VaultWriter } from '../vault/writer.ts';
import { shownTokenPath } from '../api/targets.ts';
import type { Target } from '../api/targets.ts';
import { healthOf } from './onboard.ts';

const NAME = 'vault-toolbox-reader';
const POLICY_FILE = 'policy/vault-toolbox-reader.hcl';

export function parseTtl(v: string): string {
  const m = /^([1-9][0-9]*)([hm])$/.exec(v);
  const mins = m ? Number(m[1]) * (m[2] === 'h' ? 60 : 1) : 0;
  if (!m || mins < 10 || mins > 768 * 60) throw new UsageError(`invalid --ttl ${JSON.stringify(v)}: use <n>h or <n>m, from 10m to 768h`);
  return `${m[1]}${m[2]}`;
}

export function readerCommands(t: Target, ttl: string): string[] {
  const addr = t.primary ?? t.addrs[0];
  return [
    `scripts/mint-reader.sh --addr ${addr}${t.ca_cert ? ` --ca ${t.ca_cert}` : ''} --out ${t.token_file} --ttl ${ttl}`,
    `export VAULT_ADDR=${addr}${t.ca_cert ? ` VAULT_CACERT=${t.ca_cert}` : ''}`,
    `vault policy write ${NAME} ${POLICY_FILE}`,
    `vault write auth/token/roles/${NAME} allowed_policies=${NAME} orphan=true renewable=false token_explicit_max_ttl=${ttl} token_no_default_policy=true`,
    `(umask 077; vault write -field=token auth/token/create/${NAME} ttl=${ttl} > ${t.token_file})`,
  ];
}

const PATHS = [
  { path: `sys/policies/acl/${NAME}`, need: 'create or update', ok: ['create', 'update'] },
  { path: `auth/token/roles/${NAME}`, need: 'create or update', ok: ['create', 'update'] },
  { path: `auth/token/create/${NAME}`, need: 'update', ok: ['update'] },
];

const show = (secs: number): string => (secs % 3600 === 0 ? `${secs / 3600}h` : secs % 60 === 0 ? `${secs / 60}m` : `${secs}s`);

export async function runReader(o: {
  target: Target; root: string; env: NodeJS.ProcessEnv; ttl: string; print: boolean;
}): Promise<{ exit: 0 | 1 | 2; lines: string[] }> {
  const t = o.target;
  const cmds = readerCommands(t, o.ttl);
  const printOut = [`policy file: ${POLICY_FILE}`, ...cmds];
  const raw = o.env.VAULT_TOKEN;
  if (o.print || !raw) return { exit: 0, lines: printOut };
  // Checked on the raw value: loadConfig trims, which would hide a pasted trailing newline. No call has been made yet.
  if (/[\s\p{Cc}]/u.test(raw)) throw new UsageError('VAULT_TOKEN contains whitespace or control characters');
  if (!t.primary) throw new UsageError(`target ${t.id} has no primary: run vtbx add ${t.id} --addr ... --primary URL again`);

  const cfg = { ...loadConfig({ VTBX_ADDRS: t.primary, VAULT_TOKEN: raw, ...(t.ca_cert ? { VAULT_CACERT: resolve(o.root, t.ca_cert) } : {}) }, {}), retries: 0 };
  // Before any Vault write: prove the token folder exists and is writable, so a minted token is never lost.
  try {
    const dir = dirname(resolve(o.root, t.token_file));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const probe = join(dir, `.probe.${process.pid}.tmp`);
    closeSync(openSync(probe, 'wx', 0o600));
    rmSync(probe, { force: true });
  } catch (e) {
    throw new UsageError(`cannot write the token folder for ${shownTokenPath(t, o.root)} (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  const w = new VaultWriter(t.primary, cfg);
  let h;
  try { h = await healthOf(t.primary, cfg); } catch (e) {
    throw new UsageError(`primary ${t.primary} unreachable${e instanceof VaultUnreachable ? `: ${e.reason}` : ''}`);
  }
  if (h.mode !== 'active' || h.dr || h.perf) throw new UsageError(`primary ${t.primary} is not an active primary node (${h.dr || h.perf ? 'replication secondary' : h.mode})`);

  const caps = await w.post('/v1/sys/capabilities-self', { paths: PATHS.map((p) => p.path) }).catch(() => { throw new UsageError(`primary ${t.primary} unreachable`); });
  const data = ((caps.json as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>;
  const missing = caps.status !== 200 ? PATHS : PATHS.filter((p) => {
    const have = Array.isArray(data[p.path]) ? (data[p.path] as string[]) : [];
    return !have.includes('root') && !have.some((c) => p.ok.includes(c));
  });
  if (missing.length) {
    return { exit: 2, lines: [...missing.map((p) => `missing  ${p.path}: ${p.need}${caps.status !== 200 ? ` (capabilities-self answered HTTP ${caps.status})` : ''}`), ...printOut] };
  }

  const done: string[] = [];
  const fail = (step: string, status: number) => ({ exit: 1 as const, lines: [`failed at ${step} (HTTP ${status}); done: ${done.join(', ') || 'nothing'}; the steps are idempotent, run again`] });
  // A network failure mid-write counts as status 0, so it reports the done steps instead of crashing.
  const lost = () => ({ status: 0, json: null });
  const policy = readFileSync(fileURLToPath(new URL(`../../${POLICY_FILE}`, import.meta.url)), 'utf8');
  // Read first so a hand-edited policy of this name is not replaced in silence. No read capability: say nothing.
  const before = await w.get(`/v1/sys/policies/acl/${NAME}`).catch(() => null);
  const prior = before?.status === 200 ? (before.json as { data?: { policy?: unknown } } | null)?.data?.policy : undefined;
  const replaced = typeof prior === 'string' && prior.trim() !== policy.trim();
  const pol = await w.put(`/v1/sys/policies/acl/${NAME}`, { policy }).catch(lost);
  if (pol.status >= 300) return fail('policy', pol.status);
  done.push('policy');
  const role = await w.post(`/v1/auth/token/roles/${NAME}`, {
    allowed_policies: NAME, orphan: true, renewable: false, token_explicit_max_ttl: o.ttl, token_no_default_policy: true,
  }).catch(lost);
  if (role.status >= 300) return fail('role', role.status);
  done.push('role');
  const mint = await w.post(`/v1/auth/token/create/${NAME}`, { ttl: o.ttl }).catch(lost);
  const auth = (mint.json as { auth?: { client_token?: unknown; lease_duration?: unknown } } | null)?.auth;
  if (mint.status >= 300 || typeof auth?.client_token !== 'string') return fail('mint', mint.status);

  // Temp file created wx at 600, then renamed: an existing file or symlink at the path is replaced, never written through.
  const file = resolve(o.root, t.token_file);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    rmSync(tmp, { force: true });
    const fd = openSync(tmp, 'wx', 0o600);
    try { writeSync(fd, auth.client_token + '\n'); } finally { closeSync(fd); }
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch {
    rmSync(tmp, { force: true });
    return { exit: 1, lines: [`minted a token but could not write ${shownTokenPath(t, o.root)}; it is lost and expires at its TTL; run again`] };
  }
  const ttl = typeof auth.lease_duration === 'number' && auth.lease_duration > 0 ? show(auth.lease_duration) : o.ttl;
  return { exit: 0, lines: [`reader token for ${t.id}: ttl ${ttl}, policy ${NAME}${replaced ? ' (replaced a different policy of that name)' : ''}, written to ${shownTokenPath(t, o.root)} (0600)`] };
}
