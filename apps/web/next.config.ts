import type { NextConfig } from 'next'
import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8'))
const repoRoot = resolve(__dirname, '../..')

function readGitSha(): string | null {
  try {
    return execSync('git rev-parse HEAD', { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return null
  }
}

const buildSha =
  process.env.APP_COMMIT_SHA || process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || readGitSha() || 'local'
const buildTime = process.env.APP_BUILD_TIME || new Date().toISOString()

/** どの画面を開いても必ず読む入口。ここの部品をほかのファイルへ写すと、その分だけ最初に配る量が増える。 */
const ALWAYS_LOADED = new Set(['app/global-error', 'app/not-found'])

const nextConfig: NextConfig = {
  output: 'export',
  transpilePackages: ['@line-crm/shared'],
  // 共有の入口全体ではなく、各画面が使う名前の宣言元を読む。
  experimental: { optimizePackageImports: ['@line-crm/shared'] },
  env: {
    APP_VERSION: pkg.version,
    APP_COMMIT_SHA: buildSha.slice(0, 12),
    APP_COMMIT_SHA_FULL: buildSha,
    APP_BUILD_TIME: buildTime,
  },
  webpack(config, { isServer, dev }) {
    const splitChunks = config.optimization?.splitChunks
    if (isServer || dev || !splitChunks) return config
    // 小さい部品は既定では共有されず、読む側ごとに写しができる。必ず読む部品だけを1つのファイルにまとめる。
    splitChunks.cacheGroups = {
      ...splitChunks.cacheGroups,
      alwaysLoaded: {
        name: 'always-loaded',
        chunks: 'initial',
        enforce: true,
        minChunks: 2,
        priority: 25,
        // CSS は読む順番で見た目が決まるので、分け方を変えない。
        test: (module: { type: string }, { chunkGraph }: { chunkGraph: { getModuleChunksIterable(module: unknown): Iterable<{ name?: string | null }> } }) =>
          module.type.startsWith('javascript/')
          && [...chunkGraph.getModuleChunksIterable(module)].some(chunk => ALWAYS_LOADED.has(chunk.name ?? '')),
      },
    }
    return config
  },
}
export default nextConfig
