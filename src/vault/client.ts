import http from 'node:http';
import type { TLSSocket } from 'node:tls';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import type { Config } from '../config.ts';

export interface VaultReply {
  status: number;
  json: unknown;
  location?: string;
  /** https only: the server certificate's notAfter, ISO 8601. */
  cert_not_after?: string;
}

export class VaultUnreachable extends Error {
  addr: string;
  reason: string;
  constructor(addr: string, reason: string) {
    super(`${addr} unreachable: ${reason}`);
    this.addr = addr;
    this.reason = reason;
  }
}

const MAX_BODY = 16 * 1024 * 1024;
class TooLarge extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryable = (s: number) => s === 429 || (s >= 500 && s !== 501 && s !== 503);

// timeoutMs overrides the configured timeout; retryTimeout false stops a timed-out call from being sent again.
export interface ReqOpts { auth?: boolean; query?: Record<string, string>; timeoutMs?: number; retryTimeout?: boolean }

export class VaultClient {
  readonly addr: string;
  private cfg: Config;
  private ca?: Buffer;

  constructor(addr: string, cfg: Config) {
    this.addr = addr;
    this.cfg = cfg;
    if (cfg.caCert) this.ca = readFileSync(cfg.caCert);
  }

  get(path: string, opts: ReqOpts = {}): Promise<VaultReply> {
    return this.request('GET', path, undefined, opts);
  }

  // Protected so only VaultWriter can send a body; the instruments get `get` and nothing else.
  protected async request(method: string, path: string, body: string | undefined, opts: ReqOpts): Promise<VaultReply> {
    // Appended, not resolved: an address behind a proxy keeps its path prefix (https://gw/vault + /v1/...).
    const url = new URL(this.addr.replace(/\/+$/, '') + path);
    const timeoutMs = opts.timeoutMs ?? this.cfg.timeoutMs;
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = {};
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(Buffer.byteLength(body)); }
    if (opts.auth !== false && this.cfg.token) headers['X-Vault-Token'] = this.cfg.token;
    if (this.cfg.namespace) headers['X-Vault-Namespace'] = this.cfg.namespace;

    let reason = 'unknown';
    for (let attempt = 0; attempt <= this.cfg.retries; attempt++) {
      if (attempt > 0) await sleep(200 * 2 ** (attempt - 1));
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      const signal = ac.signal;
      try {
        const reply = await this.once(url, method, body, headers, signal);
        if (!retryable(reply.status) || attempt === this.cfg.retries) return reply;
        reason = `HTTP ${reply.status}`;
      } catch (e) {
        if (e instanceof TooLarge) throw new VaultUnreachable(this.addr, 'response too large (over 16 MiB)');
        // Node error messages carry no request headers, so no token can leak here.
        reason = signal.aborted
          ? `timeout after ${timeoutMs} ms`
          : String((e as { code?: string }).code ?? 'network error');
        if (signal.aborted && opts.retryTimeout === false) break;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new VaultUnreachable(this.addr, reason);
  }

  private once(url: URL, method: string, body: string | undefined, headers: Record<string, string>, signal: AbortSignal): Promise<VaultReply> {
    return new Promise((resolve, reject) => {
      const lib = url.protocol === 'https:' ? https : http;
      const req = lib.request(url, { method, headers, signal, ca: this.ca, rejectUnauthorized: true }, (res) => {
        // Read now: by 'end' the socket may already be released.
        const sock = res.socket as TLSSocket | null;
        const validTo = typeof sock?.getPeerCertificate === 'function' ? sock.getPeerCertificate().valid_to : undefined;
        const notAfter = validTo ? new Date(validTo) : undefined;
        const cert = notAfter && !Number.isNaN(notAfter.getTime()) ? { cert_not_after: notAfter.toISOString() } : {};
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) { req.destroy(); reject(new TooLarge()); return; }
          chunks.push(c);
        });
        res.on('error', (e) => { reject(e); });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body stays null */ }
          const location = res.headers.location;
          resolve({ status: res.statusCode ?? 0, json, ...(location ? { location } : {}), ...cert });
        });
      });
      req.on('error', (e) => { reject(e); });
      req.end(body);
    });
  }
}
