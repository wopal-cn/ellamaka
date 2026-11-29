import { describe, expect, test } from "bun:test"
import { resolveServerUrl } from "./server-url"

describe("resolveServerUrl", () => {
  test("dev reads the ELLAMAKA-branded host and port", () => {
    expect(
      resolveServerUrl({ hostname: "localhost", dev: true, envHost: "127.0.0.1", envPort: "4321", origin: "http://x" }),
    ).toBe("http://127.0.0.1:4321")
  })

  test("dev falls back to localhost:4096 when the env vars are absent", () => {
    expect(resolveServerUrl({ hostname: "localhost", dev: true, origin: "http://x" })).toBe("http://localhost:4096")
  })

  test("production uses the page origin", () => {
    expect(resolveServerUrl({ hostname: "app.example.com", dev: false, origin: "https://app.example.com" })).toBe(
      "https://app.example.com",
    )
  })

  test("keeps serving the legacy localhost backend for the legacy host", () => {
    expect(resolveServerUrl({ hostname: "www.opencode.ai", dev: false, origin: "https://opencode.ai" })).toBe(
      "http://localhost:4096",
    )
  })
})
