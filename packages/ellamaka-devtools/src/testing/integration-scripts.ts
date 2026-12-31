export function integrationScriptFiles(scripts: Record<string, string>, script: string): string[] {
  const files = new Set<string>()
  const visited = new Set<string>()
  function visit(name: string) {
    if (visited.has(name)) return
    visited.add(name)
    for (const call of scripts[name]?.split(" && ") ?? []) {
      const delegate = /^bun run (test:integration:[\w:-]+)$/.exec(call)?.[1]
      if (delegate) visit(delegate)
      for (const match of call.matchAll(/(?:^|\s)((?:src|script|test)\/[A-Za-z0-9_./-]+\.test\.tsx?)(?=\s|$)/g)) {
        if (match[1]) files.add(match[1])
      }
    }
  }
  visit(script)
  return [...files]
}
