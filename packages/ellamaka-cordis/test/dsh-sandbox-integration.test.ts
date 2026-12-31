import { describe, test } from "bun:test"
import { runToolsBashSandboxTest } from "./fixture/dsh-tools-bash"

describe("dsh tools OS sandbox", () => {
  test("mountDshTools runs foreground bash under workspace-write sandbox mode", async () => {
    await runToolsBashSandboxTest("workspace-write")
  }, 60_000)
})
