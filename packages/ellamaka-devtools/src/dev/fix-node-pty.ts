#!/usr/bin/env bun

import fs from "fs/promises"
import path from "path"

const dir = path.resolve(import.meta.dir, "../../../opencode")

if (process.platform !== "win32") {
  // Bun can hoist node-pty to the workspace root. Search only inside this
  // checkout, using the engine-local installation first when it exists.
  const local = path.join(dir, "node_modules/node-pty/prebuilds")
  const hoisted = path.resolve(dir, "../../node_modules/node-pty/prebuilds")
  const { root, dirs } = await fs
    .readdir(local, { withFileTypes: true })
    .then((dirs) => ({ root: local, dirs }))
    .catch(async () => ({ root: hoisted, dirs: await fs.readdir(hoisted, { withFileTypes: true }).catch(() => []) }))
  const files = dirs.filter((x) => x.isDirectory()).map((x) => path.join(root, x.name, "spawn-helper"))
  const result = await Promise.all(
    files.map(async (file) => {
      const stat = await fs.stat(file).catch(() => undefined)
      if (!stat) return
      if ((stat.mode & 0o111) === 0o111) return
      await fs.chmod(file, stat.mode | 0o755)
      return file
    }),
  )
  const fixed = result.filter(Boolean)
  if (fixed.length) {
    console.log(`fixed node-pty permissions for ${fixed.length} helper${fixed.length === 1 ? "" : "s"}`)
  }
}
