import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4178);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = (req.url || '/').split('?')[0];

    // Redirect /mobile -> /mobile/ and /lava -> /lava/ so relative PWA manifest & module paths resolve cleanly
    if (urlPath === '/mobile' || urlPath === '/lava') {
      res.writeHead(301, { Location: `${urlPath}/` });
      res.end();
      return;
    }

    let relPath = urlPath;
    if (relPath === '/') relPath = '/index.html';
    else if (relPath.endsWith('/')) relPath += 'index.html';

    const safeRel = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    const filePath = path.join(__dirname, safeRel);

    if (!filePath.startsWith(__dirname)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      res.writeHead(404);
      res.end('Not found');
    } else {
      res.writeHead(500);
      res.end('Internal server error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Sandscape Desktop: http://${HOST}:${PORT}/`);
  console.log(`Sandscape Mobile:  http://${HOST}:${PORT}/mobile/`);
  console.log(`Lava Lamp SPA:     http://${HOST}:${PORT}/lava/`);
});
