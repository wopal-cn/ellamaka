import { expect, test } from "bun:test"
import { normalizeRuntimeLockPath } from "./runtime-lock-path"

test.each([
  ["node_modules/foo", "node_modules/foo"],
  ["node_modules/a/node_modules/b", "node_modules/a/node_modules/b"],
  ["node_modules/a/node_modules/b/node_modules/c", "node_modules/a/node_modules/b/node_modules/c"],
  ["../../private/tmp/x/node_modules/a/node_modules/b", "node_modules/a/node_modules/b"],
  ["../../private/tmp/x", undefined],
])("normalizes Arborist path %s without flattening its dependencies", (path, expected) => {
  expect(normalizeRuntimeLockPath(path)).toBe(expected)
})
