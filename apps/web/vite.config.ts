import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Content-Security-Policy ως <meta> ΜΟΝΟ στο production build (στο dev το Vite χρειάζεται inline scripts).
 * Ο server που σερβίρει το dist/ καλό είναι να στέλνει το ίδιο ως header, μαζί με
 * frame-ancestors 'none' (δεν δουλεύει σε <meta>) — βλ. README «Ανέβασμα σε server».
 */
function cspPlugin(apiUrl: string | undefined): Plugin {
  let apiOrigin = '';
  if (apiUrl) {
    try {
      apiOrigin = new URL(apiUrl).origin; // απόλυτο VITE_API_URL → επιτρέπεται και αυτό το origin
    } catch {
      /* σχετικό path (/api/v1) → ίδιο origin */
    }
  }
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // inline styles του React (π.χ. θέσεις στο διάγραμμα)
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    `connect-src 'self'${apiOrigin ? ` ${apiOrigin}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return {
    name: 'devportal-csp',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' }],
  };
}

// Σε dev, το /api προωθείται στο NestJS ώστε να μη χρειάζεται CORS.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [react(), cspPlugin(env.VITE_API_URL)],
    build: {
      // Χωρίς source maps: ο αρχικός TypeScript κώδικας δεν φαίνεται στα DevTools του browser.
      sourcemap: false,
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': { target: process.env.API_PROXY_TARGET ?? 'http://localhost:3000', changeOrigin: true },
      },
    },
  };
});
