import { defineConfig } from 'vite'

// The glasses app is a plain web page loaded by the Even app WebView (or the simulator).
export default defineConfig({
  root: 'app',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { outDir: '../dist', emptyOutDir: true },
})
