/** 用 esbuild 把 src/client/index.js 打包成 ModuleLoader 懒加载格式：lib/client.js。 */
import { build } from 'esbuild'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

rmSync(join(ROOT, 'lib'), { recursive: true, force: true })

await build({
  absWorkingDir: ROOT,
  entryPoints: ['src/client/index.js'],
  outfile: 'lib/client.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  charset: 'utf8',
  sourcemap: true,
  keepNames: true,
  logLevel: 'info',
  loader: { '.css': 'text' },
})

console.error('Build complete: lib/client.js')
