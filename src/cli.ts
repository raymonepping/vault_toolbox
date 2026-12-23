#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { startServer } from './api/server.ts';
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

const USAGE = `usage: vtbx <doctor|clients|consumption|serve> [--addr URL]... [--namespace NS] [--timeout MS] [--json] [--no-color]
       vtbx clients [--start ISO] [--end ISO] [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption count --file F [--filter F] [--entitlement N] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption diff --old F --new F [--filter F] [--top N] [--out DIR] [--csv-locale en|eu]
       vtbx consumption namespaces --file F [--suggest-threshold PCT] [--out DIR]
       vtbx serve [--port 18860] [--targets config/targets.json] [--dev-ui-port 18861]
Token: VAULT_TOKEN_FILE (preferred) or VAULT_TOKEN. Address: --addr, VTBX_ADDRS or VAULT_ADDR.
`;

/** The built UI under the repo root, or undefined so serve answers "UI not built: run make ui-build". */
export function uiDirFor(root: string): string | undefined {
  const dir = join(root, 'ui', '.output', 'public');
  return existsSync(dir) ? dir : undefined;
}

// Flags each command reads; any other flag is a usage error, so nothing is silently ignored.
const COMMON = ['json', 'no-color', 'out'];
const VAULT = ['addr', 'namespace', 'timeout'];
const FLAGS: Record<string, string[]> = {
  doctor: [...COMMON, ...VAULT],
  clients: [...COMMON, ...VAULT, 'start', 'end', 'filter', 'entitlement', 'top', 'csv-locale'],
  'consumption count': [...COMMON, 'file', 'filter', 'entitlement', 'top', 'csv-locale'],
  'consumption diff': [...COMMON, 'old', 'new', 'filter', 'top', 'csv-locale'],
  'consumption namespaces': [...COMMON, 'file', 'filter', 'suggest-threshold'],
  serve: ['port', 'targets', 'dev-ui-port'],
};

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

async function dispatch(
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
        port: { type: 'string' },
        targets: { type: 'string' },
        'dev-ui-port': { type: 'string' },
      },
    });
  } catch (e) {
    io.stderr(`${(e as Error).message}\n${USAGE}`);
    return 2;
  }
  const [cmd] = parsed.positionals;
  const v = parsed.values;
  const allowed = FLAGS[cmd === 'consumption' ? `consumption ${parsed.positionals[1]}` : cmd ?? ''];
  const unused = allowed ? Object.keys(v).filter((k) => !allowed.includes(k)).sort() : [];
  if (unused.length) {
    io.stderr(`${cmd === 'consumption' ? `consumption ${parsed.positionals[1]}` : cmd} does not use ${unused.map((k) => `--${k}`).join(', ')}\n${USAGE}`);
    return 2;
  }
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
  if (cmd === 'serve') {
    try {
      const port = posInt('port', v.port, 18860)!;
      if (port > 65535) throw new UsageError('--port must be 1-65535');
      const devUiPort = posInt('dev-ui-port', v['dev-ui-port']);
      if (devUiPort !== undefined && devUiPort > 65535) throw new UsageError('--dev-ui-port must be 1-65535');
      const root = fileURLToPath(new URL('..', import.meta.url));
      const srv = await startServer({ port, root, targetsPath: v.targets ? resolve(v.targets) : 'config/targets.json', uiDir: uiDirFor(root), devUiPort, now: io.now });
      io.stdout(`vtbx serve: ${srv.url}\nsign-in key file: ${join(root, '.secrets', 'serve-token')}\n`);
      await new Promise<void>((done) => { for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => void srv.close().then(done)); });
      return 0;
    } catch (e) {
      if (e instanceof UsageError || (e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        io.stderr(`${e instanceof UsageError ? e.message : `port ${v.port ?? 18860} is already in use`}\n`);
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

export async function main(argv: string[], env: NodeJS.ProcessEnv, io: Io): Promise<number> {
  try {
    return await dispatch(argv, env, io);
  } catch (e) {
    io.stderr(`unexpected error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 3;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
}
