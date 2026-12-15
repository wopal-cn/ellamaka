/** @jsx h */
import { expect, test } from "bun:test"
import h from "solid-js/h"
import { render } from "solid-js/web"
import { createSignal } from "solid-js"
import { StartupGate } from "./startup-gate"

const mount = (input: Partial<Parameters<typeof StartupGate>[0]>) => {
  const host = document.createElement("div")
  const dispose = render(
    () => (
      <StartupGate
        inspect={input.inspect ?? (async () => ({ locked: true, completed: true }))}
        path={input.path ?? (() => "/")}
        search={input.search}
        navigate={input.navigate ?? (() => {})}
      >
        <div>STAGE</div>
      </StartupGate>
    ),
    host,
  )
  return { host, dispose }
}

test("does not mount a stage while inspecting and directs incomplete setup to onboarding", async () => {
  let complete!: (v: { locked: boolean; completed: boolean }) => void
  const pending = new Promise<{ locked: boolean; completed: boolean }>((resolve) => (complete = resolve))
  const paths: string[] = []
  const { host, dispose } = mount({ inspect: () => pending, path: () => "/workbench", navigate: (p) => paths.push(p) })
  expect(host.textContent).not.toContain("STAGE")
  complete({ locked: true, completed: false })
  await pending
  await Promise.resolve()
  expect(paths).toEqual(["/onboarding"])
  expect(host.textContent).not.toContain("STAGE")
  dispose()
})

test("an inspect failure never admits a stage and offers retry", async () => {
  const { host, dispose } = mount({
    inspect: async () => {
      throw new Error("offline")
    },
    path: () => "/workbench",
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(host.textContent).not.toContain("STAGE")
  expect(host.querySelector("button")).not.toBeNull()
  dispose()
})

test("leaving onboarding does not mount Workbench until a fresh Setup check finishes", async () => {
  const [path, setPath] = createSignal("/onboarding")
  let finish!: (facts: { locked: boolean; completed: boolean }) => void
  const pending = new Promise<{ locked: boolean; completed: boolean }>((resolve) => (finish = resolve))
  let checks = 0
  const { host, dispose } = mount({
    inspect: async () => (++checks === 1 ? { locked: true, completed: true } : pending),
    path,
    navigate: (p) => setPath(p),
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(host.textContent).toContain("STAGE")
  setPath("/workbench")
  expect(checks).toBe(2)
  expect(host.textContent).not.toContain("STAGE")
  finish({ locked: true, completed: true })
  await pending
  await Promise.resolve()
  await Promise.resolve()
  expect(path()).toBe("/workbench")
  expect(host.textContent).toContain("STAGE")
  dispose()
})

test("completed neutral startup enters workbench without mounting the initial route", async () => {
  const [path, setPath] = createSignal("/startup")
  const { host, dispose } = mount({ path, navigate: (p) => setPath(p) })
  expect(host.textContent).not.toContain("STAGE")
  await Promise.resolve()
  await Promise.resolve()
  expect(path()).toBe("/workbench")
  expect(host.textContent).toContain("STAGE")
  dispose()
})

test("the unified root entry replaces history with Workbench and never mounts a stage itself", async () => {
  const paths: string[] = []
  const { host, dispose } = mount({ path: () => "/", navigate: (p) => paths.push(p) })
  expect(host.textContent).not.toContain("STAGE")
  await Promise.resolve()
  await Promise.resolve()
  expect(paths).toEqual(["/workbench"])
  expect(host.textContent).not.toContain("STAGE")
  dispose()
})

test("the root entry forwards only the session deep link", async () => {
  const paths: string[] = []
  const { dispose } = mount({
    path: () => "/",
    search: () => "?session=ses_1&auth_token=secret",
    navigate: (p) => paths.push(p),
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(paths).toEqual(["/workbench?session=ses_1"])
  dispose()
})

test("the root entry drops the deep link while Setup is incomplete", async () => {
  const paths: string[] = []
  const { dispose } = mount({
    inspect: async () => ({ locked: true, completed: false }),
    path: () => "/",
    search: () => "?session=ses_1",
    navigate: (p) => paths.push(p),
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(paths).toEqual(["/onboarding"])
  dispose()
})

test("a retired directory route falls back without mounting a stage or activating a directory", async () => {
  const paths: string[] = []
  const { host, dispose } = mount({ path: () => "/b64dir/session/ses_1", navigate: (p) => paths.push(p) })
  expect(host.textContent).not.toContain("STAGE")
  await Promise.resolve()
  await Promise.resolve()
  expect(paths).toEqual(["/workbench"])
  expect(host.textContent).not.toContain("STAGE")
  dispose()
})

test("a retired directory route with incomplete Setup goes to onboarding", async () => {
  const paths: string[] = []
  const { dispose } = mount({
    inspect: async () => ({ locked: false, completed: false }),
    path: () => "/b64dir",
    navigate: (p) => paths.push(p),
  })
  await Promise.resolve()
  await Promise.resolve()
  expect(paths).toEqual(["/onboarding"])
  dispose()
})
