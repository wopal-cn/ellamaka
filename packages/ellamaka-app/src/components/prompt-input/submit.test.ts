import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { Prompt } from "@/context/prompt"
import * as realRouter from "@solidjs/router"
import * as realClient from "@wopal/ellamaka-sdk/v2/client"
import * as realToast from "@wopal/ui/toast"
import * as realEncode from "@wopal/ellamaka-core/util/encode"
import * as realLocal from "@/context/local"
import * as realPermission from "@/context/permission"
import * as realPrompt from "@/context/prompt"
import * as realLayout from "@/context/layout"
import * as realSdk from "@/context/sdk"
import * as realSync from "@/context/sync"
import * as realServerSync from "@/context/server-sync"
import * as realPlatform from "@/context/platform"
import * as realLanguage from "@/context/language"

const realRouterExports = { ...realRouter }
const realClientExports = { ...realClient }
const realToastExports = { ...realToast }
const realEncodeExports = { ...realEncode }
const realLocalExports = { ...realLocal }
const realPermissionExports = { ...realPermission }
const realPromptExports = { ...realPrompt }
const realLayoutExports = { ...realLayout }
const realSdkExports = { ...realSdk }
const realSyncExports = { ...realSync }
const realServerSyncExports = { ...realServerSync }
const realPlatformExports = { ...realPlatform }
const realLanguageExports = { ...realLanguage }

let createPromptSubmit: typeof import("./submit").createPromptSubmit

const createdClients: string[] = []
const createdSessions: string[] = []
const enabledAutoAccept: Array<{ sessionID: string; directory: string }> = []
const optimistic: Array<{
  directory?: string
  sessionID?: string
  message: {
    agent: string
    model: { providerID: string; modelID: string }
    variant?: string
  }
}> = []
const optimisticSeeded: boolean[] = []
const storedSessions: Record<string, Array<{ id: string; title?: string }>> = {}
const promoted: Array<{ directory: string; sessionID: string }> = []
const sentShell: string[] = []
const sentPrompts: Array<{ sandboxMode?: string }> = []
const syncedDirectories: string[] = []

let params: { id?: string } = {}
let selected = "/repo/worktree-a"
let variant: string | undefined
let failShell = false

const promptValue: Prompt = [{ type: "text", content: "ls", start: 0, end: 2 }]

const clientFor = (directory: string) => {
  createdClients.push(directory)
  return {
    session: {
      create: async () => {
        createdSessions.push(directory)
        return {
          data: {
            id: `session-${createdSessions.length}`,
            title: `New session ${createdSessions.length}`,
          },
        }
      },
      shell: async () => {
        sentShell.push(directory)
        if (failShell) {
          throw new Error("shell rejected")
        }
        return { data: undefined }
      },
      prompt: async () => ({ data: undefined }),
      promptAsync: async (input: { sandboxMode?: string }) => {
        sentPrompts.push(input)
        return { data: undefined }
      },
      command: async () => ({ data: undefined }),
      abort: async () => ({ data: undefined }),
    },
    worktree: {
      create: async () => ({ data: { directory: `${directory}/new` } }),
    },
  }
}

beforeAll(async () => {
  const rootClient = clientFor("/repo/main")

  mock.module("@solidjs/router", () => ({
    useNavigate: () => () => undefined,
    useParams: () => params,
  }))

  mock.module("@wopal/ellamaka-sdk/v2/client", () => ({
    createEllamakaClient: (input: { directory: string }) => {
      createdClients.push(input.directory)
      return clientFor(input.directory)
    },
  }))

  mock.module("@wopal/ui/toast", () => ({
    showToast: () => 0,
  }))

  mock.module("@wopal/ellamaka-core/util/encode", () => ({
    base64Encode: (value: string) => value,
    // bun's mock.module is global for the whole test run; an incomplete mock
    // here broke any file loaded after this one that imports base64Decode.
    base64Decode: (value: string) => value,
    hash: async (content: string) => content,
    checksum: () => undefined,
    sampledChecksum: () => undefined,
  }))

  mock.module("@/context/local", () => ({
    useLocal: () => ({
      model: {
        current: () => ({ id: "model", provider: { id: "provider" } }),
        gatewaySelection: () => undefined,
        gatewayUnavailable: () => undefined,
        variant: { current: () => variant, unavailable: () => undefined },
      },
      agent: {
        current: () => ({ name: "agent" }),
      },
      session: {
        promote(directory: string, sessionID: string) {
          promoted.push({ directory, sessionID })
        },
      },
    }),
  }))

  mock.module("@/context/permission", () => ({
    usePermission: () => ({
      enableAutoAccept(sessionID: string, directory: string) {
        enabledAutoAccept.push({ sessionID, directory })
      },
    }),
  }))

  mock.module("@/context/prompt", () => ({
    usePrompt: () => ({
      current: () => promptValue,
      reset: () => undefined,
      set: () => undefined,
      context: {
        add: () => undefined,
        remove: () => undefined,
        items: () => [],
      },
    }),
  }))

  mock.module("@/context/layout", () => ({
    useLayout: () => ({
      handoff: {
        setTabs: () => undefined,
      },
    }),
  }))

  mock.module("@/context/sdk", () => ({
    useSDK: () => {
      const sdk = {
        directory: "/repo/main",
        client: rootClient,
        url: "http://localhost:4096",
        createClient(opts: any) {
          return clientFor(opts.directory)
        },
      }
      return sdk
    },
  }))

  mock.module("@/context/sync", () => ({
    useSync: () => ({
      data: { command: [] },
      session: {
        optimistic: {
          add: (value: {
            directory?: string
            sessionID?: string
            message: { agent: string; model: { providerID: string; modelID: string; variant?: string } }
          }) => {
            optimistic.push(value)
            optimisticSeeded.push(
              !!value.directory &&
                !!value.sessionID &&
                !!storedSessions[value.directory]?.find((item) => item.id === value.sessionID)?.title,
            )
          },
          remove: () => undefined,
        },
      },
      set: () => undefined,
    }),
  }))

  mock.module("@/context/server-sync", () => ({
    useServerSync: () => ({
      child: (directory: string) => {
        syncedDirectories.push(directory)
        storedSessions[directory] ??= []
        return [
          { session: storedSessions[directory] },
          (...args: unknown[]) => {
            if (args[0] !== "session") return
            const next = args[1]
            if (typeof next === "function") {
              storedSessions[directory] = next(storedSessions[directory]) as Array<{ id: string; title?: string }>
              return
            }
            if (Array.isArray(next)) {
              storedSessions[directory] = next as Array<{ id: string; title?: string }>
            }
          },
        ]
      },
    }),
  }))

  mock.module("@/context/platform", () => ({
    usePlatform: () => ({
      fetch: fetch,
    }),
  }))

  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string) => key,
    }),
  }))

  const mod = await import("./submit")
  createPromptSubmit = mod.createPromptSubmit
})

beforeEach(() => {
  createdClients.length = 0
  createdSessions.length = 0
  enabledAutoAccept.length = 0
  optimistic.length = 0
  optimisticSeeded.length = 0
  promoted.length = 0
  params = {}
  sentShell.length = 0
  sentPrompts.length = 0
  syncedDirectories.length = 0
  selected = "/repo/worktree-a"
  variant = undefined
  for (const key of Object.keys(storedSessions)) delete storedSessions[key]
})

describe("prompt submit worktree selection", () => {
  test("reads the latest worktree accessor value per submit", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)
    selected = "/repo/worktree-b"
    await submit.handleSubmit(event)

    expect(createdClients).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(createdSessions).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(sentShell).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
    expect(promoted).toEqual([
      { directory: "/repo/worktree-a", sessionID: "session-1" },
      { directory: "/repo/worktree-b", sessionID: "session-2" },
    ])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
  })

  test("applies auto-accept to newly created sessions", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => true,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(enabledAutoAccept).toEqual([{ sessionID: "session-1", directory: "/repo/worktree-a" }])
  })

  test("includes the selected variant on optimistic prompts", async () => {
    params = { id: "session-1" }
    variant = "high"

    const submit = createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(optimistic).toHaveLength(1)
    expect(optimistic[0]).toMatchObject({
      message: {
        agent: "agent",
        model: { providerID: "provider", modelID: "model", variant: "high" },
      },
    })
  })

  test("reads sandboxMode from its accessor at submit time", async () => {
    params = { id: "session-1" }
    let sandboxMode: "read-only" | "workspace-write" | "full-access" | undefined
    const submit = createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      sandboxMode: () => sandboxMode,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
    })

    // This specifically guards against freezing `undefined` before async
    // config/storage hydration completes.
    sandboxMode = "read-only"
    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await Promise.resolve()

    expect(sentPrompts).toHaveLength(1)
    expect(sentPrompts[0]?.sandboxMode).toBe("read-only")
  })

  test("seeds new sessions before optimistic prompts are added", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(storedSessions["/repo/worktree-a"]).toEqual([{ id: "session-1", title: "New session 1" }])
    expect(optimisticSeeded).toEqual([true])
  })

  test("does not restore editor focus on failed submit when canRestoreFocus is false (B-03)", async () => {
    params = { id: "ses-restore" }
    failShell = true
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    editor.textContent = "ls"
    document.body.append(editor)
    let focusCalls = 0
    const origFocus = editor.focus.bind(editor)
    editor.focus = () => {
      focusCalls += 1
      origFocus()
    }
    const rafQueue: FrameRequestCallback[] = []
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }

    try {
      let allowed = false
      const submit = createPromptSubmit({
        info: () => ({ id: "ses-restore", directory: "/repo/main" }) as never,
        imageAttachments: () => [],
        commentCount: () => 0,
        autoAccept: () => false,
        mode: () => "shell",
        working: () => false,
        editor: () => editor,
        queueScroll: () => undefined,
        promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
        addToHistory: () => undefined,
        resetHistoryNavigation: () => undefined,
        setMode: () => undefined,
        setPopover: () => undefined,
        canRestoreFocus: () => allowed,
        onSubmit: () => undefined,
      })

      await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
      await Promise.resolve()
      await Promise.resolve()
      expect(rafQueue.length).toBeGreaterThan(0)
      rafQueue.splice(0).forEach((cb) => cb(0))
      expect(focusCalls).toBe(0)

      allowed = true
      await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
      await Promise.resolve()
      await Promise.resolve()
      rafQueue.splice(0).forEach((cb) => cb(0))
      expect(focusCalls).toBe(1)
    } finally {
      failShell = false
      globalThis.requestAnimationFrame = origRaf
      editor.remove()
    }
  })
})

afterAll(() => {
  mock.module("@solidjs/router", () => realRouterExports)
  mock.module("@wopal/ellamaka-sdk/v2/client", () => realClientExports)
  mock.module("@wopal/ui/toast", () => realToastExports)
  mock.module("@wopal/ellamaka-core/util/encode", () => realEncodeExports)
  mock.module("@/context/local", () => realLocalExports)
  mock.module("@/context/permission", () => realPermissionExports)
  mock.module("@/context/prompt", () => realPromptExports)
  mock.module("@/context/layout", () => realLayoutExports)
  mock.module("@/context/sdk", () => realSdkExports)
  mock.module("@/context/sync", () => realSyncExports)
  mock.module("@/context/server-sync", () => realServerSyncExports)
  mock.module("@/context/platform", () => realPlatformExports)
  mock.module("@/context/language", () => realLanguageExports)
})
