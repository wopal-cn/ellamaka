import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildManagedPnpmInvocation, managedPnpmPaths, prepareManagedPnpm } from "../src/runtime/managed-pnpm"

const homes: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-managed-pnpm-int-"))
  homes.push(dir)
  return dir
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe("managed pnpm integration", () => {
  test("pnpm 11 honors the isolated storeDir from buildManagedPnpmInvocation", async () => {
    const home = tmpHome()
    const resolved = await prepareManagedPnpm({ wopalHome: home, forceExtract: true })
    const inv = buildManagedPnpmInvocation({
      wopalHome: home,
      nodeExecutable: process.execPath,
      pnpmMjsPath: resolved.pnpmMjs,
      parentEnv: {
        PATH: process.env["PATH"],
        pnpm_config_store_dir: "/untrusted/pnpm/store",
        npm_config_store_dir: "/untrusted/npm/store",
      },
    })
    const reported = execFileSync(inv.command, [...inv.args, "store", "path"], {
      cwd: home,
      env: inv.env,
      encoding: "utf8",
    }).trim()
    expect(reported).toBe(join(managedPnpmPaths(home).storeDir, "v11"))
  })
})
