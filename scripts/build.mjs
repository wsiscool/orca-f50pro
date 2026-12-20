import * as esbuild from 'esbuild'
import { mkdir, copyFile, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const watchMode = process.argv.includes('--watch')

await mkdir(resolve(root, 'dist'), { recursive: true })
await mkdir(resolve(root, 'panel'), { recursive: true })

const workerOptions = {
  entryPoints: [resolve(root, 'src/worker/index.ts')],
  outfile: resolve(root, 'dist/worker.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: false
}

const panelOptions = {
  entryPoints: [resolve(root, 'src/panel/main.tsx')],
  outfile: resolve(root, 'panel/app.js'),
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  minify: true,
  sourcemap: false
}

async function copyStaticAssets() {
  await copyFile(resolve(root, 'src/panel/index.html'), resolve(root, 'panel/index.html'))
  await copyFile(resolve(root, 'src/panel/styles.css'), resolve(root, 'panel/styles.css'))
}

async function stageCleanPluginDir() {
  const stage = resolve(root, 'plugin')
  await rm(stage, { recursive: true, force: true })
  await mkdir(resolve(stage, 'dist'), { recursive: true })
  await mkdir(resolve(stage, 'panel'), { recursive: true })
  await mkdir(resolve(stage, 'assets'), { recursive: true })
  await Promise.all([
    copyFile(resolve(root, 'orca-plugin.json'), resolve(stage, 'orca-plugin.json')),
    copyFile(resolve(root, 'LICENSE'), resolve(stage, 'LICENSE')),
    copyFile(resolve(root, 'README.md'), resolve(stage, 'README.md')),
    copyFile(resolve(root, 'assets/icon.png'), resolve(stage, 'assets/icon.png')),
    copyFile(resolve(root, 'dist/worker.mjs'), resolve(stage, 'dist/worker.mjs')),
    copyFile(resolve(root, 'panel/index.html'), resolve(stage, 'panel/index.html')),
    copyFile(resolve(root, 'panel/app.js'), resolve(stage, 'panel/app.js')),
    copyFile(resolve(root, 'panel/styles.css'), resolve(stage, 'panel/styles.css'))
  ])
}

if (watchMode) {
  const stagePlugin = {
    name: 'stage-clean-plugin',
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length === 0) {
          await copyStaticAssets()
          await stageCleanPluginDir()
        }
      })
    }
  }
  const [workerCtx, panelCtx] = await Promise.all([
    esbuild.context({ ...workerOptions, plugins: [stagePlugin] }),
    esbuild.context({ ...panelOptions, plugins: [stagePlugin] })
  ])
  await copyStaticAssets()
  await Promise.all([workerCtx.watch(), panelCtx.watch()])
  console.log('[orca-f50pro] watching worker and panel bundles (staged at ./plugin)...')
} else {
  await Promise.all([esbuild.build(workerOptions), esbuild.build(panelOptions), copyStaticAssets()])
  await stageCleanPluginDir()
  console.log('[orca-f50pro] built dist/worker.mjs, panel/app.js and staged clean ./plugin')
}
