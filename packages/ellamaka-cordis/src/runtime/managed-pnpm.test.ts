import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  MANAGED_PNPM_VERSION,
  buildManagedPnpmInvocation,
  inspectManagedPnpm,
  managedPnpmPaths,
  prepareManagedPnpm,
} from "./managed-pnpm"

const homes: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-managed-pnpm-"))
  homes.push(dir)
  return dir
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe("managed pnpm", () => {
  test("requires both pnpm.mjs and sibling worker.js when using an explicit bundle directory", async () => {
    const home = tmpHome()
    const explicit = join(home, "explicit-pnpm")
    mkdirSync(explicit, { recursive: true })
    writeFileSync(join(explicit, "pnpm.mjs"), "// pnpm\n")

    expect(await inspectManagedPnpm({ wopalHome: home, pnpmDir: explicit })).toEqual({ code: "DSH_PNPM_MISSING" })
    await expect(prepareManagedPnpm({ wopalHome: home, pnpmDir: explicit })).rejects.toMatchObject({
      code: "DSH_PNPM_MISSING",
    })

    writeFileSync(join(explicit, "worker.js"), "// worker\n")
    expect(await inspectManagedPnpm({ wopalHome: home, pnpmDir: explicit })).toBe("READY")
    const resolved = await prepareManagedPnpm({ wopalHome: home, pnpmDir: explicit })
    expect(resolved.pnpmMjs).toBe(join(explicit, "pnpm.mjs"))
    expect(resolved.workerJs).toBe(join(explicit, "worker.js"))
  })

  test("extracts both pnpm.mjs and worker.js atomically into versioned runtime dir and heals corruption", async () => {
    const home = tmpHome()
    const paths = managedPnpmPaths(home)
    const first = await prepareManagedPnpm({ wopalHome: home, forceExtract: true, env: {} })
    expect(first.source).toBe("extracted")
    expect(first.pnpmMjs).toBe(paths.pnpmMjs)
    expect(first.workerJs).toBe(paths.workerJs)
    expect(existsSync(paths.pnpmMjs)).toBe(true)
    expect(existsSync(paths.workerJs)).toBe(true)
    expect(existsSync(paths.storeDir)).toBe(true)
    expect(existsSync(paths.npmUserConfig)).toBe(true)
    const record = JSON.parse(readFileSync(paths.record, "utf8")) as { version: string; workerJsSha256: string }
    expect(record.version).toBe(MANAGED_PNPM_VERSION)

    // Corrupt sibling worker.js and confirm inspect/prepare detects & heals it.
    writeFileSync(paths.workerJs, "corrupted")
    expect(await inspectManagedPnpm({ wopalHome: home, forceExtract: true, env: {} })).toBe("NEEDS_PREPARATION")
    const repaired = await prepareManagedPnpm({ wopalHome: home, forceExtract: true, env: {} })
    expect(repaired.workerJs).toBe(paths.workerJs)
    expect(readFileSync(paths.workerJs, "utf8")).not.toBe("corrupted")
  })

  test("isolates explicit and extracted pnpm resolution from the host environment", async () => {
    const home = tmpHome()
    const paths = managedPnpmPaths(home)
    const explicit = join(home, "explicit-pnpm")
    mkdirSync(explicit, { recursive: true })
    writeFileSync(join(explicit, "pnpm.mjs"), "// explicit pnpm\n")
    writeFileSync(join(explicit, "worker.js"), "// explicit worker\n")

    // The `env` option is the only source of ELLAMAKA_DSH_PNPM_DIR, so a host
    // variable that happens to point at an installed bundle cannot turn this
    // extraction into an explicit resolution. The host process may itself carry
    // a polluted ELLAMAKA_DSH_PNPM_DIR; the injected empty environment must win.
    const extracted = await prepareManagedPnpm({ wopalHome: home, forceExtract: true, env: {} })
    expect(extracted.source).toBe("extracted")
    expect(extracted.pnpmMjs).toBe(paths.pnpmMjs)
    expect(extracted.workerJs).toBe(paths.workerJs)

    // Contrast: a polluted injected environment that names an incomplete bundle
    // is reported as missing rather than silently falling back to extraction.
    const polluted = join(home, "polluted-pnpm")
    mkdirSync(polluted, { recursive: true })
    writeFileSync(join(polluted, "pnpm.mjs"), "// only pnpm\n")
    expect(await inspectManagedPnpm({ wopalHome: home, env: { ELLAMAKA_DSH_PNPM_DIR: polluted } })).toEqual({
      code: "DSH_PNPM_MISSING",
    })
    await expect(
      prepareManagedPnpm({ wopalHome: home, env: { ELLAMAKA_DSH_PNPM_DIR: polluted } }),
    ).rejects.toMatchObject({ code: "DSH_PNPM_MISSING" })

    // A legitimate explicit bundle still resolves through the same seam.
    expect(await inspectManagedPnpm({ wopalHome: home, env: { ELLAMAKA_DSH_PNPM_DIR: explicit } })).toBe("READY")
    const injected = await prepareManagedPnpm({ wopalHome: home, env: { ELLAMAKA_DSH_PNPM_DIR: explicit } })
    expect(injected.source).toBe("explicit")
    expect(injected.pnpmMjs).toBe(join(explicit, "pnpm.mjs"))
    expect(injected.workerJs).toBe(join(explicit, "worker.js"))
  })

  test("builds isolated controlled invocation preserving proxy/registry and keeping Node dir on PATH", async () => {
    const home = tmpHome()
    const resolved = await prepareManagedPnpm({ wopalHome: home, forceExtract: true, env: {} })
    const fakeNode = join(home, "bin", "node")
    mkdirSync(dirname(fakeNode), { recursive: true })
    writeFileSync(fakeNode, "")

    const inv = buildManagedPnpmInvocation({
      wopalHome: home,
      nodeExecutable: fakeNode,
      pnpmMjsPath: resolved.pnpmMjs,
      usesElectronNode: true,
      parentEnv: {
        PATH: "/usr/bin:/bin",
        HTTPS_PROXY: "http://127.0.0.1:7890",
        npm_config_registry: "https://registry.npmmirror.com/",
        npm_config_store_dir: "/untrusted/user/store",
        pnpm_config_store_dir: "/untrusted/pnpm/store",
        PNPM_CONFIG_STORE_DIR: "/untrusted/upper/store",
        npm_config_minimum_release_age: "0",
        pnpm_config_minimum_release_age: "0",
      },
    })

    expect(inv.command).toBe(fakeNode)
    expect(inv.args).toEqual([resolved.pnpmMjs])
    expect(inv.env["ELECTRON_RUN_AS_NODE"]).toBe("1")
    expect(inv.env["PATH"]).toBe(`${dirname(fakeNode)}${process.platform === "win32" ? ";" : ":"}/usr/bin:/bin`)
    expect(inv.env["HTTPS_PROXY"]).toBe("http://127.0.0.1:7890")
    expect(inv.env["npm_config_registry"]).toBe("https://registry.npmmirror.com/")
    expect(inv.env["pnpm_config_registry"]).toBe("https://registry.npmmirror.com/")
    // Store & XDG dirs are isolated via pnpm 11 `pnpm_config_*` keys; minimum_release_age overrides are dropped.
    expect(inv.env["pnpm_config_store_dir"]).toBe(managedPnpmPaths(home).storeDir)
    expect(inv.env["PNPM_CONFIG_STORE_DIR"]).toBeUndefined()
    expect(inv.env["npm_config_store_dir"]).toBeUndefined()
    expect(inv.env["npm_config_minimum_release_age"]).toBeUndefined()
    expect(inv.env["pnpm_config_minimum_release_age"]).toBeUndefined()
    expect(inv.env["pnpm_config_userconfig"]).toBe(managedPnpmPaths(home).npmUserConfig)
    expect(inv.env["pnpm_config_globalconfig"]).toBe(managedPnpmPaths(home).npmGlobalConfig)
    expect(inv.env["pnpm_config_update_notifier"]).toBe("false")
    expect(inv.env["pnpm_config_manage_package_manager_versions"]).toBe("false")
    expect(inv.env["pnpm_config_enable_global_virtual_store"]).toBe("false")
    expect(inv.env["pnpm_config_verify_deps_before_run"]).toBe("false")
  })
})
