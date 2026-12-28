import type { BunPlugin } from "bun"
import { readFileSync, realpathSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const sdk = path.resolve(import.meta.dir, "..")
const repo = path.resolve(sdk, "../../..")
const entry = path.resolve(sdk, "../../opencode/src/sdk/local-worker.ts")
const outdir = path.join(sdk, "dist/local")

const CJS_WORKER_URL_BANNER = [
  "const __ellamakaWorkerUrl = (() => {",
  '  const { isAbsolute } = require("node:path");',
  '  const { pathToFileURL } = require("node:url");',
  '  if (typeof __filename === "string" && isAbsolute(__filename) && !__filename.endsWith("[worker eval]")) {',
  "    return pathToFileURL(__filename).href;",
  "  }",
  "  return pathToFileURL(process.execPath).href;",
  "})();",
].join("\n")

interface SourceReplacement {
  label: string
  filter: RegExp
  match: string | RegExp
  replace: string
}

/**
 * Third-party CommonJS modules whose `__dirname` / `__filename` / `require.resolve`
 * expressions Bun expands into build-machine absolute paths during bundling.
 */
const PATH_LEAK_REPLACEMENTS: SourceReplacement[] = [
  {
    label: "node-gyp usage path",
    filter: /[/\\]node_modules[/\\]node-gyp[/\\]lib[/\\]node-gyp\.js$/,
    match: "path.resolve(__dirname, '..')",
    replace: "''",
  },
  {
    label: "@npmcli/config node-gyp default",
    filter: /[/\\]node_modules[/\\]@npmcli[/\\]config[/\\]lib[/\\]definitions[/\\]definitions\.js$/,
    match: "return require.resolve('node-gyp/bin/node-gyp.js')",
    replace: "return ''",
  },
  {
    label: "@npmcli/run-script make-spawn-args node-gyp",
    filter: /[/\\]node_modules[/\\]@npmcli[/\\]run-script[/\\]lib[/\\]make-spawn-args\.js$/,
    match: "npm_config_node_gyp = require.resolve('node-gyp/bin/node-gyp.js')",
    replace:
      "npm_config_node_gyp = (() => { try { const r = require.resolve; return r('node-gyp/bin/node-gyp.js') } catch { return '' } })()",
  },
  {
    label: "@npmcli/run-script nodeGypPath",
    filter: /[/\\]node_modules[/\\]@npmcli[/\\]run-script[/\\]lib[/\\]set-path\.js$/,
    match: "const nodeGypPath = resolve(__dirname, '../lib/node-gyp-bin')",
    replace: "const nodeGypPath = ''",
  },
  {
    label: "@npmcli/arborist debug cwd check",
    filter: /[/\\]node_modules[/\\]@npmcli[/\\]arborist[/\\]lib[/\\]debug\.js$/,
    match: "process.cwd() === require('node:path').resolve(__dirname, '..')",
    replace: "false",
  },
  {
    label: "write-file-atomic temp hash salt",
    filter: /[/\\]node_modules[/\\]write-file-atomic[/\\]lib[/\\]index\.js$/,
    match: ".update(__filename)",
    replace: ".update('write-file-atomic')",
  },
]

/**
 * Replacements needed only for the pure CommonJS Worker (`dist/local/worker.cjs`)
 * so zero `import.meta` syntax or build-machine paths survive for `node --check`
 * and `new Worker(code, { eval: true })`.
 */
const CJS_SYNTAX_REPLACEMENTS: SourceReplacement[] = [
  {
    label: "effect ConfigProvider import.meta?.env",
    filter: /[/\\]node_modules[/\\]effect[/\\]dist[/\\]ConfigProvider\.js$/,
    match: "...import.meta?.env",
    replace: "...(undefined)",
  },
  {
    label: "ellamaka-core npm-config import.meta.url",
    filter: /[/\\]packages[/\\]ellamaka-core[/\\]src[/\\]npm-config\.ts$/,
    match: 'const npmPath = fileURLToPath(new URL("..", import.meta.url))',
    replace: 'const npmPath = fileURLToPath(new URL("..", __ellamakaWorkerUrl))',
  },
  {
    label: "ellamaka-core npm import.meta.resolve",
    filter: /[/\\]packages[/\\]ellamaka-core[/\\]src[/\\]npm\.ts$/,
    match: 'const resolved = typeof Bun !== "undefined" ? import.meta.resolve(name, dir) : import.meta.resolve(dir)',
    replace:
      'const resolveFn = require.resolve; const resolved = require("node:url").pathToFileURL(resolveFn(dir)).href',
  },
]

function applyReplacement(source: string, rule: SourceReplacement, filePath: string): string {
  const matched = typeof rule.match === "string" ? source.includes(rule.match) : rule.match.test(source)
  if (!matched) throw new Error(`local Worker bundle rule "${rule.label}" did not match ${filePath}`)
  return source.replace(rule.match, rule.replace)
}

function createBundlePlugins(format: "cjs" | "esm"): BunPlugin[] {
  const replacements =
    format === "cjs" ? [...PATH_LEAK_REPLACEMENTS, ...CJS_SYNTAX_REPLACEMENTS] : PATH_LEAK_REPLACEMENTS
  return [
    {
      name: "prefer-jsonc-esm",
      setup(build) {
        build.onResolve({ filter: /^jsonc-parser$/ }, () => ({
          path: path.resolve(sdk, "../../../node_modules/jsonc-parser/lib/esm/main.js"),
        }))
      },
    },
    {
      name: `sanitize-local-worker-${format}`,
      setup(build) {
        for (const rule of replacements) {
          build.onLoad({ filter: rule.filter }, (args) => {
            const loader = args.path.endsWith(".ts") ? "ts" : "js"
            const source = readFileSync(args.path, "utf8")
            return { contents: applyReplacement(source, rule, args.path), loader }
          })
        }
      },
    },
  ]
}

function addPathVariants(out: Set<string>, value: string): void {
  if (!value) return
  out.add(value)
  out.add(value.replace(/\\/g, "/"))
  // Match JS/JSON string-escaped backslashes (e.g. "D:\\coding\\workspace").
  out.add(value.replace(/\\/g, "\\\\"))
}

function uniqueRealPaths(candidates: string[]): string[] {
  const out = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate) continue
    addPathVariants(out, candidate)
    try {
      addPathVariants(out, realpathSync(candidate))
    } catch {
      // Ignore paths that cannot be resolved on this host.
    }
  }
  return [...out].filter((entry) => entry.length >= 4)
}

export interface LocalWorkerScanOptions {
  format: "cjs" | "esm"
  repoRoot?: string
  cwd?: string
  homedir?: string
}

/**
 * Scan a bundled local Worker artifact for leftover `import.meta` (CJS only)
 * and leaked build-machine absolute paths.
 */
export function findLocalWorkerViolations(source: string, options: LocalWorkerScanOptions): string[] {
  const violations: string[] = []
  if (options.format === "cjs" && source.includes("import.meta")) {
    violations.push("CJS Worker contains forbidden import.meta syntax")
  }
  const forbiddenPaths = uniqueRealPaths([
    options.repoRoot ?? repo,
    options.cwd ?? process.cwd(),
    options.homedir ?? os.homedir(),
    sdk,
  ])
  for (const hostPath of forbiddenPaths) {
    if (source.includes(hostPath)) {
      violations.push(`Worker leaks build-machine absolute path: ${hostPath}`)
    }
  }
  const mountPatterns: { label: string; pattern: RegExp }[] = [
    { label: "macOS /Volumes path", pattern: /\/Volumes\/[A-Za-z0-9._-]+\// },
    { label: "macOS /Users path", pattern: /\/Users\/[A-Za-z0-9._-]+\// },
    { label: "Linux /home path", pattern: /\/home\/[A-Za-z0-9._-]+\// },
    { label: "Windows user path", pattern: /[A-Za-z]:\\{1,2}Users\\{1,2}[^\\'"\s]+\\{1,2}/ },
  ]
  for (const { label, pattern } of mountPatterns) {
    const match = source.match(pattern)
    if (match) violations.push(`Worker leaks ${label}: ${match[0]}`)
  }
  return violations
}

function assertLocalWorkerFile(filePath: string, format: "cjs" | "esm"): void {
  const source = readFileSync(filePath, "utf8")
  const violations = findLocalWorkerViolations(source, { format })
  if (violations.length > 0) {
    throw new Error(`${path.basename(filePath)} failed static verification:\n- ${violations.join("\n- ")}`)
  }
  if (format === "cjs") {
    const nodeExec = Bun.which("node")
    if (!nodeExec) throw new Error("node executable is required to verify dist/local/worker.cjs with node --check")
    const check = Bun.spawnSync([nodeExec, "--check", filePath], { stdout: "pipe", stderr: "pipe" })
    if (check.exitCode !== 0) {
      throw new Error(`node --check failed for ${filePath}:\n${check.stderr.toString()}`)
    }
  }
}

async function bundleTarget(format: "cjs" | "esm", naming: "worker.cjs" | "worker.js"): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    outdir,
    naming,
    target: "node",
    format,
    minify: false,
    sourcemap: "none",
    external: ["node:*"],
    ...(format === "cjs" ? { banner: CJS_WORKER_URL_BANNER } : {}),
    plugins: createBundlePlugins(format),
  })
  if (!result.success) throw new AggregateError(result.logs, `failed to bundle local SDK Worker (${naming})`)
  return path.join(outdir, naming)
}

if (import.meta.main) {
  const cjsFile = await bundleTarget("cjs", "worker.cjs")
  const esmFile = await bundleTarget("esm", "worker.js")
  assertLocalWorkerFile(cjsFile, "cjs")
  assertLocalWorkerFile(esmFile, "esm")
}
