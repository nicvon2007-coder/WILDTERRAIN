import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { cpSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import { manusGameTuning } from './scripts/manus-tuning/vite.mjs'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const ASSET_MIME: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

/**
 * The game's binary assets live in `assets/` (tracked in Git) rather than Manus Storage.
 * - Dev/preview: serve `/assets/...` straight from that directory.
 * - Build: copy `assets/` into `dist/assets/` so the deployed site is self-contained.
 */
function localGameAssets(): Plugin {
  let root = process.cwd()
  let isBuild = false
  const middleware = (req: { url?: string; method?: string }, res: any, next: () => void) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    if (!pathname.startsWith('/assets/')) return next()
    let rel: string
    try {
      rel = decodeURIComponent(pathname.slice('/assets/'.length))
    } catch {
      return next()
    }
    const base = resolve(root, 'assets')
    const file = resolve(base, rel)
    if (!file.startsWith(base + sep) || !existsSync(file) || !statSync(file).isFile()) return next()
    const info = statSync(file)
    res.writeHead(200, {
      'Content-Type': ASSET_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
    })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file).pipe(res)
  }
  return {
    name: 'wildterra-local-game-assets',
    configResolved(config) {
      root = config.root
      isBuild = config.command === 'build'
    },
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
    writeBundle() {
      if (!isBuild) return
      const src = join(root, 'assets')
      if (!existsSync(src)) return
      const dest = join(root, 'dist', 'assets')
      mkdirSync(dest, { recursive: true })
      cpSync(src, dest, { recursive: true })
    },
  }
}

// Absolute base so direct/deep URL refreshes load hashed JS, fonts and game assets correctly.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', ['HOST', 'PORT'])
  const port = Number(env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
  return {
    base: '/',
    plugins: [manusGameTuning(), localGameAssets()],
    server: {
      host: env.HOST ?? '127.0.0.1', port, strictPort: true,
      allowedHosts: ['.manuspre.computer', '.manus.computer', '.manus-asia.computer', '.manuscomputer.ai', '.manusvm.computer', 'localhost', '127.0.0.1'],
    },
    build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 4600, sourcemap: false },
    test: { environment: 'node', include: ['tests/**/*.test.{ts,mjs}'] },
  }
})
