import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_TIMEOUT_MS,
  MODELS_DEV_DEFINE_KEY,
  catalogEnvironment,
  loadModelCatalog,
  modelsDevDefine,
} from "../src/build/model-catalog"

const catalog = JSON.stringify({
  acme: {
    id: "acme",
    name: "Acme",
    env: ["ACME_API_KEY"],
    models: {
      "acme-1": { id: "acme-1", name: "Acme One" },
    },
  },
})

const otherCatalog = JSON.stringify({
  beta: {
    id: "beta",
    name: "Beta",
    env: ["BETA_API_KEY"],
    models: {
      "beta-1": { id: "beta-1", name: "Beta One" },
    },
  },
})

const quietWarn = () => {}

async function withTempDir<A>(callback: (dir: string) => Promise<A>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ellamaka-model-catalog-"))
  try {
    return await callback(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function response(body: string, ok = true) {
  return {
    ok,
    text: async () => body,
  }
}

describe("loadModelCatalog", () => {
  test("the generator adapter uses only the Ellamaka catalog environment inputs", () => {
    expect(
      catalogEnvironment({
        ELLAMAKA_MODELS_API_JSON: "/tmp/explicit.json",
        ELLAMAKA_MODELS_URL: "https://catalog.example.test",
      }),
    ).toEqual({ explicitPath: "/tmp/explicit.json", sourceUrl: "https://catalog.example.test" })
  })

  test("upstream catalog environment names are not recognized", () => {
    expect(
      catalogEnvironment({
        OPENCODE_MODELS_API_JSON: "/tmp/upstream.json",
        MODELS_DEV_API_JSON: "/tmp/legacy.json",
        OPENCODE_MODELS_URL: "https://upstream.example.test",
      }),
    ).toEqual({ explicitPath: undefined, sourceUrl: undefined })
  })

  test("every build entry defines the Ellamaka inline catalog identifier", () => {
    const data = '{"acme":{"id":"acme"}}'
    expect(MODELS_DEV_DEFINE_KEY).toBe("ELLAMAKA_MODELS_DEV")
    expect(modelsDevDefine(data)).toEqual({ ELLAMAKA_MODELS_DEV: data })
  })

  test("prefers a valid ELLAMAKA_MODELS_API_JSON file over network and snapshot", async () => {
    await withTempDir(async (dir) => {
      const explicitPath = path.join(dir, "explicit.json")
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(explicitPath, catalog)
      await writeFile(snapshotPath, otherCatalog)

      const result = await loadModelCatalog({
        explicitPath,
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async () => {
          throw new Error("network should not be called when the explicit file is valid")
        },
      })

      expect(result).toEqual({ data: catalog, source: "explicit" })
    })
  })

  test("skips an invalid explicit file and uses a valid network catalog", async () => {
    await withTempDir(async (dir) => {
      const explicitPath = path.join(dir, "explicit.json")
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(explicitPath, "{}")
      await writeFile(snapshotPath, otherCatalog)
      const calls: string[] = []

      const result = await loadModelCatalog({
        explicitPath,
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async (url) => {
          calls.push(url)
          return response(catalog)
        },
      })

      expect(result).toEqual({ data: catalog, source: "network" })
      expect(calls).toEqual(["https://catalog.example.test/api.json"])
    })
  })

  test("uses the read-only snapshot when network JSON is invalid", async () => {
    await withTempDir(async (dir) => {
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(snapshotPath, catalog)
      const before = await readFile(snapshotPath, "utf8")

      const result = await loadModelCatalog({
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async () => response('{"acme":'),
      })

      expect(result).toEqual({ data: catalog, source: "snapshot" })
      expect(await readFile(snapshotPath, "utf8")).toBe(before)
    })
  })

  test("uses the read-only snapshot when the network catalog has an invalid provider record", async () => {
    await withTempDir(async (dir) => {
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(snapshotPath, catalog)

      const result = await loadModelCatalog({
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async () => response(JSON.stringify({ acme: {} })),
      })

      expect(result).toEqual({ data: catalog, source: "snapshot" })
    })
  })

  test("uses the read-only snapshot when the network response is not OK", async () => {
    await withTempDir(async (dir) => {
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(snapshotPath, catalog)

      const result = await loadModelCatalog({
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async () => response("service unavailable", false),
      })

      expect(result).toEqual({ data: catalog, source: "snapshot" })
    })
  })

  test("uses the official catalog URL by default", async () => {
    await withTempDir(async (dir) => {
      const calls: string[] = []
      const result = await loadModelCatalog({
        snapshotPath: path.join(dir, "missing.json"),
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        fetch: async (url) => {
          calls.push(url)
          return response(catalog)
        },
      })

      expect(result).toEqual({ data: catalog, source: "network" })
      expect(calls).toEqual(["https://models.opencode.ai/api.json"])
    })
  })

  test("warns and returns an empty catalog only in development when every source is invalid", async () => {
    await withTempDir(async (dir) => {
      const warnings: string[] = []
      const result = await loadModelCatalog({
        explicitPath: path.join(dir, "missing.json"),
        snapshotPath: path.join(dir, "missing-snapshot.json"),
        release: false,
        readFile: (filepath) => readFile(filepath, "utf8"),
        fetch: async () => response("{}"),
        warn: (message) => warnings.push(message),
      })

      expect(result).toEqual({ data: "{}", source: "empty" })
      expect(warnings.some((message) => message.includes("No valid provider catalog"))).toBe(true)
    })
  })

  test("fails the release build when every source is invalid", async () => {
    await withTempDir(async (dir) => {
      await expect(
        loadModelCatalog({
          snapshotPath: path.join(dir, "missing.json"),
          release: true,
          readFile: (filepath) => readFile(filepath, "utf8"),
          warn: quietWarn,
          fetch: async () => response("{}"),
        }),
      ).rejects.toThrow("No valid provider catalog available for release build")
    })
  })

  test("an expired deadline falls back to the snapshot", async () => {
    // A fetch that never settles on its own, so the only way this can resolve
    // is the deadline aborting it. The explicit budget keeps the test instant
    // and proves the fallback path is reachable without waiting on the clock.
    await withTempDir(async (dir) => {
      const snapshotPath = path.join(dir, "models.json")
      await writeFile(snapshotPath, otherCatalog)

      const result = await loadModelCatalog({
        snapshotPath,
        sourceUrl: "https://catalog.example.test",
        release: true,
        readFile: (filepath) => readFile(filepath, "utf8"),
        warn: quietWarn,
        timeoutMs: 1,
        fetch: (_url, options) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
          }),
      })

      expect(result).toEqual({ data: otherCatalog, source: "snapshot" })
    })
  })

  test("the build deadline is at least the runtime fetch budget", async () => {
    // The catalog is several megabytes, and a build-time deadline tighter than
    // the runtime one turns a merely slow network into a silent downgrade to a
    // stale committed snapshot. The runtime budget is 10s
    // (`@wopal/ellamaka-core/models-dev`), so pin the build default to it.
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000)
  })
})
