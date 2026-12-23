import type { Target } from './targets.ts';

export interface ApiContext { root: string; targets: Target[]; targetsPath: string; uiDir?: string; now: () => Date }
export interface ApiRequest { params: Record<string, string>; query: URLSearchParams; body: unknown; ctx: ApiContext; session?: string }
export interface ApiResponse { status: number; json?: unknown; text?: string; body?: Buffer; headers?: Record<string, string> }
export type Handler = (req: ApiRequest) => Promise<ApiResponse>;
export type Match = { handler: Handler; params: Record<string, string> } | { methodNotAllowed: true } | undefined;
export interface Router {
  route(method: string, pattern: string, handler: Handler): void;
  match(method: string, parts: string[]): Match;
  list(): string[]; // 'METHOD /pattern', for tests
}

export class ApiError extends Error {
  status: number;
  kind: 'usage' | 'input' | 'not_found' | 'unauthorized' | 'internal';
  constructor(status: number, kind: ApiError['kind'], message: string) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

interface Route { method: string; segs: string[]; handler: Handler }

function matchSegs(segs: string[], parts: string[]): Record<string, string> | undefined {
  const params: Record<string, string> = {};
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.startsWith('*')) {
      if (parts.length <= i) return undefined;
      params[s.slice(1)] = parts.slice(i).join('/');
      return params;
    }
    if (parts[i] === undefined) return undefined;
    if (s.startsWith(':')) params[s.slice(1)] = parts[i];
    else if (s !== parts[i]) return undefined;
  }
  return parts.length === segs.length ? params : undefined;
}

// Patterns: literal segments, ':name' params and one trailing '*rest'. One table per server.
export function createRouter(): Router {
  const routes: Route[] = [];
  const shape = (segs: string[]) => segs.map((s) => (s[0] === ':' ? ':' : s)).join('/');
  return {
    route(method, pattern, handler) {
      const segs = pattern.split('/').filter(Boolean);
      if (routes.some((r) => r.method === method && shape(r.segs) === shape(segs))) {
        throw new Error(`duplicate route ${method} ${pattern}`);
      }
      routes.push({ method, segs, handler });
    },
    list: () => routes.map((r) => `${r.method} /${r.segs.join('/')}`),
    match(method, parts) {
      let pathHit = false;
      for (const r of routes) {
        const params = matchSegs(r.segs, parts);
        if (!params) continue;
        pathHit = true;
        if (r.method === method) return { handler: r.handler, params };
      }
      return pathHit ? { methodNotAllowed: true } : undefined;
    },
  };
}
