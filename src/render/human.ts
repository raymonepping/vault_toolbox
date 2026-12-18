import type { Report, Severity } from '../contract.ts';

const SYMBOL: Record<Severity, string> = { ok: '✓', info: '·', warn: '!', fail: '✗' };
const COLOR: Record<Severity, string> = { ok: '32', info: '36', warn: '33', fail: '31' };

// Strip C0 (except newline, tab), DEL and C1 (so ESC cannot reach the terminal) from Vault-sourced text.
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

export function renderHuman(report: Report, opts: { color: boolean }): string {
  const paint = (s: Severity, text: string) => (opts.color ? `\u001b[${COLOR[s]}m${text}\u001b[0m` : text);
  const counts: Record<Severity, number> = { ok: 0, info: 0, warn: 0, fail: 0 };
  const lines: string[] = [];
  for (const f of report.findings) {
    counts[f.severity]++;
    lines.push(paint(f.severity, clean(`${SYMBOL[f.severity]} ${f.subject}  ${f.title}: ${f.detail}`)));
    if (f.hint && (f.severity === 'warn' || f.severity === 'fail')) lines.push(clean(`    hint: ${f.hint}`));
  }
  lines.push('', `${counts.ok} ok, ${counts.info} info, ${counts.warn} warn, ${counts.fail} fail`);
  return lines.join('\n') + '\n';
}
