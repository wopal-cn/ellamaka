import { Flag } from "@wopal/ellamaka-core/flag/flag"
import { Server } from "../../src/server/server"
import { withTimeout } from "../../src/util/timeout"
import { scopedEnv } from "../fixture/process-env"

export const listenAuth = { username: "opencode", password: "listen-secret" }

const originalFlags = {
  ELLAMAKA_SERVER_PASSWORD: Flag.ELLAMAKA_SERVER_PASSWORD,
  ELLAMAKA_SERVER_USERNAME: Flag.ELLAMAKA_SERVER_USERNAME,
}

export function restoreListenFlags() {
  Flag.ELLAMAKA_SERVER_PASSWORD = originalFlags.ELLAMAKA_SERVER_PASSWORD
  Flag.ELLAMAKA_SERVER_USERNAME = originalFlags.ELLAMAKA_SERVER_USERNAME
}

export function authorization() {
  return `Basic ${btoa(`${listenAuth.username}:${listenAuth.password}`)}`
}

export async function startListener() {
  Flag.ELLAMAKA_SERVER_PASSWORD = listenAuth.password
  Flag.ELLAMAKA_SERVER_USERNAME = listenAuth.username
  using _env = scopedEnv({
    ELLAMAKA_SERVER_PASSWORD: listenAuth.password,
    ELLAMAKA_SERVER_USERNAME: listenAuth.username,
  })
  return Server.listen({ hostname: "127.0.0.1", port: 0 })
}

export async function startNoAuthListener() {
  Flag.ELLAMAKA_SERVER_PASSWORD = undefined
  Flag.ELLAMAKA_SERVER_USERNAME = listenAuth.username
  using _env = scopedEnv({
    ELLAMAKA_SERVER_PASSWORD: undefined,
    ELLAMAKA_SERVER_USERNAME: listenAuth.username,
  })
  return Server.listen({ hostname: "127.0.0.1", port: 0 })
}

export function stopListener(listener: Awaited<ReturnType<typeof startListener>>, label: string) {
  return withTimeout(listener.stop(true), 10_000, label)
}
