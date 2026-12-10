import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The running JustLikeMe service (the app or `jlm daemon`), for `vite` in development: its port and token, from
 * daemon.json in JLM_HOME (as core's paths.ts finds it). Null when none is running.
 */
function service(): { port: number; token: string } | null {
  const home = process.env.JLM_HOME || (process.platform === 'win32' ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'JustLikeMe') : join(homedir(), '.justlikeme'));
  try {
    const d = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as { port?: number; token?: string };
    return typeof d.port === 'number' && typeof d.token === 'string' ? { port: d.port, token: d.token } : null;
  } catch {
    return null;
  }
}

/** Says which link to open: the page connects with the service's token, passed in the URL as `jlm ui` does. */
function announce(s: ReturnType<typeof service>): Plugin {
  return {
    name: 'jlm-service',
    apply: 'serve',
    configureServer(server) {
      server.httpServer?.once('listening', () => {
        const a = server.httpServer?.address();
        const port = a && typeof a === 'object' ? a.port : server.config.server.port;
        console.log(
          s
            ? `\n  JustLikeMe service on port ${s.port}. Open: http://localhost:${port}/#token=${s.token}\n`
            : '\n  No JustLikeMe service is running: start one (`node packages/cli/dist/jlm.mjs daemon`, or the app), then restart this.\n',
        );
      });
    },
  };
}

const s = service();

export default defineConfig({
  plugins: [react(), announce(s)],
  base: './',
  // The version Settings → About shows. Every package and the desktop app share it (dev guide → Release).
  define: { 'import.meta.env.JLM_VERSION': JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version) },
  build: { outDir: 'dist', emptyOutDir: true },
  // In development the page calls /api on its own origin: pass that on to the service.
  server: s ? { proxy: { '/api': `http://127.0.0.1:${s.port}` } } : {},
  test: { environment: 'jsdom', globals: false, testTimeout: 20_000 },
} as never);
