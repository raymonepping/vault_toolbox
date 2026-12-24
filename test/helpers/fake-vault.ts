import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRoute {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}
export interface FakeCall {
  path: string;
  method: string;
  body?: string;
  token?: string;
  namespace?: string;
}

export async function startFakeVault(
  routes: Record<string, (req: IncomingMessage) => FakeRoute>,
): Promise<{ addr: string; calls: FakeCall[]; close(): Promise<void> }> {
  const calls: FakeCall[] = [];
  // Delayed answers still pending at close() are cancelled, so no timer outlives the server.
  const pending = new Set<NodeJS.Timeout>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
    const path = (req.url ?? '').split('?')[0];
    calls.push({
      path,
      method: req.method ?? 'GET',
      ...(body !== undefined ? { body } : {}),
      token: req.headers['x-vault-token'] as string | undefined,
      namespace: req.headers['x-vault-namespace'] as string | undefined,
    });
    const route = routes[path]?.(req) ?? { status: 404, body: { errors: [] } };
    const timer = setTimeout(() => {
      pending.delete(timer);
      res.writeHead(route.status, { 'content-type': 'application/json', ...route.headers });
      res.end(route.body === undefined ? '' : JSON.stringify(route.body));
    }, route.delayMs ?? 0);
    pending.add(timer);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    addr: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((r) => {
        for (const t of pending) clearTimeout(t);
        pending.clear();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
