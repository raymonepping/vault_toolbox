import { InputError } from './normalize.ts';

export interface Filter {
  exclude: RegExp[];
  nonProduction: RegExp[];
}

// Filter files are trusted operator input. The caps bound size, not backtracking: a pattern like (a+)+$ is under every cap and can still stall a run.
const MAX_PATTERNS = 200;
const MAX_PATTERN_LEN = 256;

function patterns(file: string, key: string, v: unknown): RegExp[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((p) => typeof p !== 'string')) {
    throw new InputError(`${file}: ${key} must be a list of strings`);
  }
  if (v.length > MAX_PATTERNS) throw new InputError(`${file}: more than ${MAX_PATTERNS} patterns`);
  if (v.some((p: string) => p.length > MAX_PATTERN_LEN)) throw new InputError(`${file}: a pattern in ${key} is longer than ${MAX_PATTERN_LEN} characters`);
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
  const f = {
    exclude: patterns(source, 'exclude_namespaces', o.exclude_namespaces),
    nonProduction: patterns(source, 'non_production_namespaces', o.non_production_namespaces),
  };
  if (f.exclude.length + f.nonProduction.length > MAX_PATTERNS) throw new InputError(`${source}: more than ${MAX_PATTERNS} patterns`);
  return f;
}
