import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  root: fileURLToPath(new URL('./preview', import.meta.url)),
  base: '/customer-booking-preview/',
  plugins: [react()],
  resolve: { alias: { '@line/liff': fileURLToPath(new URL('./preview/line-sdk.ts',import.meta.url)) } },
  // 公開環境のAPIホストを見本に持ち込まない。
  define: { 'import.meta.env.VITE_API_BASE': JSON.stringify(''), 'import.meta.env.VITE_DEFAULT_LIFF_ID': JSON.stringify('') },
  css: { postcss: fileURLToPath(new URL('.', import.meta.url)) },
  build: { outDir: fileURLToPath(new URL('../web/public/customer-booking-preview', import.meta.url)), emptyOutDir: true },
});
