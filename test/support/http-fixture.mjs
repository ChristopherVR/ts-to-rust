// A local HTTP server for the fetch tests, run as a child process (the programs under test run
// synchronously in the test process). It prints its base URL on its first line.
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

// Cross-origin reads from a browser page (the WebAssembly tests) need CORS headers.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
  'access-control-expose-headers': 'x-a, x-b',
};

const server = createServer((request, response) => {
  const chunks = [];
  request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks);
    const url = new URL(request.url, 'http://fixture');
    const send = (status, headers, content) => {
      response.writeHead(status, { ...CORS, ...headers });
      response.end(content);
    };
    if (request.method === 'OPTIONS') return send(204, {}, '');
    switch (url.pathname) {
      case '/text':
        return send(200, { 'content-type': 'text/plain; charset=utf-8', 'x-a': 'first', 'x-b': ' spaced  out',
          'set-cookie': ['a=1', 'b=2'] }, '\uFEFFh\u00e9llo \u{1F600}');
      case '/echo': {
        // The request as one line: method, content type, the custom header, then the body in hex.
        const header = name => request.headers[name] ?? '-';
        return send(200, { 'content-type': 'text/plain' }, [request.method, header('content-type'),
          header('x-custom'), header('accept'), body.toString('hex') || '-'].join(' '));
      }
      case '/json':
        return send(200, { 'content-type': 'application/json' },
          '\uFEFF{"name":"atlas","count":3,"items":[1,2.5,-4],"nested":{"ok":true,"none":null}}');
      case '/broken-json':
        return send(200, { 'content-type': 'application/json' }, '{"name": ');
      case '/redirect':
        return send(302, { location: '/text' }, '');
      case '/missing':
        return send(404, { 'content-type': 'text/plain' }, 'nothing here');
      case '/bytes':
        return send(200, { 'content-type': 'application/octet-stream' }, Buffer.from([0, 1, 127, 128, 255]));
      case '/gzip':
        return send(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }, gzipSync('compressed '.repeat(40)));
      case '/gzip-file':
        // gzip bytes the client does not decode (no content-encoding).
        return send(200, { 'content-type': 'application/gzip' }, gzipSync('inflated '.repeat(30)));
      case '/large':
        // 200 KB in three writes, a turn apart: more than one chunk for any reader.
        response.writeHead(200, { ...CORS, 'content-type': 'application/octet-stream' });
        response.write(Buffer.alloc(70000, 1));
        return setTimeout(() => {
          response.write(Buffer.alloc(70000, 2));
          setTimeout(() => response.end(Buffer.alloc(60000, 3)), 20);
        }, 20);
      case '/phrase':
        // The server's own reason phrase, and header values with whitespace around them.
        response.writeHead(203, 'Made  Up', { ...CORS, 'content-type': 'text/plain', 'x-a': 'trailing \t ', 'x-b': '\t both ' });
        return response.end('phrased');
      case '/slow':
        return setTimeout(() => send(200, { 'content-type': 'text/plain' }, 'late'), 300);
      default:
        return send(500, {}, 'unknown fixture');
    }
  });
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`));
