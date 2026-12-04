/**
 * A TCP proxy between the migration runner and a disposable PostgreSQL, to lose the connection around COMMIT
 * (ADR-018 D2.4). It follows the PostgreSQL protocol only far enough to see messages: no SSL, and nothing it sees is
 * kept or logged except counts and the names of events, so no password or SQL text can end up in a trace.
 */
import net from 'node:net';

export type ProxyMode =
  | { kind: 'pass' }
  /** The client sends COMMIT; the proxy does not pass it on and closes both sides. */
  | { kind: 'drop-commit-before-backend' }
  /** COMMIT goes to the backend; once the backend has answered, the answer is dropped and the client is closed. */
  | { kind: 'drop-reply-after-backend' }
  /** The client's simple query is dropped, with both sides closed, when this returns true. */
  | { kind: 'drop-query'; matches: (sql: string) => boolean };

export interface CommitProxy {
  readonly port: number;
  /** What the proxy saw, without any content. */
  readonly counts: { connections: number; commitsReceived: number; commitsForwarded: number; commitAnswered: number };
  readonly events: readonly string[];
  /** Runs when the client's COMMIT arrives, before anything is done with it. */
  onCommit?: () => Promise<void>;
  close(): Promise<void>;
}

const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;

export async function startCommitProxy(upstream: { host: string; port: number }, mode: ProxyMode): Promise<CommitProxy> {
  const sockets = new Set<net.Socket>();
  const proxy: CommitProxy = {
    port: 0,
    counts: { connections: 0, commitsReceived: 0, commitsForwarded: 0, commitAnswered: 0 },
    events: [],
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const events = proxy.events as string[];

  const server = net.createServer((client) => {
    proxy.counts.connections += 1;
    const backend = net.connect(upstream);
    sockets.add(client);
    sockets.add(backend);
    const closeBoth = () => {
      client.destroy();
      backend.destroy();
    };
    client.on('error', () => backend.destroy());
    backend.on('error', () => client.destroy());

    // client -> backend
    let fromClient = Buffer.alloc(0);
    let startup = true;
    let sslAnswer = false;
    let commitForwarded = false;
    let chain: Promise<void> = Promise.resolve();

    const handleClientMessage = async (message: Buffer): Promise<void> => {
      if (startup) {
        const code = message.length >= 8 ? message.readInt32BE(4) : 0;
        if (code === SSL_REQUEST || code === GSS_REQUEST) sslAnswer = true;
        else startup = false;
        backend.write(message);
        return;
      }
      if (message[0] === 0x51 /* Q */) {
        const sql = message.subarray(5, message.length - 1).toString('utf8');
        if (sql === 'COMMIT') {
          proxy.counts.commitsReceived += 1;
          events.push('client sent COMMIT');
          await proxy.onCommit?.();
          if (mode.kind === 'drop-commit-before-backend') {
            events.push('COMMIT not passed on; both sides closed');
            closeBoth();
            return;
          }
          commitForwarded = true;
          proxy.counts.commitsForwarded += 1;
        } else if (mode.kind === 'drop-query' && mode.matches(sql)) {
          events.push('a query was dropped before the backend; both sides closed');
          closeBoth();
          return;
        }
      }
      backend.write(message);
    };

    client.on('data', (chunk) => {
      fromClient = Buffer.concat([fromClient, chunk]);
      for (;;) {
        let total: number;
        if (startup) {
          if (fromClient.length < 4) return;
          total = fromClient.readInt32BE(0);
        } else {
          if (fromClient.length < 5) return;
          total = fromClient.readInt32BE(1) + 1;
        }
        if (fromClient.length < total) return;
        const message = Buffer.from(fromClient.subarray(0, total));
        fromClient = fromClient.subarray(total);
        chain = chain.then(() => handleClientMessage(message)).catch(() => closeBoth());
      }
    });

    // backend -> client
    let fromBackend = Buffer.alloc(0);
    backend.on('data', (chunk) => {
      fromBackend = Buffer.concat([fromBackend, chunk]);
      if (sslAnswer && fromBackend.length > 0) {
        sslAnswer = false;
        client.write(fromBackend.subarray(0, 1));
        fromBackend = fromBackend.subarray(1);
      }
      for (;;) {
        if (fromBackend.length < 5) return;
        const total = fromBackend.readInt32BE(1) + 1;
        if (fromBackend.length < total) return;
        const message = Buffer.from(fromBackend.subarray(0, total));
        fromBackend = fromBackend.subarray(total);
        if (commitForwarded && message[0] === 0x43 /* C */ && message.subarray(5).toString('latin1').startsWith('COMMIT')) {
          proxy.counts.commitAnswered += 1;
          events.push('backend answered COMMIT');
          if (mode.kind === 'drop-reply-after-backend') {
            events.push('the answer was dropped; client closed');
            client.destroy();
            return;
          }
        }
        client.write(message);
      }
    });
    client.on('close', () => backend.end());
    backend.on('close', () => client.end());
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  (proxy as { port: number }).port = (server.address() as net.AddressInfo).port;
  return proxy;
}
