#!/usr/bin/env node
// Compare the `data` blocks of two reports. Only clock and token-age values may differ.
// Exit 0 same data, 1 data differs, 2 usage or input error (unreadable, not JSON, or no data object to compare).
import { readFileSync } from 'node:fs';

// Paths with [] match every array element: data.nodes[].skew_s, data.checks[].token.ttl_s.
const IGNORED = ['data.nodes[].skew_s', 'data.checks[].token.ttl_s'];

function ignored(path: string): boolean {
  const generic = path.replace(/\[\d+\]/g, '[]');
  return IGNORED.includes(generic);
}

function walk(a: unknown, b: unknown, path: string, out: string[]): void {
  if (ignored(path)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return void out.push(path);
    a.forEach((x, i) => walk(x, b[i], `${path}[${i}]`, out));
  } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    for (const k of [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()) walk(ao[k], bo[k], `${path}.${k}`, out);
  } else if (a !== b) {
    out.push(path);
  }
}

/** Paths whose values differ between two reports, ignoring skew_s and token.ttl_s. */
export function diffData(a: { data?: unknown }, b: { data?: unknown }): string[] {
  const out: string[] = [];
  walk(a.data, b.data, 'data', out);
  return out;
}

/** True when the parsed report has a `data` object; without one a comparison would pass vacuously. */
export function hasData(r: unknown): boolean {
  const d = r && typeof r === 'object' ? (r as { data?: unknown }).data : undefined;
  return !!d && typeof d === 'object' && !Array.isArray(d);
}

if (import.meta.main) {
  const [fa, fb] = process.argv.slice(2);
  if (!fa || !fb) {
    process.stderr.write('usage: same-data.ts A.json B.json\n');
    process.exit(2);
  }
  let diffs: string[];
  try {
    const [ra, rb] = [JSON.parse(readFileSync(fa, 'utf8')), JSON.parse(readFileSync(fb, 'utf8'))];
    for (const [f, r] of [[fa, ra], [fb, rb]] as const) {
      if (!hasData(r)) {
        // A report without data is an input error, not a mismatch: nothing was compared.
        process.stderr.write(`doctor data not comparable: ${f} has no data object\n`);
        process.exit(2);
      }
    }
    diffs = diffData(ra, rb);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(2);
  }
  if (diffs.length === 0) {
    process.stdout.write('doctor data stable\n');
  } else {
    process.stdout.write(`doctor data differs:\n${diffs.map((p) => `  ${p}\n`).join('')}`);
    process.exitCode = 1;
  }
}
