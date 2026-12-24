import { accessSync, constants, readFileSync, statSync } from 'node:fs';

// True when group or others may read the file (chmod 600 fixes it).
export const isOpenMode = (mode: number): boolean => (mode & 0o077) !== 0;

export interface Config {
  addrs: string[];
  caCert?: string;
  token?: string;
  namespace?: string;
  timeoutMs: number;
  retries: number;
  /** The token file is readable by group or others (mode & 077). */
  tokenFileOpen?: boolean;
}

export class UsageError extends Error {}

// URL.hostname keeps the brackets on IPv6: [::1].
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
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
  // Dedupe by origin and path so X and X/ do not look like two active nodes, while https://gw/a and https://gw/b stay two.
  const seen = new Set<string>();
  const addrs = given.filter((a) => {
    let k = a;
    try { const u = new URL(a); k = u.origin + u.pathname.replace(/\/+$/, ''); } catch { /* validated below */ }
    return !seen.has(k) && !!seen.add(k);
  });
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
    } else if (u.protocol !== 'http:') {
      throw new UsageError(`unsupported scheme ${u.protocol} in ${a}: use https (or http for 127.0.0.1, localhost or [::1])`);
    } else if (!LOOPBACK.has(u.hostname)) {
      throw new UsageError(`http is allowed only for 127.0.0.1, localhost or [::1]: ${a}`);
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
  let tokenFileOpen = false;
  if (env.VAULT_TOKEN_FILE) {
    try {
      token = readFileSync(env.VAULT_TOKEN_FILE, 'utf8').trim();
      tokenFileOpen = isOpenMode(statSync(env.VAULT_TOKEN_FILE).mode);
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
    ...(tokenFileOpen ? { tokenFileOpen } : {}),
  };
}
