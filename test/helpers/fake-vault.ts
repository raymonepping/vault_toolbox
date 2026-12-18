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
  token?: string;
  namespace?: string;
}

export async function startFakeVault(
  routes: Record<string, (req: IncomingMessage) => FakeRoute>,
): Promise<{ addr: string; calls: FakeCall[]; close(): Promise<void> }> {
  const calls: FakeCall[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    calls.push({
      path,
      token: req.headers['x-vault-token'] as string | undefined,
      namespace: req.headers['x-vault-namespace'] as string | undefined,
    });
    const route = routes[path]?.(req) ?? { status: 404, body: { errors: [] } };
    setTimeout(() => {
      res.writeHead(route.status, { 'content-type': 'application/json', ...route.headers });
      res.end(route.body === undefined ? '' : JSON.stringify(route.body));
    }, route.delayMs ?? 0);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    addr: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
