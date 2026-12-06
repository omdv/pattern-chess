import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const base = process.env.BASE_PATH || '/';

export default defineConfig({
  base,
  plugins: [react(), VitePWA({
    registerType: 'prompt',
    injectRegister: null,
    includeAssets: ['apple-touch-icon.png', 'icon.svg', 'pieces/**/*'],
    manifest: {
      name: 'Pattern Chess',
      short_name: 'Pattern Chess',
      description: 'Local-first chess tactics training',
      start_url: base,
      scope: base,
      display: 'standalone',
      theme_color: '#ede9e0',
      background_color: '#ede9e0',
      icons: [
        { src: `${base}icon-192.png`, sizes: '192x192', type: 'image/png' },
        { src: `${base}icon-512.png`, sizes: '512x512', type: 'image/png' },
      ],
    },
    workbox: {
      globPatterns: ['**/*.{html,js,css,svg,png,ico}'],
      navigateFallback: `${base}index.html`,
    },
  })],
});
