import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

/**
 * Dev-only: lets the running page save its own share image
 * (POST /__capture/og.jpg with a JPEG body). Local requests only, one fixed
 * file name, never part of a build.
 */
function captureShareImage(): Plugin {
  return {
    name: 'tension-capture',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__capture/og.jpg', (req, res) => {
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
        if (req.method !== 'POST' || !local || req.headers['cf-connecting-ip']) {
          res.statusCode = 403;
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', async () => {
          const body = Buffer.concat(chunks);
          if (body.length > 2_000_000 || body[0] !== 0xff || body[1] !== 0xd8) {
            res.statusCode = 400;
            res.end('expected a jpeg');
            return;
          }
          await writeFile(resolve(__dirname, 'public/og.jpg'), body);
          res.end(`saved ${body.length} bytes`);
        });
      });
    },
  };
}

/**
 * Receives ?diag reports (numbers only) from a visitor's device and keeps
 * them in diag-reports/. Served in dev and in `vite preview`, never in a build.
 */
function diagReports(): Plugin {
  let recent: number[] = [];
  const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end();
      return;
    }
    const now = Date.now();
    recent = recent.filter((t) => now - t < 60_000);
    if (recent.length >= 10) {
      res.statusCode = 429;
      res.end();
      return;
    }
    recent.push(now);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= 6_000_000) chunks.push(c);
    });
    req.on('end', async () => {
      try {
        if (size > 6_000_000) throw new Error('too large');
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const dir = resolve(__dirname, 'diag-reports');
        await mkdir(dir, { recursive: true });
        const name = new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        await writeFile(resolve(dir, name), JSON.stringify(data, null, 2));
        res.end('ok');
      } catch {
        res.statusCode = 400;
        res.end('bad report');
      }
    });
  };
  return {
    name: 'tension-diag-reports',
    configureServer(server) {
      server.middlewares.use('/__diag', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/__diag', handler);
    },
  };
}

/**
 * Where the project lives (site.config.json): the source repository and the
 * public address. They are baked into the page (the source link, the
 * companion's download link) and into index.html (absolute share image,
 * canonical link), which link previews need.
 */
function siteConfig(): Plugin & { values: { repo: string; site: string } } {
  let values = { repo: '', site: '' };
  try {
    const raw = JSON.parse(readFileSync(resolve(__dirname, 'site.config.json'), 'utf8')) as Partial<typeof values>;
    values = { repo: (raw.repo ?? '').replace(/\/+$/, ''), site: (raw.site ?? '').replace(/\/+$/, '') };
  } catch {
    /* no config: links stay hidden, share image stays relative */
  }
  return {
    name: 'tension-site-config',
    values,
    transformIndexHtml(html) {
      if (!values.site) return html;
      return html
        .replace('<meta property="og:image" content="og.jpg" />', `<meta property="og:image" content="${values.site}/og.jpg" />`)
        .replace('</title>', `</title>
    <link rel="canonical" href="${values.site}/" />
    <meta property="og:url" content="${values.site}/" />`);
    },
  };
}
const site = siteConfig();

export default defineConfig({
  base: './',
  plugins: [captureShareImage(), diagReports(), site],
  define: { __REPO_URL__: JSON.stringify(site.values.repo), __SITE_URL__: JSON.stringify(site.values.site) },
  server: {
    port: 5196,
    strictPort: true,
    allowedHosts: ['.trycloudflare.com'],
    // build output and recordings are not sources: watching them only breaks
    watch: { ignored: ['**/dist/**', '**/dist-hands/**', '**/diag-reports/**'] },
  },
  preview: { port: 5197, strictPort: true, allowedHosts: ['.trycloudflare.com'] },
  // the hand worker imports the ES-module flavour of the MediaPipe loader
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        site: resolve(__dirname, 'site.html'),
      },
    },
  },
});
