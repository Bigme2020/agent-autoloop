import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { once } from 'node:events';

export function desktopLogin(directory, port) {
  const socketPath = join(directory, `login-${port}.sock`);
  const tickets = new Map();
  return {
    async listen() {
      const directoryInfo = lstatSync(directory, { throwIfNoEntry: false });
      if (!directoryInfo?.isDirectory() || directoryInfo.uid !== process.getuid?.() || (directoryInfo.mode & 0o077) !== 0) return;
      if (Buffer.byteLength(socketPath) >= 104) return;
      const previous = lstatSync(socketPath, { throwIfNoEntry: false });
      if (previous) {
        if (!previous.isSocket() || previous.uid !== directoryInfo.uid) return;
        unlinkSync(socketPath);
      }
      const socket = createServer((request, response) => {
        if (request.method !== 'POST' || request.url !== '/' || request.headers.origin !== undefined) {
          response.writeHead(403).end();
          return;
        }
        const ticket = randomBytes(32).toString('hex');
        if (tickets.size >= 8) tickets.delete(tickets.keys().next().value);
        tickets.set(ticket, Date.now() + 30_000);
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ ticket }));
      });
      socket.listen(socketPath);
      await once(socket, 'listening');
      try { chmodSync(socketPath, 0o600); }
      catch (error) {
        socket.close();
        throw error;
      }
    },
    redeem(ticket) {
      const expires = tickets.get(ticket);
      tickets.delete(ticket);
      return expires !== undefined && expires > Date.now();
    },
  };
}
