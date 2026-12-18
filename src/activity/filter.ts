import { readFileSync } from 'node:fs';
import { InputError } from './normalize.ts';

export interface Filter {
  exclude: RegExp[];
  nonProduction: RegExp[];
}

function patterns(file: string, key: string, v: unknown): RegExp[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((p) => typeof p !== 'string')) {
    throw new InputError(`${file}: ${key} must be a list of strings`);
  }
  return v.map((p: string) => {
    try {
      return new RegExp(p);
    } catch {
      throw new InputError(`${file}: invalid regex in ${key}: ${p}`);
    }
  });
}

export function parseFilter(j: unknown, source: string): Filter {
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new InputError(`${source}: filter must be a JSON object`);
  const o = j as Record<string, unknown>;
  if (o.exclude_namespaces === undefined && o.non_production_namespaces === undefined) {
    throw new InputError(`${source}: needs exclude_namespaces or non_production_namespaces`);
  }
  return {
    exclude: patterns(source, 'exclude_namespaces', o.exclude_namespaces),
    nonProduction: patterns(source, 'non_production_namespaces', o.non_production_namespaces),
  };
}

export function loadFilter(path: string): Filter {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new InputError(`${path}: cannot read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    // The parser message quotes the input: never echo it.
    throw new InputError(`${path}: not valid JSON`);
  }
  return parseFilter(j, path);
}
