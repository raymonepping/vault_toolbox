import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { UsageError } from '../config.ts';

export interface Target {
  id: string;
  label: string;
  addrs: string[];
  ca_cert?: string;
  token_file: string;
}

export function loadTargets(path: string, root: string): Target[] {
  const bad = (m: string): never => { throw new UsageError(`${path}: ${m}`); };
  let doc: any;
  try {
    doc = JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  } catch (e) {
    return bad((e as NodeJS.ErrnoException).code ? 'cannot read targets file' : 'not valid JSON');
  }
  if (!doc || !Array.isArray(doc.targets)) return bad('needs a "targets" array');
  const seen = new Set<string>();
  return doc.targets.map((t: any, i: number): Target => {
    if (!t || typeof t.id !== 'string' || !/^[a-z0-9_-]+$/.test(t.id)) return bad(`target ${i}: id must match ^[a-z0-9_-]+$`);
    if (seen.has(t.id)) return bad(`duplicate target id ${t.id}`);
    seen.add(t.id);
    if (!Array.isArray(t.addrs) || t.addrs.length === 0 || !t.addrs.every((a: unknown) => typeof a === 'string' && a)) {
      return bad(`${t.id}: addrs must be a non-empty array of strings`);
    }
    if (typeof t.token_file !== 'string' || !t.token_file) return bad(`${t.id}: token_file is required`);
    if (t.ca_cert !== undefined && typeof t.ca_cert !== 'string') return bad(`${t.id}: ca_cert must be a string`);
    return { id: t.id, label: typeof t.label === 'string' && t.label ? t.label : t.id, addrs: t.addrs, ca_cert: t.ca_cert, token_file: t.token_file };
  });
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

// Built from scratch, never from process.env, so a stray VAULT_TOKEN or VAULT_SKIP_VERIFY cannot leak in.
// A missing token file is omitted so the run is unauthenticated (v0 warn) instead of a usage error.
export function targetEnv(t: Target, root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { VTBX_ADDRS: t.addrs.join(',') };
  if (t.ca_cert) env.VAULT_CACERT = resolve(root, t.ca_cert);
  if (tokenState(t, root) === 'present') env.VAULT_TOKEN_FILE = resolve(root, t.token_file);
  return env;
}
