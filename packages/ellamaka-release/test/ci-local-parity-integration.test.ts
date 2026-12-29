import { expect, test } from "bun:test"
import { join } from "node:path"
import { jobSteps, select } from "../../ellamaka-devtools/src/verify"

const root = join(import.meta.dir, "../../..")

test("the real local entry plans the same checks and prepares its browser first", () => {
  const result = Bun.spawnSync(
    ["bash", join(root, "packages/ellamaka-devtools/scripts/ci-local.sh"), "--print-steps"],
    {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: process.env.TMPDIR ?? "/dev/null" },
    },
  )
  expect(result.exitCode).toBe(0)
  const local = result.stdout.toString().trim().split("\n")
  expect(local.filter((id) => id !== "install" && id !== "e2e-browser-install")).toEqual(
    select(["full"]).steps.map(({ id }) => id),
  )
  expect(local.indexOf("e2e-browser-install")).toBeGreaterThan(-1)
  expect(local.indexOf("e2e-browser-install")).toBeLessThan(local.indexOf("ellamaka-app:e2e"))
  expect([...new Set(["checks", "e2e", "slow"].flatMap((job) => jobSteps(job).map(({ id }) => id)))].sort()).toEqual(
    select(["full"], "linux")
      .steps.map(({ id }) => id)
      .sort(),
  )
})
