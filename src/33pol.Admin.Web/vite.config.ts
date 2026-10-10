import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solid()],
  base: '/admin/',
  build: {
    outDir: '../33pol.App/wwwroot/admin',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/pages/ratelimits/')) return 'ratelimits';
          // Named, so the rate-limit chunk does not swallow what its table reads names from.
          if (/\/stores\/(keys|tenants|modelOptions)\.ts$/.test(id)) return 'access';
        },
      },
    },
  },
});
