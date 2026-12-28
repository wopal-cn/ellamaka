/**
 * Static scanner behind the test isolation gate.
 *
 * The scanner reads TypeScript sources with the compiler API and reports every
 * pattern the isolation rules forbid. It deliberately reports facts about the
 * source, not judgements about intent: the baseline holds the known debt, and
 * anything the scanner finds outside the baseline is a new violation.
 */

import path from "node:path"
import ts from "typescript"
import { INTEGRATION_DIRS } from "../run-tests"
import { ALLOWED_MODULE_REPLACERS, TISO010_WHITELIST, type RuleId } from "./rules"

export type Violation = {
  rule: RuleId
  file: string
  line: number
  detail: string
}

export type ScannerOptions = {
  /** The repository root, for checks that need to resolve paths. */
  root: string
  /**
   * Repository-relative set of tracked/existing product source files.
   * When provided, TISO010 only reports paths present in this set so reads of
   * non-existent paths never trigger false positives.
   */
  trackedFiles?: ReadonlySet<string>
  /**
   * Package-relative test files each package runs as integration, derived from
   * its package.json `test:integration` script. A file listed here is integration
   * even when its name carries no `-integration` suffix. This is derived, never
   * hand-written: the manifest is the one source of truth, so there is nothing to
   * keep in sync and nothing to drift.
   */
  integrationFiles?: ReadonlySet<string>
}

const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/

export function isTestFile(relative: string) {
  return TEST_FILE.test(relative)
}

/**
 * The opencode test directories the runner treats as integration, as
 * repository-relative prefixes. Derived from the runner's own INTEGRATION_DIRS
 * so the gate never keeps a second copy of that list.
 */
const OPENCODE_INTEGRATION_ROOTS = INTEGRATION_DIRS.map((name) => `packages/opencode/test/${name}`)

export function isIntegrationLayer(relative: string, integrationFiles?: ReadonlySet<string>) {
  if (/-integration\.test\.(?:ts|tsx)$/.test(relative)) return true
  if (/-e2e\.test\.(?:ts|tsx)$/.test(relative)) return true
  if (integrationFiles?.has(relative)) return true
  return OPENCODE_INTEGRATION_ROOTS.some((root) => relative.startsWith(root + "/"))
}

/**
 * The integration test files a package declares in its `test:integration`
 * script, resolved to package-relative paths. Only runnable `.test.ts` paths are
 * matched, so flags (`--path-ignore-patterns`, `--timeout`) and reporter
 * arguments are ignored. A package that runs a directory or `bun test` alone
 * contributes nothing here; its layout is expressed through the opencode
 * directory roots derived from the runner or the filename suffix instead.
 */
export function deriveIntegrationFiles(manifestText: string | undefined, packageDir: string): string[] {
  if (!manifestText) return []
  let command: string | undefined
  try {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The manifest is repository-owned; only scripts is read.
    const manifest = JSON.parse(manifestText) as { scripts?: Record<string, string> }
    command = manifest.scripts?.["test:integration"]
  } catch {
    return []
  }
  if (!command) return []
  const files = new Set<string>()
  for (const match of command.matchAll(/(?:^|\s)((?:src|script|test)\/[A-Za-z0-9_./-]+\.test\.ts)(?=\s|$)/g)) {
    const relative = match[1]
    if (!relative) continue
    files.add(packageDir === "." ? relative : path.posix.join(packageDir, relative))
  }
  return [...files]
}

/**
 * Exceptions are exact paths. A fixture directory may also contain executable
 * tests; exempting the entire directory would hide new module pollution.
 */
function mayReplaceModules(relative: string) {
  if (ALLOWED_MODULE_REPLACERS.includes(relative)) return true
  return relative === "packages/ellamaka-app/script/fixtures/src/leaky.test.ts"
}

type CodeToken = { kind: ts.SyntaxKind; text: string }

/**
 * Token kinds after which a `/` divides rather than opens a regular-expression
 * literal. Anything else (an operator, an opener, a keyword) leaves the scanner
 * free to re-read the slash as the start of a regex.
 */
const EXPRESSION_ENDING_TOKENS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.PrivateIdentifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
])

const OPENING_DELIMITERS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.OpenParenToken,
  ts.SyntaxKind.OpenBracketToken,
  ts.SyntaxKind.OpenBraceToken,
])

const CLOSING_DELIMITERS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
])

/** Characters that would fuse into a different token when written adjacent. */
const TOKEN_WORD = /[A-Za-z0-9_$]/

/**
 * Split a node's source text into tokens with all trivia removed.
 *
 * Trivia includes whitespace, newlines, and comments, so the surviving token
 * text is the literal interior of every string, template, and regex literal.
 * A template substitution's closing `}` is re-scanned as template text so the
 * middle/tail interiors stay verbatim instead of degrading into punctuation.
 */
function scanCodeTokens(source: ts.SourceFile, text: string): CodeToken[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, source.languageVariant, text)
  const tokens: CodeToken[] = []
  // Brace depth at which each open template substitution closes; nested `${}`.
  const templateBraces: number[] = []
  let braceDepth = 0
  let previousKind: ts.SyntaxKind | undefined

  for (;;) {
    let kind = scanner.scan()
    if (kind === ts.SyntaxKind.EndOfFileToken) break
    if (kind === ts.SyntaxKind.TemplateHead) {
      templateBraces.push(braceDepth)
    } else if (kind === ts.SyntaxKind.OpenBraceToken) {
      braceDepth += 1
    } else if (kind === ts.SyntaxKind.CloseBraceToken) {
      if (templateBraces.length > 0 && templateBraces[templateBraces.length - 1] === braceDepth) {
        templateBraces.pop()
        kind = scanner.reScanTemplateToken(false)
        // A TemplateMiddle (`}...${`) closes one substitution and immediately
        // opens the next, so the following `}` closes a fresh substitution.
        if (kind === ts.SyntaxKind.TemplateMiddle) templateBraces.push(braceDepth)
      } else {
        braceDepth -= 1
      }
    } else if (
      kind === ts.SyntaxKind.SlashToken &&
      (previousKind === undefined || !EXPRESSION_ENDING_TOKENS.has(previousKind))
    ) {
      kind = scanner.reScanSlashToken()
    }
    tokens.push({ kind, text: scanner.getTokenText() })
    previousKind = kind
  }

  return tokens
}

/**
 * Drop a formatting-only trailing comma (before `)`, `]`, or `}`).
 *
 * A comma that follows another comma, or sits just after an opening delimiter,
 * is an array elision rather than a trailing comma and must survive so sparse
 * arrays keep their exact shape.
 */
function dropTrailingCommas(tokens: CodeToken[]): CodeToken[] {
  const kept: CodeToken[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    const next = tokens[index + 1]
    if (token.kind === ts.SyntaxKind.CommaToken && next && CLOSING_DELIMITERS.has(next.kind)) {
      const previous = kept[kept.length - 1]
      if (previous && previous.kind !== ts.SyntaxKind.CommaToken && !OPENING_DELIMITERS.has(previous.kind)) {
        continue
      }
    }
    kept.push(token)
  }
  return kept
}

function needsTokenSeparator(previous: CodeToken, current: CodeToken): boolean {
  if (previous.kind === ts.SyntaxKind.CommaToken) return true
  const last = previous.text.slice(-1)
  const first = current.text.slice(0, 1)
  if (TOKEN_WORD.test(last) && TOKEN_WORD.test(first)) return true
  // Adjacent punctuation that would fuse into a different token (or a comment).
  if (last === "+" && first === "+") return true
  if (last === "-" && first === "-") return true
  if (last === "/" && (first === "/" || first === "*")) return true
  if (last === "*" && first === "/") return true
  if (last === "?" && first === ".") return true
  // A number followed by `.` would absorb the dot into a fractional literal.
  if (previous.kind === ts.SyntaxKind.NumericLiteral && first === ".") return true
  return false
}

function joinTokens(tokens: CodeToken[]): string {
  let result = ""
  for (let index = 0; index < tokens.length; index += 1) {
    if (index > 0 && needsTokenSeparator(tokens[index - 1], tokens[index])) result += " "
    result += tokens[index].text
  }
  return result
}

/**
 * A formatting-insensitive detail string for a baseline key.
 *
 * Baseline keys must survive reformatting - extra spaces, line wrapping,
 * comments, and Prettier's trailing commas - without merging distinct code.
 * Keeping every token's raw text verbatim preserves string, template, and regex
 * literal interiors exactly, while truncation happens after normalization so an
 * indentation change never shifts what falls inside the window.
 */
function normalizeCodeDetail(source: ts.SourceFile, node: ts.Node, maxLength: number): string {
  const tokens = scanCodeTokens(source, node.getText(source))
  return joinTokens(dropTrailingCommas(tokens)).slice(0, maxLength)
}

/** The literal module id passed to mock.module, when it is statically known. */
function moduleTarget(source: ts.SourceFile, call: ts.CallExpression) {
  const first = call.arguments[0]
  if (!first) return undefined
  if (ts.isStringLiteralLike(first)) return first.text
  return undefined
}

function isProcessEnvObject(node: ts.Node) {
  if (!ts.isPropertyAccessExpression(node)) return false
  if (!ts.isIdentifier(node.expression)) return false
  if (node.expression.text !== "process" && node.expression.text !== "Bun") return false
  return node.name.text === "env"
}

function isEnvMember(node: ts.Node) {
  // process.env.KEY
  if (ts.isPropertyAccessExpression(node) && isProcessEnvObject(node.expression)) return true
  // process.env["KEY"]
  if (ts.isElementAccessExpression(node) && isProcessEnvObject(node.expression)) return true
  return false
}

/**
 * A delete expression, recognised without depending on the node kind name.
 *
 * The repository resolves "typescript" to the native preview build, which
 * names unary operator nodes differently from the classic compiler. Matching on
 * the text keeps the scanner working on either implementation.
 */
function isDeleteLike(node: ts.Node) {
  // The repository resolves "typescript" to the native preview build, which
  // names the delete node DeleteExpression; the classic compiler uses
  // PrefixUnaryExpression. Both are accepted so the scanner works either way.
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The native preview build has a node kind the classic compiler does not.
  const checker = ts as unknown as { isDeleteExpression?: (node: ts.Node) => boolean }
  if (typeof checker.isDeleteExpression === "function" && checker.isDeleteExpression(node)) return true
  if (ts.isPrefixUnaryExpression(node)) return node.getText().startsWith("delete")
  return false
}

/** The expression a delete applies to, whichever node kind carries it. */
function deletedExpression(node: ts.Node): ts.Node | undefined {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The delete node carries its expression on different properties per implementation.
  const candidate = node as unknown as { expression?: ts.Node; operand?: ts.Node }
  return candidate.expression ?? candidate.operand
}

function envKeyOf(source: ts.SourceFile, node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) && isProcessEnvObject(node.expression)) {
    return node.name.text
  }
  if (ts.isElementAccessExpression(node) && isProcessEnvObject(node.expression)) {
    const arg = node.argumentExpression
    if (arg && ts.isStringLiteralLike(arg)) return arg.text
  }
  return undefined
}

/** Call names that wait for a fixed amount of time. */
const FIXED_WAIT_CALLS = new Set(["sleep", "delay", "setTimeout", "waitFor"])

function isFixedWaitCall(node: ts.CallExpression) {
  const callee = node.expression
  if (!ts.isIdentifier(callee)) return false
  if (!FIXED_WAIT_CALLS.has(callee.text)) return false
  // A zero-argument wait is not a delay. A single numeric or string argument is.
  if (node.arguments.length === 0) return false
  const arg = node.arguments[0]
  // The native preview build does not name numeric literals NumericLiteral, so
  // the shape of the literal is read from its text.
  const literal = arg.getText()
  if (/^[0-9]+$/.test(literal)) return literal !== "0"
  if (/^0[xob]/i.test(literal)) return true
  if (ts.isStringLiteralLike(arg)) return true
  if (ts.isIdentifier(arg) && arg.text === "millis") return true
  if (ts.isIdentifier(arg) && arg.text === "seconds") return true
  if (ts.isIdentifier(arg) && arg.text === "milliseconds") return true
  return false
}

/** Effect's sleep is namespaced, so it needs its own check. */
/**
 * Whether a wait call actually waits.
 *
 * A zero-length wait is a yield rather than a delay, so it is not the
 * fixed-delay synchronization the rule forbids.
 */
function waitsForTime(node: ts.CallExpression) {
  if (node.arguments.length === 0) return false
  const arg = node.arguments[0]
  const literal = arg.getText()
  if (/^[0-9]+$/.test(literal)) return literal !== "0"
  return true
}

function isEffectSleep(node: ts.CallExpression) {
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee)) return false
  if (callee.name.text !== "sleep") return false
  const owner = callee.expression
  return ts.isIdentifier(owner) && owner.text === "Effect"
}

/** Bun.sleep and node:timers sleep. */
function isBuiltinSleep(node: ts.CallExpression) {
  const callee = node.expression
  if (ts.isPropertyAccessExpression(callee)) {
    if (callee.name.text !== "sleep") return false
    const owner = callee.expression
    return ts.isIdentifier(owner) && owner.text === "Bun"
  }
  return false
}

const LIVE_IO_CALLS = new Set(["spawn", "spawnSync", "execSync", "exec", "watch", "createServer", "listen"])

/** The node:child_process entry points that start a real OS process. */
const CHILD_PROCESS_CALLS = new Set(["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"])

/** How this file names the child_process API and the network entry points. */
type LiveIoBindings = {
  /** Local identifiers imported from node:child_process. */
  childProcessFunctions: Set<string>
  /** Local aliases for a namespace import of node:child_process. */
  childProcessNamespaces: Set<string>
  /**
   * Whether the module declares its own `fetch` at top level.
   *
   * A module-level `import`/`const`/`function`/`class` named fetch replaces the
   * global for the whole file, so a bare `fetch(...)` call is that local binding
   * rather than live network I/O.
   */
  fetchShadowedAtTopLevel: boolean
}

/** Whether an import declaration binds the name `fetch` anywhere. */
function importBindsName(statement: ts.ImportDeclaration, target: string): boolean {
  const clause = statement.importClause
  if (!clause) return false
  if (clause.name?.text === target) return true
  const bindings = clause.namedBindings
  if (!bindings) return false
  if (ts.isNamespaceImport(bindings)) return bindings.name.text === target
  return bindings.elements.some((element) => element.name.text === target)
}

/**
 * Read the import bindings once per file.
 *
 * A call is live I/O because of what the identifier was imported from, not
 * because of its spelling: a locally defined spawn() is not a subprocess.
 */
function collectLiveIoBindings(source: ts.SourceFile): LiveIoBindings {
  const childProcessFunctions = new Set<string>()
  const childProcessNamespaces = new Set<string>()
  let fetchShadowedAtTopLevel = false
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (importBindsName(statement, "fetch")) fetchShadowedAtTopLevel = true
      const specifier = statement.moduleSpecifier
      if (!ts.isStringLiteralLike(specifier)) continue
      if (specifier.text !== "node:child_process" && specifier.text !== "child_process") continue
      const bindings = statement.importClause?.namedBindings
      if (!bindings) continue
      if (ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const imported = element.propertyName ? element.propertyName.text : element.name.text
          if (CHILD_PROCESS_CALLS.has(imported)) childProcessFunctions.add(element.name.text)
        }
        continue
      }
      if (ts.isNamespaceImport(bindings)) childProcessNamespaces.add(bindings.name.text)
      continue
    }
    if (statementDeclaresName(statement, "fetch")) fetchShadowedAtTopLevel = true
  }
  return { childProcessFunctions, childProcessNamespaces, fetchShadowedAtTopLevel }
}

function isLiveIoCall(node: ts.CallExpression, bindings: LiveIoBindings) {
  const callee = node.expression
  // A bare call: fetch(), or a child_process function imported by name.
  if (ts.isIdentifier(callee)) {
    // The global fetch is live I/O unless this file shadows the name - at module
    // scope or in an enclosing lexical scope.
    if (callee.text === "fetch") {
      return !bindings.fetchShadowedAtTopLevel && !isShadowedInLexicalScope(callee)
    }
    return bindings.childProcessFunctions.has(callee.text) && !isShadowedInLexicalScope(callee)
  }
  if (!ts.isPropertyAccessExpression(callee)) return false
  const owner = callee.expression
  const ownerName = ts.isIdentifier(owner) ? owner.text : undefined
  // globalThis.fetch(...) is the real global even when a local binding shadows
  // the bare name.
  if (ownerName === "globalThis" && callee.name.text === "fetch") return true
  if (ownerName && bindings.childProcessNamespaces.has(ownerName)) {
    return CHILD_PROCESS_CALLS.has(callee.name.text)
  }
  if (ownerName === "Bun") {
    if (LIVE_IO_CALLS.has(callee.name.text)) return true
    // Bun.$ runs a shell command.
    if (callee.name.text === "$") return true
    return false
  }
  if (ownerName === "fs" && (callee.name.text === "watch" || callee.name.text === "watchFile")) return true
  return false
}

/**
 * The Global.Path member a write targets, if any.
 *
 * The path may be written directly (Global.Path.config) or concatenated
 * (Global.Path.config + "/settings.jsonc").
 */
function globalPathMember(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return globalPathMember(node.left)
  }
  if (!ts.isPropertyAccessExpression(node)) return undefined
  const owner = node.expression
  if (!ts.isPropertyAccessExpression(owner)) return undefined
  if (!ts.isIdentifier(owner.expression)) return undefined
  if (owner.expression.text !== "Global") return undefined
  if (owner.name.text !== "Path") return undefined
  if (!ts.isIdentifier(node.name)) return undefined
  return "Global.Path." + node.name.text
}

/**
 * A bun:test control call.
 *
 * The owner has to be the test API itself (test, it, describe, or the runner
 * wrappers the packages use). A product method that shares the name is not a
 * test control.
 */
function isTestControlCall(node: ts.CallExpression) {
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee)) return false
  const member = callee.name.text
  if (member !== "only" && member !== "skip" && member !== "todo") return false
  const owner = callee.expression
  if (!ts.isIdentifier(owner)) return false
  return TEST_CONTROL_OWNERS.has(owner.text)
}

/** The identifiers that introduce a bun:test control. */
const TEST_CONTROL_OWNERS = new Set(["test", "it", "describe", "bench", "suite", "testIf", "itIf", "describeIf"])

type TestControlBindings = {
  identifiers: Set<string>
  namespaces: Set<string>
}

function bindingNames(name: ts.BindingName, names: Set<string>) {
  if (ts.isIdentifier(name)) {
    names.add(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    bindingNames(element.name, names)
  }
}

function bindingHasName(name: ts.BindingName, target: string) {
  const names = new Set<string>()
  bindingNames(name, names)
  return names.has(target)
}

function statementDeclaresName(statement: ts.Statement, target: string) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.some((declaration) => bindingHasName(declaration.name, target))
  }
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name?.text === target
  }
  return false
}

/**
 * Resolve the local names that refer to Bun's test controls.
 *
 * Canonical names are globals in Bun's test runner, but a test file can shadow
 * one of those names with a local binding. Named and namespace imports from
 * bun:test may also rename the controls, and those aliases still need the same
 * isolation rule.
 */
function collectTestControlBindings(source: ts.SourceFile): TestControlBindings {
  const identifiers = new Set(TEST_CONTROL_OWNERS)
  const namespaces = new Set<string>()
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier
      const clause = statement.importClause
      if (!ts.isStringLiteralLike(specifier) || !clause) continue

      if (specifier.text === "bun:test") {
        const bindings = clause.namedBindings
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            const imported = element.propertyName ? element.propertyName.text : element.name.text
            if (TEST_CONTROL_OWNERS.has(imported)) identifiers.add(element.name.text)
          }
        } else if (bindings && ts.isNamespaceImport(bindings)) {
          namespaces.add(bindings.name.text)
        }
        continue
      }

      if (clause.name) identifiers.delete(clause.name.text)
      const bindings = clause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) identifiers.delete(element.name.text)
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        identifiers.delete(bindings.name.text)
      }
      continue
    }

    for (const name of TEST_CONTROL_OWNERS) {
      if (statementDeclaresName(statement, name)) identifiers.delete(name)
    }
  }
  return { identifiers, namespaces }
}

function isShadowedInLexicalScope(identifier: ts.Identifier) {
  const name = identifier.text
  let node: ts.Node | undefined = identifier.parent
  while (node && !ts.isSourceFile(node)) {
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)) &&
      (node.parameters.some((parameter) => bindingHasName(parameter.name, name)) ||
        ("name" in node && node.name && ts.isIdentifier(node.name) && node.name.text === name))
    ) {
      return true
    }
    if (ts.isBlock(node) && node.statements.some((statement) => statementDeclaresName(statement, name))) return true
    if (ts.isCatchClause(node) && node.variableDeclaration && bindingHasName(node.variableDeclaration.name, name)) {
      return true
    }
    node = node.parent
  }
  return false
}

function isTestControlOwner(node: ts.Node, bindings: TestControlBindings) {
  if (ts.isIdentifier(node)) return bindings.identifiers.has(node.text) && !isShadowedInLexicalScope(node)
  if (!ts.isPropertyAccessExpression(node)) return false
  const namespace = node.expression
  return (
    ts.isIdentifier(namespace) &&
    bindings.namespaces.has(namespace.text) &&
    !isShadowedInLexicalScope(namespace) &&
    TEST_CONTROL_OWNERS.has(node.name.text)
  )
}

function isConcurrentTestControlAccess(node: ts.PropertyAccessExpression, bindings: TestControlBindings) {
  return node.name.text === "concurrent" && isTestControlOwner(node.expression, bindings)
}

/** setTimeout(callback, ms) and setInterval(callback, ms). */
function isTimerCall(node: ts.CallExpression) {
  const callee = node.expression
  if (!ts.isIdentifier(callee)) return false
  return callee.text === "setTimeout" || callee.text === "setInterval"
}

/** True when the owner of a member expression is the Bun global. */
function isBunOwner(callee: ts.PropertyAccessExpression) {
  return ts.isIdentifier(callee.expression) && callee.expression.text === "Bun"
}

// ---------------------------------------------------------------------------
// TISO011 — a mkdtemp directory the test never removes
//
// A test that calls mkdtemp/mkdtempSync owns the directory it creates. The
// run-owned TMPDIR root reclaims it at run end, but while the run is alive the
// directory is still the test's resource; removing it in the test that created
// it keeps the run's footprint proportional to what is actually live, and keeps
// the test honest about the files it wrote. The signal is intentionally coarse
// (any rm/rmSync/rmdir/rmdirSync in the same file satisfies it): cleanup may sit
// in a finally block, a helper, or a dispose hook, and a finer data-flow check
// would report the compliant shapes too.
// ---------------------------------------------------------------------------

const TMPDIR_CREATE_CALLEES = new Set(["mkdtemp", "mkdtempSync"])
const TMPDIR_REMOVE_CALLEES = new Set(["rm", "rmSync", "rmdir", "rmdirSync"])

/** The bare name of a callee, whether called as `mkdtemp(...)` or `fs.mkdtemp(...)`. */
function calleeName(node: ts.CallExpression): string | undefined {
  const callee = node.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return undefined
}

function createsTempDirAndNeverRemoves(source: ts.SourceFile): ts.CallExpression | undefined {
  let creates: ts.CallExpression | undefined
  let removes = false
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (name && TMPDIR_REMOVE_CALLEES.has(name)) removes = true
      if (!creates && name && TMPDIR_CREATE_CALLEES.has(name)) creates = node
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!creates || removes) return undefined
  return creates
}

/**
 * The shared path a write targets, if any.
 *
 * Global.Path.config, Global.Path.config + "/x", and
 * path.join(Global.Path.config, "x") all name the same kind of shared state.
 */
function sharedPathTarget(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined
  const direct = globalPathMember(node)
  if (direct) return direct
  if (!ts.isCallExpression(node)) return undefined
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee)) return undefined
  if (callee.name.text !== "join") return undefined
  const owner = callee.expression
  if (!ts.isIdentifier(owner)) return undefined
  if (owner.text !== "path" && owner.text !== "Path") return undefined
  for (const argument of node.arguments) {
    const found = globalPathMember(argument)
    if (found) return found
  }
  return undefined
}

// ---------------------------------------------------------------------------
// TISO010 — reading repository product source into a text-matching assertion
//
// A test that reads a tracked source file and then asserts on its raw text
// proves the string is present, not that the product works: it stays green
// when the logic breaks and breaks when the code is refactored. This analysis
// is deliberately bounded and fail-open:
//   - it resolves only statically known paths (new URL, path.join/resolve, a
//     literal base) plus one layer of local read wrapper;
//   - it reports only when the read value reaches a text-matching sink;
//   - a path it cannot resolve is ignored, so a dynamic temp file is never a
//     false positive.
// ---------------------------------------------------------------------------

/** Extensions that count as repository product source. */
const PRODUCT_SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sh", ".css"])

/** Path segments whose contents are data, build output, or dependencies. */
const NON_PRODUCT_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "test-results",
  "coverage",
  "fixtures",
  "fixture",
  "__fixtures__",
])

/** Source-read entry points that return file text. */
const READ_API_NAMES = new Set(["readFileSync", "readFile"])

/** `expect(value).toContain(...)` / `.toMatch(...)`. */
const EXPECT_TEXT_SINKS = new Set(["toContain", "toMatch"])

/** `value.indexOf(...)` / `.includes(...)` / `.match(...)` / `.matchAll(...)`. */
const RECEIVER_TEXT_SINKS = new Set(["indexOf", "includes", "match", "matchAll"])

const TISO010_ALLOWED = new Set(TISO010_WHITELIST.map((entry) => entry.file))

type ResolvedPath = { rel: string; isDir: boolean }

function normalizeSlashes(value: string) {
  return value.split(path.sep).join("/")
}

function normalizeRepoPath(value: string) {
  const normalized = path.posix.normalize(normalizeSlashes(value))
  if (normalized === ".") return ""
  return normalized.replace(/^\.\//, "").replace(/\/+$/, "")
}

function posixDirname(relative: string) {
  const dir = path.posix.dirname(relative)
  return dir === "." ? "" : dir
}

/** The repository-relative product source path a literal read points at, if any. */
function productSourcePath(raw: string): string | undefined {
  const normalized = normalizeRepoPath(raw)
  if (normalized.length === 0 || normalized.startsWith("..")) return undefined
  const segments = normalized.split("/")
  if (segments.some((segment) => NON_PRODUCT_SEGMENTS.has(segment))) return undefined
  const base = segments[segments.length - 1] ?? ""
  if (/\.(?:test|spec)\.[^/]+$/.test(base)) return undefined
  if (!PRODUCT_SOURCE_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase())) return undefined
  return normalized
}

/** Import bindings the path and read analysis needs. */
type ReadBindings = {
  pathFunctions: Map<string, "join" | "resolve" | "dirname">
  pathNamespaces: Set<string>
  fileURLToPath: Set<string>
  readFunctions: Set<string>
  fsNamespaces: Set<string>
}

function collectReadBindings(source: ts.SourceFile): ReadBindings {
  const bindings: ReadBindings = {
    pathFunctions: new Map(),
    pathNamespaces: new Set(),
    fileURLToPath: new Set(),
    readFunctions: new Set(),
    fsNamespaces: new Set(),
  }
  const PATH_MODULES = new Set(["node:path", "path"])
  const FS_MODULES = new Set(["node:fs", "fs", "node:fs/promises", "fs/promises"])

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const specifier = statement.moduleSpecifier
    if (!ts.isStringLiteralLike(specifier)) continue
    const clause = statement.importClause
    if (!clause) continue

    if (PATH_MODULES.has(specifier.text)) {
      if (clause.name) bindings.pathNamespaces.add(clause.name.text)
      const named = clause.namedBindings
      if (named && ts.isNamespaceImport(named)) {
        bindings.pathNamespaces.add(named.name.text)
      } else if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          const imported = element.propertyName ? element.propertyName.text : element.name.text
          if (imported === "join" || imported === "resolve" || imported === "dirname") {
            bindings.pathFunctions.set(element.name.text, imported)
          }
        }
      }
      continue
    }

    if (specifier.text === "node:url" || specifier.text === "url") {
      const named = clause.namedBindings
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          const imported = element.propertyName ? element.propertyName.text : element.name.text
          if (imported === "fileURLToPath") bindings.fileURLToPath.add(element.name.text)
        }
      }
      continue
    }

    if (FS_MODULES.has(specifier.text)) {
      if (clause.name) bindings.fsNamespaces.add(clause.name.text)
      const named = clause.namedBindings
      if (named && ts.isNamespaceImport(named)) {
        bindings.fsNamespaces.add(named.name.text)
      } else if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          const imported = element.propertyName ? element.propertyName.text : element.name.text
          if (READ_API_NAMES.has(imported)) bindings.readFunctions.add(element.name.text)
        }
      }
    }
  }
  return bindings
}

type ReadContext = {
  testFile: string
  testDir: string
  packageDir: string
  bindings: ReadBindings
  /** Active lexical scope for resolving identifiers in path/regex expressions. */
  scope: TaintScope
  /** Parameter name -> call argument while resolving a read wrapper body. */
  subst?: Map<string, ts.Expression>
  /** Tracked/non-ignored repo files when scanning a real checkout. */
  trackedFiles?: ReadonlySet<string>
}

function packageDirOf(testFile: string, trackedFiles?: ReadonlySet<string>): string {
  if (trackedFiles) {
    let dir = posixDirname(testFile)
    while (dir.length > 0) {
      if (trackedFiles.has(dir + "/package.json")) return dir
      dir = posixDirname(dir)
    }
    return ""
  }
  const sdkMatch = /^(packages\/sdk\/[^/]+)(?:\/|$)/.exec(testFile)
  if (sdkMatch) return sdkMatch[1]
  const pkgMatch = /^(packages\/[^/]+)(?:\/|$)/.exec(testFile)
  if (pkgMatch) return pkgMatch[1]
  return ""
}

function collectTopLevelInitializers(source: ts.SourceFile): Map<string, ts.Expression | undefined> {
  return collectVariableInitializers(source.statements)
}

function resolveUnanchoredPath(raw: string, ctx: ReadContext): string {
  // `bun test` runs from the owning package directory or the repository root,
  // so the same literal can name either the package-relative or root-relative
  // file. Prefer whichever candidate really exists in the tracked file set.
  const candidates: string[] = []
  const pushUnique = (candidate: string) => {
    if (candidate.length > 0 && !candidate.startsWith("..") && !candidates.includes(candidate)) {
      candidates.push(candidate)
    }
  }

  if (ctx.packageDir.length > 0) pushUnique(normalizeRepoPath(ctx.packageDir + "/" + raw))
  pushUnique(normalizeRepoPath(raw))
  if (raw.startsWith("./") || raw.startsWith("../")) {
    pushUnique(normalizeRepoPath(ctx.testDir.length === 0 ? raw : ctx.testDir + "/" + raw))
  }

  if (ctx.trackedFiles) {
    for (const candidate of candidates) {
      if (ctx.trackedFiles.has(candidate)) return candidate
    }
  }

  const stripped = raw.replace(/^\.\//, "")
  if (stripped.startsWith("packages/") || stripped.startsWith("scripts/")) return normalizeRepoPath(stripped)
  if (raw.startsWith("./") || raw.startsWith("../")) {
    return normalizeRepoPath(ctx.testDir.length === 0 ? raw : ctx.testDir + "/" + raw)
  }
  if (ctx.packageDir.length > 0) return normalizeRepoPath(ctx.packageDir + "/" + raw)
  return normalizeRepoPath(raw)
}

function stripParens(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function literalText(expression: ts.Expression | undefined): string | undefined {
  if (!expression) return undefined
  const stripped = stripParens(expression)
  return ts.isStringLiteralLike(stripped) ? stripped.text : undefined
}

function resolveLiteral(expression: ts.Expression | undefined, ctx: ReadContext, depth: number): string | undefined {
  if (!expression || depth > 12) return undefined
  const stripped = stripParens(expression)
  const literal = literalText(stripped)
  if (literal !== undefined) return literal
  if (ts.isIdentifier(stripped)) {
    const substituted = ctx.subst?.get(stripped.text)
    if (substituted) return resolveLiteral(substituted, { ...ctx, subst: undefined }, depth + 1)
    const initialized = lookupExpr(ctx.scope, stripped.text)
    if (initialized) return resolveLiteral(initialized, ctx, depth + 1)
  }
  return undefined
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  return undefined
}

function pathCallKind(call: ts.CallExpression, ctx: ReadContext): "join" | "resolve" | "dirname" | undefined {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return ctx.bindings.pathFunctions.get(callee.text)
  if (ts.isPropertyAccessExpression(callee)) {
    const owner = callee.expression
    if (ts.isIdentifier(owner) && ctx.bindings.pathNamespaces.has(owner.text)) {
      const name = callee.name.text
      if (name === "join" || name === "resolve" || name === "dirname") return name
    }
  }
  return undefined
}

function isFileURLCall(call: ts.CallExpression, ctx: ReadContext): boolean {
  const callee = call.expression
  return ts.isIdentifier(callee) && ctx.bindings.fileURLToPath.has(callee.text)
}

/** Resolve a path expression to a repository-relative target, or fail open. */
function resolvePath(
  expression: ts.Expression | undefined,
  ctx: ReadContext,
  depth = 0,
): ResolvedPath | undefined {
  if (!expression || depth > 16) return undefined
  const stripped = stripParens(expression)

  if (ts.isStringLiteralLike(stripped)) {
    const raw = stripped.text
    if (raw.length === 0 || path.posix.isAbsolute(raw)) return undefined
    const rel = resolveUnanchoredPath(raw, ctx)
    const isDir = raw.endsWith("/") || /(?:^|\/)\.\.?$/.test(raw)
    return { rel, isDir }
  }

  if (ts.isIdentifier(stripped)) {
    if (stripped.text === "__dirname") return { rel: ctx.testDir, isDir: true }
    const substituted = ctx.subst?.get(stripped.text)
    if (substituted) return resolvePath(substituted, { ...ctx, subst: undefined }, depth + 1)
    const initialized = lookupExpr(ctx.scope, stripped.text)
    if (initialized) return resolvePath(initialized, ctx, depth + 1)
    return undefined
  }

  if (ts.isPropertyAccessExpression(stripped)) {
    const owner = stripped.expression
    if (
      ts.isMetaProperty(owner) &&
      owner.keywordToken === ts.SyntaxKind.ImportKeyword &&
      owner.name.text === "meta"
    ) {
      if (stripped.name.text === "dir" || stripped.name.text === "dirname") {
        return { rel: ctx.testDir, isDir: true }
      }
      if (stripped.name.text === "url") return { rel: ctx.testFile, isDir: false }
      return undefined
    }
    // A property of an object literal, e.g. `READ_SURFACES.config`.
    if (ts.isIdentifier(owner)) {
      const initialized = lookupExpr(ctx.scope, owner.text)
      const object = initialized ? stripParens(initialized) : undefined
      if (object && ts.isObjectLiteralExpression(object)) {
        for (const property of object.properties) {
          if (ts.isPropertyAssignment(property) && propertyName(property.name) === stripped.name.text) {
            return resolvePath(property.initializer, ctx, depth + 1)
          }
        }
      }
    }
    return undefined
  }

  if (ts.isNewExpression(stripped)) {
    if (!ts.isIdentifier(stripped.expression) || stripped.expression.text !== "URL") return undefined
    const [first, second] = stripped.arguments ?? []
    const target = resolveLiteral(first, ctx, depth + 1)
    const base = resolvePath(second, ctx, depth + 1)
    if (target === undefined || !base) return undefined
    const baseDir = base.isDir ? base.rel : posixDirname(base.rel)
    const rel = normalizeRepoPath(baseDir.length === 0 ? target : baseDir + "/" + target)
    const isDir = target.length === 0 || target.endsWith("/") || /(?:^|\/)\.\.?$/.test(target)
    return { rel, isDir }
  }

  if (ts.isCallExpression(stripped)) {
    if (isFileURLCall(stripped, ctx)) {
      const resolved = resolvePath(stripped.arguments[0], ctx, depth + 1)
      return resolved ? { rel: resolved.rel, isDir: resolved.isDir } : undefined
    }
    const kind = pathCallKind(stripped, ctx)
    if (!kind) return undefined
    if (kind === "dirname") {
      const resolved = resolvePath(stripped.arguments[0], ctx, depth + 1)
      return resolved ? { rel: posixDirname(resolved.rel), isDir: true } : undefined
    }
    let rel = ""
    let isDir = false
    let anchored = false
    for (const argument of stripped.arguments) {
      const literal = resolveLiteral(argument, ctx, depth + 1)
      if (literal !== undefined) {
        if (path.posix.isAbsolute(literal)) return undefined
        rel = rel.length === 0 ? literal : rel + "/" + literal
        isDir = literal.endsWith("/") || /(?:^|\/)\.\.?$/.test(literal)
        continue
      }
      const resolved = resolvePath(argument, ctx, depth + 1)
      if (!resolved) return undefined
      rel = rel.length === 0 ? resolved.rel : rel + "/" + resolved.rel
      anchored = true
    }
    if (rel.length === 0) return undefined
    if (!anchored) {
      return { rel: resolveUnanchoredPath(rel, ctx), isDir }
    }
    return { rel: normalizeRepoPath(rel), isDir }
  }

  return undefined
}

/** The path expression a read call reads from, when the call is a read. */
function readPathExpression(call: ts.CallExpression, ctx: ReadContext): ts.Expression | undefined {
  const callee = call.expression
  if (ts.isIdentifier(callee)) {
    return ctx.bindings.readFunctions.has(callee.text) ? call.arguments[0] : undefined
  }
  if (!ts.isPropertyAccessExpression(callee)) return undefined
  if (callee.name.text === "file" && ts.isIdentifier(callee.expression) && callee.expression.text === "Bun") {
    return call.arguments[0]
  }
  if (READ_API_NAMES.has(callee.name.text)) {
    const owner = callee.expression
    if (ts.isIdentifier(owner) && ctx.bindings.fsNamespaces.has(owner.text)) return call.arguments[0]
    if (
      ts.isPropertyAccessExpression(owner) &&
      owner.name.text === "promises" &&
      ts.isIdentifier(owner.expression) &&
      ctx.bindings.fsNamespaces.has(owner.expression.text)
    ) {
      return call.arguments[0]
    }
  }
  return undefined
}

/** The target of a direct read call, including `Bun.file(...).text()`. */
function readTarget(call: ts.CallExpression, ctx: ReadContext): ResolvedPath | undefined {
  const callee = call.expression
  if (ts.isPropertyAccessExpression(callee) && (callee.name.text === "text" || callee.name.text === "json")) {
    if (ts.isCallExpression(callee.expression)) return readTarget(callee.expression, ctx)
  }
  const pathExpression = readPathExpression(call, ctx)
  return pathExpression ? resolvePath(pathExpression, ctx) : undefined
}

type ReaderFunction = { params: ts.ParameterDeclaration[]; pathExpression: ts.Expression }

function findReadPathInBody(body: ts.Node, ctx: ReadContext): ts.Expression | undefined {
  let found: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (found) return
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const innerIsTextOfBunFile =
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === "text" || callee.name.text === "json") &&
        ts.isCallExpression(callee.expression)
      const pathExpression = innerIsTextOfBunFile
        ? readPathExpression(callee.expression as ts.CallExpression, ctx)
        : readPathExpression(node, ctx)
      if (pathExpression) {
        found = pathExpression
        return
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  return found
}

/** Local functions that forward their argument into a source read. */
function collectReaders(source: ts.SourceFile, ctx: ReadContext): Map<string, ReaderFunction> {
  const readers = new Map<string, ReaderFunction>()
  const record = (name: string | undefined, params: ts.ParameterDeclaration[], body: ts.Node) => {
    if (!name) return
    const pathExpression = findReadPathInBody(body, ctx)
    if (!pathExpression) return
    readers.set(name, { params, pathExpression })
  }
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.body) {
      record(node.name?.text, [...node.parameters], node.body)
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = stripParens(node.initializer)
      if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
        record(node.name.text, [...initializer.parameters], initializer.body)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return readers
}

function readerReadTarget(
  call: ts.CallExpression,
  ctx: ReadContext,
  readers: Map<string, ReaderFunction>,
): ResolvedPath | undefined {
  const callee = call.expression
  if (!ts.isIdentifier(callee)) return undefined
  const reader = readers.get(callee.text)
  if (!reader) return undefined
  const subst = new Map<string, ts.Expression>()
  reader.params.forEach((parameter, index) => {
    const argument = call.arguments[index]
    if (argument && ts.isIdentifier(parameter.name)) subst.set(parameter.name.text, argument)
  })
  return resolvePath(reader.pathExpression, { ...ctx, subst })
}

type TaintScope = {
  parent?: TaintScope
  /** Maps declared identifier name -> its tainted target (or undefined if declared but currently untainted). */
  vars: Map<string, ResolvedPath | undefined>
  /** Maps declared identifier name -> its latest initializer/assigned AST expression in this lexical scope. */
  exprs: Map<string, ts.Expression | undefined>
}

function lookupTaint(scope: TaintScope, name: string): ResolvedPath | undefined {
  for (let cur: TaintScope | undefined = scope; cur; cur = cur.parent) {
    if (cur.vars.has(name)) return cur.vars.get(name)
  }
  return undefined
}

function assignTaint(scope: TaintScope, name: string, target: ResolvedPath | undefined) {
  // Update the nearest enclosing scope that declared the variable, or bind in
  // the current scope when no outer binding is tracked yet.
  for (let cur: TaintScope | undefined = scope; cur; cur = cur.parent) {
    if (cur.vars.has(name)) {
      cur.vars.set(name, target)
      return
    }
  }
  if (target) scope.vars.set(name, target)
}

function lookupExpr(scope: TaintScope, name: string): ts.Expression | undefined {
  for (let cur: TaintScope | undefined = scope; cur; cur = cur.parent) {
    if (cur.exprs.has(name)) return cur.exprs.get(name)
  }
  return undefined
}

function assignExpr(scope: TaintScope, name: string, expr: ts.Expression | undefined) {
  for (let cur: TaintScope | undefined = scope; cur; cur = cur.parent) {
    if (cur.exprs.has(name)) {
      cur.exprs.set(name, expr)
      return
    }
  }
  if (expr) scope.exprs.set(name, expr)
}

function createsLexicalScope(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node)
  )
}

/** The source targets an expression carries, through calls and member access. */
function taintTargets(
  expression: ts.Expression | undefined,
  scope: TaintScope,
  ctx: ReadContext,
  readers: Map<string, ReaderFunction>,
  depth = 0,
): ResolvedPath[] {
  if (!expression || depth > 16) return []
  const stripped = stripParens(expression)
  if (ts.isIdentifier(stripped)) {
    const target = lookupTaint(scope, stripped.text)
    return target ? [target] : []
  }
  if (ts.isCallExpression(stripped)) {
    const scopedCtx = ctx.scope === scope ? ctx : { ...ctx, scope }
    const direct = readTarget(stripped, scopedCtx) ?? readerReadTarget(stripped, scopedCtx, readers)
    if (direct) return [direct]
    const callee = stripped.expression
    if (ts.isPropertyAccessExpression(callee)) {
      return taintTargets(callee.expression, scope, ctx, readers, depth + 1)
    }
    return []
  }
  if (ts.isPropertyAccessExpression(stripped)) {
    return taintTargets(stripped.expression, scope, ctx, readers, depth + 1)
  }
  if (ts.isElementAccessExpression(stripped)) {
    return taintTargets(stripped.expression, scope, ctx, readers, depth + 1)
  }
  return []
}

/** The value argument of `expect(value).toContain(...)` / `.toMatch(...)`. */
function expectTextArgument(call: ts.CallExpression): ts.Expression | undefined {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || !EXPECT_TEXT_SINKS.has(callee.name.text)) return undefined
  let base: ts.Expression = callee.expression
  if (ts.isPropertyAccessExpression(base) && base.name.text === "not") base = base.expression
  if (!ts.isCallExpression(base)) return undefined
  if (!ts.isIdentifier(base.expression) || base.expression.text !== "expect") return undefined
  return base.arguments[0]
}

function isRegExpConstructor(expression: ts.Expression): boolean {
  if (ts.isNewExpression(expression)) {
    return ts.isIdentifier(expression.expression) && expression.expression.text === "RegExp"
  }
  if (ts.isCallExpression(expression)) {
    return ts.isIdentifier(expression.expression) && expression.expression.text === "RegExp"
  }
  return false
}

function isRegexValue(expression: ts.Expression, scope: TaintScope): boolean {
  const stripped = stripParens(expression)
  if (stripped.kind === ts.SyntaxKind.RegularExpressionLiteral) return true
  if (isRegExpConstructor(stripped)) return true
  if (!ts.isIdentifier(stripped)) return false
  const initialized = lookupExpr(scope, stripped.text)
  if (!initialized) return false
  const resolved = stripParens(initialized)
  if (resolved.kind === ts.SyntaxKind.RegularExpressionLiteral) return true
  return isRegExpConstructor(resolved)
}

function collectProductSourceMatching(
  relative: string,
  source: ts.SourceFile,
  lineOf: (node: ts.Node) => number,
  trackedFiles?: ReadonlySet<string>,
): Violation[] {
  if (TISO010_ALLOWED.has(relative)) return []
  const rootScope: TaintScope = {
    vars: new Map<string, ResolvedPath | undefined>(),
    exprs: collectTopLevelInitializers(source),
  }
  const ctx: ReadContext = {
    testFile: relative,
    testDir: posixDirname(relative),
    packageDir: packageDirOf(relative, trackedFiles),
    bindings: collectReadBindings(source),
    scope: rootScope,
    trackedFiles,
  }
  const readers = collectReaders(source, ctx)
  const violations: Violation[] = []

  const report = (node: ts.Node, targets: ResolvedPath[]) => {
    const seen = new Set<string>()
    for (const target of targets) {
      const productFile = productSourcePath(target.rel)
      if (!productFile || seen.has(productFile)) continue
      if (trackedFiles && !trackedFiles.has(productFile)) continue
      seen.add(productFile)
      violations.push({ rule: "TISO010", file: relative, line: lineOf(node), detail: productFile })
    }
  }

  const visit = (node: ts.Node, scope: TaintScope) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const target = node.initializer ? taintTargets(node.initializer, scope, ctx, readers)[0] : undefined
      scope.vars.set(node.name.text, target)
      scope.exprs.set(node.name.text, node.initializer)
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const target = taintTargets(node.right, scope, ctx, readers)[0]
      assignTaint(scope, node.left.text, target)
      assignExpr(scope, node.left.text, node.right)
    }

    if (ts.isCallExpression(node)) {
      const value = expectTextArgument(node)
      if (value) report(node, taintTargets(value, scope, ctx, readers))

      const callee = node.expression
      if (ts.isPropertyAccessExpression(callee)) {
        if (RECEIVER_TEXT_SINKS.has(callee.name.text)) {
          report(node, taintTargets(callee.expression, scope, ctx, readers))
        } else if (callee.name.text === "test" && isRegexValue(callee.expression, scope)) {
          const argument = node.arguments[0]
          if (argument) report(node, taintTargets(argument, scope, ctx, readers))
        }
      }
    }

    const childScope = createsLexicalScope(node)
      ? {
          parent: scope,
          vars: new Map<string, ResolvedPath | undefined>(),
          exprs: new Map<string, ts.Expression | undefined>(),
        }
      : scope
    ts.forEachChild(node, (child) => visit(child, childScope))
  }

  visit(source, rootScope)
  return violations
}

export function scanSource(relative: string, sourceText: string, options: ScannerOptions): Violation[] {
  const violations: Violation[] = []
  if (!isTestFile(relative)) return violations
  const isIntegration = isIntegrationLayer(relative, options.integrationFiles)
  const canReplaceModules = mayReplaceModules(relative)

  const source = ts.createSourceFile(relative, sourceText, ts.ScriptTarget.Latest, true)
  const liveIoBindings = collectLiveIoBindings(source)
  const testControlBindings = collectTestControlBindings(source)
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

  const report = (rule: RuleId, node: ts.Node, detail: string) => {
    violations.push({ rule, file: relative, line: lineOf(node), detail })
  }

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression

      // TISO001 - mock.module
      // The callee is either the bare identifier "mock" (bun:test mock.module is
      // always called as a member) or a member expression whose object is
      // "mock". Both shapes have to be recognized.
      const isMockModule =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "module" &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "mock"
      if (isMockModule) {
        if (!canReplaceModules) {
          const target = moduleTarget(source, node)
          report("TISO001", node, target ? "mock.module(" + target + ")" : "mock.module(<dynamic>)")
        }
      }

      // TISO003 - fixed delay
      if (isFixedWaitCall(node) || isEffectSleep(node) || isBuiltinSleep(node) || isTimerCall(node)) {
        if (waitsForTime(node)) report("TISO003", node, normalizeCodeDetail(source, node, 80))
      }

      // TISO004 - live I/O in the unit layer
      if (!isIntegration && isLiveIoCall(node, liveIoBindings)) {
        report("TISO004", node, normalizeCodeDetail(source, node, 80))
      }

      // TISO005 - .only / .skip / .todo
      // Only the bun:test API counts. A product method that happens to be named
      // skip or todo (controller.skip(), sdk.session.todo()) is not a test
      // control and must not be reported.
      if (isTestControlCall(node)) {
        report("TISO005", node, normalizeCodeDetail(source, node, 60))
      }
    }

    // TISO008 - direct Bun in-process concurrent controls. Match the member
    // access rather than only a direct call so chained forms such as
    // test.concurrent.each() cannot bypass the rule. Owner-aware package
    // helpers (for example cliIt.concurrent) are deliberately outside this
    // direct-control gate and must own/document their isolation separately.
    if (ts.isPropertyAccessExpression(node) && isConcurrentTestControlAccess(node, testControlBindings)) {
      report("TISO008", node, normalizeCodeDetail(source, node, 80))
    }

    // TISO002 - direct environment mutation
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (isEnvMember(node.left)) {
        const key = envKeyOf(source, node.left)
        report("TISO002", node, key ? "process.env." + key : "process.env[...]")
      }
    }
    // The delete form is matched on text rather than on a node kind: the
    // repository's typescript package is the native preview build, whose AST
    // uses its own node names for unary operators.
    const deleted = isDeleteLike(node) ? deletedExpression(node) : undefined
    if (deleted && isEnvMember(deleted)) {
      const key = envKeyOf(source, deleted)
      report("TISO002", node, key ? "process.env." + key : "process.env[...]")
    }

    // TISO006 - writing a shared path
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const calleeMember = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined
      const isBunWrite = ts.isPropertyAccessExpression(callee) && calleeMember === "write" && isBunOwner(callee)
      const isWrite =
        calleeMember === "writeFile" ||
        calleeMember === "writeFileSync" ||
        calleeMember === "mkdir" ||
        calleeMember === "mkdirSync" ||
        isBunWrite
      if (isWrite) {
        const first = node.arguments[0]
        const shared = sharedPathTarget(first)
        if (shared) report("TISO006", node, shared)
        if (first && ts.isStringLiteralLike(first) && first.text.startsWith("/tmp/")) {
          report("TISO006", node, first.text)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
  violations.push(...collectProductSourceMatching(relative, source, lineOf, options.trackedFiles))

  // TISO011 - a mkdtemp directory this test never removes.
  const leakedTempDir = createsTempDirAndNeverRemoves(source)
  if (leakedTempDir) {
    report("TISO011", leakedTempDir, (calleeName(leakedTempDir) ?? "mkdtemp") + "(...)")
  }

  return violations
}

/** A stable key that identifies one violation precisely enough for a baseline. */
export function violationKey(violation: Violation) {
  return violation.rule + "|" + violation.file + "|" + violation.detail
}

export type HomeBindingRef = {
  file: string
  line: number
  target: string
}

export type PackageDiscovery = {
  packageDir: string
  packageName: string
  testFiles: string[]
  reachableHelpers: string[]
  homeBindings: HomeBindingRef[]
  preloadValid: boolean
  preloadIssues: string[]
}

export type GateFileSystem = {
  files: Map<string, string>
  /**
   * Optional repository-relative set of git-tracked (or existing) files for
   * TISO010 product-source existence verification.
   */
  trackedFiles?: ReadonlySet<string>
}

const HOME_BOUND_CORE_MODULES = new Set([
  "@wopal/ellamaka-core/global",
  "@wopal/ellamaka-core/account",
  "@wopal/ellamaka-core/config",
  "@wopal/ellamaka-core/npm",
  "@wopal/ellamaka-core/models-dev",
  "@wopal/ellamaka-core/location-layer",
  "@wopal/ellamaka-core/plugin/boot",
  "@wopal/ellamaka-core/util/effect-flock",
  "@wopal/ellamaka-core/util/log",
])

/**
 * Layer owners whose `.defaultLayer` is independent of Global.defaultLayer /
 * Global.Path and therefore safe in a `no-global-paths` package.
 */
const SAFE_DEFAULT_LAYER_OWNERS = new Set([
  "AppFileSystem",
  "AppProcess",
  "CrossSpawnSpawner",
  "EventV2",
  "PluginV2",
  "AgentV2",
  "Policy",
  "Catalog",
  "Git",
  "Project",
  "Location",
  "AISDK",
  "RequestExecutor",
  "Todo",
  "SessionStatus",
  "BackgroundJob",
  "InternalHook",
  "Truncate",
  "RepositoryCache",
  "RuntimeFlags",
  "SyncEvent",
  "EventV2Bridge",
  "Vcs",
  "InstanceStore",
  "SessionDirectoryHealth",
  "SessionProjection",
])

const KNOWN_HOME_BOUND_DEFAULT_LAYER_OWNERS = new Set([
  "Global",
  "AccountV2",
  "Account",
  "Config",
  "Npm",
  "ModelsDev",
  "PluginBoot",
  "EffectFlock",
  "Auth",
  "Provider",
  "ProviderAuth",
  "Plugin",
  "Skill",
  "Agent",
  "Session",
  "SessionPrompt",
  "SessionProcessor",
  "SessionCompaction",
  "SessionRevert",
  "SessionSummary",
  "SessionRunState",
  "SystemPrompt",
  "LLM",
  "Command",
  "MCP",
  "McpAuth",
  "LSP",
  "LSPObserver",
  "ToolRegistry",
  "Reference",
  "Instruction",
  "Format",
  "Ripgrep",
  "File",
  "FileWatcher",
  "ShareNext",
  "ShareSession",
  "InstanceBootstrap",
  "Workspace",
  "Rule",
])

function normalizeRel(p: string) {
  return p.split(path.sep).join("/").replace(/^\.\//, "")
}

function isGlobalImportSpecifier(specifier: string) {
  return specifier === "@wopal/ellamaka-core/global" || /(?:^|\/)global(?:\.[mc]?[jt]s)?$/.test(specifier)
}

function isHomeBoundImportSpecifier(specifier: string) {
  if (HOME_BOUND_CORE_MODULES.has(specifier)) return true
  if (isGlobalImportSpecifier(specifier)) return true
  return /(?:^|\/)(?:account|models-dev|location-layer|effect-flock)(?:\.[mc]?[jt]s)?$/.test(specifier)
}

/** True when a module specifier imports Global, a Home-bound core module, or package src/. */
function isHomeBoundOrSrcSpecifier(specifier: string): boolean {
  if (isHomeBoundImportSpecifier(specifier)) return true
  return specifier.startsWith("../src/") || specifier.startsWith("./src/")
}

/** True for the function shapes whose bodies must be walked with their own scope. */
function isFunctionLikeNode(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  )
}

/**
 * Record the identifier -> initializer pairs of variable declarations.
 *
 * A declaration without an initializer is still recorded (with an undefined
 * value) so it keeps shadowing an outer binding of the same name. Later
 * statements overwrite earlier ones with the same name.
 */
function collectVariableInitializers(
  statements: readonly ts.Statement[],
  target: Map<string, ts.Expression | undefined> = new Map<string, ts.Expression | undefined>(),
): Map<string, ts.Expression | undefined> {
  for (const statement of statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) target.set(declaration.name.text, declaration.initializer)
    }
  }
  return target
}

type HomeImportBindings = {
  globalIdentifiers: Set<string>
  globalNamespaces: Set<string>
  homeBoundLayerOwners: Set<string>
  directHomeBoundBindings: Map<string, string>
  safeLayerOwners: Set<string>
}

function collectHomeImportBindings(source: ts.SourceFile): HomeImportBindings {
  const globalIdentifiers = new Set<string>(["Global"])
  const globalNamespaces = new Set<string>()
  const homeBoundLayerOwners = new Set<string>(KNOWN_HOME_BOUND_DEFAULT_LAYER_OWNERS)
  const directHomeBoundBindings = new Map<string, string>()
  const safeLayerOwners = new Set<string>(SAFE_DEFAULT_LAYER_OWNERS)

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    if (statement.importClause?.isTypeOnly) continue
    const specifierNode = statement.moduleSpecifier
    if (!ts.isStringLiteralLike(specifierNode)) continue
    const specifier = specifierNode.text
    const clause = statement.importClause
    if (!clause) continue

    const fromGlobal = isGlobalImportSpecifier(specifier)
    const fromHomeBound = isHomeBoundImportSpecifier(specifier)

    if (clause.name) {
      const local = clause.name.text
      if (!fromGlobal) globalIdentifiers.delete(local)
    }

    const named = clause.namedBindings
    if (named && ts.isNamespaceImport(named)) {
      const local = named.name.text
      if (fromGlobal) {
        globalIdentifiers.add(local)
        globalNamespaces.add(local)
      } else {
        globalIdentifiers.delete(local)
        if (fromHomeBound) homeBoundLayerOwners.add(local)
      }
    } else if (named && ts.isNamedImports(named)) {
      for (const el of named.elements) {
        if (el.isTypeOnly) continue
        const imported = el.propertyName ? el.propertyName.text : el.name.text
        const local = el.name.text
        if (fromGlobal) {
          if (imported === "Global") {
            globalIdentifiers.add(local)
          } else if (
            imported === "Path" ||
            imported === "Service" ||
            imported === "layer" ||
            imported === "defaultLayer" ||
            imported === "layerWith" ||
            imported === "make" ||
            imported === "ensure" ||
            imported === "bindWopalHome"
          ) {
            globalNamespaces.add(local + ":" + imported)
          }
        } else {
          if (local === "Global") globalIdentifiers.delete("Global")
          if (fromHomeBound && imported === "defaultLayer") {
            const modShort =
              specifier
                .split("/")
                .pop()
                ?.replace(/\.[cm]?[jt]s$/, "") ?? specifier
            directHomeBoundBindings.set(local, `${modShort}.defaultLayer`)
          } else if (fromHomeBound || KNOWN_HOME_BOUND_DEFAULT_LAYER_OWNERS.has(imported)) {
            homeBoundLayerOwners.add(local)
            safeLayerOwners.delete(local)
          } else if (SAFE_DEFAULT_LAYER_OWNERS.has(imported)) {
            safeLayerOwners.add(local)
            homeBoundLayerOwners.delete(local)
          }
        }
      }
    }
  }

  for (const statement of source.statements) {
    if (statementDeclaresName(statement, "Global")) {
      globalIdentifiers.delete("Global")
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        const init = decl.initializer
        if (!init) continue
        if (ts.isIdentifier(decl.name) && ts.isPropertyAccessExpression(init)) {
          if (
            init.name.text === "defaultLayer" &&
            ts.isIdentifier(init.expression) &&
            homeBoundLayerOwners.has(init.expression.text) &&
            !safeLayerOwners.has(init.expression.text)
          ) {
            directHomeBoundBindings.set(decl.name.text, `${init.expression.text}.defaultLayer`)
          }
        } else if (
          ts.isObjectBindingPattern(decl.name) &&
          ts.isIdentifier(init) &&
          homeBoundLayerOwners.has(init.text) &&
          !safeLayerOwners.has(init.text)
        ) {
          for (const el of decl.name.elements) {
            const prop =
              el.propertyName && ts.isIdentifier(el.propertyName)
                ? el.propertyName.text
                : ts.isIdentifier(el.name)
                  ? el.name.text
                  : undefined
            if (prop === "defaultLayer" && ts.isIdentifier(el.name)) {
              directHomeBoundBindings.set(el.name.text, `${init.text}.defaultLayer`)
            }
          }
        }
      }
    }
  }

  return { globalIdentifiers, globalNamespaces, homeBoundLayerOwners, directHomeBoundBindings, safeLayerOwners }
}

function isInTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node
  while (current && !ts.isSourceFile(current)) {
    if (
      ts.isTypeNode(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isInterfaceDeclaration(current) ||
      (ts.isImportSpecifier(current) && current.isTypeOnly) ||
      (ts.isImportClause(current) && current.isTypeOnly)
    ) {
      return true
    }
    current = current.parent
  }
  return false
}

export function scanHomeBindingsInSource(relative: string, sourceText: string): HomeBindingRef[] {
  const source = ts.createSourceFile(relative, sourceText, ts.ScriptTarget.Latest, true)
  const bindings = collectHomeImportBindings(source)
  const refs: HomeBindingRef[] = []
  const seen = new Set<string>()
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

  const add = (node: ts.Node, target: string) => {
    const line = lineOf(node)
    const key = `${line}:${target}`
    if (seen.has(key)) return
    seen.add(key)
    refs.push({ file: relative, line, target })
  }

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return
    if (isInTypePosition(node)) return

    if (ts.isPropertyAccessExpression(node)) {
      const expr = node.expression
      const prop = node.name.text

      // Global.Path.<member> or Global.<member>
      if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression)) {
        const rootId = expr.expression
        if (bindings.globalIdentifiers.has(rootId.text) && !isShadowedInLexicalScope(rootId)) {
          if (expr.name.text === "Path") {
            add(node, `Global.Path.${prop}`)
            return
          }
        }
      }

      if (ts.isIdentifier(expr)) {
        if (bindings.globalIdentifiers.has(expr.text) && !isShadowedInLexicalScope(expr)) {
          add(node, `Global.${prop}`)
          return
        }

        if (prop === "defaultLayer" && !isShadowedInLexicalScope(expr)) {
          const owner = expr.text
          if (bindings.homeBoundLayerOwners.has(owner) && !bindings.safeLayerOwners.has(owner)) {
            add(node, `${owner}.defaultLayer`)
            return
          }
        }
      }
    }

    if (ts.isIdentifier(node)) {
      for (const entry of bindings.globalNamespaces) {
        const [local, imported] = entry.split(":")
        if (imported && node.text === local && !isShadowedInLexicalScope(node)) {
          add(node, `Global.${imported}`)
        }
      }
      const directTarget = bindings.directHomeBoundBindings.get(node.text)
      if (directTarget && !isShadowedInLexicalScope(node)) {
        const isDeclarationSite =
          (ts.isVariableDeclaration(node.parent) && node.parent.name === node) ||
          (ts.isBindingElement(node.parent) && (node.parent.name === node || node.parent.propertyName === node))
        if (!isDeclarationSite) {
          add(node, directTarget)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
  return refs
}

export function collectRelativeImports(sourceText: string, fileRelative: string): string[] {
  const source = ts.createSourceFile(fileRelative, sourceText, ts.ScriptTarget.Latest, true)
  const specs: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        specs.push(node.moduleSpecifier.text)
      }
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const first = node.arguments[0]
      if (first && ts.isStringLiteralLike(first)) {
        specs.push(first.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specs
}

function resolveRelativeModule(fromFile: string, specifier: string, availableFiles: Set<string>): string | undefined {
  if (!specifier.startsWith(".")) return undefined
  const baseDir = path.posix.dirname(normalizeRel(fromFile))
  const stripped = specifier.replace(/\.[mc]?[jt]sx?$/, "")
  const joined = path.posix.normalize(path.posix.join(baseDir, stripped))
  const candidates = [
    joined,
    joined + ".ts",
    joined + ".tsx",
    joined + ".js",
    joined + ".jsx",
    joined + ".mjs",
    joined + ".cjs",
    joined + "/index.ts",
    joined + "/index.tsx",
    joined + "/index.js",
    path.posix.normalize(path.posix.join(baseDir, specifier)),
  ]
  for (const candidate of candidates) {
    if (availableFiles.has(candidate)) return candidate
  }
  return undefined
}

export function isTestOrHelperPath(
  relative: string,
  packageDir: string,
  prodImporters?: Map<string, Set<string>>,
): boolean {
  if (packageDir !== "." && !relative.startsWith(packageDir + "/")) return false
  const sub = packageDir === "." ? relative : relative.slice(packageDir.length + 1)
  if (isTestFile(relative)) return true
  if (
    sub.startsWith("test/") ||
    sub.startsWith("tests/") ||
    sub.startsWith("e2e/") ||
    sub.includes("/test/") ||
    sub.includes("/tests/") ||
    sub.includes("/fixture/") ||
    sub.includes("/fixtures/") ||
    sub.includes("__tests__/")
  ) {
    return true
  }
  const baseName = path.posix.basename(sub)
  if (/(?:^|[-_.])(?:test|spec|fixture|fixtures|mock|mocks|helper|helpers|harness)(?:[-_.]|\.)/i.test(baseName)) {
    return true
  }
  if (prodImporters && (prodImporters.get(relative)?.size ?? 0) === 0) {
    // Not imported by any non-test production source file in the package:
    // if reached from a test file, it is a test-dedicated helper.
    return true
  }
  return false
}

export function parseBunfigTestPreloads(bunfigText: string): { preloads: string[]; parseError?: string } {
  const lines = bunfigText.split(/\r?\n/)
  let section = "root"
  let rootPreloads: string[] | undefined
  let testPreloads: string[] | undefined

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]?.replace(/#.*$/, "").trim() ?? ""
    if (!raw) continue
    const secMatch = /^\[([^\]]+)\]$/.exec(raw)
    if (secMatch) {
      section = secMatch[1].trim()
      continue
    }
    if ((section === "root" || section === "test") && raw.startsWith("preload")) {
      const eq = raw.indexOf("=")
      if (eq === -1) return { preloads: [], parseError: `invalid preload line in bunfig.toml:${i + 1}` }
      let rhs = raw.slice(eq + 1).trim()
      while (rhs.startsWith("[") && !rhs.includes("]") && i + 1 < lines.length) {
        i += 1
        rhs += " " + (lines[i]?.replace(/#.*$/, "").trim() ?? "")
      }
      if (rhs.startsWith("[") && rhs.endsWith("]")) {
        const items: string[] = []
        const body = rhs.slice(1, -1).trim()
        if (body.length > 0) {
          for (const part of body.split(",")) {
            const trimmed = part.trim()
            if (!trimmed) continue
            const m = /^["']([^"']+)["']$/.exec(trimmed)
            if (!m) return { preloads: [], parseError: `invalid preload entry in bunfig.toml:${i + 1}` }
            items.push(m[1])
          }
        }
        if (section === "test") testPreloads = items
        else rootPreloads = items
      } else {
        const m = /^["']([^"']+)["']$/.exec(rhs)
        if (!m) return { preloads: [], parseError: `invalid preload value in bunfig.toml:${i + 1}` }
        if (section === "test") testPreloads = [m[1]]
        else rootPreloads = [m[1]]
      }
    }
  }

  return { preloads: testPreloads ?? rootPreloads ?? [] }
}

/**
 * Resolves a relative import from a preload to its source, so the Home-preload
 * validation can follow a shared installer helper instead of trusting a bare
 * call name.
 */
export type LocalSourceResolver = (
  fromFile: string,
  specifier: string,
) => { path: string; source: string } | undefined

/** A top-level unconditional call in a preload that invokes an imported shared local helper. */
type SharedHelperCall = { specifier: string; imported: string; index: number; awaited: boolean }

function collectRelativeImportBindings(source: ts.SourceFile): Map<string, string> {
  const bindings = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    if (statement.importClause?.isTypeOnly) continue
    if (!ts.isStringLiteralLike(statement.moduleSpecifier)) continue
    const specifier = statement.moduleSpecifier.text
    if (!specifier.startsWith(".")) continue
    const named = statement.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) continue
    for (const element of named.elements) {
      const imported = element.propertyName ? element.propertyName.text : element.name.text
      bindings.set(element.name.text, specifier + "#" + imported)
    }
  }
  return bindings
}

function unwrapUnconditionalCall(expr: ts.Expression): { call: ts.CallExpression; awaited: boolean } | undefined {
  let current: ts.Expression = expr
  let awaited = false
  while (true) {
    if (ts.isAwaitExpression(current)) {
      awaited = true
      current = current.expression
      continue
    }
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isVoidExpression(current)
    ) {
      current = current.expression
      continue
    }
    break
  }
  if (!ts.isCallExpression(current)) return undefined
  return { call: current, awaited }
}

/**
 * The first top-level *unconditional* call in a preload that invokes a function
 * imported from a relative module. Calls inside `if`, loops, `switch`, `try`,
 * ternaries, logical short-circuits, or nested functions are NOT accepted because
 * they are not guaranteed to execute before Global.Path is evaluated.
 */
function findTopLevelSharedHelperCall(source: ts.SourceFile): SharedHelperCall | undefined {
  const bindings = collectRelativeImportBindings(source)
  if (bindings.size === 0) return undefined

  const matchExpr = (expr: ts.Expression, index: number): SharedHelperCall | undefined => {
    const unwrapped = unwrapUnconditionalCall(expr)
    if (!unwrapped || !ts.isIdentifier(unwrapped.call.expression)) return undefined
    const binding = bindings.get(unwrapped.call.expression.text)
    if (!binding) return undefined
    const [specifier, imported] = binding.split("#") as [string, string]
    return { specifier, imported, index, awaited: unwrapped.awaited }
  }

  for (let idx = 0; idx < source.statements.length; idx++) {
    const stmt = source.statements[idx]!
    if (ts.isExpressionStatement(stmt)) {
      const matched = matchExpr(stmt.expression, idx)
      if (matched) return matched
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue
        const matched = matchExpr(decl.initializer, idx)
        if (matched) return matched
      }
    }
  }
  return undefined
}

type ExportedInstaller = {
  node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression
  isAsync: boolean
}

function isExportedNode(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
}

function isAsyncFunction(node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
}

/** Exported function declarations / arrow functions in a helper module. */
function exportedInstallers(source: ts.SourceFile): Map<string, ExportedInstaller> {
  const installers = new Map<string, ExportedInstaller>()
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && isExportedNode(statement)) {
      installers.set(statement.name.text, { node: statement, isAsync: isAsyncFunction(statement) })
      continue
    }
    if (!ts.isVariableStatement(statement) || !isExportedNode(statement)) continue
    for (const decl of statement.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
      if (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) {
        installers.set(decl.name.text, { node: decl.initializer, isAsync: isAsyncFunction(decl.initializer) })
      }
    }
  }
  return installers
}

/** True when a statement directly (not inside a nested function) dynamically imports Global or package src/. */
function statementHasDynamicGlobalOrSrcImport(statement: ts.Statement): boolean {
  let found = false
  const walk = (node: ts.Node) => {
    if (found) return
    if (isFunctionLikeNode(node)) return
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0]
      if (arg && ts.isStringLiteralLike(arg)) {
        if (isHomeBoundOrSrcSpecifier(arg.text)) {
          found = true
          return
        }
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(statement)
  return found
}

/**
 * Find an unconditional top-level `process.env.WOPAL_HOME = <rhs>` assignment
 * directly in the called installer function body (never inside a branch, loop,
 * nested callback, or a sibling function in the same module).
 */
function findUnconditionalHomeAssignmentInFunction(
  source: ts.SourceFile,
  fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression,
): { index: number; rhs: ts.Expression } | undefined {
  if (!fn.body || !ts.isBlock(fn.body)) return undefined
  for (let idx = 0; idx < fn.body.statements.length; idx++) {
    const stmt = fn.body.statements[idx]
    if (!ts.isExpressionStatement(stmt)) continue
    const expr = stmt.expression
    if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isEnvMember(expr.left) &&
      envKeyOf(source, expr.left) === "WOPAL_HOME"
    ) {
      return { index: idx, rhs: expr.right }
    }
  }
  return undefined
}

/** Check whether the called installer function unconditionally registers an afterAll cleanup hook. */
function functionRegistersAfterAllCleanup(
  source: ts.SourceFile,
  fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression,
): boolean {
  if (!fn.body || !ts.isBlock(fn.body)) return false
  for (const stmt of fn.body.statements) {
    if (!ts.isExpressionStatement(stmt)) continue
    const expr = stmt.expression
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "afterAll") {
      const cb = expr.arguments[0]
      if (cb && /\b(?:rm|rmSync|rmdir|rmdirSync)\s*\(/.test(cb.getText(source))) return true
    }
  }
  return false
}

const HOME_SELF_REFERENCE = /process\.env(?:\.WOPAL_HOME|\[['"]WOPAL_HOME['"]\])/
const HOME_PATH_LIKE_TARGET = /homedir\s*\(/
const HOME_TILDE_TARGET = /['"`]~/
const HOME_DIR_TARGET = /\.wopal['"`]/
const HOME_TMPDIR_CONSTRUCT = /(?:tmpdir\s*\(|mkdtemp|mkdtempSync|resolveTempRoot\s*\()/
const HOME_UNIQUE_TOKEN = /(?:process\.pid|mkdtemp|mkdtempSync|randomUUID)/

/**
 * Validate the right-hand side assigned to `WOPAL_HOME`.
 *
 * Both the direct preload path and a delegated shared installer must assign a
 * process-unique directory under a temp root. Resolving a single identifier
 * through the supplied initializer map keeps `const dir = <expr>; ... = dir`
 * checked against the real target, and every rejected shape fails with a reason
 * naming who assigned what. Shared by both validators so the rules cannot drift.
 */
function validateHomeTargetRhs(
  source: ts.SourceFile,
  rhs: ts.Expression,
  initializers: Map<string, ts.Expression | undefined>,
  subject: string,
): { valid: boolean; reason?: string } {
  const initializer = ts.isIdentifier(rhs) ? initializers.get(rhs.text) : undefined
  const resolved = initializer ?? rhs
  const rhsText = resolved.getText(source).trim()
  const rawRhsText = rhs.getText(source).trim()

  // Reject identity or fallback-to-existing WOPAL_HOME assignment.
  if (HOME_SELF_REFERENCE.test(rawRhsText) || HOME_SELF_REFERENCE.test(rhsText)) {
    return {
      valid: false,
      reason: `${subject} assigns WOPAL_HOME from existing process.env.WOPAL_HOME instead of an unconditional isolated temp dir`,
    }
  }

  // Reject a real home directory, a tilde path, or the product's own home dir.
  if (HOME_PATH_LIKE_TARGET.test(rhsText) || HOME_TILDE_TARGET.test(rhsText) || HOME_DIR_TARGET.test(rhsText)) {
    return {
      valid: false,
      reason: `${subject} assigns WOPAL_HOME to a real user home path (${rhsText})`,
    }
  }

  if (ts.isStringLiteralLike(resolved)) {
    return {
      valid: false,
      reason: `${subject} assigns WOPAL_HOME to a fixed literal path (${rhsText}) instead of a process-unique temp dir`,
    }
  }

  // Require a temp dir construct AND a per-process/unique token (process.pid /
  // mkdtemp / randomUUID). `resolveTempRoot` is the vetted helper that returns a
  // temp directory outside every git checkout: a plain os.tmpdir() can point
  // inside this workspace, and a temp dir inside a repository makes worktree
  // fixtures register in the real checkout.
  const hasTmpDir = HOME_TMPDIR_CONSTRUCT.test(rhsText)
  const hasUniqueToken = HOME_UNIQUE_TOKEN.test(rhsText)
  if (!hasTmpDir || !hasUniqueToken) {
    return {
      valid: false,
      reason: `${subject} WOPAL_HOME target (${rhsText}) must derive a process-unique directory under os.tmpdir() (e.g. with process.pid or mkdtemp)`,
    }
  }

  return { valid: true }
}

/**
 * Validate a candidate Home preload source text.
 *
 * A valid Home preload must either:
 * 1. Assign `process.env.WOPAL_HOME` (or `process.env["WOPAL_HOME"]` / `bindWopalHome(...)`)
 *    at top level before any import or evaluation of `@wopal/ellamaka-core/global` or `src/` modules, or
 * 2. Delegate that assignment to one shared local installer helper it imports and calls at
 *    top level before any Global/src import. The helper file is then validated with the
 *    same rules instead of being trusted by name.
 * In both shapes the target must be a process-unique temp directory (never itself,
 * `os.homedir()`, `~`, or a fixed literal), and an `afterAll` cleanup hook must exist.
 */
export function validateHomePreloadSource(
  preloadPath: string,
  sourceText: string,
  resolveLocalSource?: LocalSourceResolver,
): { valid: boolean; reason?: string } {
  const source = ts.createSourceFile(preloadPath, sourceText, ts.ScriptTarget.Latest, true)

  let assignIndex = -1
  let assignRhs: ts.Expression | undefined
  let earliestDynamicGlobalOrSrcImportIndex = Infinity
  let hasStaticGlobalOrSrcImport = false
  let hasAfterAllWithCleanup = false
  const localConstInitializers = new Map<string, ts.Expression | undefined>()

  for (let idx = 0; idx < source.statements.length; idx++) {
    const stmt = source.statements[idx]

    collectVariableInitializers([stmt], localConstInitializers)

    if (ts.isImportDeclaration(stmt) && ts.isStringLiteralLike(stmt.moduleSpecifier)) {
      if (!stmt.importClause?.isTypeOnly) {
        if (isHomeBoundOrSrcSpecifier(stmt.moduleSpecifier.text)) {
          // ES static imports are hoisted and evaluated BEFORE any top-level statement in this module runs!
          hasStaticGlobalOrSrcImport = true
        }
      }
    }

    const walkStmt = (node: ts.Node, insideFunction: boolean) => {
      if (isFunctionLikeNode(node)) insideFunction = true

      if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = node.arguments[0]
          if (arg && ts.isStringLiteralLike(arg)) {
            if (!insideFunction && isHomeBoundOrSrcSpecifier(arg.text)) {
              earliestDynamicGlobalOrSrcImportIndex = Math.min(earliestDynamicGlobalOrSrcImportIndex, idx)
            }
          }
        }
        if (ts.isIdentifier(node.expression) && node.expression.text === "afterAll") {
          const cb = node.arguments[0]
          const cbText = cb ? cb.getText(source) : ""
          if (/\b(?:rm|rmSync|rmdir|rmdirSync)\s*\(/.test(cbText)) {
            hasAfterAllWithCleanup = true
          }
        }
      }

      if (
        !insideFunction &&
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        isEnvMember(node.left) &&
        envKeyOf(source, node.left) === "WOPAL_HOME"
      ) {
        if (assignIndex === -1) {
          assignIndex = idx
          assignRhs = node.right
        }
      }

      ts.forEachChild(node, (child) => walkStmt(child, insideFunction))
    }

    walkStmt(stmt, false)
  }

  if (assignIndex === -1 || !assignRhs) {
    // No direct assignment: a preload may delegate to one shared local installer
    // helper. Resolving and re-validating that helper keeps the guarantee intact;
    // an unresolvable or non-conforming helper fails closed.
    return validateDelegatedHomePreload(preloadPath, source, {
      hasStaticGlobalOrSrcImport,
      earliestDynamicGlobalOrSrcImportIndex,
      resolveLocalSource,
    })
  }

  if (hasStaticGlobalOrSrcImport) {
    return {
      valid: false,
      reason: `${preloadPath} has a static import of Global/src (hoisted before top-level WOPAL_HOME assignment); use dynamic import() after assigning WOPAL_HOME`,
    }
  }

  if (assignIndex >= earliestDynamicGlobalOrSrcImportIndex) {
    return {
      valid: false,
      reason: `${preloadPath} dynamically imports Global/src before top-level process.env.WOPAL_HOME assignment`,
    }
  }

  const targetCheck = validateHomeTargetRhs(source, assignRhs, localConstInitializers, preloadPath)
  if (!targetCheck.valid) return targetCheck

  if (!hasAfterAllWithCleanup) {
    return {
      valid: false,
      reason: `${preloadPath} does not register an afterAll cleanup hook (fs.rm / rmSync) for the isolated WOPAL_HOME`,
    }
  }

  return { valid: true }
}

/**
 * Validate a preload that delegates its Home redirection to a shared local helper.
 *
 * The preload must call the helper at top level before any Global/src import, and
 * the helper module must itself satisfy the same guarantees: the imported
 * function assigns `WOPAL_HOME` to a process-unique temp directory, the helper
 * has no static Global/src import, and it registers an `afterAll` rm cleanup.
 * Anything unresolvable fails closed, so a bare call name can never stand in for
 * a real redirect.
 */
function validateDelegatedHomePreload(
  preloadPath: string,
  source: ts.SourceFile,
  context: {
    hasStaticGlobalOrSrcImport: boolean
    earliestDynamicGlobalOrSrcImportIndex: number
    resolveLocalSource?: LocalSourceResolver
  },
): { valid: boolean; reason?: string } {
  const call = findTopLevelSharedHelperCall(source)
  if (!call) {
    return { valid: false, reason: `${preloadPath} does not assign process.env.WOPAL_HOME at top level` }
  }
  if (context.hasStaticGlobalOrSrcImport) {
    return {
      valid: false,
      reason: `${preloadPath} has a static import of Global/src (hoisted before the shared Home helper is called)`,
    }
  }
  if (call.index >= context.earliestDynamicGlobalOrSrcImportIndex) {
    return {
      valid: false,
      reason: `${preloadPath} dynamically imports Global/src before calling the shared Home helper`,
    }
  }
  if (!context.resolveLocalSource) {
    return {
      valid: false,
      reason: `${preloadPath} delegates WOPAL_HOME to ${call.specifier} but the shared helper cannot be resolved`,
    }
  }
  const helper = context.resolveLocalSource(preloadPath, call.specifier)
  if (!helper) {
    return {
      valid: false,
      reason: `${preloadPath} delegates WOPAL_HOME to ${call.specifier}, which does not resolve to a repository file`,
    }
  }

  const helperSource = ts.createSourceFile(helper.path, helper.source, ts.ScriptTarget.Latest, true)
  for (const statement of helperSource.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      !statement.importClause?.isTypeOnly &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      if (isHomeBoundOrSrcSpecifier(statement.moduleSpecifier.text)) {
        return {
          valid: false,
          reason: `${helper.path} has a static import of Global/src; the shared Home helper must not evaluate Global.Path before redirecting WOPAL_HOME`,
        }
      }
    }
    if (statementHasDynamicGlobalOrSrcImport(statement)) {
      return {
        valid: false,
        reason: `${helper.path} dynamically imports Global/src at module top level before redirecting WOPAL_HOME`,
      }
    }
  }

  const installers = exportedInstallers(helperSource)
  const installer = installers.get(call.imported)
  if (!installer) {
    return {
      valid: false,
      reason: `${helper.path} does not export ${call.imported}(), so ${preloadPath} never installs an isolated Home`,
    }
  }
  if (installer.isAsync && !call.awaited) {
    return {
      valid: false,
      reason: `${preloadPath} calls async ${call.imported}() without awaiting it before Global.Path evaluation`,
    }
  }

  const assignment = findUnconditionalHomeAssignmentInFunction(helperSource, installer.node)
  if (!assignment) {
    return {
      valid: false,
      reason: `${helper.path}::${call.imported} does not unconditionally assign process.env.WOPAL_HOME`,
    }
  }
  if (installer.node.body && ts.isBlock(installer.node.body)) {
    for (let idx = 0; idx <= assignment.index; idx++) {
      if (statementHasDynamicGlobalOrSrcImport(installer.node.body.statements[idx])) {
        return {
          valid: false,
          reason: `${helper.path}::${call.imported} dynamically imports Global/src before assigning process.env.WOPAL_HOME`,
        }
      }
    }
  }
  const rhs = assignment.rhs

  // Only resolve identifiers initialized inside the called installer function
  // (or top-level constants of the helper module), never from sibling functions.
  const initializers = collectVariableInitializers(helperSource.statements)
  if (installer.node.body && ts.isBlock(installer.node.body)) {
    collectVariableInitializers(installer.node.body.statements, initializers)
  }

  const subject = `${helper.path}::${call.imported}`
  const targetCheck = validateHomeTargetRhs(helperSource, rhs, initializers, subject)
  if (!targetCheck.valid) return targetCheck

  if (!functionRegistersAfterAllCleanup(helperSource, installer.node)) {
    return {
      valid: false,
      reason: `${subject} does not unconditionally register an afterAll cleanup hook (fs.rm / rmSync) for the isolated WOPAL_HOME`,
    }
  }

  return { valid: true }
}

function checkTestScriptOverridesPreload(
  scriptName: string,
  command: string,
  validPreloadRelPaths: Set<string>,
): string | undefined {
  if (!/\bbun\b.*\btest\b/.test(command)) return undefined
  const configMatch = /(?:\s|^)(?:-c|--config)(?:=|\s+)([^\s'"]+|'[^']+'|"[^"]+")/.exec(command)
  if (configMatch) {
    const cfg = configMatch[1].replace(/^['"]|['"]$/g, "").replace(/^\.\//, "")
    if (cfg !== "bunfig.toml") {
      return `package.json script "${scriptName}" passes --config ${configMatch[1]}, bypassing bunfig.toml Home preload`
    }
  }
  const preloadFlags = [...command.matchAll(/--preload(?:=|\s+)([^\s'"]+|'[^']+'|"[^"]+")/g)].map((m) =>
    m[1].replace(/^['"]|['"]$/g, "").replace(/^\.\//, ""),
  )
  if (preloadFlags.length > 0) {
    const includesValid = preloadFlags.some((p) => validPreloadRelPaths.has(p))
    if (!includesValid) {
      return `package.json script "${scriptName}" overrides --preload without including the package Home preload`
    }
  }
  return undefined
}

export function validatePackageHomeBase(
  packageDir: string,
  fs: GateFileSystem,
): { valid: boolean; issues: string[]; preloadFile?: string } {
  const issues: string[] = []
  const manifestPath = normalizeRel(path.posix.join(packageDir, "package.json"))
  const manifestRaw = fs.files.get(manifestPath)
  if (!manifestRaw) {
    return { valid: false, issues: [`missing ${manifestPath}`] }
  }

  let manifest: { name?: string; scripts?: Record<string, string> }
  try {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
    manifest = JSON.parse(manifestRaw) as { name?: string; scripts?: Record<string, string> }
  } catch {
    return { valid: false, issues: [`unreadable JSON in ${manifestPath}`] }
  }

  const bunfigPath = normalizeRel(path.posix.join(packageDir, "bunfig.toml"))
  const bunfigRaw = fs.files.get(bunfigPath)
  if (bunfigRaw === undefined) {
    return {
      valid: false,
      issues: [`${packageDir} has no bunfig.toml with [test].preload (reference: packages/opencode/test/preload.ts)`],
    }
  }

  const parsed = parseBunfigTestPreloads(bunfigRaw)
  if (parsed.parseError) {
    return { valid: false, issues: [`${bunfigPath}: ${parsed.parseError}`] }
  }
  if (parsed.preloads.length === 0) {
    return {
      valid: false,
      issues: [`${bunfigPath} defines no [test].preload entries (reference: packages/opencode/test/preload.ts)`],
    }
  }

  const validPreloadRelPaths = new Set<string>()
  let validPreloadFile: string | undefined
  let firstHomeBoundPreloadIdx = Infinity
  let firstValidHomePreloadIdx = Infinity

  for (let i = 0; i < parsed.preloads.length; i++) {
    const entry = parsed.preloads[i]
    if (!entry.startsWith(".")) continue
    const normalizedEntry = entry.replace(/^\.\//, "")
    const candidateRel = normalizeRel(path.posix.join(packageDir, normalizedEntry))
    const preloadSource =
      fs.files.get(candidateRel) ?? fs.files.get(candidateRel + ".ts") ?? fs.files.get(candidateRel + ".tsx")
    const resolvedPath = fs.files.has(candidateRel)
      ? candidateRel
      : fs.files.has(candidateRel + ".ts")
        ? candidateRel + ".ts"
        : fs.files.has(candidateRel + ".tsx")
          ? candidateRel + ".tsx"
          : undefined

    if (!preloadSource || !resolvedPath) {
      issues.push(`${bunfigPath} preload "${entry}" does not exist at ${candidateRel}`)
      continue
    }

    const validation = validateHomePreloadSource(
      resolvedPath,
      preloadSource,
      (fromFile, specifier) => {
        // Follow the preload's relative import to a real repository file so a
        // delegated Home installer is validated instead of trusted by name.
        const target = resolveRelativeModule(fromFile, specifier, new Set(fs.files.keys()))
        if (!target) return undefined
        const content = fs.files.get(target)
        if (content === undefined) return undefined
        return { path: target, source: content }
      },
    )
    if (validation.valid) {
      validPreloadRelPaths.add(normalizedEntry)
      validPreloadRelPaths.add(path.posix.relative(packageDir, resolvedPath))
      validPreloadFile = resolvedPath
      firstValidHomePreloadIdx = Math.min(firstValidHomePreloadIdx, i)
    } else {
      const refs = scanHomeBindingsInSource(resolvedPath, preloadSource)
      if (refs.length > 0) {
        firstHomeBoundPreloadIdx = Math.min(firstHomeBoundPreloadIdx, i)
      }
      if (normalizedEntry.includes("preload")) {
        issues.push(validation.reason ?? `${resolvedPath} is not a valid Home preload`)
      }
    }
  }

  if (!validPreloadFile) {
    if (issues.length === 0) {
      issues.push(
        `${bunfigPath} preloads (${parsed.preloads.join(", ")}) do not include a valid Home preload (reference: packages/opencode/test/preload.ts)`,
      )
    }
    return { valid: false, issues }
  }

  if (firstHomeBoundPreloadIdx < firstValidHomePreloadIdx) {
    issues.push(`${bunfigPath} loads a preload referencing Global/Home-bound state before ${validPreloadFile}`)
    return { valid: false, issues }
  }

  const scripts = manifest.scripts ?? {}
  for (const [name, cmd] of Object.entries(scripts)) {
    if (!name.startsWith("test")) continue
    const overrideErr = checkTestScriptOverridesPreload(name, cmd, validPreloadRelPaths)
    if (overrideErr) issues.push(`${manifestPath}: ${overrideErr}`)
  }

  return { valid: issues.length === 0, issues, preloadFile: validPreloadFile }
}

function findOwningPackageDir(fileRelative: string, packageDirs: string[]): string | undefined {
  let best: string | undefined
  for (const dir of packageDirs) {
    if (dir === ".") {
      if (!best) best = "."
      continue
    }
    if (fileRelative.startsWith(dir + "/")) {
      if (!best || dir.length > best.length) best = dir
    }
  }
  return best
}

/**
 * Scan a repository / virtual file map for package-level Home isolation (TISO009)
 * alongside per-file rules (TISO001-TISO008).
 */
export function scanRepository(
  fs: GateFileSystem,
  root = "/repo",
): {
  violations: Violation[]
  packages: PackageDiscovery[]
  testFiles: string[]
} {
  const allPaths = [...fs.files.keys()].map(normalizeRel).sort()
  const availableFiles = new Set(allPaths)

  const packageDirs: string[] = []
  for (const p of allPaths) {
    if (p === "package.json") {
      packageDirs.push(".")
    } else if (p.endsWith("/package.json")) {
      const dir = p.slice(0, -"/package.json".length)
      packageDirs.push(dir)
    }
  }

  const testFiles = allPaths.filter((p) => isTestFile(p))
  const violations: Violation[] = []

  // Integration file sets derived from each package's test:integration script.
  // The manifest is the only source of truth, so a package that lists files
  // individually needs no entry in the gate's own rules.
  const derivedIntegration = new Set<string>()
  for (const pkgDir of packageDirs) {
    const manifestPath = pkgDir === "." ? "package.json" : pkgDir + "/package.json"
    for (const file of deriveIntegrationFiles(fs.files.get(manifestPath), pkgDir)) derivedIntegration.add(file)
  }

  const trackedFiles = fs.trackedFiles
  for (const file of testFiles) {
    const content = fs.files.get(file) ?? ""
    violations.push(...scanSource(file, content, { root, trackedFiles, integrationFiles: derivedIntegration }))
  }

  const byPackage = new Map<string, string[]>()
  for (const testFile of testFiles) {
    const pkgDir = findOwningPackageDir(testFile, packageDirs) ?? "."
    const list = byPackage.get(pkgDir) ?? []
    list.push(testFile)
    byPackage.set(pkgDir, list)
  }

  const packages: PackageDiscovery[] = []

  for (const [pkgDir, pkgTestFiles] of [...byPackage.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const manifestPath = pkgDir === "." ? "package.json" : `${pkgDir}/package.json`
    let packageName = pkgDir
    try {
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
      const parsed = JSON.parse(fs.files.get(manifestPath) ?? "{}") as { name?: string }
      if (parsed.name) packageName = parsed.name
    } catch {
      // handled in validatePackageHomeBase
    }

    // Build reverse import map for non-test files inside this package so we can
    // distinguish shared production modules from test-only helpers under src/.
    const prodImporters = new Map<string, Set<string>>()
    for (const candidate of allPaths) {
      if (findOwningPackageDir(candidate, packageDirs) !== pkgDir) continue
      if (isTestFile(candidate) || isTestOrHelperPath(candidate, pkgDir)) continue
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(candidate)) continue
      const content = fs.files.get(candidate)
      if (!content) continue
      for (const spec of collectRelativeImports(content, candidate)) {
        const resolved = resolveRelativeModule(candidate, spec, availableFiles)
        if (!resolved) continue
        const set = prodImporters.get(resolved) ?? new Set<string>()
        set.add(candidate)
        prodImporters.set(resolved, set)
      }
    }

    // BFS from test entries through relative imports within the package
    const queue = [...pkgTestFiles]
    const visited = new Set<string>(pkgTestFiles)
    const reachableHelpers: string[] = []

    while (queue.length > 0) {
      const current = queue.shift()!
      const content = fs.files.get(current)
      if (!content) continue
      const specs = collectRelativeImports(content, current)
      for (const spec of specs) {
        const resolved = resolveRelativeModule(current, spec, availableFiles)
        if (!resolved || visited.has(resolved)) continue
        if (findOwningPackageDir(resolved, packageDirs) !== pkgDir) continue
        const sub = pkgDir === "." ? resolved : resolved.slice(pkgDir.length + 1)
        const activeProdImporters = prodImporters.get(resolved)
        const hasRemainingProdImporters =
          activeProdImporters !== undefined && [...activeProdImporters].some((imp) => !visited.has(imp))
        const isSharedProductionSrc =
          sub.startsWith("src/") && !isTestOrHelperPath(resolved, pkgDir) && hasRemainingProdImporters
        if (!isSharedProductionSrc) {
          visited.add(resolved)
          if (!isTestFile(resolved)) reachableHelpers.push(resolved)
          queue.push(resolved)
        }
      }
    }

    // Also include any standalone helper files in <pkgDir>/test/fixture(s) that tests spawn via subprocess
    for (const candidate of allPaths) {
      if (findOwningPackageDir(candidate, packageDirs) !== pkgDir) continue
      if (visited.has(candidate)) continue
      if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(candidate)) continue
      if (isTestOrHelperPath(candidate, pkgDir) && !isTestFile(candidate)) {
        visited.add(candidate)
        reachableHelpers.push(candidate)
      }
    }

    reachableHelpers.sort()
    const homeBindings: HomeBindingRef[] = []
    for (const file of [...pkgTestFiles, ...reachableHelpers]) {
      const content = fs.files.get(file)
      if (!content) continue
      homeBindings.push(...scanHomeBindingsInSource(file, content))
    }

    const baseCheck =
      pkgDir === "." ? { valid: false, issues: ["root has no Home preload"] } : validatePackageHomeBase(pkgDir, fs)

    packages.push({
      packageDir: pkgDir,
      packageName,
      testFiles: pkgTestFiles,
      reachableHelpers,
      homeBindings,
      preloadValid: baseCheck.valid,
      preloadIssues: baseCheck.issues,
    })

    if (homeBindings.length > 0 && !baseCheck.valid) {
      const reason = baseCheck.issues[0] ?? `${pkgDir} lacks a valid Home preload`
      for (const ref of homeBindings) {
        violations.push({
          rule: "TISO009",
          file: ref.file,
          line: ref.line,
          detail: `${packageName} (${pkgDir}): ${ref.target} [${reason}]`,
        })
      }
    }
  }

  return { violations, packages, testFiles }
}
