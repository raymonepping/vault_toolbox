import { VaultClient } from './client.ts';
import type { VaultReply } from './client.ts';

// The only client that can write. Only `vtbx reader` creates one; a timed-out write is never sent again.
export class VaultWriter extends VaultClient {
  put(path: string, body: object): Promise<VaultReply> {
    return this.request('PUT', path, JSON.stringify(body), { retryTimeout: false });
  }
  post(path: string, body: object): Promise<VaultReply> {
    return this.request('POST', path, JSON.stringify(body), { retryTimeout: false });
  }
}
