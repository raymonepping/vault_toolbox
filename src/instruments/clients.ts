import { makeReport, plural } from '../contract.ts';
import type { Finding, Report } from '../contract.ts';
import { InputError, normalizeActivity } from '../activity/normalize.ts';
import type { ActivityDoc } from '../activity/normalize.ts';
import type { Filter } from '../activity/filter.ts';
import { VaultUnreachable } from '../vault/client.ts';
import type { VaultClient, VaultReply } from '../vault/client.ts';
import { countClients } from './consumption.ts';

const CFG = 'sys/internal/counters/config';
const ACT = 'sys/internal/counters/activity';
// The activity query scans the whole window on the server: it gets its own long timeout and is never resent on timeout.
const ACTIVITY_TIMEOUT_MS = 120_000;
const ZERO = { clients: 0, entity_clients: 0, non_entity_clients: 0, acme_clients: 0, secret_syncs: 0 };

const mk = (id: string, title: string, severity: Finding['severity'], detail: string, evidence: Finding['evidence'] = {}, hint?: string): Finding =>
  ({ id, subject: 'report', title, severity, detail, evidence, ...(hint ? { hint } : {}) });

const hostOf = (r: VaultReply): string => {
  try { return new URL(r.location ?? '').host; } catch { return r.location ?? 'unknown'; }
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export async function runClients(
  client: VaultClient,
  opts: { start: string; end: string; filter?: Filter; entitlement?: number; top: number; now?: Date; timeoutMs?: number },
): Promise<{ report: Report; export?: ActivityDoc }> {
  // start/end are the window Vault answered for, once it answered; requested_* is what was asked.
  let target = { addr: client.addr, start: opts.start, end: opts.end, requested_start: opts.start, requested_end: opts.end };
  const empty: ActivityDoc = { start_time: opts.start, end_time: opts.end, total: { ...ZERO }, by_namespace: [], months: [] };
  const count = (doc: ActivityDoc, entitled = true) => countClients(doc, { filter: opts.filter, entitlement: entitled ? opts.entitlement : undefined, top: opts.top, now: opts.now });
  // An empty or failed window is not "0 clients": keep the data shape, drop the total finding, and no entitlement verdict on nothing.
  const countEmpty = (): Report => { const r = count(empty, false); return { ...r, findings: r.findings.filter((f) => f.id !== 'consumption.total') }; };
  const finish = (extra: Finding[], base: Report, exp?: ActivityDoc) =>
    ({ report: makeReport('clients', target, [...base.findings, ...extra], base.data, opts.now), ...(exp ? { export: exp } : {}) });

  const extra: Finding[] = [];
  const title = 'Activity log';
  try {
    const c = await client.get(`/v1/${CFG}`);
    const d = obj(obj(c.json).data);
    if (c.status === 200) {
      const off = d.enabled === 'default-disabled' || d.enabled === 'disable';
      extra.push(off
        ? mk('clients.activity_log', title, 'warn', 'activity log is off; counts stay 0', { enabled: String(d.enabled) }, 'enable the activity log: sys/internal/counters/config')
        : mk('clients.activity_log', title, 'ok', `activity log is on, retention ${typeof d.retention_months === 'number' ? plural(d.retention_months, 'month') : 'unknown'}`,
          { enabled: String(d.enabled), retention_months: typeof d.retention_months === 'number' ? d.retention_months : null }));
    } else if (c.status === 403) {
      extra.push(mk('clients.activity_log', title, 'warn', `forbidden (token lacks read on ${CFG})`, { status: 403 }, `grant read on ${CFG} to the token`));
    } else {
      extra.push(mk('clients.activity_log', title, 'warn', `HTTP ${c.status}`, { status: c.status }));
    }
  } catch (e) {
    if (!(e instanceof VaultUnreachable)) throw e;
    extra.push(mk('clients.activity_log', title, 'fail', `unreachable: ${e.reason}`, { reason: e.reason }));
    return finish(extra, countEmpty());
  }

  const fail = (detail: string, evidence: Finding['evidence'], hint?: string) => {
    extra.push(mk('clients.activity', 'Client activity', 'fail', detail, evidence, hint));
    return finish(extra, countEmpty());
  };
  let a: VaultReply;
  try {
    a = await client.get(`/v1/${ACT}`, {
      query: { start_time: opts.start, end_time: opts.end }, timeoutMs: Math.max(ACTIVITY_TIMEOUT_MS, opts.timeoutMs ?? 0), retryTimeout: false,
    });
  } catch (e) {
    if (!(e instanceof VaultUnreachable)) throw e;
    return fail(`unreachable: ${e.reason}`, { reason: e.reason }, 'check the address, TLS and the network');
  }
  if (a.status === 403) return fail(`token lacks read on ${ACT}`, { status: 403 }, `grant read on ${ACT} to the token`);
  if (a.status === 307) return fail(`redirected to ${hostOf(a)}, not followed; point --addr at the active node`, { status: 307 });
  if (a.status !== 200) return fail(`HTTP ${a.status}`, { status: a.status });

  const data = obj(a.json).data;
  if (data === null || data === undefined || (Array.isArray(obj(data).by_namespace) && (obj(data).by_namespace as unknown[]).length === 0)) {
    extra.push(mk('clients.no_activity', 'Client activity', 'info', 'no activity in this window'));
    return finish(extra, countEmpty(), empty);
  }
  let doc: ActivityDoc;
  try {
    doc = normalizeActivity(a.json, 'activity');
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return fail(`unexpected answer: ${e.message.replace(/^activity: /, '')}`, { status: 200 });
  }
  const answered = { start: doc.start_time, end: doc.end_time };
  if (!Number.isNaN(Date.parse(answered.start)) && !Number.isNaN(Date.parse(answered.end))) {
    target = { ...target, ...answered };
    if (Date.parse(answered.start) !== Date.parse(opts.start) || Date.parse(answered.end) !== Date.parse(opts.end)) {
      extra.push(mk('clients.window', 'Answered window', 'info',
        `Vault answered for ${answered.start} to ${answered.end}, not the requested ${opts.start} to ${opts.end}`,
        { answered_start: answered.start, answered_end: answered.end, requested_start: opts.start, requested_end: opts.end },
        'Vault aligns the activity query to its own periods; the counts are for the answered window'));
    }
  }
  return finish(extra, count(doc), doc);
}
