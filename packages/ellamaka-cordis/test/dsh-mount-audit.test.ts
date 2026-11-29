import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

/**
 * B-01 audit: production mount paths must never fall back to the host package
 * closure.
 *
 * Packaged hosts (CLI bundle, Desktop sidecar) ship WITHOUT `@deepseek-ai/*`
 * in their own closure, so `new CordisHub(null)` with no injected context, or
 * any lazy `createPackageDshRuntimeApi()` fallback reached at mount time,
 * fails at runtime on a packaged host.
 *
 * These are cross-package entry files whose only observable behavior needs a
 * packaged Electron sidecar or a compiled CLI binary to exercise; there is no
 * importable seam that answers "what arguments does sidecar.ts pass to
 * bootDshWeb". So the audit parses each entry with the TypeScript compiler and
 * asserts on the AST — call targets, argument object properties, and statement
 * order — instead of matching raw source text. A rename inside a comment or a
 * reformatted call cannot satisfy these checks; only the real node shape can.
 */

const root = join(import.meta.dir, "..", "..", "..")

function parseSource(relative: string): ts.SourceFile {
  const text = readFileSync(join(root, relative), "utf-8")
  return ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true)
}

/** Strip wrappers that do not change the value: parens, casts, await, `!`. */
function unwrap(node: ts.Node | undefined): ts.Node | undefined {
  let current = node
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isAwaitExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      (ts.isTypeAssertionExpression?.(current) ?? false))
  ) {
    current = current.expression
  }
  return current
}

/** Dotted source name of an expression: `a.b.c`, `fn()`, `new X()`, or undefined. */
function dottedName(node: ts.Node | undefined): string | undefined {
  const expr = unwrap(node)
  if (!expr) return undefined
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) {
    const left = dottedName(expr.expression)
    return left === undefined ? undefined : `${left}.${expr.name.text}`
  }
  if (ts.isCallExpression(expr)) {
    const inner = dottedName(expr.expression)
    return inner === undefined ? undefined : `${inner}()`
  }
  if (ts.isNewExpression(expr)) {
    const inner = dottedName(expr.expression)
    return inner === undefined ? undefined : `new ${inner}()`
  }
  return undefined
}

/** Walk every node once. */
function walk(source: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const recur = (node: ts.Node) => {
    visit(node)
    ts.forEachChild(node, recur)
  }
  recur(source)
}

/** Calls whose callee resolves to `name` (a dotted source name, e.g. `bootDshWeb`). */
function callsNamed(source: ts.SourceFile, name: string): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  walk(source, (node) => {
    if (ts.isCallExpression(node) && dottedName(node.expression) === name) found.push(node)
  })
  return found
}

/** `new X(...)` expressions whose type name is `name`. */
function newExpressionsNamed(source: ts.SourceFile, name: string): ts.NewExpression[] {
  const found: ts.NewExpression[] = []
  walk(source, (node) => {
    if (ts.isNewExpression(node) && dottedName(node.expression) === name) found.push(node)
  })
  return found
}

/** Property `name -> initializer` of an object-literal expression. */
function objectLiteralProperties(node: ts.Node | undefined): Map<string, ts.Node | undefined> {
  const properties = new Map<string, ts.Node | undefined>()
  const object = unwrap(node)
  if (!object || !ts.isObjectLiteralExpression(object)) return properties
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property)) {
      const name =
        ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name) ? property.name.text : undefined
      if (name !== undefined) properties.set(name, property.initializer)
    } else if (ts.isShorthandPropertyAssignment(property)) {
      properties.set(property.name.text, property.name)
    }
  }
  return properties
}

/** The literal object argument of a call, as `name -> initializer`. */
function objectArgumentProperties(call: ts.CallExpression): Map<string, ts.Node | undefined> {
  return objectLiteralProperties(call.arguments[0])
}

/** `null` literal check without depending on a version-specific ts helper. */
function isNullLiteral(node: ts.Node | undefined): boolean {
  const target = unwrap(node)
  return target !== undefined && target.kind === ts.SyntaxKind.NullKeyword
}

/** The function-like declaration that contains `node`, if any. */
function enclosingFunction(
  node: ts.Node,
): ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | undefined {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (ts.isFunctionDeclaration(current) || ts.isArrowFunction(current) || ts.isFunctionExpression(current)) {
      return current
    }
    current = current.parent
  }
  return undefined
}

/** Search `body` for the first `if` predicate that references every `name`. */
function findIfReturningUndefined(body: ts.Node, matches: (names: Set<string>) => boolean): ts.IfStatement | undefined {
  let found: ts.IfStatement | undefined
  walk(body as ts.SourceFile, (node) => {
    if (found || !ts.isIfStatement(node)) return
    if (matches(referencedDottedNames(node.expression)) && returnsUndefined(node.thenStatement)) found = node
  })
  return found
}

/** Every dotted name referenced inside a subtree (best effort, no type check). */
function referencedDottedNames(node: ts.Node | undefined): Set<string> {
  const names = new Set<string>()
  if (!node) return names
  walk(node as ts.SourceFile, (current) => {
    if (ts.isPropertyAccessExpression(current)) {
      const name = dottedName(current)
      if (name !== undefined) names.add(name)
    } else if (ts.isIdentifier(current)) {
      names.add(current.text)
    }
  })
  return names
}

function returnsUndefined(node: ts.Node | undefined): boolean {
  if (!node) return false
  let found = false
  walk(node as ts.SourceFile, (current) => {
    if (!found && ts.isReturnStatement(current) && current.expression === undefined) found = true
    if (!found && ts.isReturnStatement(current) && ts.isIdentifier(current.expression ?? ({} as ts.Node))) {
      if ((current.expression as ts.Identifier).text === "undefined") found = true
    }
  })
  return found
}

function functionNamed(source: ts.SourceFile, name: string): ts.FunctionDeclaration | undefined {
  let found: ts.FunctionDeclaration | undefined
  walk(source, (node) => {
    if (!found && ts.isFunctionDeclaration(node) && node.name?.text === name) found = node
  })
  return found
}

// ---------------------------------------------------------------------------
// B-01: production mount sites inject the closure-resolved runtime
// ---------------------------------------------------------------------------

describe("B-01: production mount sites inject the closure-resolved runtime", () => {
  test("serve constructs CordisHub only with an injected closure context", () => {
    const source = parseSource("packages/opencode/src/cli/cmd/dsh-mount.ts")
    const hubs = newExpressionsNamed(source, "CordisHub")
    expect(hubs.length).toBeGreaterThan(0)
    for (const hub of hubs) {
      const [first, second] = hub.arguments ?? []
      // A null hub with no second argument falls back to the package closure.
      if (isNullLiteral(first)) {
        const properties = objectLiteralProperties(second)
        const context = properties.get("context")
        expect(context, "a null CordisHub must inject a closure context").toBeDefined()
        expect(dottedName(context)).toMatch(/^new .*\.cordis\.Context\(\)$/)
      } else {
        throw new Error("CordisHub must be constructed with `null` and an injected context")
      }
    }
    // The web container boots in the managed child through the closure entry.
    const childArgs = callsNamed(source, "webChildArgs")
    expect(childArgs).toHaveLength(1)
    expect(dottedName(childArgs[0]?.arguments[0])).toBe("resolveEllamakaCommand()")
  })

  test("the TUI tool container constructs CordisHub only with an injected closure context", () => {
    const source = parseSource("packages/opencode/src/cli/cmd/tui/dsh-mount.ts")
    const hubs = newExpressionsNamed(source, "CordisHub")
    expect(hubs).toHaveLength(1)
    const hub = hubs[0]!
    const [first, second] = hub.arguments ?? []
    expect(isNullLiteral(first)).toBe(true)
    const properties = objectLiteralProperties(second)
    expect(dottedName(properties.get("context"))).toMatch(/^new .*\.cordis\.Context\(\)$/)
  })

  test("the desktop sidecar never builds a CordisHub and passes the runtime to every boot", () => {
    const source = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")
    // The sidecar goes through bootDshWeb/bootDshTools, which own their hub.
    expect(newExpressionsNamed(source, "CordisHub")).toHaveLength(0)
    for (const boot of ["bootDshWeb", "bootDshTools"] as const) {
      const calls = callsNamed(source, boot)
      expect(calls, `${boot} must be called once`).toHaveLength(1)
      const properties = objectArgumentProperties(calls[0]!)
      // Both mounts hand the closure runtime into the boot entry point.
      expect(properties.has("runtime"), `${boot} must receive the closure runtime`).toBe(true)
    }
  })

  test("the desktop sidecar supplies the market install worker (ellamakaCommand)", () => {
    const source = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")
    const web = callsNamed(source, "bootDshWeb")[0]
    expect(web).toBeDefined()
    // Without ellamakaCommand the market falls back to spawning the official
    // pnpm installer, which cannot resolve this workspace's private packages.
    expect(objectArgumentProperties(web!).has("ellamakaCommand")).toBe(true)

    // The command resolves through the shared decision table with the engine
    // fallback enabled, so a packaged sidecar without a built binary still
    // finds a usable installer command.
    const resolver = functionNamed(source, "resolveEllamakaInstallCommand")
    expect(resolver).toBeDefined()
    const resolveCalls = callsNamed(
      ts.createSourceFile("inline", resolver!.getText(source), ts.ScriptTarget.Latest, true),
      "resolveInstallCommand",
    )
    expect(resolveCalls.length).toBeGreaterThan(0)
    expect(objectArgumentProperties(resolveCalls[0]!).has("allowEngineFallback")).toBe(true)
  })

  test("serve and desktop bind dshmarket activation to the one host watcher", () => {
    const serve = parseSource("packages/opencode/src/cli/cmd/dsh-mount.ts")
    const desktop = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")

    // serve starts the plugin runtime service that replays installs.
    const startService = callsNamed(serve, "startDshPluginService")
    expect(startService.length).toBeGreaterThan(0)

    // The desktop host exposes pluginActivation, and the watcher binds its
    // replay to that same service so a market install has exactly one loader.
    const binds = callsNamed(desktop, "dshHost.pluginActivation.bind")
    expect(binds).toHaveLength(1)
    // The bind argument is a callback returning `dshPluginService.replay()`.
    const bindArg = unwrap(binds[0]?.arguments[0])
    expect(bindArg && (ts.isArrowFunction(bindArg) || ts.isFunctionExpression(bindArg))).toBe(true)
    const replayed = callsNamed(
      ts.createSourceFile(
        "inline",
        (bindArg as ts.FunctionLikeDeclaration).getText(desktop),
        ts.ScriptTarget.Latest,
        true,
      ),
      "dshPluginService.replay",
    )
    expect(replayed.length, "the bound replay must reach the plugin runtime service").toBeGreaterThan(0)

    let projectActivations = 0
    walk(desktop, (node) => {
      if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name)) return
      if (node.name.text !== "pluginActivation") return
      if (dottedName(node.initializer) === "host.pluginActivation") projectActivations++
    })
    expect(projectActivations).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// B-06 / W-02: degrade boundary and single initialization
// ---------------------------------------------------------------------------

describe("B-06 / W-02: desktop dsh mounts degrade and initialise once", () => {
  test("both dsh mounts catch and continue instead of exiting", () => {
    const source = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")
    for (const name of ["mountDshIfPresent", "mountDshToolsIfPresent"] as const) {
      const fn = functionNamed(source, name)
      expect(fn, `${name} must exist`).toBeDefined()
      let catchClause: ts.CatchClause | undefined
      let exitCalls = 0
      let throws = 0
      let errorLogs = 0
      walk(fn!, (node) => {
        if (ts.isCatchClause(node)) catchClause = node
        if (ts.isCallExpression(node) && dottedName(node.expression) === "process.exit") exitCalls++
        if (ts.isThrowStatement(node)) throws++
      })
      expect(catchClause, `${name} must wrap its mount in a try/catch`).toBeDefined()
      walk(catchClause!.block, (node) => {
        if (ts.isCallExpression(node) && dottedName(node.expression)?.endsWith(".error") === true) errorLogs++
      })
      // A broken closure degrades the profile; it never kills the sidecar.
      expect(exitCalls, `${name} must not exit the sidecar`).toBe(0)
      expect(throws, `${name} must not rethrow from the mount`).toBe(0)
      expect(errorLogs, `${name} must log the degraded mount`).toBeGreaterThan(0)
    }
  })

  test("the shared launch state is initialised at most once per launch", () => {
    const source = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")
    const initialise = functionNamed(source, "initDshLaunch")
    expect(initialise).toBeDefined()
    // `if (dshLaunchState) return dshLaunchState` short-circuits re-entry.
    let shortCircuit = false
    walk(initialise!, (node) => {
      if (!ts.isIfStatement(node)) return
      if (dottedName(node.expression) !== "dshLaunchState") return
      if (returnsUndefined(node.thenStatement) || ts.isReturnStatement(unwrap(node.thenStatement))) shortCircuit = true
    })
    expect(shortCircuit, "initDshLaunch must return the cached launch state on re-entry").toBe(true)

    const initialiseCaller = functionNamed(source, "initializeDsh")
    expect(initialiseCaller).toBeDefined()
    const calls = callsNamed(
      ts.createSourceFile("inline", initialiseCaller!.getText(source), ts.ScriptTarget.Latest, true),
      "initDshLaunch",
    )
    expect(calls, "the launch is prepared exactly once before mounting").toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Home runtime lease audit
// ---------------------------------------------------------------------------

describe("Home runtime lease audit", () => {
  interface LeaseAudit {
    relative: string
    prepare: "prepareDshProfiles" | "prepareDshHost"
    /** The readiness fields the gate must consult. */
    gateFields: string[]
  }

  const audits: LeaseAudit[] = [
    {
      relative: "packages/opencode/src/cli/cmd/dsh-mount.ts",
      prepare: "prepareDshProfiles",
      gateFields: ["web", "tools"],
    },
    { relative: "packages/opencode/src/cli/cmd/tui/dsh-mount.ts", prepare: "prepareDshHost", gateFields: [] },
  ]

  for (const audit of audits) {
    test(`${audit.relative} gates DSH_HOME mutation behind readiness and holds a lease`, () => {
      const source = parseSource(audit.relative)
      const positionOf = (node: ts.Node | undefined) => (node ? node.getStart(source) : -1)

      const prepare = callsNamed(source, audit.prepare)[0]
      expect(prepare, `${audit.prepare} must run`).toBeDefined()

      const admission = callsNamed(source, "acquireDshHomeRuntimeAccess")[0]
      expect(admission, "the shared Home lease must be acquired").toBeDefined()

      // Scope every structural check to the one function that owns the
      // prepare → admit → mutate sequence, so an unrelated helper elsewhere in
      // the file cannot satisfy (or break) the ordering contract.
      const scope = enclosingFunction(admission!)
      expect(scope, "the launch sequence must live in a single function").toBeDefined()

      // The readiness gate sits between preparation and admission.
      const readinessGate = findIfReturningUndefined(scope!, (names) =>
        audit.gateFields.length > 0
          ? audit.gateFields.every((field) => names.has(`preparation.${field}.status`))
          : names.has("preparation.status"),
      )
      expect(readinessGate, "preparation must gate the Home mutation on readiness").toBeDefined()

      // The denial branch returns before the environment is mutated.
      const denialBranch = findIfReturningUndefined(scope!, (names) => names.has("homeAccess.ok"))
      expect(denialBranch, "a denied Home admission must return early").toBeDefined()

      // The DSH_HOME assignment is a real assignment to process.env.
      const assignments: ts.Assignment[] = []
      walk(scope!, (node) => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          if (dottedName(node.left) === "process.env.DSH_HOME") assignments.push(node)
        }
      })
      expect(assignments.length, "the launch sets process.env.DSH_HOME").toBeGreaterThan(0)
      const envWrite = assignments[0]

      // Order: prepare → readiness gate → admission → denial → env write.
      expect(positionOf(readinessGate)).toBeGreaterThan(positionOf(prepare))
      expect(positionOf(admission)).toBeGreaterThan(positionOf(readinessGate))
      expect(positionOf(denialBranch)).toBeGreaterThan(positionOf(admission))
      expect(positionOf(envWrite)).toBeGreaterThan(positionOf(denialBranch))

      // The old inline runtime initialiser must never come back.
      expect(callsNamed(source, "initializeDshRuntime")).toHaveLength(0)
      // The lease is released on every exit path.
      const releases = callsNamed(source, "homeAccess.lease.release")
      expect(releases.length, "the shared Home lease must be released").toBeGreaterThan(0)
    })
  }

  test("Desktop sidecar holds its own shared Home qualification", () => {
    const source = parseSource("packages/ellamaka-desktop/src/main/sidecar.ts")
    expect(callsNamed(source, "acquireDshHomeRuntimeAccess").length).toBeGreaterThan(0)
    // The lease is stored on the shared launch state so later mounts reuse it.
    let storesLease = false
    walk(source, (node) => {
      if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name)) return
      if (node.name.text === "lease" && dottedName(node.initializer) === "homeAccess.lease") storesLease = true
    })
    expect(storesLease, "the sidecar keeps the lease from the admission result").toBe(true)
    expect(callsNamed(source, "dshHomeAccess.lease.release").length).toBeGreaterThan(0)
  })

  test("plugin installs forward to the official dsh installer (no parallel package worker)", () => {
    const source = parseSource("packages/opencode/src/cli/cmd/dsh-plugin.ts")

    // `spawnSync(executable, [...prefix, "dsh", "official", ...])` — the child
    // argv carries the official role, so installs run DSH's own installer.
    const spawns = callsNamed(source, "spawnSync")
    expect(spawns.length).toBeGreaterThan(0)
    const officialForward = spawns.some((call) => {
      const argv = unwrap(call.arguments[1])
      if (!argv || !ts.isArrayLiteralExpression(argv)) return false
      const literals = argv.elements
        .map((element) => (ts.isStringLiteralLike(element) ? element.text : undefined))
        .filter((value): value is string => value !== undefined)
      const roles = literals.filter((value) => value === "dsh" || value === "official")
      return roles.length === 2
    })
    expect(officialForward, "installs must forward through `dsh official`").toBe(true)

    // Local directory operands are normalised to `file:` sources.
    let normalisesAddArgs = false
    walk(source, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "normalizeAddArgs") normalisesAddArgs = true
    })
    expect(normalisesAddArgs).toBe(true)

    // No parallel package installer may be imported.
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue
      const specifier = statement.moduleSpecifier
      if (!ts.isStringLiteralLike(specifier)) continue
      expect(specifier.text).not.toMatch(/package-worker|plugins\/installer/)
    }
  })
})
