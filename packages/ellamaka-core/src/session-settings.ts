export function sessionModelKey(model: { providerID: string; modelID: string }) {
  return JSON.stringify([model.providerID, model.modelID])
}

export function createSessionSettingsWriter<Patch>(
  update: (sessionID: string, patch: Patch) => Promise<void>,
  onError: (error: unknown) => void,
) {
  const pending = new Map<string, Promise<boolean>>()
  return {
    write(sessionID: string, patch: Patch) {
      const write = (pending.get(sessionID) ?? Promise.resolve(true)).then(async () => {
        try {
          await update(sessionID, patch)
          return true
        } catch (error) {
          onError(error)
          return false
        }
      })
      pending.set(sessionID, write)
      void write.then(() => {
        if (pending.get(sessionID) === write) pending.delete(sessionID)
      })
      return write
    },
    wait(sessionID?: string) {
      if (sessionID) return pending.get(sessionID)
    },
  }
}
