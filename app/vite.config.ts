import { defineConfig } from 'vite'
import { backendFor, loadOrigins } from '../shared/origin.ts'

// The glasses app is a plain web page loaded by the Even app WebView (or the simulator).
// Its default server: the HTTPS origin from tta.config.json in the store build, 127.0.0.1 in dev.
export default defineConfig(({ mode }) => {
  const origins = loadOrigins(new URL('../tta.config.json', import.meta.url).pathname)
  return {
    root: 'app',
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    build: { outDir: '../dist', emptyOutDir: true },
    define: { 'import.meta.env.VITE_API_BASE': JSON.stringify(process.env.VITE_API_BASE ?? backendFor(mode, origins)) },
  }
})
