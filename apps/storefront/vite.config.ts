import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev the API is proxied so cookies stay same-origin (the customer session cookie is HttpOnly, path /store).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/store/v1': {
        target: 'http://localhost:3000',
        // Testing from a phone (`pnpm storefront --host`) makes the Origin http://<your-lan-ip>:5173, which the
        // API's CSRF check doesn't know. Same-origin requests are presented as the allowed dev origin; any
        // cross-site request keeps its real Origin and is still blocked.
        configure: proxy => proxy.on('proxyReq', (req, incoming) => {
          if (incoming.headers.origin === `http://${incoming.headers.host}`) req.setHeader('origin', 'http://localhost:5173');
        }),
      },
      '/media': 'http://localhost:3000', // product photos, same-origin so WebGL can use them as textures
    },
  },
});
