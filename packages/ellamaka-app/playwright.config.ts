import { defineConfig, devices, type ReporterDescription } from "@playwright/test"
import path from "node:path"
import { readAppE2eEnvironment } from "./e2e/utils/run-environment"

// Direct `playwright test` is refused: the suite needs the runner-owned
// ephemeral Vite server, fail-closed backend origin, and per-run artifacts.
const run = readAppE2eEnvironment()

const workers =
  process.env.PLAYWRIGHT_WORKERS !== undefined ? Number(process.env.PLAYWRIGHT_WORKERS) : process.env.CI ? 5 : undefined

const reporter: ReporterDescription[] = [["html", { outputFolder: run.reportDir, open: "never" }], ["line"]]

if (process.env.PLAYWRIGHT_JUNIT_OUTPUT) {
  const requested = process.env.PLAYWRIGHT_JUNIT_OUTPUT
  const outputFile = path.isAbsolute(requested) ? requested : path.resolve(run.outputDir, requested)
  reporter.push(["junit", { outputFile }])
}

export default defineConfig({
  testDir: "./e2e",
  outputDir: run.outputDir,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: process.env.PLAYWRIGHT_FULLY_PARALLEL === "1",
  forbidOnly: true,
  retries: 0,
  workers,
  reporter,
  use: {
    baseURL: run.webOrigin,
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
})
