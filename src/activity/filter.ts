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

export function loadFilter(path: string): Filter {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new InputError(`${path}: cannot read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch {
    // The parser message quotes the input: never echo it.
    throw new InputError(`${path}: not valid JSON`);
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new InputError(`${path}: filter must be a JSON object`);
  if (j.exclude_namespaces === undefined && j.non_production_namespaces === undefined) {
    throw new InputError(`${path}: needs exclude_namespaces or non_production_namespaces`);
  }
  return {
    exclude: patterns(path, 'exclude_namespaces', j.exclude_namespaces),
    nonProduction: patterns(path, 'non_production_namespaces', j.non_production_namespaces),
  };
}
