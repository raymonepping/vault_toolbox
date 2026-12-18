import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { ApiResponse } from './router.ts';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png',
  woff2: 'font/woff2', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', map: 'application/json',
};
export const contentType = (name: string): string => TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

const badSegment = (s: string): boolean => s === '' || s === '.' || s === '..' || /[\\/\0]/.test(s);

/** Real path of a regular file under `base`, or why not. Symlinks are followed, then contained. */
export async function resolveInside(base: string, parts: string[]): Promise<{ file: string } | { miss: 'missing' | 'outside' }> {
  if (parts.some(badSegment)) return { miss: 'outside' };
  try {
    const [root, file] = await Promise.all([realpath(base), realpath(join(base, ...parts))]);
    if (file !== root && !file.startsWith(root + sep)) return { miss: 'outside' };
    return (await stat(file)).isFile() ? { file } : { miss: 'missing' };
  } catch {
    return { miss: 'missing' };
  }
}

const notFound: ApiResponse = { status: 404, text: 'not found' };

export async function serveStatic(uiDir: string | undefined, parts: string[]): Promise<ApiResponse> {
  if (!uiDir) return { status: 404, text: 'UI not built: run make ui-build' };
  let r = await resolveInside(uiDir, parts);
  if ('miss' in r && r.miss === 'outside') return notFound;
  if ('miss' in r) r = await resolveInside(uiDir, ['index.html']); // SPA fallback
  if ('miss' in r) return notFound;
  return { status: 200, body: await readFile(r.file), headers: { 'content-type': contentType(r.file) } };
}
