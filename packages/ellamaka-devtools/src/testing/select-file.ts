import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const BUN_TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/
const BUN_VALUE_FLAGS = new Set(["--conditions", "--preload", "--timeout", "--max-concurrency", "--config"])

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const nativeTitle = (text: string) => text.split(" > ").map(escapeRegex).join("(?: | > )")

function bunOptions(script: string) {
  const args = /(?:^| && )bun test(?:\s+(.*))?$/.exec(script)?.[1] ?? ""
  const tokens = args.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  const selected: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === undefined) continue
    const flag = token.split("=", 1)[0]
    if (flag === undefined) continue
    if (flag === "--force-exit") selected.push(flag)
    if (!BUN_VALUE_FLAGS.has(flag)) continue
    if (token.includes("=")) selected.push(token)
    else {
      const next = tokens[index + 1]
      if (next !== undefined) {
        selected.push(token, next)
        index++
      }
    }
  }
  return selected
}

export function selectTestFile(root: string, file: string, name?: string) {
  const fullPath = join(root, file)
  if (
    !BUN_TEST_FILE.test(file) ||
    file
      .split("/")
      .some((part) => !part || part === "." || part === ".." || part === "fixtures" || part.startsWith(".")) ||
    /[\\\r\n\0]/.test(file) ||
    !existsSync(fullPath) ||
    realpathSync(fullPath) !== fullPath ||
    !statSync(fullPath).isFile()
  )
    throw new Error(`Not an exact repository-relative test file: ${file}`)
  if (name !== undefined && (!name.trim() || /[\r\n\0]/.test(name)))
    throw new Error("Provide a complete test case name")

  if (/^scripts\/lib\/[^/]+\.test\.ts$/.test(file)) {
    return bunFile(".", file, ["--config", "/dev/null"], name)
  }
  if (!file.startsWith("packages/")) throw new Error(`No test runner owns ${file}`)
  let cwd = dirname(file)
  while (cwd !== "packages" && !existsSync(join(root, cwd, "package.json"))) cwd = dirname(cwd)
  if (cwd === "packages") throw new Error(`No test runner owns ${file}`)
  const localFile = relative(cwd, file)
  const manifest: { scripts?: Record<string, string> } = JSON.parse(
    readFileSync(join(root, cwd, "package.json"), "utf8"),
  )

  if (cwd === "packages/ellamaka-app" && /^e2e\/.*\.spec\.[jt]sx?$/.test(localFile)) {
    const pattern = `${escapeRegex(localFile)}$`
    // Playwright's grep input includes the project and filename before the
    // space-joined title. Verify the reported title separately after execution.
    const titleFile = escapeRegex(localFile.slice("e2e/".length)).replaceAll("/", "[/\\\\\\\\]")
    const grep = name === undefined ? [] : ["--grep", `^\\s*\\S+ ${titleFile} ${nativeTitle(name)}$`]
    return {
      cwd,
      cases: "playwright" as const,
      command: ["bun", "run", "test:e2e", pattern, ...grep],
      expectedName: name,
    }
  }
  if (manifest.scripts?.["test:file"]) return bunFile(cwd, localFile, [], name, ["bun", "run", "test:file"])
  const script = manifest.scripts?.["test:ci"]
  if (!script || !/(?:^| && )bun test(?:\s|$)/.test(script)) throw new Error(`No Bun test runner owns ${file}`)
  return bunFile(cwd, localFile, bunOptions(script), name)
}

function bunFile(cwd: string, file: string, options: string[], name?: string, runner = ["bun", "test"]) {
  return {
    cwd,
    cases: "bun" as const,
    command: [...runner, ...options, `./${file}`, ...(name === undefined ? [] : ["-t", `^${nativeTitle(name)}$`])],
    expectedName: name,
    expectedFile: true,
  }
}
