#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { InputError } from './activity/normalize.ts';
import { runConsumptionCount, runConsumptionDiff, runClientsCommand, runConsumptionNamespaces, runDoctorCommand } from './app/run.ts';
import type { CommandResult } from './app/run.ts';
import { UsageError } from './config.ts';
import { writeFiles } from './io/write.ts';
import { renderHuman } from './render/human.ts';

const CONSUMPTION_USAGE = `usage: vtbx consumption count --file F [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu] [--json]
       vtbx consumption diff --old F --new F [--filter F] [--top N] [--out DIR] [--csv-locale en|eu] [--json]
       vtbx consumption namespaces --file F [--filter F] [--suggest-threshold PCT] [--out DIR] [--json]
An output write failure exits 2.
`;

const USAGE = `usage: vtbx <doctor|clients|consumption> [--addr URL]... [--namespace NS] [--timeout MS] [--json] [--no-color]
       vtbx clients [--start ISO] [--end ISO] [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption count --file F [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption diff --old F --new F [--filter F] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption namespaces --file F [--suggest-threshold PCT] [--out DIR]
Token: VAULT_TOKEN_FILE (preferred) or VAULT_TOKEN. Address: --addr, VTBX_ADDRS or VAULT_ADDR.
`;

type Io = { stdout(s: string): void; stderr(s: string): void; now?: () => Date };

function posInt(name: string, v: string | undefined, dflt?: number): number | undefined {
  if (v === undefined) return dflt;
  if (!/^[1-9][0-9]*$/.test(v)) throw new UsageError(`--${name} must be a positive integer`);
  return Number(v);
}

async function consumption(sub: string | undefined, v: Record<string, any>, io: Io, now: Date): Promise<number> {
  const top = posInt('top', v.top, 10)!;
  const csvLocale = v['csv-locale'] ?? 'en';
  if (csvLocale !== 'en' && csvLocale !== 'eu') throw new UsageError('--csv-locale must be en or eu');
  let res: CommandResult;
  if (sub === 'count') {
    const entitlement = posInt('entitlement', v.entitlement);
    res = await runConsumptionCount({ file: v.file, filter: v.filter, entitlement, top, csvLocale, now });
  } else if (sub === 'diff') {
    res = await runConsumptionDiff({ old: v.old, new: v.new, filter: v.filter, top, csvLocale, now });
  } else if (sub === 'namespaces') {
    const raw: string | undefined = v['suggest-threshold'];
    const t = raw === undefined ? 1 : Number(raw);
    if (raw !== undefined && (raw.trim() === '' || !Number.isFinite(t) || t < 0)) {
      throw new UsageError('--suggest-threshold must be a number >= 0');
    }
    res = await runConsumptionNamespaces({ file: v.file, filter: v.filter, suggestThresholdPct: t, now });
  } else {
    throw new UsageError(`${sub ? `consumption: unknown subcommand ${sub}` : 'consumption: subcommand required'}\n${CONSUMPTION_USAGE.trimEnd()}`);
  }
  return output(io, v, res, false);
}

// The service has rendered everything before the first byte is written.
async function output(io: Io, v: Record<string, any>, res: CommandResult, color: boolean): Promise<number> {
  io.stdout(v.json ? JSON.stringify(res.report, null, 2) + '\n' : renderHuman(res.report, { color }));
  if (v.out) await writeOut(io, v.out, res.files, res.base);
  return res.exitCode;
}

async function writeOut(io: Io, dir: string, files: Record<string, string>, base: string): Promise<void> {
  let paths: string[];
  try {
    paths = await writeFiles(dir, files, base);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code !== 'string') throw e;
    throw new InputError(`${dir}: cannot write (${code})`);
  }
  for (const p of paths) io.stderr(`wrote ${p}\n`);
}

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv,
  io: Io,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        addr: { type: 'string', multiple: true },
        namespace: { type: 'string' },
        timeout: { type: 'string' },
        json: { type: 'boolean' },
        'no-color': { type: 'boolean' },
        out: { type: 'string' },
        file: { type: 'string' },
        filter: { type: 'string' },
        old: { type: 'string' },
        new: { type: 'string' },
        entitlement: { type: 'string' },
        top: { type: 'string' },
        'suggest-threshold': { type: 'string' },
        'csv-locale': { type: 'string' },
        start: { type: 'string' },
        end: { type: 'string' },
      },
    });
  } catch (e) {
    io.stderr(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const [cmd] = parsed.positionals;
  const v = parsed.values;
  if (cmd === 'consumption' || cmd === 'clients') {
    try {
      const now = io.now?.() ?? new Date();
      if (cmd === 'clients') {
        const top = posInt('top', v.top, 10)!;
        const csvLocale = v['csv-locale'] ?? 'en';
        if (csvLocale !== 'en' && csvLocale !== 'eu') throw new UsageError('--csv-locale must be en or eu');
        const entitlement = posInt('entitlement', v.entitlement);
        const res = await runClientsCommand({ env, addr: v.addr, namespace: v.namespace, timeout: v.timeout, start: v.start, end: v.end, filter: v.filter, entitlement, top, csvLocale, now });
        return await output(io, v, res, !v['no-color'] && !env.NO_COLOR && process.stdout.isTTY === true);
      }
      return await consumption(parsed.positionals[1], v, io, now);
    } catch (e) {
      if (e instanceof UsageError || e instanceof InputError) {
        io.stderr(`${e.message}\n`);
        return 2;
      }
      throw e;
    }
  }
  if (cmd !== 'doctor') {
    io.stderr(USAGE);
    return 2;
  }
  try {
    const res = await runDoctorCommand({ env, addr: v.addr, namespace: v.namespace, timeout: v.timeout, now: io.now?.() ?? new Date() });
    return await output(io, v, res, !v['no-color'] && !env.NO_COLOR && process.stdout.isTTY === true);
  } catch (e) {
    if (e instanceof UsageError || e instanceof InputError) {
      io.stderr(`${e.message}\n`);
      return 2;
    }
    throw e;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
}
