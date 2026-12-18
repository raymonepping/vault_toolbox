import { accessSync, constants, readFileSync, statSync } from 'node:fs';

export interface Config {
  addrs: string[];
  caCert?: string;
  token?: string;
  namespace?: string;
  timeoutMs: number;
  retries: number;
}

export class UsageError extends Error {}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const FALSY = new Set(['', '0', 'false', 'no', 'off']);

export function loadConfig(
  env: NodeJS.ProcessEnv,
  flags: { addr?: string[]; namespace?: string; timeout?: string },
): Config {
  if (!FALSY.has((env.VAULT_SKIP_VERIFY ?? '').toLowerCase())) {
    throw new UsageError('VAULT_SKIP_VERIFY is not supported: set VAULT_CACERT instead');
  }

  const given = flags.addr?.length
    ? flags.addr
    : env.VTBX_ADDRS
      ? env.VTBX_ADDRS.split(',').map((a) => a.trim()).filter(Boolean)
      : env.VAULT_ADDR
        ? [env.VAULT_ADDR]
        : [];
  // Dedupe by origin so X and X/ do not look like two active nodes.
  const seen = new Set<string>();
  const addrs = given.filter((a) => { let k = a; try { k = new URL(a).origin; } catch { /* validated below */ } return !seen.has(k) && !!seen.add(k); });
  if (addrs.length === 0) throw new UsageError('no Vault address: use --addr, VTBX_ADDRS or VAULT_ADDR');

  for (const a of addrs) {
    let u: URL;
    try {
      u = new URL(a);
    } catch {
      throw new UsageError(`invalid Vault address: ${a}`);
    }
    if (u.protocol === 'https:') {
      if (!env.VAULT_CACERT) throw new UsageError(`https address ${a} needs VAULT_CACERT`);
    } else if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) {
      throw new UsageError(`http is allowed only for 127.0.0.1 or localhost: ${a}`);
    }
  }

  if (env.VAULT_CACERT) {
    try {
      accessSync(env.VAULT_CACERT, constants.R_OK);
      if (!statSync(env.VAULT_CACERT).isFile()) throw new Error('not a file');
    } catch {
      throw new UsageError(`cannot read VAULT_CACERT ${env.VAULT_CACERT}`);
    }
  }

  let token: string | undefined;
  if (env.VAULT_TOKEN_FILE) {
    try {
      token = readFileSync(env.VAULT_TOKEN_FILE, 'utf8').trim();
    } catch {
      throw new UsageError(`cannot read VAULT_TOKEN_FILE ${env.VAULT_TOKEN_FILE}`);
    }
  } else if (env.VAULT_TOKEN) {
    token = env.VAULT_TOKEN.trim();
  }
  if (env.VAULT_TOKEN_FILE && !token) throw new UsageError(`VAULT_TOKEN_FILE ${env.VAULT_TOKEN_FILE} is empty`);
  // Never echo the token: a stray newline or control character would also inject headers.
  if (token && /[\s\p{Cc}]/u.test(token)) throw new UsageError('token contains whitespace or control characters');

  let timeoutMs = 5000;
  if (flags.timeout !== undefined) {
    timeoutMs = Number(flags.timeout);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new UsageError(`invalid --timeout (milliseconds): ${flags.timeout}`);
    }
  }

  return {
    addrs,
    caCert: env.VAULT_CACERT || undefined,
    token: token || undefined,
    namespace: flags.namespace ?? (env.VAULT_NAMESPACE || undefined),
    timeoutMs,
    retries: 2,
  };
}
