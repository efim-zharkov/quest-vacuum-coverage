/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev` serves plain http://localhost (fine for the desktop emulator).
// `npm run dev:headset` adds a self-signed HTTPS certificate and listens on the LAN,
// because WebXR on the Quest only works from a secure (https) origin.
export default defineConfig(({ mode }) => ({
  // Relative asset paths so the build works under https://<user>.github.io/<repo>/
  base: './',
  plugins: mode === 'headset' ? [basicSsl()] : [],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // The emulator (iwer + room scenes + DevUI) is large but is only ever
    // downloaded when the page is opened with ?emulate=1.
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      onwarn(warning, warn) {
        // The emulator's UI (React) ships "use client" directives; harmless here.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
        warn(warning);
      },
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
}));
