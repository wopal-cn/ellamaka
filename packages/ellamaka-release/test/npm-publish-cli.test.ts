import { describe, expect, test } from "bun:test"
import { resolve } from "path"
import { parsePublishArgs, runPublishCli, type PublishCliDeps } from "../src/cli/publish-npm"
import { createAuthCheck } from "../src/npm/execute"
import { loadPublishTargets, readSdkVersion, type NpmPublishTarget, type PublishPlanEntry } from "../src/npm/plan"

const repoRoot = resolve(import.meta.dir, "..", "..", "..")

interface Recorder {
  deps: PublishCliDeps
  published: PublishPlanEntry[]
  verified: PublishPlanEntry[]
  authChecks: string[]
  out: string[]
  err: string[]
}

function recorder(
  options: {
    published?: string[]
    probe?: (name: string, version: string) => boolean
    auth?: (registry: string) => void
    publishError?: Error
    verifyError?: Error
    targets?: () => NpmPublishTarget[]
  } = {},
): Recorder {
  const record: Recorder = {
    published: [],
    verified: [],
    authChecks: [],
    out: [],
    err: [],
    deps: {
      // Real workspace targets and the SDK version anchor: the CLI test proves
      // the shipped packages agree with the independent npm release version.
      loadTargets: options.targets ?? (() => loadPublishTargets(repoRoot)),
      readSdkVersion: () => readSdkVersion(repoRoot),
      isPublished: options.probe ?? ((name) => (options.published ?? []).includes(name)),
      verifySkipped: (entry) => {
        record.verified.push(entry)
        if (options.verifyError) throw options.verifyError
      },
      assertRegistryAuth: (registry) => {
        record.authChecks.push(registry)
        options.auth?.(registry)
      },
      publishPackage: (entry) => {
        record.published.push(entry)
        if (options.publishError) throw options.publishError
      },
      log: (line) => record.out.push(line),
      logError: (line) => record.err.push(line),
    },
  }
  return record
}

function withStalePlugin(): NpmPublishTarget[] {
  return loadPublishTargets(repoRoot).map((target) =>
    target.dir === "packages/plugin" ? { ...target, manifest: { ...target.manifest, version: "2.0.4" } } : target,
  )
}

function runBoth(args: string[], deps: PublishCliDeps): number {
  return runPublishCli([...args, "--package", "@wopal/ellamaka-sdk", "--package", "@wopal/ellamaka-plugin"], deps)
}

describe("argument parsing", () => {
  test("defaults to a real publish against the public registry", () => {
    expect(parsePublishArgs([])).toEqual({
      options: {
        dryRun: false,
        check: false,
        registry: "https://registry.npmjs.org/",
        version: undefined,
        packages: [],
      },
    })
  })

  test("parses --dry-run, --version and --registry", () => {
    expect(parsePublishArgs(["--dry-run", "--version", "2.0.5-rc.7", "--registry", "https://r.example/"])).toEqual({
      options: { dryRun: true, check: false, version: "2.0.5-rc.7", registry: "https://r.example/", packages: [] },
    })
  })

  test("fails closed on an unknown flag", () => {
    expect(parsePublishArgs(["--force"])).toMatchObject({ exitCode: 2 })
  })

  test("fails closed when a valued flag is missing its value", () => {
    expect(parsePublishArgs(["--version"])).toMatchObject({ exitCode: 2 })
  })
})

describe("skip verification", () => {
  test("verifies every version it is about to skip", () => {
    const record = recorder({ published: ["@wopal/ellamaka-sdk"] })
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.verified.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-sdk"])
    expect(record.published.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-plugin"])
  })

  test("verifies all skipped versions before publishing anything", () => {
    // Verification is the guard: it must run before the first publish, so a
    // divergent skip cannot be discovered after a sibling has shipped.
    const record = recorder({ published: ["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"] })
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.verified.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"])
    expect(record.published).toEqual([])
  })

  test("does not verify a version it is going to publish", () => {
    const record = recorder()
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.verified).toEqual([])
  })

  test("fails closed when a skipped version does not match this source", () => {
    const record = recorder({
      published: ["@wopal/ellamaka-sdk"],
      verifyError: new Error(
        "@wopal/ellamaka-sdk@2.0.5 is already on the registry but its contents differ from this build " +
          "(registry deadbeef, local cafef00d): the version is permanently burned — bump the version and re-release",
      ),
    })
    expect(runBoth([], record.deps)).toBe(1)
    // Nothing is published after a failed verification: the release is broken.
    expect(record.published).toEqual([])
    expect(record.err.join("\n")).toMatch(/2\.0\.5/)
    expect(record.err.join("\n")).toMatch(/bump/i)
  })

  test("does not authenticate when verification fails", () => {
    const record = recorder({
      published: ["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"],
      verifyError: new Error("@wopal/ellamaka-sdk@2.0.5 contents differ"),
    })
    expect(runBoth([], record.deps)).toBe(1)
    expect(record.authChecks).toEqual([])
  })

  test("verifies a concurrently published version before accepting the race", () => {
    const probes: string[] = []
    const record = recorder({
      probe: (name, version) => {
        probes.push(`${name}@${version}`)
        return probes.length > 2
      },
      publishError: new Error("npm publish failed with exit code 1: npm error code E403 Forbidden"),
    })
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.verified.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"])
  })
})

describe("dry run", () => {
  test("prints the expected manifest and performs zero side effects", () => {
    const record = recorder()
    const exitCode = runBoth(["--dry-run"], record.deps)

    expect(exitCode).toBe(0)
    expect(record.authChecks).toEqual([])
    expect(record.published).toEqual([])

    const output = record.out.join("\n")
    expect(output).toContain("[publish] @wopal/ellamaka-sdk@")
    expect(output).toContain("[publish] @wopal/ellamaka-plugin@")
    expect(output).toContain("wopal-ellamaka-sdk-")
    expect(output).toContain("wopal-ellamaka-plugin-")
    expect(output).toContain("packages/sdk/js")
    // The rewritten entrypoints are shown so the operator sees what ships.
    expect(output).toContain("./dist/v2/index.js")
    expect(output).toContain("./dist/v2/gen/client/index.d.ts")
    expect(output).toMatch(/dry run/i)
  })

  test("reports skips without publishing them", () => {
    const record = recorder({ published: ["@wopal/ellamaka-sdk"] })
    expect(runBoth(["--dry-run"], record.deps)).toBe(0)

    const output = record.out.join("\n")
    expect(output).toContain("[skip] @wopal/ellamaka-sdk@")
    expect(output).toContain("already published")
    expect(output).toContain("[publish] @wopal/ellamaka-plugin@")
  })

  test("does not download or unpack anything, so it stays side-effect free", () => {
    // The digest comparison fetches a registry tarball and packs the local
    // build; a dry run must do neither.
    const record = recorder({ published: ["@wopal/ellamaka-sdk"] })
    expect(runBoth(["--dry-run"], record.deps)).toBe(0)
    expect(record.verified).toEqual([])
    expect(record.published).toEqual([])
  })

  test("keeps the sdk-first order in the plan", () => {
    const record = recorder()
    runBoth(["--dry-run"], record.deps)
    const output = record.out.join("\n")
    expect(output.indexOf("@wopal/ellamaka-sdk")).toBeLessThan(output.indexOf("@wopal/ellamaka-plugin"))
  })
})

describe("publish", () => {
  test("authenticates, then publishes sdk before plugin", () => {
    const record = recorder()
    expect(runBoth([], record.deps)).toBe(0)

    expect(record.authChecks).toEqual(["https://registry.npmjs.org/"])
    expect(record.published.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"])
  })

  test("skips an already published version instead of republishing it", () => {
    const record = recorder({ published: ["@wopal/ellamaka-sdk"] })
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.published.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-plugin"])
  })

  test("does not authenticate when every version is already published", () => {
    const record = recorder({ published: ["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"] })
    expect(runBoth([], record.deps)).toBe(0)
    expect(record.authChecks).toEqual([])
    expect(record.published).toEqual([])
    expect(record.out.join("\n")).toContain("nothing to do")
  })

  test("fails with an explicit message when the registry rejects the login", () => {
    // The real credential check, with `npm whoami` stubbed as unauthenticated.
    const record = recorder({ auth: createAuthCheck({ whoami: () => false, env: {} }) })
    expect(runBoth([], record.deps)).toBe(1)
    expect(record.published).toEqual([])
    expect(record.err.join("\n")).toMatch(/NPM_TOKEN|npm login|authenticat/i)
  })

  test("fails with a permission hint when publish is rejected", () => {
    const record = recorder({ publishError: new Error("npm publish failed with exit code 1: npm error code E403") })
    expect(runBoth([], record.deps)).toBe(1)
    const errors = record.err.join("\n")
    expect(errors).toContain("@wopal/ellamaka-sdk@")
    expect(errors).toMatch(/permission|trusted publishing|403/i)
  })

  test("takes the idempotent path when a concurrent release wins the race", () => {
    // The probe runs before the build/pack, so another release can publish the
    // same immutable version in between; the resulting conflict is not a
    // failure — the version is on the registry and this run still succeeds.
    // Each package publishes its own manifest version: the SDK owns the
    // independent release line and the Plugin may advance on its own, so a
    // shared version here would encode an accident rather than the contract.
    const versions = new Map(
      loadPublishTargets(repoRoot).map((target) => [target.manifest.name, target.manifest.version]),
    )
    const sdk = `@wopal/ellamaka-sdk@${versions.get("@wopal/ellamaka-sdk")}`
    const plugin = `@wopal/ellamaka-plugin@${versions.get("@wopal/ellamaka-plugin")}`
    const probes: string[] = []
    const record = recorder({
      probe: (name, version) => {
        probes.push(`${name}@${version}`)
        // The two planning probes miss; every re-probe after a failed publish hits.
        return probes.length > 2
      },
      publishError: new Error("npm publish failed with exit code 1: npm error code E403 Forbidden"),
    })

    expect(runBoth([], record.deps)).toBe(0)
    expect(probes).toEqual([sdk, plugin, sdk, plugin])
    expect(record.err).toEqual([])
    expect(record.out.join("\n")).toMatch(/published concurrently/i)
  })

  test("still fails hard when the rejected version is absent from the registry", () => {
    // A genuine credential/permission rejection must not be excused by the
    // re-probe: nothing published the version, so the release is broken.
    const record = recorder({ publishError: new Error("npm publish failed with exit code 1: npm error code E403") })
    expect(runBoth([], record.deps)).toBe(1)
    expect(record.err.join("\n")).toMatch(/failed to publish @wopal\/ellamaka-sdk@/)
  })
})

describe("check mode", () => {
  // --check verifies the exact independent npm version. Unlike --dry-run it runs
  // the full skip verification (registry tarball vs local build) for every
  // version already on the registry, so an immutable-content mismatch is
  // discovered before the npm tag is cut.
  test("parses --check and rejects combining it with --dry-run", () => {
    expect(parsePublishArgs(["--check"])).toEqual({
      options: {
        dryRun: false,
        check: true,
        registry: "https://registry.npmjs.org/",
        version: undefined,
        packages: [],
      },
    })
    expect(parsePublishArgs(["--dry-run", "--check"])).toMatchObject({ exitCode: 2 })
  })

  test("verifies skipped versions and publishes nothing", () => {
    const record = recorder({ published: ["@wopal/ellamaka-sdk"] })
    expect(runBoth(["--check"], record.deps)).toBe(0)
    expect(record.verified.map((entry) => entry.name)).toEqual(["@wopal/ellamaka-sdk"])
    expect(record.published).toEqual([])
    expect(record.authChecks).toEqual([])
  })

  test("fails closed on an immutable-content mismatch before anything would be published", () => {
    // The 2026-10-10 release failure: 2.0.8 shipped with plugin changes after
    // rc.1, so the plugin tarball diverged from the registry copy and every
    // A 2.0.8 npm release died after publishing stale contents. --check must surface this
    // while only a plan exists.
    const record = recorder({
      published: ["@wopal/ellamaka-sdk", "@wopal/ellamaka-plugin"],
      verifyError: new Error(
        "@wopal/ellamaka-plugin@2.0.8 is already on the registry, but its contents differ from this build " +
          "(registry bd058b97, local cfcff584). npm versions are immutable and this version number is " +
          "permanently burned: bump the version and re-release.",
      ),
    })
    expect(runBoth(["--check"], record.deps)).toBe(1)
    expect(record.published).toEqual([])
    expect(record.err.join("\n")).toMatch(/permanently burned/)
  })

  test("reports an unpublished version as publishable and exits 0", () => {
    // Version never published: the plan is pure [publish], nothing to verify.
    const record = recorder()
    expect(runBoth(["--check"], record.deps)).toBe(0)
    expect(record.verified).toEqual([])
    expect(record.published).toEqual([])
    expect(record.authChecks).toEqual([])
    expect(record.out.join("\n")).toMatch(/publishable/i)
  })
})

describe("version validation", () => {
  test("allows selected packages to have independent manifest versions", () => {
    const record = recorder({ targets: withStalePlugin })
    expect(runBoth(["--dry-run"], record.deps)).toBe(0)
    expect(record.out.join("\n")).toContain("@wopal/ellamaka-plugin@2.0.4")
  })

  test("rejects a version assertion for more than one selected package", () => {
    const record = recorder()
    expect(runBoth(["--dry-run", "--version", "2.0.6"], record.deps)).toBe(1)
    expect(record.err.join("\n")).toContain("exactly one package")
  })
})
