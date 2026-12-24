// Shared by doctor.ts and doctor-ops.ts: the finding maker and the reply guard.
import type { Finding, Severity } from '../contract.ts';
import { VaultUnreachable } from '../vault/client.ts';
import type { VaultReply } from '../vault/client.ts';

export type Body = Record<string, unknown>;
export const asBody = (j: unknown): Body => (j && typeof j === 'object' ? (j as Body) : {});

// id is the check name; the instrument prefix is added here.
export const mk = (subject: string, id: string, title: string, severity: Severity, detail: string,
  evidence: Finding['evidence'] = {}, hint?: string): Finding =>
  ({ id: `doctor.${id}`, subject, title, severity, detail, evidence, ...(hint ? { hint } : {}) });

export const unreachable = (subject: string, id: string, title: string, e: unknown): Finding => {
  const reason = e instanceof VaultUnreachable ? e.reason : 'unexpected error';
  return mk(subject, id, title, 'fail', `${id} unreachable: ${reason}`, { reason }, 'check the address, TLS and the network');
};

// Vault's first error says why (a 500 on seal-status names the cause): one line, at most 120 characters.
export function firstError(r: VaultReply): string {
  const errs = asBody(r.json).errors;
  const first = Array.isArray(errs) && typeof errs[0] === 'string' ? errs[0].replace(/[\s\p{Cc}]+/gu, ' ').trim() : '';
  return first.length > 120 ? `${first.slice(0, 117)}...` : first;
}

// Redirect, forbidden and other non-200 answers become a warn; undefined means the reply is usable.
export function guard(r: VaultReply, path: string, subject: string, id: string, title: string, hint?: string): Finding | undefined {
  if (r.status === 200) return undefined;
  if (r.status === 307) {
    let host = r.location ?? 'unknown';
    try { host = new URL(host).host; } catch { /* keep raw Location */ }
    return mk(subject, id, title, 'warn', `redirected to ${host}, not followed`, { status: 307 });
  }
  if (r.status === 403) {
    return mk(subject, id, title, 'warn', `forbidden (token lacks read on ${path})`, { status: 403 },
      hint ?? `grant read on ${path} to the token`);
  }
  const said = firstError(r);
  return mk(subject, id, title, 'warn', said ? `HTTP ${r.status}: ${said}` : `HTTP ${r.status}`, { status: r.status });
}
