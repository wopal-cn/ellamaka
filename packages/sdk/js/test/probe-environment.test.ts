import { expect, test } from "bun:test"
import { delimiter, join, resolve } from "node:path"
import { probeEnvironment } from "../script/probe-environment"

test("the consumer probe keeps executable lookup but never copies the host environment", () => {
  const root = resolve("fixture")
  const host = {
    PATH: resolve("host-bin"),
    HOME: resolve("host-home"),
    WOPAL_HOME: resolve("host-wopal-home"),
    GH_CONFIG_DIR: resolve("host-gh"),
    GITHUB_TOKEN: "fake-github-token",
    GH_TOKEN: "fake-gh-token",
    OPENAI_API_KEY: "fake-provider-key",
    AWS_SECRET_ACCESS_KEY: "fake-cloud-key",
    GIT_CONFIG_COUNT: "1",
    NODE_OPTIONS: "untrusted-node-options",
    HTTPS_PROXY: "untrusted-proxy",
  }
  const env = probeEnvironment(root, host)
  expect(env.PATH.split(delimiter)).toEqual([join(root, "bin"), host.PATH])
  expect(env.HOME).toBe(join(root, "home"))
  expect(env.WOPAL_HOME).toBe(env.HOME)
  expect(env.GH_CONFIG_DIR).toBe(join(root, "gh-config"))
  expect(env.GIT_CONFIG_GLOBAL).toBe(join(root, "gitconfig"))
  expect(env.PROBE_GH_LOG).toBe(join(root, "gh-calls.log"))
  for (const key of Object.keys(host).filter((key) => !["PATH", "HOME", "WOPAL_HOME", "GH_CONFIG_DIR"].includes(key)))
    expect(env).not.toHaveProperty(key)
})
