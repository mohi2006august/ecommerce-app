import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Staff app: the billing counter and barcode labels. Port 3001 is in the API's default ALLOWED_ORIGINS.
// The API is proxied so the staff session cookie (HttpOnly, path /api) stays same-origin.
// Built for production it lives at /staff/ on the same server as the store (the API serves both).
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/staff/' : '/',
  plugins: [react()],
  server: {
    port: 3001,
    strictPort: true,
    proxy: {
      '/api/v1': {
        target: 'http://localhost:3000',
        // Using a phone or tablet as the counter (`pnpm admin --host`): same-origin requests are presented
        // as the allowed dev origin. Cross-site requests keep their real Origin and are still blocked.
        configure: proxy => proxy.on('proxyReq', (req, incoming) => {
          if (incoming.headers.origin === `http://${incoming.headers.host}`) req.setHeader('origin', 'http://localhost:3001');
        }),
      },
      '/media': 'http://localhost:3000', // product photos
    },
  },
}));
