#!/usr/bin/env bun
import { fileURLToPath } from "url"

const dir = fileURLToPath(new URL("..", import.meta.url))
process.chdir(dir)

import { $ } from "bun"
import path from "path"
import ts from "typescript"

import { createClient } from "@hey-api/openapi-ts"
import { normalizeGeneratedUnions } from "./normalize-unions"

const opencode = path.resolve(dir, "../../opencode")

const generated =
  await $`${process.execPath} ${path.join(opencode, "../ellamaka-devtools/src/generate/generate-openapi.ts")}`
    .cwd(opencode)
    .text()
const contract: unknown = JSON.parse(generated)
const paths: unknown = typeof contract === "object" && contract !== null ? Reflect.get(contract, "paths") : undefined
if (typeof paths !== "object" || paths === null) throw new Error("SDK OpenAPI generation returned no paths")
if (Object.keys(paths).some((path) => path.startsWith("/workbench/")))
  throw new Error("SDK OpenAPI must not contain Official App BFF operations")
await Bun.write(path.join(dir, "openapi.json"), generated)
await Bun.write(path.join(dir, "src/openapi.json"), generated)

await createClient({
  input: "./openapi.json",
  output: {
    path: "./src/v2/gen",
    tsConfigPath: path.join(dir, "tsconfig.json"),
    clean: true,
  },
  plugins: [
    {
      name: "@hey-api/typescript",
      exportFromIndex: false,
    },
    {
      name: "@hey-api/sdk",
      instance: "OpencodeClient",
      exportFromIndex: false,
      auth: false,
      paramsStructure: "flat",
    },
    {
      name: "@hey-api/client-fetch",
      exportFromIndex: false,
      baseUrl: "http://localhost:4096",
    },
  ],
})

// Remove redundant union members emitted by the generator while preserving their meaning.
const typesPath = "./src/v2/gen/types.gen.ts"
await Bun.write(typesPath, normalizeGeneratedUnions(await Bun.file(typesPath).text()))

// @hey-api/openapi-ts 0.90.10 checks each flat body property's own `required`
// instead of the enclosing object's list. Use the correctly generated Data
// types for these new operations, leaving legacy calls and serialization alone.
const sdkPath = "./src/v2/gen/sdk.gen.ts"
const sdkSource = await Bun.file(sdkPath).text()
const sdkFile = ts.createSourceFile(sdkPath, sdkSource, ts.ScriptTarget.Latest, true)
const df = sdkFile.statements.find(
  (statement): statement is ts.ClassDeclaration => ts.isClassDeclaration(statement) && statement.name?.text === "Df",
)
const methods = ["create", "update", "remove"] as const
const inputs = methods.map((method) => `WopalSpaceSpaceDf${method[0].toUpperCase()}${method.slice(1)}Data`)
const edits = methods.map((method, index) => {
  const declaration = df?.members.find(
    (member): member is ts.MethodDeclaration =>
      ts.isMethodDeclaration(member) && member.name.getText(sdkFile) === method,
  )
  const params = declaration?.parameters[0]
  if (!params?.type || params.name.getText(sdkFile) !== "parameters" || !ts.isTypeLiteralNode(params.type)) {
    throw new Error(`Flat DF input patch did not apply to ${method}; @hey-api/openapi-ts output may have changed`)
  }
  const type = inputs[index]
  return {
    start: params.type.getStart(sdkFile),
    end: params.type.end,
    replacement: `${type}["path"] & ${type}["body"]`,
  }
})
let patchedSdk = sdkSource
for (const { start, end, replacement } of edits.sort((a, b) => b.start - a.start)) {
  patchedSdk = patchedSdk.slice(0, start) + replacement + patchedSdk.slice(end)
}
const importLine = `import type { ${inputs.join(", ")} } from "./types.gen.js"\n`
await Bun.write(sdkPath, patchedSdk.replace(/^(\/\/[^\n]+\n)/, `$1\n${importLine}`))

// Patch a @hey-api/openapi-ts codegen bug: SseFn incorrectly passes the
// endpoint's TError into the second generic of ServerSentEventsResult, which
// is the AsyncGenerator's TReturn slot. Iterator return values have nothing
// to do with HTTP errors, and any consumer that calls `.return()` or returns
// from a mock generator gets type-checked against the wrong shape. Drop the
// arg so TReturn defaults to void.
const sseTypesPath = "./src/v2/gen/client/types.gen.ts"
const sseTypesFile = Bun.file(sseTypesPath)
const sseTypesSource = await sseTypesFile.text()
const sseTypesPatched = sseTypesSource.replace(
  "=> Promise<ServerSentEventsResult<TData, TError>>",
  "=> Promise<ServerSentEventsResult<TData>>",
)
if (sseTypesPatched === sseTypesSource) {
  throw new Error(`SseFn patch did not apply; @hey-api/openapi-ts output may have changed (${sseTypesPath})`)
}
await Bun.write(sseTypesPath, sseTypesPatched)

await $`bun prettier --write src/v2`
await $`rm -rf dist tsconfig.tsbuildinfo`
await $`bun run build`
await $`rm openapi.json`
