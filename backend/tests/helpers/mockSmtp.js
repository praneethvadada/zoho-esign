/**
 * Minimal SMTP server for tests: accepts every message (no TLS, no auth) and
 * keeps the raw text so tests can read recipients, subjects and links.
 */
import net from 'node:net';

export async function startMockSmtp() {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let current = { from: null, to: [], data: '' };
    const reply = (line) => socket.write(`${line}\r\n`);
    reply('220 mock-smtp ready');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          current.data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push(parse(current));
          current = { from: null, to: [], data: '' };
          reply('250 OK: queued');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') reply('250 mock-smtp');
        else if (cmd === 'MAIL') {
          current.from = line.match(/<([^>]*)>/)?.[1] ?? null;
          reply('250 OK');
        } else if (cmd === 'RCPT') {
          current.to.push(line.match(/<([^>]*)>/)?.[1]);
          reply('250 OK');
        } else if (cmd === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (cmd === 'QUIT') {
          reply('221 Bye');
          socket.end();
        } else reply('250 OK');
      }
    });
    socket.on('error', () => {});
  });

  function parse({ from, to, data }) {
    // Undo quoted-printable soft breaks and "=3D" so links can be matched in tests.
    const text = data.replace(/=\r\n/g, '').replace(/=3D/gi, '=');
    const subject = text.match(/^Subject: (.*)$/im)?.[1] ?? '';
    return { from, to, subject, text };
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    messages,
    to: (email) => messages.filter((m) => m.to.includes(email)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
