// Saved targets: add one after checking it answers, and list them. Reads sys/health only; never needs a token.
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { loadConfig, UsageError } from '../config.ts';
import type { Config } from '../config.ts';
import { deriveMode } from '../instruments/doctor.ts';
import { VaultClient, VaultUnreachable } from '../vault/client.ts';
import { loadTargets, saveTargets, shownTokenPath, tokenFileOpen, tokenState } from '../api/targets.ts';
import type { Target } from '../api/targets.ts';

export interface Health { ok: boolean; mode: string; version: string | null; dr: boolean; perf: boolean; cluster: string | null }

// The same unauthenticated query doctor uses.
export async function healthOf(addr: string, cfg: Config): Promise<Health> {
  const h = await new VaultClient(addr, cfg).get('/v1/sys/health', {
    auth: false, query: { standbyok: 'true', perfstandbyok: 'true', sealedcode: '503', uninitcode: '501' },
  });
  const b = (h.json && typeof h.json === 'object' ? h.json : {}) as Record<string, unknown>;
  return {
    ok: h.status === 200, mode: deriveMode(h.status, b), version: typeof b.version === 'string' ? b.version : null,
    dr: b.replication_dr_mode === 'secondary', perf: b.replication_performance_mode === 'secondary',
    cluster: typeof b.cluster_name === 'string' ? b.cluster_name : null,
  };
}

export async function addTarget(o: {
  id: string; addrs: string[]; ca?: string; primary?: string; label?: string; tokenFile?: string; entitlement?: number;
  targetsPath: string; root: string;
}): Promise<{ lines: string[]; target: Target; updated: boolean }> {
  if (!/^[a-z0-9_-]+$/.test(o.id)) throw new UsageError('id must match ^[a-z0-9_-]+$');
  // A fresh env, so a stray VAULT_TOKEN or VAULT_SKIP_VERIFY cannot leak in; loadConfig applies the TLS and loopback rules.
  const ca = o.ca ? resolve(o.ca) : undefined;
  const cfg = loadConfig({ VTBX_ADDRS: o.addrs.join(','), ...(ca ? { VAULT_CACERT: ca } : {}) }, {});
  if (o.primary && !cfg.addrs.includes(o.primary)) throw new UsageError(`--primary ${o.primary} is not one of the addresses`);
  // Only `add` may create the file; an existing but invalid one throws here and stays untouched.
  const file = resolve(o.root, o.targetsPath);
  const existing = existsSync(file) ? loadTargets(o.targetsPath, o.root) : [];

  const lines: string[] = [];
  const found = await Promise.all(cfg.addrs.map(async (addr) => {
    try { return { addr, h: await healthOf(addr, cfg) }; } catch (e) {
      lines.push(`warn  ${addr}: unreachable (${e instanceof VaultUnreachable ? e.reason : 'unexpected error'})`);
      return { addr, h: undefined };
    }
  }));
  const up = found.flatMap((f) => (f.h ? [{ addr: f.addr, h: f.h }] : []));
  if (up.length === 0) throw new UsageError(`none of the addresses answer sys/health: ${cfg.addrs.join(', ')}`);
  for (const { addr, h } of found.filter((f) => f.h)) lines.push(`ok    ${addr}: ${h!.mode}${h!.version ? ` ${h!.version}` : ''}`);
  lines.sort();

  const cands = up.filter((n) => n.h.mode === 'active' && !n.h.dr && !n.h.perf);
  let primary = o.primary;
  if (primary) {
    if (!up.some((n) => n.addr === primary)) throw new UsageError(`--primary ${primary} did not answer sys/health`);
    if (up.some((n) => n.addr === primary && (n.h.dr || n.h.perf))) throw new UsageError(`--primary ${primary} is a replication secondary`);
  } else {
    const clusters = new Map(cands.map((n) => [n.h.cluster ?? n.addr, n.addr]));
    if (clusters.size > 1) {
      throw new UsageError(`more than one cluster could be the primary, pick one with --primary URL:\n${[...clusters].map(([c, a]) => `  ${c}: ${a}`).sort().join('\n')}`);
    }
    primary = [...clusters.values()][0];
  }

  const rel = ca ? relative(o.root, ca) : '';
  const target: Target = {
    id: o.id, label: o.label || o.id, addrs: cfg.addrs,
    ...(ca ? { ca_cert: rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : ca } : {}),
    token_file: o.tokenFile ?? join('.secrets', `${o.id}-reader-token`),
    ...(primary ? { primary } : {}),
    ...(o.entitlement !== undefined ? { entitlement: o.entitlement } : {}),
  };
  const updated = existing.some((t) => t.id === o.id);
  saveTargets(o.targetsPath, o.root, [...existing.filter((t) => t.id !== o.id), target]);
  lines.push(`${updated ? 'updated' : 'added'} ${o.id} in ${o.targetsPath}${primary ? `, primary ${primary}` : ''}`);
  return { lines, target, updated };
}

export function targetLines(targets: Target[], root: string): string[] {
  if (targets.length === 0) return ['no targets'];
  return targets.map((t) =>
    `${t.id}  ${t.addrs.length} addrs  ${shownTokenPath(t, root)}  ${tokenState(t, root)}${tokenFileOpen(t, root) ? '  open' : ''}`);
}
