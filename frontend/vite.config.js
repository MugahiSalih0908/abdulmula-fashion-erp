// vite.config.js
import { defineConfig } from 'vite';
import react            from '@vitejs/plugin-react';
import { VitePWA }      from 'vite-plugin-pwa';
import path             from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType:  'autoUpdate',
      includeAssets: ['favicon.ico', 'icons/*.png'],
      manifest: {
        name:             'Abdulmula Fashion ERP',
        short_name:       'AF ERP',
        description:      'Premium POS & ERP — Abdulmula Fashion, Juba, South Sudan',
        // White status / title bar to match the white app bar (Android installed app).
        theme_color:      '#ffffff',
        background_color: '#ffffff',
        display:          'standalone',
        orientation:      'portrait-primary',
        start_url:        '/',
        scope:            '/',
        icons: [
          { src: '/icons/icon-192.png',          sizes: '192x192', type: 'image/png', purpose: 'any'      },
          { src: '/icons/icon-512.png',          sizes: '512x512', type: 'image/png', purpose: 'any'      },
          // Same AF logo, padded into the maskable safe zone so Android never crops it.
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ],
        shortcuts: [
          { name: 'POS',       url: '/pos',       icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
          { name: 'Dashboard', url: '/dashboard', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] }
        ]
      },
      workbox: {
        runtimeCaching: [
          {
            urlPattern: /\/api\/products/,
            handler:    'StaleWhileRevalidate',
            options: {
              cacheName:         'products-cache',
              expiration:        { maxEntries: 500, maxAgeSeconds: 86400 },
              cacheableResponse: { statuses: [0, 200] }
            }
          },
          {
            urlPattern: /\/api\/customers/,
            handler:    'StaleWhileRevalidate',
            options: {
              cacheName:  'customers-cache',
              expiration: { maxEntries: 300, maxAgeSeconds: 86400 }
            }
          },
          {
            urlPattern: /\/api\/dashboard/,
            handler:    'NetworkFirst',
            options:    { cacheName: 'dashboard-cache', networkTimeoutSeconds: 5 }
          }
        ],
        globPatterns:          ['**/*.{js,css,html,ico,png,svg,woff2}'],
        navigateFallback:      'index.html',
        cleanupOutdatedCaches: true,
        skipWaiting:           true,
        clientsClaim:          true
      }
    })
  ],
  server: {
    port: 5173,
    proxy: {
      // Development safety: the dev server never forwards anything to production.
      // /api goes to the local mock API (npm run dev:mock), which only serves sample data.
      '/api': { target: 'http://127.0.0.1:5199', changeOrigin: true }
    }
  }
});
