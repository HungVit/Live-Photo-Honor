import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
const port = Number(process.env.PORT || 4173);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
};

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const fullPath = path.resolve(distDir, relPath);

  if (!fullPath.startsWith(distDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const fallback = path.join(distDir, 'index.html');
    if (fs.existsSync(fallback)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(fallback).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Chưa build dist/. Hãy chạy: npm run build');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
  });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(port, '0.0.0.0', () => {
  const localUrl = `http://localhost:${port}`;
  const lanIp = getLanIp();
  console.log('\n======================================================');
  console.log('  HONOR Live Photo -> TikTok Motion Photo (Local Web)');
  console.log('======================================================');
  console.log(`  May tinh nay : ${localUrl}`);
  if (lanIp) {
    console.log(`  Dien thoai   : http://${lanIp}:${port}  (cung Wi-Fi)`);
  }
  console.log('  100% xu ly cuc bo tren trinh duyet, khong gui file len mang.');
  console.log('  Nhan Ctrl+C de tat server.\n');

  if (!process.env.NO_OPEN) {
    if (process.platform === 'win32') {
      exec(`start "" "${localUrl}"`);
    } else if (process.platform === 'darwin') {
      exec(`open "${localUrl}"`);
    } else {
      exec(`xdg-open "${localUrl}"`);
    }
  }
});
