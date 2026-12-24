import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isOpenMode, UsageError } from '../config.ts';

export interface Target {
  id: string;
  label: string;
  addrs: string[];
  ca_cert?: string;
  token_file: string;
  /** The address reader and clients use; serve ignores it. */
  primary?: string;
  /** Clients the licence allows; `check` compares it with this month's answer from Vault. */
  entitlement?: number;
}

export function loadTargets(path: string, root: string): Target[] {
  const bad = (m: string): never => { throw new UsageError(`${path}: ${m}`); };
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  } catch (e) {
    // A missing file is an empty list: config/targets.json is untracked, `vtbx add` creates it.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return bad((e as NodeJS.ErrnoException).code ? 'cannot read targets file' : 'not valid JSON');
  }
  const list = (doc as { targets?: unknown } | null)?.targets;
  if (!Array.isArray(list)) return bad('needs a "targets" array');
  const seen = new Set<string>();
  return list.map((raw: unknown, i: number): Target => {
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof t.id !== 'string' || !/^[a-z0-9_-]+$/.test(t.id)) return bad(`target ${i}: id must match ^[a-z0-9_-]+$`);
    if (seen.has(t.id)) return bad(`duplicate target id ${t.id}`);
    seen.add(t.id);
    const addrs = t.addrs;
    if (!Array.isArray(addrs) || addrs.length === 0 || !addrs.every((a: unknown) => typeof a === 'string' && a)) {
      return bad(`${t.id}: addrs must be a non-empty array of strings`);
    }
    if (typeof t.token_file !== 'string' || !t.token_file) return bad(`${t.id}: token_file is required`);
    if (t.ca_cert !== undefined && typeof t.ca_cert !== 'string') return bad(`${t.id}: ca_cert must be a string`);
    if (t.primary !== undefined && typeof t.primary !== 'string') return bad(`${t.id}: primary must be a string`);
    const ent = t.entitlement;
    if (ent !== undefined && !(typeof ent === 'number' && Number.isInteger(ent) && ent > 0)) return bad(`${t.id}: entitlement must be a positive whole number`);
    return { id: t.id, label: typeof t.label === 'string' && t.label ? t.label : t.id, addrs: addrs as string[], ca_cert: t.ca_cert, token_file: t.token_file, ...(t.primary ? { primary: t.primary } : {}), ...(ent !== undefined ? { entitlement: ent as number } : {}) };
  });
}

// Atomic (temp file, then rename) and sorted by id, so a crash never leaves half a file.
export function saveTargets(path: string, root: string, targets: Target[]): void {
  const file = resolve(root, path);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ targets: [...targets].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) }, null, 2) + '\n');
  renameSync(tmp, file);
}

// The token file as shown in reports: relative to the root when inside it, else with the home folder as `~`
// (pasteable in a shell, never the absolute home path), else as configured.
export function shownTokenPath(t: Target, root: string): string {
  const abs = resolve(root, t.token_file);
  const r = relative(root, abs);
  if (!r.startsWith('..') && !isAbsolute(r)) return r;
  const home = homedir();
  return abs.startsWith(home + sep) ? `~${abs.slice(home.length)}` : t.token_file;
}

// Stat only: the token content is never read here.
export function tokenState(t: Target, root: string): 'present' | 'missing' {
  try {
    const s = statSync(resolve(root, t.token_file));
    return s.isFile() && s.size > 0 ? 'present' : 'missing';
  } catch {
    return 'missing';
  }
}

// Stat only: true when group or others may read the token file (chmod 600 fixes it).
export function tokenFileOpen(t: Target, root: string): boolean {
  try {
    return isOpenMode(statSync(resolve(root, t.token_file)).mode);
  } catch {
    return false;
  }
}

// Built from scratch, never from process.env, so a stray VAULT_TOKEN or VAULT_SKIP_VERIFY cannot leak in.
// A missing token file is omitted so the run is unauthenticated (v0 warn) instead of a usage error.
export function targetEnv(t: Target, root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { VTBX_ADDRS: t.addrs.join(',') };
  if (t.ca_cert) env.VAULT_CACERT = resolve(root, t.ca_cert);
  if (tokenState(t, root) === 'present') env.VAULT_TOKEN_FILE = resolve(root, t.token_file);
  return env;
}
