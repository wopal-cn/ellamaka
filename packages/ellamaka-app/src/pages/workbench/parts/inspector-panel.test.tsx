import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createFileLoadEffect, shouldDismissInspector } from "./inspector-behavior"
import { clampInspectorWidth, resolveFileViewerState, surfaceTabKey, type FileSurfaceTab } from "./inspector-adapter"

/**
 * Behavior of the Workbench file inspector.
 *
 * The panel's load contract and its outside-press safety guard live in
 * `inspector-behavior`, and the panel wires them up directly, so these tests
 * exercise the same units production runs. A whole-panel mount is avoided on
 * purpose: the file/SDK provider graph is replaced process-wide by other
 * suites in this package, so the panel is split into testable units instead of
 * asserting on its source text.
 */

const fileTab: FileSurfaceTab = {
  kind: "file",
  directory: "/fixtures/space",
  filePath: "a.txt",
  name: "a.txt",
}

describe("inspector file load (B-01)", () => {
  function trackLoads() {
    const loads: string[] = []
    return { loads, load: (input: string) => void loads.push(input) }
  }

  test("loads the viewed file on the initial effect run, not a later one", () => {
    const { loads, load } = trackLoads()
    const [path] = createSignal("a.txt")

    createRoot(() => createFileLoadEffect({ path, load }))

    // The B-01 regression: a deferred first run leaves the viewer permanently
    // empty, because this path never changes on its own.
    expect(loads).toEqual(["a.txt"])
  })

  test("reloads when the viewed path changes", () => {
    const { loads, load } = trackLoads()
    const [path, setPath] = createSignal("a.txt")

    createRoot(() => createFileLoadEffect({ path, load }))
    setPath("b.txt")

    expect(loads).toEqual(["a.txt", "b.txt"])
  })

  test("forwards the exact path to the loader, leaving normalization to useFile", () => {
    const { loads, load } = trackLoads()
    const [path] = createSignal("/fixtures/space/a.txt")

    createRoot(() => createFileLoadEffect({ path, load }))

    // `file.load` owns path normalization and its empty-path short-circuit; the
    // effect must not silently rewrite or drop the path before handing it over.
    expect(loads).toEqual(["/fixtures/space/a.txt"])
  })
})

describe("inspector outside-press guard (B-02)", () => {
  test("an outside press dismisses the panel", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    try {
      expect(
        shouldDismissInspector({ pinned: false, root, target: document.body, composedPath: [document.body] }),
      ).toBe(true)
    } finally {
      root.remove()
    }
  })

  test("a press inside the panel does not dismiss it", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const inner = document.createElement("span")
    root.appendChild(inner)
    try {
      expect(shouldDismissInspector({ pinned: false, root, target: inner, composedPath: [inner, root] })).toBe(false)
    } finally {
      root.remove()
    }
  })

  test("a shadow-DOM press counts as inside via the composed path", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    // The pierre viewer renders into a shadow root: the event target is a
    // detached node, but the composed path still reaches the panel root.
    const shadowNode = document.createElement("span")
    try {
      expect(
        shouldDismissInspector({ pinned: false, root, target: shadowNode, composedPath: [shadowNode, root] }),
      ).toBe(false)
    } finally {
      root.remove()
    }
  })

  test("the topbar toggle press is exempt so its own click can toggle", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    const toggle = document.createElement("button")
    toggle.setAttribute("data-inspector-toggle", "true")
    document.body.appendChild(toggle)
    try {
      expect(shouldDismissInspector({ pinned: false, root, target: toggle, composedPath: [toggle] })).toBe(false)
    } finally {
      toggle.remove()
      root.remove()
    }
  })

  test("a pinned panel never dismisses", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    try {
      expect(shouldDismissInspector({ pinned: true, root, target: document.body, composedPath: [document.body] })).toBe(
        false,
      )
    } finally {
      root.remove()
    }
  })

  test("an unmounted panel (no root) never dismisses", () => {
    expect(
      shouldDismissInspector({ pinned: false, root: undefined, target: document.body, composedPath: [document.body] }),
    ).toBe(false)
  })
})

describe("inspector surface adapters", () => {
  test("keeps a stable tab key for the same file and changes it across files", () => {
    const key = surfaceTabKey(fileTab)
    expect(surfaceTabKey({ ...fileTab })).toBe(key)
    expect(surfaceTabKey({ ...fileTab, filePath: "b.txt" })).not.toBe(key)
    expect(surfaceTabKey({ ...fileTab, directory: "/fixtures/other" })).not.toBe(key)
  })

  test("resolves the viewer state with loaded taking priority", () => {
    expect(resolveFileViewerState({ loaded: true, loading: true, error: "x" })).toBe("loaded")
    expect(resolveFileViewerState({ error: "x", loading: true })).toBe("error")
    expect(resolveFileViewerState({ loading: true })).toBe("loading")
    expect(resolveFileViewerState({})).toBe("empty")
  })

  test("clamps the panel width into the readable range", () => {
    expect(clampInspectorWidth(100, 1200)).toBe(280)
    expect(clampInspectorWidth(480, 1200)).toBe(480)
    expect(clampInspectorWidth(2000, 1200)).toBe(720)
    expect(clampInspectorWidth(Number.NaN, 1200)).toBe(480)
  })
})
