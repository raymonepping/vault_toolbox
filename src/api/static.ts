import { createHash } from 'node:crypto';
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

// Only the page's own inline scripts may run: Nuxt's importmap and its config (which holds the build id,
// so the hashes are taken from the file as served, never hard-coded). A JSON data block never runs.
export function pageCsp(html: string): string {
  const hashes = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs!) && !/\btype\s*=\s*["']?application\/json/i.test(attrs!))
    .map(([, , body]) => ` 'sha256-${createHash('sha256').update(body!).digest('base64')}'`);
  return `default-src 'self'; script-src 'self'${hashes.join('')}; style-src 'self'; img-src 'self' data: blob:; `
    + "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
}

const notFound: ApiResponse = { status: 404, text: 'not found' };

export async function serveStatic(uiDir: string | undefined, parts: string[]): Promise<ApiResponse> {
  if (!uiDir) return { status: 404, text: 'UI not built: run make ui-build' };
  let r = await resolveInside(uiDir, parts);
  if ('miss' in r && r.miss === 'outside') return notFound;
  if ('miss' in r) r = await resolveInside(uiDir, ['index.html']); // SPA fallback
  if ('miss' in r) return notFound;
  const body = await readFile(r.file);
  const type = contentType(r.file);
  const headers: Record<string, string> = { 'content-type': type };
  if (type.startsWith('text/html')) headers['content-security-policy'] = pageCsp(body.toString('utf8'));
  return { status: 200, body, headers };
}
