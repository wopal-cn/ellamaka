import { expect, test } from "bun:test"
import { configureMacChromiumTempDirectory, startOptionalNetLog } from "./startup-netlog"

test("uses the app data directory for Chromium temporary files on macOS", () => {
  const env = { MAC_CHROMIUM_TMPDIR: "/unavailable" }
  configureMacChromiumTempDirectory("darwin", "/isolated/app-data", env)
  expect(env.MAC_CHROMIUM_TMPDIR).toBe("/isolated/app-data")
})

test("leaves Chromium temporary configuration alone on other platforms", () => {
  const env = { MAC_CHROMIUM_TMPDIR: "/existing" }
  configureMacChromiumTempDirectory("linux", "/isolated/app-data", env)
  expect(env.MAC_CHROMIUM_TMPDIR).toBe("/existing")
})

test("continues startup and reports the original network log failure", async () => {
  const failure = new Error("net::ERR_INSUFFICIENT_RESOURCES")
  const warnings: unknown[] = []
  const steps: string[] = []

  await startOptionalNetLog(
    async () => {
      steps.push("network log")
      throw failure
    },
    (error) => warnings.push(error),
  )
  steps.push("continue startup")

  expect(steps).toEqual(["network log", "continue startup"])
  expect(warnings).toEqual([failure])
})

test("continues without a warning when network logging starts", async () => {
  const warnings: unknown[] = []
  let started = false
  await startOptionalNetLog(
    async () => {
      started = true
    },
    (error) => warnings.push(error),
  )
  expect(started).toBeTrue()
  expect(warnings).toEqual([])
})
