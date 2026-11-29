import { expect, test } from "bun:test"
import {
  assertProcessStateClean,
  captureProcessState,
  diffProcessState,
  type ProcessStateTarget,
} from "./process-state-guard"

function target(input?: { cwd?: string; env?: Record<string, string | undefined> }): ProcessStateTarget {
  let cwd = input?.cwd ?? "/repo"
  return {
    env: { ...input?.env },
    cwd: () => cwd,
    chdir: (next) => {
      cwd = next
    },
  }
}

test("process state diff reports added, removed, changed env keys and cwd", () => {
  const expected = captureProcessState(target({ cwd: "/repo", env: { KEEP: "1", REMOVE: "old", CHANGE: "old" } }))
  const actual = captureProcessState(target({ cwd: "/tmp", env: { KEEP: "1", ADD: "new", CHANGE: "new" } }))

  expect(diffProcessState(expected, actual)).toEqual([
    "cwd: expected /repo, got /tmp",
    "env.ADD: added",
    "env.CHANGE: changed",
    "env.REMOVE: removed",
  ])
})

test("process state diff redacts sensitive env values and reports only names and change types", () => {
  const secretOld = ["sk", "fixture", "old", "value"].join("-")
  const secretNew = ["sk", "fixture", "new", "value"].join("-")
  const tokenOld = ["tok", "fixture", "removed"].join("-")
  const tokenAdded = ["tok", "fixture", "added"].join("-")
  const expected = captureProcessState(
    target({
      env: {
        KEEP: "1",
        OPENAI_API_KEY: secretOld,
        GITHUB_TOKEN: tokenOld,
      },
    }),
  )
  const actual = captureProcessState(
    target({
      env: {
        KEEP: "1",
        OPENAI_API_KEY: secretNew,
        NEW_SECRET: tokenAdded,
      },
    }),
  )

  const changes = diffProcessState(expected, actual)
  expect(changes).toEqual(["env.GITHUB_TOKEN: removed", "env.NEW_SECRET: added", "env.OPENAI_API_KEY: changed"])

  const rendered = changes.join("\n")
  for (const secret of [secretOld, secretNew, tokenOld, tokenAdded]) {
    expect(rendered).not.toContain(secret)
  }
})

test("runtime guard redacts secrets in TISO101 while restoring the exact baseline", () => {
  const secretOld = ["sk", "fixture", "old", "value"].join("-")
  const secretNew = ["sk", "fixture", "new", "value"].join("-")
  const tokenOld = ["tok", "fixture", "removed"].join("-")
  const tokenAdded = ["tok", "fixture", "added"].join("-")
  const fake = target({
    cwd: "/repo",
    env: {
      KEEP: "1",
      OPENAI_API_KEY: secretOld,
      GITHUB_TOKEN: tokenOld,
    },
  })
  const baseline = captureProcessState(fake)
  fake.env.OPENAI_API_KEY = secretNew
  delete fake.env.GITHUB_TOKEN
  fake.env.NEW_SECRET = tokenAdded

  let message = ""
  expect(() => {
    try {
      assertProcessStateClean(baseline, fake)
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
      throw error
    }
  }).toThrow("[TISO101]")

  expect(message).toContain("env.GITHUB_TOKEN: removed")
  expect(message).toContain("env.NEW_SECRET: added")
  expect(message).toContain("env.OPENAI_API_KEY: changed")
  for (const secret of [secretOld, secretNew, tokenOld, tokenAdded]) {
    expect(message).not.toContain(secret)
  }

  const restored = captureProcessState(fake)
  expect(restored).toEqual(baseline)
  expect(restored.env.OPENAI_API_KEY).toBe(secretOld)
  expect(restored.env.GITHUB_TOKEN).toBe(tokenOld)
  expect("NEW_SECRET" in fake.env).toBe(false)
})

test("runtime guard restores the baseline before reporting TISO101", () => {
  const fake = target({ cwd: "/repo", env: { KEEP: "1", CHANGE: "old" } })
  const baseline = captureProcessState(fake)
  fake.env.ADD = "new"
  fake.env.CHANGE = "new"
  fake.chdir("/tmp")

  expect(() => assertProcessStateClean(baseline, fake)).toThrow("TISO101")
  expect(captureProcessState(fake)).toEqual(baseline)
})

test("runtime guard accepts an exactly restored process", () => {
  const fake = target({ cwd: "/repo", env: { KEEP: "1", EMPTY: "" } })
  const baseline = captureProcessState(fake)
  expect(() => assertProcessStateClean(baseline, fake)).not.toThrow()
})
