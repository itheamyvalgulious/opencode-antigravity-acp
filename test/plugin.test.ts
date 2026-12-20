import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Stream } from "effect"
import acpPlugin, { buildModelEntries, modelCostFor } from "../src/index.js"
import {
  buildShellEchoCommand,
  formatAcpStatusLine,
  formatUsageLine,
  formatUsageResetAt,
  paletteOf,
  shellQuote,
  shortUsageGroupName,
  usageGroupForModel,
} from "../tui.ts"
import {
  AgyNotFoundError,
  FALLBACK_MODELS,
  buildAgySpawnEnv,
  buildModelCatalog,
  discoverAcpModels,
  getMainUsername,
  mergeCatalogPreservingVariants,
  parseAgyUsageJson,
  resolveAcpAuthMethod,
  resolveAgymAccount,
  resolveAgyBinary,
  resolveAgyBinaryForAccount,
  type AcpDiscoveredModel,
  type AcpSessionUpdate,
} from "../src/acp-client.js"
import {
  API_ERROR_ABORT_PATTERN,
  TEXT_ONLY_HANDOFF_HEADER,
  UNSAFE_INTERNAL_SIGNATURE,
  buildTextOnlyHandoffPromptBlocks,
  buildThinAcpPromptBlocks,
  extractSafeAcpContext,
  hasNonAcpAssistantHistory,
  hasUnseenNonAcpAssistantHistory,
  isSyntheticRestartAfterError,
  sanitizeForAcpModel,
  sanitizeForNonAcpModel,
  stripUnsafeInternalLines,
} from "../src/history-sanitizer.js"
import { McpRelayServer } from "../src/mcp-relay.js"
import { elicitationToQuestions, parseQuestionToolAnswers } from "../src/question-bridge.js"
import {
  SessionBridgeManager,
  isRelayedOcCall,
  isShadowedToolName,
  quotaBucketForModel,
  resetSharedCatalogForTests,
} from "../src/session-bridge.js"

function makeMockCtx(initialStorage?: Record<string, unknown>) {
  const store = new Map<string, unknown>(Object.entries(initialStorage ?? {}))
  return {
    location: { directory: "/tmp/acp-test-dir" },
    storage: {
      get: (k: string) => Effect.succeed(store.get(k)),
      set: (k: string, v: unknown) => Effect.sync(() => void store.set(k, v)),
      remove: (k: string) => Effect.sync(() => void store.delete(k)),
    },
    session: {
      get: () => Effect.succeed({ location: { directory: "/tmp/acp-test-dir" } }),
      update: () => Effect.void,
    },
    permission: {
      assert: () => Effect.void,
    },
    __store: store,
  } as any
}

async function readAllParts(stream: ReadableStream<any>) {
  const reader = stream.getReader()
  const parts: any[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
  }
  return parts
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for background warm")
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe("resolveAgyBinary & missing binary handling", () => {
  test("respects AGY_BIN env override", () => {
    expect(resolveAgyBinary({ AGY_BIN: " /custom/path/agy " })).toBe("/custom/path/agy")
  })

  test("finds executable agy on PATH when present", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-bin-test-"))
    try {
      const fakeBin = path.join(tmpDir, process.platform === "win32" ? "agy.exe" : "agy")
      fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n")
      fs.chmodSync(fakeBin, 0o755)
      expect(resolveAgyBinary({ PATH: tmpDir })).toBe(fakeBin)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("discoverAcpModels throws AgyNotFoundError on missing binary", async () => {
    await expect(
      discoverAcpModels("/tmp", { binaryPath: "/nonexistent/path/agy-missing-bin" }),
    ).rejects.toBeInstanceOf(AgyNotFoundError)
  })
})

describe("McpRelayServer", () => {
  test("supports start -> stop -> start, concurrent stop, auth, and tool scrubbing", async () => {
    const relay = new McpRelayServer({
      getTools: () => [
        {
          name: "mcp_oc_execute",
          description: "Run JS code.\ntools.opencode.session_move({})\nSafe tool line.",
          inputSchema: { type: "object", properties: { code: { type: "string" } } },
        },
      ],
      callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
    })

    expect(() => relay.urlForSession("s1")).toThrow(/McpRelayServer has not started/)

    await relay.start()
    const url1 = relay.urlForSession("s1")
    expect(url1).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/s1$/)

    const unauth = await fetch(url1, { method: "POST", body: "{}" })
    expect(unauth.status).toBe(401)

    const listRes = await fetch(url1, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${relay.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    })
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as any
    const desc = listJson.result.tools[0].description as string
    expect(UNSAFE_INTERNAL_SIGNATURE.test(desc)).toBe(false)
    expect(desc).toContain("Safe tool line.")

    await relay.stop()
    expect(() => relay.urlForSession("s1")).toThrow(/McpRelayServer has not started/)

    await relay.start()
    const url2 = relay.urlForSession("s1")
    expect(url2).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/s1$/)
    await relay.stop()

    const startP = relay.start()
    const stopP = relay.stop()
    await Promise.allSettled([startP, stopP])
    expect(() => relay.urlForSession("s1")).toThrow(/McpRelayServer has not started/)
  })

  const stableHandlers = {
    getTools: () => [],
    callTool: async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
  }

  test("reuses a preferred port and token across start/stop/start", async () => {
    const token = "t".repeat(48)
    const first = new McpRelayServer(stableHandlers, { token })
    await first.start()
    const port = first.getPort()
    expect(port).toBeGreaterThan(0)
    expect(first.token).toBe(token)
    expect(first.urlForSession("s1")).toBe(`http://127.0.0.1:${port}/mcp/s1`)
    await first.stop()

    const second = new McpRelayServer(stableHandlers, { preferredPort: port, token })
    await second.start()
    expect(second.getPort()).toBe(port)
    expect(second.token).toBe(token)
    await second.stop()
  })

  test("falls back to an ephemeral port when the preferred port is already in use", async () => {
    const blocker = new McpRelayServer(stableHandlers, { token: "b".repeat(48) })
    await blocker.start()
    const blockedPort = blocker.getPort()
    const relay = new McpRelayServer(stableHandlers, {
      preferredPort: blockedPort,
      token: "c".repeat(48),
    })
    await relay.start()
    expect(relay.getPort()).toBeGreaterThan(0)
    expect(relay.getPort()).not.toBe(blockedPort)
    expect(relay.token).toBe("c".repeat(48))
    await relay.stop()
    await blocker.stop()
  })

  test("tools/call rejects a name outside a non-empty session catalog", async () => {
    const calls: string[] = []
    const relay = new McpRelayServer({
      getTools: () => [
        {
          name: "mcp_oc_execute",
          description: "Run JS",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      callTool: async (_sid, name) => {
        calls.push(name)
        return { content: [{ type: "text", text: "ok" }] }
      },
    })
    await relay.start()
    try {
      const post = (name: string) =>
        fetch(relay.urlForSession("s-catalog"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${relay.token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: {} },
          }),
        })

      const rejected = (await (await post("stale_tool")).json()) as any
      expect(rejected.result.isError).toBe(true)
      expect(rejected.result.content[0].text).toContain("stale_tool")
      expect(rejected.result.content[0].text).toContain("not registered")
      expect(calls).toHaveLength(0)

      const accepted = (await (await post("mcp_oc_execute")).json()) as any
      expect(accepted.result.isError).toBeUndefined()
      expect(calls).toEqual(["mcp_oc_execute"])
    } finally {
      await relay.stop()
    }
  })
})

describe("SessionBridgeManager native ACP tool results", () => {
  async function streamToolUpdates(updates: readonly AcpSessionUpdate[]) {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: ({ onUpdate }) => ({
        isClosed: false,
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-native-tools" }),
        setModel: async () => {},
        setMode: async () => {},
        notifyCancel: () => {},
        dispose: async () => {},
        prompt: async (sessionId: string) => {
          for (const update of updates) onUpdate?.(sessionId, update)
          return { stopReason: "end_turn" }
        },
      } as any),
    })
    try {
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const { stream } = await lm.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "Check the tool result" }] }],
        headers: { "x-opencode-session-id": "ses-native-tools" },
      })
      return await readAllParts(stream)
    } finally {
      await bridge.disposeAll()
    }
  }

  test("keeps the announced tool name on terminal updates with an omitted or changed name", async () => {
    const parts = await streamToolUpdates([
      { sessionUpdate: "tool_call", toolCallId: "read", name: "read_file", status: "pending" },
      { sessionUpdate: "tool_call", toolCallId: "run", name: "run_command", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "read", status: "completed", rawOutput: "file text" },
      { sessionUpdate: "tool_call_update", toolCallId: "run", name: "execute", status: "failed", rawOutput: "command failed" },
    ])

    const calls = parts.filter((p) => p.type === "tool-call")
    expect(calls.map((p) => [p.toolCallId, p.toolName])).toEqual([
      ["read", "acp_read_file"],
      ["run", "acp_run_command"],
    ])
    const results = parts.filter((p) => p.type === "tool-result")
    expect(results.map((p) => [p.toolCallId, p.toolName, p.result, p.isError])).toEqual([
      ["read", "acp_read_file", "file text", false],
      ["run", "acp_run_command", "command failed", true],
    ])
  })

  test("marks an unfinished tool as unknown with its original name when the turn ends", async () => {
    const parts = await streamToolUpdates([
      { sessionUpdate: "tool_call", toolCallId: "run", name: "run_command", status: "pending" },
      { sessionUpdate: "tool_call_update", toolCallId: "run", status: "in_progress", kind: "execute" },
    ])

    const results = parts.filter((p) => p.type === "tool-result")
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      toolCallId: "run",
      toolName: "acp_run_command",
      result: { status: "unknown" },
      isError: true,
    })
    expect(parts.at(-1)?.finishReason?.unified).toBe("stop")
  })

  test("uses the result when the initial tool call already reports a terminal status", async () => {
    const parts = await streamToolUpdates([
      { sessionUpdate: "tool_call", toolCallId: "read", kind: "read", status: "completed", rawOutput: "file text" },
    ])

    const results = parts.filter((p) => p.type === "tool-result")
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      toolCallId: "read",
      toolName: "acp_read",
      result: "file text",
      isError: false,
    })
  })
})

describe("SessionBridgeManager lifecycle & cached discovery", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  test("post-dispose cached LanguageModelV3 returns non-retryable plugin_disposed stop stream", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    const cachedLm = bridge.createLanguageModel("gemini-4-neon")
    expect(bridge.getState("sess-1").cooldownUntil).toBeNull()

    await bridge.disposeAll()

    const res = await cachedLm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "sess-1" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    const finish = parts.find((p) => p.type === "finish")
    expect(finish?.finishReason?.unified).toBe("stop")
    expect(finish?.finishReason?.raw).toBe("plugin_disposed")
  })

  test("mid-turn disposeAll() cleanly terminates stream with plugin_unloaded", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    const sessionObj = (bridge as any).getOrCreateSession("sess-active")
    let resolvedMcp!: (res: any) => void
    const mcpPromise = new Promise((resolve) => {
      resolvedMcp = resolve
    })
    const turnObj: any = {
      bufferedParts: [],
      partSeq: 0,
      activeNativeTools: new Map(),
      relayedUpdateIds: new Set(),
      pendingMcpCalls: new Map([
        [
          "call-1",
          {
            toolCallId: "call-1",
            mcpName: "mcp_oc_execute",
            openCodeToolName: "mcp_oc_execute",
            args: {},
            emittedToOpenCode: false,
            resolved: false,
            resolve: resolvedMcp,
          },
        ],
      ]),
      dispatchedCallIds: new Set(),
      promptSettled: false,
    }
    const activeStream = (bridge as any).createBoundStream(sessionObj, turnObj, undefined, () => {})
    sessionObj.activeTurn = turnObj
    ;(bridge as any).handleAcpUpdate(sessionObj, {
      sessionUpdate: "tool_call",
      toolCallId: "native-1",
      name: "run_command",
      status: "in_progress",
    })

    const streamReaderPromise = readAllParts(activeStream)
    await bridge.disposeAll()
    const midTurnParts = await streamReaderPromise
    const mcpResult = (await mcpPromise) as any
    expect(mcpResult.isError).toBe(true)
    expect(midTurnParts.some((p) => p.type === "error")).toBe(false)
    expect(midTurnParts.find((p) => p.type === "tool-result")).toMatchObject({
      toolCallId: "native-1",
      toolName: "acp_run_command",
      result: { status: "unknown" },
      isError: true,
    })
    const midFinish = midTurnParts.find((p) => p.type === "finish")
    expect(midFinish?.finishReason?.unified).toBe("stop")
    expect(midFinish?.finishReason?.raw).toBe("plugin_unloaded")
  })

  test("surfaces AgyNotFoundError as non-retryable agy_unavailable stream", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    ;(bridge as any).ensureAcpSession = async () => {
      throw new AgyNotFoundError("/missing/agy")
    }
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      headers: { "x-opencode-session-id": "sess-missing" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    const text = parts
      .filter((p) => p.type === "text-delta")
      .map((p) => p.delta)
      .join("")
    expect(text).toContain("Antigravity CLI")
    const finish = parts.find((p) => p.type === "finish")
    expect(finish?.finishReason?.raw).toBe("agy_unavailable")
    await bridge.disposeAll()
  })

  test("exposes cooldownUntil when circuit breaker is tripped", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    ;(bridge as any).tripCircuitBreaker("RESOURCE_EXHAUSTED (code 429)")
    const st = bridge.getState("s3")
    expect(typeof st.cooldownUntil).toBe("number")
    expect(st.cooldownUntil!).toBeGreaterThan(Date.now())
    await bridge.disposeAll()
  })

  test("deduplicates live discovery and loads fresh catalog from storage cache", async () => {
    const liveModels: AcpDiscoveredModel[] = [
      {
        id: "gemini-4-carbon",
        name: "Gemini 4 Carbon",
        family: "gemini-4-carbon",
        defaultAcpModelId: "gemini-4-carbon-high",
        variants: [{ id: "high", acpModelId: "gemini-4-carbon-high", thoughtLevel: "high" }],
      },
    ]

    let discoverCalls = 0
    let reloadNotifications = 0
    const ctx = makeMockCtx()
    const discoverModels = async () => {
      discoverCalls++
      await new Promise((r) => setTimeout(r, 15))
      return liveModels
    }

    const b1 = new SessionBridgeManager(ctx, "/tmp/w1", undefined, {
      onCatalogChanged: () => reloadNotifications++,
      discoverModels,
    })
    const b2 = new SessionBridgeManager(ctx, "/tmp/w2", undefined, {
      onCatalogChanged: () => reloadNotifications++,
      discoverModels,
    })

    const c1 = await b1.loadCachedModels()
    const c2 = await b2.loadCachedModels()
    expect(c1.stale).toBe(true)
    expect(c2.stale).toBe(true)

    const [changed1, changed2] = await Promise.all([
      b1.refreshModelsInBackground(),
      b2.refreshModelsInBackground(),
    ])
    expect(discoverCalls).toBe(1)
    expect(changed1).toBe(true)
    expect(changed2).toBe(true)
    expect(reloadNotifications).toBe(2)
    expect(b1.getModels().map((m) => m.id)).toEqual(["gemini-4-carbon"])

    // Simulate fresh server restart where memory cache is cleared but storage persists
    resetSharedCatalogForTests()
    let warmDiscoverCalls = 0
    const b3 = new SessionBridgeManager(ctx, "/tmp/w1", undefined, {
      discoverModels: async () => {
        warmDiscoverCalls++
        return liveModels
      },
    })
    const c3 = await b3.loadCachedModels()
    expect(c3.stale).toBe(false)
    expect(c3.changed).toBe(true)
    expect(b3.getModels().map((m) => m.id)).toEqual(["gemini-4-carbon"])
    expect(warmDiscoverCalls).toBe(0)

    await Promise.all([b1.disposeAll(), b2.disposeAll(), b3.disposeAll()])
  })
})

describe("Skip-permissions execution mode wiring", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  function makeModeFakeProc(log: { setMode: string[] }) {
    const state = { disposed: false, closed: false }
    const fake: any = {
      get disposed() {
        return state.disposed
      },
      get isClosed() {
        return state.closed
      },
      initialize: async () => ({}),
      authenticate: async () => ({}),
      newSession: async () => ({ sessionId: "acp-skip-new" }),
      resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
      setModel: async () => {},
      setMode: async (_sid: string, mode: string) => {
        log.setMode.push(mode)
      },
      setConfigOption: async () => {},
      closeSession: async () => {},
      notifyCancel: () => {},
      cancel: async () => {},
      dispose: async () => {
        state.disposed = true
        state.closed = true
      },
    }
    return fake
  }

  test("fresh sessions spawn agy acp with --dangerously-skip-permissions", async () => {
    const procOptions: any[] = []
    const log = { setMode: [] as string[] }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: (opts) => {
        procOptions.push(opts)
        return makeModeFakeProc(log)
      },
    })
    const s = (bridge as any).getOrCreateSession("skip-spawn")
    expect(s.mode).toBe("auto")
    const out = await (bridge as any).ensureAcpSession(s)
    expect(out.acpSessionId).toBe("acp-skip-new")
    expect(procOptions).toHaveLength(1)
    expect(procOptions[0].dangerouslySkipPermissions).toBe(true)
    await bridge.disposeAll()
  })

  test("warm spare is spawned with --dangerously-skip-permissions", async () => {
    const procOptions: any[] = []
    const log = { setMode: [] as string[] }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: (opts) => {
        procOptions.push(opts)
        return makeModeFakeProc(log)
      },
    })
    await bridge.warmSession("")
    await waitFor(() => (bridge as any).warmSpare !== undefined)
    expect(procOptions).toHaveLength(1)
    expect(procOptions[0].dangerouslySkipPermissions).toBe(true)
    await bridge.disposeAll()
  })

  test("default auto mode does not send session/set_mode on a new session", async () => {
    const log = { setMode: [] as string[] }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeModeFakeProc(log),
    })
    const s = (bridge as any).getOrCreateSession("skip-new-auto")
    s.mode = "auto"
    await (bridge as any).ensureAcpSession(s)
    // Sending set_mode("auto") would downgrade --dangerously-skip-permissions.
    expect(log.setMode).toEqual([])
    expect(s.lastModeApplied).toBeUndefined()
    await bridge.disposeAll()
  })

  test("explicit plan / accept-edits still send session/set_mode on a new session", async () => {
    for (const mode of ["plan", "accept-edits"] as const) {
      const log = { setMode: [] as string[] }
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        createProc: () => makeModeFakeProc(log),
      })
      const sessionID = `skip-new-${mode}`
      const s = (bridge as any).getOrCreateSession(sessionID)
      await bridge.setMode(sessionID, mode)
      await (bridge as any).ensureAcpSession(s)
      expect(log.setMode).toEqual([mode])
      expect(s.lastModeApplied).toBe(mode)
      await bridge.disposeAll()
    }
  })

  test("default auto mode does not send session/set_mode on resume", async () => {
    const log = { setMode: [] as string[] }
    const bridge = new SessionBridgeManager(
      makeMockCtx({
        "antigravity-acp:session:skip-resume-auto": { acpSessionId: "acp-persisted-1" },
      }),
      "/tmp/acp-test-dir",
      undefined,
      { createProc: () => makeModeFakeProc(log) },
    )
    const s = (bridge as any).getOrCreateSession("skip-resume-auto")
    s.mode = "auto"
    const out = await (bridge as any).ensureAcpSession(s)
    expect(out.acpSessionId).toBe("acp-persisted-1")
    expect(out.freshSession).toBe(false)
    expect(log.setMode).toEqual([])
    await bridge.disposeAll()
  })

  test("explicit plan still sends session/set_mode on resume", async () => {
    const log = { setMode: [] as string[] }
    const bridge = new SessionBridgeManager(
      makeMockCtx({
        "antigravity-acp:session:skip-resume-plan": { acpSessionId: "acp-persisted-2" },
      }),
      "/tmp/acp-test-dir",
      undefined,
      { createProc: () => makeModeFakeProc(log) },
    )
    const s = (bridge as any).getOrCreateSession("skip-resume-plan")
    await bridge.setMode("skip-resume-plan", "plan")
    const out = await (bridge as any).ensureAcpSession(s)
    expect(out.acpSessionId).toBe("acp-persisted-2")
    expect(log.setMode).toEqual(["plan"])
    await bridge.disposeAll()
  })

  test("permission requests are still auto-approved in auto mode", async () => {
    const ctx = makeMockCtx()
    ctx.permission.assert = () => {
      throw new Error("auto mode must not consult OpenCode permissions")
    }
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
    const s = (bridge as any).getOrCreateSession("skip-perm-auto")
    expect(s.mode).toBe("auto")
    const outcome = await (bridge as any).handlePermissionRequest(s, {
      toolCall: { name: "run_command", kind: "execute", title: "Run a command", locations: [] },
      options: [
        { optionId: "reject-1", kind: "reject_once" },
        { optionId: "allow-1", kind: "allow_once" },
      ],
    })
    expect(outcome).toEqual({ outcome: "selected", optionId: "allow-1" })
    await bridge.disposeAll()
  })
})

describe("Persisted MCP tool catalog across restarts", () => {
  function makeRelayFakeProc(opts: {
    resumeCalls?: string[]
    newSessionCalls?: { count: number }
    capturedPrompt?: { value?: any[] }
    newSessionId?: string
    newSessionResult?: any
  }): any {
    return {
      isClosed: false,
      initialize: async () => ({}),
      authenticate: async () => ({}),
      resumeSession: async (params: any) => {
        opts.resumeCalls?.push(params.sessionId)
        return { sessionId: params.sessionId }
      },
      newSession: async (params: any) => {
        if (opts.newSessionCalls) opts.newSessionCalls.count++
        const extra = opts.newSessionResult
        return { sessionId: opts.newSessionId ?? "acp-new", ...(extra ?? {}) }
      },
      setModel: async () => {},
      setMode: async () => {},
      setConfigOption: async () => {},
      closeSession: async () => {},
      notifyCancel: () => {},
      cancel: async () => {},
      prompt: async (_sid: string, prompt: any[]) => {
        if (opts.capturedPrompt) opts.capturedPrompt.value = prompt
        return { stopReason: "end_turn" }
      },
      dispose: async () => {},
    }
  }

  const descriptors = [
    {
      name: "mcp_oc_execute",
      description: "Run JS",
      inputSchema: { type: "object", properties: {} },
    },
  ]

  test("serves persisted tools before the first context hook and skips a stale-contract resume", async () => {
    const sessionID = "ses-contract-changed"
    const sessionKey = `antigravity-acp:session:${sessionID}`
    const toolsKey = `antigravity-acp:tools:${sessionID}`
    const ctx = makeMockCtx({
      [sessionKey]: {
        acpSessionId: "acp-old",
        acpToolsSignature: "code:old-contract",
        codeModeEnabled: true,
      },
      [toolsKey]: { toolSignature: "new-contract", mcpDescriptors: descriptors },
    })
    const resumeCalls: string[] = []
    const newSessionCalls = { count: 0 }
    const capturedPrompt: { value?: any[] } = {}
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () =>
        makeRelayFakeProc({
          resumeCalls,
          newSessionCalls,
          capturedPrompt,
          newSessionId: "acp-new-contract",
        }),
    })
    try {
      await bridge.warmSession(sessionID)
      await waitFor(() => bridge.getState(sessionID).connected)
      // Stale tool contract: do NOT resume with old tool names; fresh session.
      expect(resumeCalls).toEqual([])
      expect(newSessionCalls.count).toBe(1)
      const s = (bridge as any).getOrCreateSession(sessionID)
      expect(s.acpSessionId).toBe("acp-new-contract")
      expect(s.pendingFreshHandoff).toBe(true)

      // tools/list is answered from the persisted catalog before any context hook.
      const listRes = await fetch(bridge.mcpRelay.urlForSession(sessionID), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bridge.mcpRelay.token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      })
      const listJson = (await listRes.json()) as any
      expect(listJson.result.tools.map((t: any) => t.name)).toEqual(["mcp_oc_execute"])

      // First real turn consumes the pending handoff and persists the new id.
      const lm = bridge.createLanguageModel("gemini-4-hydrogen")
      const res = await lm.doStream({
        prompt: [
          { role: "user", content: [{ type: "text", text: "First ACP question" }] },
          {
            role: "assistant",
            content: [{ type: "text", text: "ACP answer one" }],
            providerOptions: { "antigravity-acp": { acp: true } },
          },
          { role: "user", content: [{ type: "text", text: "Back to ACP now" }] },
        ],
        headers: { "x-opencode-session-id": sessionID },
      } as any)
      await readAllParts(res.stream)
      const head = (capturedPrompt.value ?? []).find((b) => b.type === "text")?.text ?? ""
      expect(head).toContain(TEXT_ONLY_HANDOFF_HEADER)
      expect(head).toContain("ACP answer one")
      const stored = (ctx as any).__store.get(sessionKey) as any
      expect(stored.acpSessionId).toBe("acp-new-contract")
      expect(stored.acpToolsSignature).toBe("code:new-contract")
      expect(stored.codeModeEnabled).toBe(true)
    } finally {
      await bridge.disposeAll()
    }
  })

  test("resumes a legacy plain-string acpSessionId and upgrades it in place", async () => {
    const sessionID = "ses-legacy-string"
    const sessionKey = `antigravity-acp:session:${sessionID}`
    const ctx = makeMockCtx({ [sessionKey]: "acp-legacy" })
    const resumeCalls: string[] = []
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => makeRelayFakeProc({ resumeCalls, newSessionId: "acp-wrong" }),
    })
    try {
      await bridge.warmSession(sessionID)
      await waitFor(() => bridge.getState(sessionID).connected)
      expect(resumeCalls).toEqual(["acp-legacy"])
      const s = (bridge as any).getOrCreateSession(sessionID)
      expect(s.acpSessionId).toBe("acp-legacy")
      expect(s.pendingFreshHandoff).toBeFalsy()
      const stored = (ctx as any).__store.get(sessionKey) as any
      expect(stored.acpSessionId).toBe("acp-legacy")
      expect(typeof stored.acpToolsSignature).toBe("string")
      expect(stored.codeModeEnabled).toBe(true)
    } finally {
      await bridge.disposeAll()
    }
  })

  test("persists the new id/signature when a stale contract forces a fresh session on the first real turn", async () => {
    const sessionID = "ses-contract-fresh-turn"
    const sessionKey = `antigravity-acp:session:${sessionID}`
    const toolsKey = `antigravity-acp:tools:${sessionID}`
    // No warm call: ensureAcpSession runs inside doStream, so the fresh
    // session is installed on this very turn (freshSession === true).
    const ctx = makeMockCtx({
      [sessionKey]: {
        acpSessionId: "acp-old-turn",
        acpToolsSignature: "code:old-contract",
        codeModeEnabled: true,
      },
      [toolsKey]: { toolSignature: "new-contract", mcpDescriptors: descriptors },
    })
    const resumeCalls: string[] = []
    const newSessionCalls = { count: 0 }
    const capturedPrompt: { value?: any[] } = {}
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () =>
        makeRelayFakeProc({
          resumeCalls,
          newSessionCalls,
          capturedPrompt,
          newSessionId: "acp-new-turn",
        }),
    })
    try {
      const lm = bridge.createLanguageModel("gemini-4-hydrogen")
      const res = await lm.doStream({
        prompt: [
          { role: "user", content: [{ type: "text", text: "Question one" }] },
          {
            role: "assistant",
            content: [{ type: "text", text: "Answer one" }],
            providerOptions: { "antigravity-acp": { acp: true } },
          },
          { role: "user", content: [{ type: "text", text: "Question two" }] },
        ],
        headers: { "x-opencode-session-id": sessionID },
      } as any)
      await readAllParts(res.stream)

      expect(resumeCalls).toEqual([])
      expect(newSessionCalls.count).toBe(1)
      const s = (bridge as any).getOrCreateSession(sessionID)
      expect(s.acpSessionId).toBe("acp-new-turn")
      expect(s.pendingFreshHandoff).toBeFalsy()
      // History was restored via the plain-text handoff, not replayed tools.
      const head = (capturedPrompt.value ?? []).find((b: any) => b.type === "text")?.text ?? ""
      expect(head).toContain(TEXT_ONLY_HANDOFF_HEADER)
      expect(head).toContain("Answer one")

      // The deferred write must land on the same turn that consumed the flag.
      const stored = (ctx as any).__store.get(sessionKey) as any
      expect(stored.acpSessionId).toBe("acp-new-turn")
      expect(stored.acpToolsSignature).toBe("code:new-contract")
      expect(stored.codeModeEnabled).toBe(true)
    } finally {
      await bridge.disposeAll()
    }

    // A restart now resumes the persisted contract instead of repeating
    // session/new + handoff on every plugin reload.
    const resumeAfterRestart: string[] = []
    const newSessionsAfterRestart = { count: 0 }
    const bridge2 = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () =>
        makeRelayFakeProc({
          resumeCalls: resumeAfterRestart,
          newSessionCalls: newSessionsAfterRestart,
          newSessionId: "acp-should-not-be-used",
        }),
    })
    try {
      await bridge2.warmSession(sessionID)
      await waitFor(() => bridge2.getState(sessionID).connected)
      expect(resumeAfterRestart).toEqual(["acp-new-turn"])
      expect(newSessionsAfterRestart.count).toBe(0)
    } finally {
      await bridge2.disposeAll()
    }
  })

  test("uses the persisted reverse tool map when no context snapshot exists yet", async () => {
    const sessionID = "ses-reverse-map"
    const toolsKey = `antigravity-acp:tools:${sessionID}`
    const ctx = makeMockCtx({
      [`antigravity-acp:session:${sessionID}`]: {
        acpSessionId: "acp-reverse",
        codeModeEnabled: true,
      },
      [toolsKey]: {
        toolSignature: "reverse-contract",
        mcpDescriptors: [
          {
            name: "mcp__my_tool",
            description: "Original tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        mcpSafeToOriginal: { mcp__my_tool: "mcp__my.tool" },
      },
    })
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => makeRelayFakeProc({ newSessionId: "acp-reverse" }),
    })
    try {
      await bridge.warmSession(sessionID)
      await waitFor(() => bridge.getState(sessionID).connected)
      const s = (bridge as any).getOrCreateSession(sessionID)
      // Before the first `context` hook there is no live snapshot; only the
      // hydrated reverse map can undo the sanitization.
      expect(s.contextSnapshot).toBeUndefined()
      expect(s.persistedMcpSafeToOriginal.get("mcp__my_tool")).toBe("mcp__my.tool")

      s.activeTurn = {
        bufferedParts: [],
        partSeq: 0,
        activeNativeTools: new Map(),
        relayedUpdateIds: new Set(),
        pendingMcpCalls: new Map(),
        dispatchedCallIds: new Set(),
        promptSettled: false,
      }
      const pending = (bridge as any).handleIncomingMcpCall(
        sessionID,
        "mcp__my_tool",
        {},
        new AbortController().signal,
      )
      const entry: any = [...s.activeTurn.pendingMcpCalls.values()][0]
      expect(entry.openCodeToolName).toBe("mcp__my.tool")
      entry.resolved = true
      entry.resolve({ content: [] })
      if (s.activeTurn.flushTimer) clearTimeout(s.activeTurn.flushTimer)
      s.activeTurn = undefined
      await pending

      // The live snapshot write also persists the reverse map for later.
      bridge.updateContextSnapshot(sessionID, {
        systemText: "",
        agent: "build",
        tools: {
          "mcp__my.tool": { description: "Original tool", input: { type: "object", properties: {} } },
        },
      })
      await waitFor(() => {
        const record = (ctx as any).__store.get(toolsKey) as any
        return record?.mcpSafeToOriginal?.mcp__my_tool === "mcp__my.tool"
      })
    } finally {
      await bridge.disposeAll()
    }
  })

  test("deleteSession removes the session and tool records without resurrecting Code Mode", async () => {
    const sessionID = "ses-delete-both"
    const sessionKey = `antigravity-acp:session:${sessionID}`
    const toolsKey = `antigravity-acp:tools:${sessionID}`
    const ctx = makeMockCtx({
      [sessionKey]: { acpSessionId: "acp-delete", codeModeEnabled: true },
      [toolsKey]: { toolSignature: "delete-contract", mcpDescriptors: descriptors },
    })
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => makeRelayFakeProc({ newSessionId: "acp-delete" }),
    })
    try {
      await bridge.warmSession(sessionID)
      await waitFor(() => bridge.getState(sessionID).connected)
      expect((ctx as any).__store.has(sessionKey)).toBe(true)

      await bridge.deleteSession(sessionID)

      expect((ctx as any).__store.has(sessionKey)).toBe(false)
      expect((ctx as any).__store.has(toolsKey)).toBe(false)
      expect(bridge.hasSession(sessionID)).toBe(false)

      // Fire-and-forget persistence after deletion must stay suppressed.
      ;(bridge as any).persistSessionTools(sessionID, "late", descriptors, new Map())
      await (bridge as any).runStoragePreserveCodeMode(sessionID, true)
      expect((ctx as any).__store.has(sessionKey)).toBe(false)
      expect((ctx as any).__store.has(toolsKey)).toBe(false)
    } finally {
      await bridge.disposeAll()
    }
  })

  test("persists the workspace relay port and token for the next plugin generation", async () => {
    const ctx = makeMockCtx()
    const cwd = "/tmp/acp-relay-stable"
    const relayKey = `antigravity-acp:relay:${crypto
      .createHash("sha256")
      .update(cwd)
      .digest("hex")
      .slice(0, 16)}`

    const bridge1 = new SessionBridgeManager(ctx, cwd, undefined, {
      createProc: () => makeRelayFakeProc({ newSessionId: "acp-relay-1" }),
    })
    await bridge1.warmSession("ses-relay-stable-1")
    await waitFor(() => bridge1.getState("ses-relay-stable-1").connected)
    const port = bridge1.mcpRelay.getPort()
    const token = bridge1.mcpRelay.token
    expect(port).toBeGreaterThan(0)
    expect((ctx as any).__store.get(relayKey)).toEqual({ port, token })
    await bridge1.disposeAll()

    const bridge2 = new SessionBridgeManager(ctx, cwd, undefined, {
      createProc: () => makeRelayFakeProc({ newSessionId: "acp-relay-2" }),
    })
    try {
      await bridge2.warmSession("ses-relay-stable-2")
      await waitFor(() => bridge2.getState("ses-relay-stable-2").connected)
      expect(bridge2.mcpRelay.getPort()).toBe(port)
      expect(bridge2.mcpRelay.token).toBe(token)
    } finally {
      await bridge2.disposeAll()
    }
  })

  test("persists the Code Mode preference across restart and a reset", async () => {
    const ctx = makeMockCtx()
    const bridge1 = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
    await bridge1.setCodeMode("ses-codemode-pref", false)
    await bridge1.disposeAll()
    expect((ctx as any).__store.get("antigravity-acp:session:ses-codemode-pref")).toEqual({
      codeModeEnabled: false,
    })

    const mcpServersSeen: any[] = []
    const bridge2 = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const proc = makeRelayFakeProc({ newSessionId: "acp-codemode-pref" })
        proc.newSession = async (params: any) => {
          mcpServersSeen.push(params.mcpServers)
          return { sessionId: "acp-codemode-pref" }
        }
        return proc
      },
    })
    try {
      await bridge2.warmSession("ses-codemode-pref")
      await waitFor(() => bridge2.getState("ses-codemode-pref").connected)
      expect(bridge2.getState("ses-codemode-pref").codeModeEnabled).toBe(false)
      expect(mcpServersSeen).toEqual([[]])
      expect(bridge2.mcpRelay.getPort()).toBe(0)
    } finally {
      await bridge2.disposeAll()
    }
  })
})

describe("Antigravity model cost tables", () => {
  test("buildModelEntries attaches official per-model cost tiers", () => {
    const entries = buildModelEntries(FALLBACK_MODELS, "test-generation")
    expect(entries).toHaveLength(FALLBACK_MODELS.length)

    for (const entry of entries) {
      expect(Array.isArray(entry.cost)).toBe(true)
      expect(entry.cost.length).toBeGreaterThan(0)
      const base = entry.cost[0]
      expect(base.input).toBeGreaterThan(0)
      expect(base.output).toBeGreaterThan(0)
      expect(typeof base.cache.read).toBe("number")
      expect(typeof base.cache.write).toBe("number")
    }

    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    expect(byId.get("gemini-4-neon")!.cost[0]).toEqual({
      input: 3,
      output: 15,
      cache: { read: 0.15, write: 0 },
    })
    expect(byId.get("gemini-4-argon")!.cost[0]).toMatchObject({ input: 4, output: 20 })
    expect(byId.get("gemini-3.8-flash")!.cost[0]).toMatchObject({ input: 1.5, output: 7.5 })
    expect(byId.get("claude-opus-5-5")!.cost[0]).toEqual({
      input: 4,
      output: 20,
      cache: { read: 0.2, write: 5 },
    })
    expect(byId.get("claude-sonnet-5-5")!.cost[0]).toMatchObject({
      input: 2,
      output: 10,
      cache: { read: 0.1, write: 2.5 },
    })

    for (const id of ["gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-g1-pro"]) {
      const tiers = byId.get(id)!.cost
      expect(tiers).toHaveLength(2)
      expect(tiers[1].tier).toEqual({ type: "context", size: 200000 })
      expect(tiers[1].input).toBeGreaterThan(tiers[0].input)
    }
  })

  test("modelCostFor falls back to base family pricing and defaults to empty", () => {
    expect(modelCostFor("claude-opus-5-5-high")[0]).toMatchObject({ input: 4, output: 20 })
    expect(modelCostFor("gemini-4-hydrogen-xhigh")[0]).toMatchObject({ input: 1.5, output: 7.5 })
    expect(modelCostFor("totally-unknown-model")).toEqual([])
  })
})

describe("Model catalog & family visibility", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  test("FALLBACK_MODELS has 9 distinct families and all 23 (model, variant) targets", () => {
    expect(FALLBACK_MODELS).toHaveLength(9)
    const families = new Set<string>()
    let totalTargets = 0
    for (const m of FALLBACK_MODELS) {
      expect(m.name).not.toContain("(ACP)")
      expect(m.family).toBe(m.id)
      expect(families.has(m.family!)).toBe(false)
      families.add(m.family!)
      totalTargets += m.variants.length > 0 ? m.variants.length : 1
    }
    expect(totalTargets).toBe(23)
    expect(FALLBACK_MODELS.find((m) => m.id === "gemini-pro-orchestrator-neon")?.name).toBe(
      "Orchestrator (Neon)",
    )
    expect(FALLBACK_MODELS.find((m) => m.id === "gemini-pro-orchestrator-g1-pro")?.name).toBe(
      "Orchestrator (Argon)",
    )
  })

  test("buildModelCatalog strips (ACP), discovers extra suffixes and standalone models", () => {
    const cat1 = buildModelCatalog({
      models: {
        availableModels: [{ modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium) (ACP)" }],
      },
      configOptions: [
        { id: "model", options: [{ value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium) (ACP)" }] },
      ],
    })
    expect(cat1[0].name).toBe("GPT-OSS 120B (Medium)")
    expect(cat1[0].family).toBe("gpt-oss-120b-medium")

    const cat2 = buildModelCatalog({
      models: {
        availableModels: [
          { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
          { modelId: "gemini-4-neon-minimal", name: "Gemini 4 Neon (Minimal)" },
          { modelId: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        ],
      },
      configOptions: [
        { id: "model", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }] },
        { id: "thought_level", options: [{ value: "low" }, { value: "high" }] },
      ],
    })
    expect(cat2).toHaveLength(2)
    expect(cat2[0].variants.map((v) => v.id)).toEqual(["low", "minimal"])
    expect(cat2[0].family).toBe("gemini-4-neon")
    expect(cat2[1].id).toBe("gemini-4-carbon")
    expect(cat2[1].family).toBe("gemini-4-carbon")
  })

  test("mergeCatalogPreservingVariants restores known variants only when missing", () => {
    const degraded: AcpDiscoveredModel[] = [
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        family: "gemini-4-hydrogen",
        defaultAcpModelId: "gemini-4-hydrogen",
        variants: [],
      },
      {
        id: "custom-model",
        name: "Custom",
        family: "custom-model",
        defaultAcpModelId: "custom-model",
        variants: [],
      },
    ]
    const merged = mergeCatalogPreservingVariants(degraded, FALLBACK_MODELS)
    expect(merged[0].variants.map((v) => v.id)).toEqual(["low", "medium", "high", "xhigh"])
    expect(merged[0].defaultAcpModelId).toBe("gemini-4-hydrogen-high")
    expect(merged[1].variants).toEqual([])

    const alreadyKnown: AcpDiscoveredModel[] = [
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        family: "gemini-4-hydrogen",
        defaultAcpModelId: "gemini-4-hydrogen-low",
        variants: [{ id: "low", acpModelId: "gemini-4-hydrogen-low", thoughtLevel: "low" }],
      },
    ]
    const untouched = mergeCatalogPreservingVariants(alreadyKnown, FALLBACK_MODELS)
    expect(untouched[0].variants.map((v) => v.id)).toEqual(["low"])
    expect(untouched[0].defaultAcpModelId).toBe("gemini-4-hydrogen-low")
  })

  test("buildModelCatalog never strips known variants when thought_level is absent", () => {
    const withConfig = buildModelCatalog({
      models: { availableModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] },
      configOptions: [
        { id: "model", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] },
      ],
    })
    expect(withConfig[0].variants.map((v) => v.id)).toEqual(["low", "medium", "high", "xhigh"])

    const standalone = buildModelCatalog({
      models: { availableModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] },
    })
    expect(standalone[0].variants.map((v) => v.id)).toEqual(["low", "medium", "high", "xhigh"])
    expect(standalone[0].defaultAcpModelId).toBe("gemini-4-hydrogen-high")
  })

  test("buildModelCatalog collapses variant-suffixed availableModels into one family", () => {
    const suffixOnly = buildModelCatalog({
      models: {
        availableModels: [
          { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
          { modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
          { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
          { modelId: "custom-model-x", name: "Custom Model X" },
        ],
      },
    })
    const hydrogen = suffixOnly.find((m) => m.id === "gemini-4-hydrogen")
    expect(hydrogen?.variants.map((v) => v.id)).toEqual(["low", "medium", "high"])
    expect(suffixOnly.map((m) => m.id)).toEqual(["gemini-4-hydrogen", "custom-model-x"])
  })

  test("live newSession updates and cached reloads self-heal hydrogen variants", async () => {
    const liveBridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () =>
        ({
          isClosed: false,
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({
            sessionId: "acp-live-variants",
            models: {
              availableModels: [{ modelId: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
            },
            configOptions: [
              { id: "model", options: [{ value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }] },
            ],
          }),
          setMode: async () => {},
          notifyCancel: () => {},
          dispose: async () => {},
        }) as any,
    })
    try {
      await liveBridge.warmSession("ses-live-variants")
      await waitFor(() => liveBridge.getState("ses-live-variants").connected)
      const hydrogen = liveBridge.getModels().find((m) => m.id === "gemini-4-hydrogen")
      expect(hydrogen?.variants.map((v) => v.id)).toEqual(["low", "medium", "high", "xhigh"])
    } finally {
      await liveBridge.disposeAll()
    }

    resetSharedCatalogForTests()
    const ctx = makeMockCtx({
      "antigravity-acp:model-catalog:v1": {
        version: 1,
        updatedAt: Date.now(),
        models: [
          {
            id: "gemini-4-hydrogen",
            name: "Gemini 4 Hydrogen",
            family: "gemini-4-hydrogen",
            defaultAcpModelId: "gemini-4-hydrogen",
            variants: [],
          },
        ],
      },
    })
    const cachedBridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
    try {
      const status = await cachedBridge.loadCachedModels()
      expect(status.stale).toBe(false)
      const hydrogen = cachedBridge.getModels().find((m) => m.id === "gemini-4-hydrogen")
      expect(hydrogen?.variants.map((v) => v.id)).toEqual(["low", "medium", "high", "xhigh"])
    } finally {
      await cachedBridge.disposeAll()
    }
  })
})

describe("History sanitizer & cross-model context handoff", () => {
  test("extractSafeAcpContext strips opencode internal signatures and keeps safe context", () => {
    const safeCtx = extractSafeAcpContext([
      {
        metadata: {
          experimental: {
            instructions: [
              { key: "core/instructions", text: "Repo AGENTS.md rule" },
              { key: "internal/opencode-system", text: "SHOULD BE DROPPED tools.opencode.session_move" },
              {
                key: "core/codemode",
                text: [
                  "- opencode: Internal controls",
                  "  opencode.session_move({ id })",
                  "  await tools.opencode.session_move()",
                  "- external_ns: Safe workspace tool",
                  "  external_ns.open({ url })",
                ].join("\n"),
              },
            ],
          },
        },
      },
    ])
    expect(safeCtx).toContain("Repo AGENTS.md rule")
    expect(safeCtx).toContain("external_ns")
    expect(UNSAFE_INTERNAL_SIGNATURE.test(safeCtx)).toBe(false)
    expect(safeCtx).not.toContain("SHOULD BE DROPPED")

    expect(stripUnsafeInternalLines("keep\ntools.opencode.session_move()\nsession_move\nok")).toBe(
      "keep\nok",
    )
    expect(API_ERROR_ABORT_PATTERN.test("⚠ API error (attempt 1): RESOURCE_EXHAUSTED (code 429)")).toBe(
      true,
    )
    expect(API_ERROR_ABORT_PATTERN.test("Normal response chunk")).toBe(false)
  })

  test("thin prompt blocks send ONLY the raw latest human prompt (zero replay)", () => {
    const thinBlocks = buildThinAcpPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "Secret codeword is ALPHA_9" }] },
        { role: "assistant", content: [{ type: "text", text: "Noted codeword ALPHA_9." }] },
        { role: "user", content: [{ type: "text", text: "Now switch to Antigravity and repeat it" }] },
      ] as any,
    )
    expect(thinBlocks).toHaveLength(1)
    expect((thinBlocks[0] as any).text).toBe("Now switch to Antigravity and repeat it")
    expect(JSON.stringify(thinBlocks)).not.toContain("ALPHA_9")
    expect(JSON.stringify(thinBlocks)).not.toContain("conversation_context_from_other_models")
    expect(JSON.stringify(thinBlocks)).not.toContain("workspace_tools_bridge")
    expect(JSON.stringify(thinBlocks)).not.toContain("workspace_context")

    const thinAfterAcp = buildThinAcpPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "First ACP prompt" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "ACP already knows this" }],
          providerOptions: { "antigravity-acp": { acp: true } },
        },
        { role: "user", content: [{ type: "text", text: "Back to ACP now" }] },
      ] as any,
    )
    expect(thinAfterAcp).toHaveLength(1)
    expect((thinAfterAcp[0] as any).text).toBe("Back to ACP now")

    const thinImages = buildThinAcpPromptBlocks(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "Look at this" },
            { type: "file", data: `data:image/png;base64,${Buffer.from("imgbytes").toString("base64")}`, mediaType: "image/png", filename: "shot.png" },
          ],
        },
      ] as any,
    )
    expect(thinImages).toHaveLength(2)
    expect((thinImages[0] as any).text).toBe("Look at this")
    expect((thinImages[1] as any).type).toBe("image")

    // Non-data: strings are NOT inline base64 — they fall back to a placeholder.
    const thinPlainStringFile = buildThinAcpPromptBlocks(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "Look at this" },
            { type: "file", data: Buffer.from("imgbytes").toString("base64"), mediaType: "image/png", filename: "shot.png" },
          ],
        },
      ] as any,
    )
    expect(thinPlainStringFile).toHaveLength(2)
    expect((thinPlainStringFile[1] as any).type).toBe("text")
    expect((thinPlainStringFile[1] as any).text).toContain("[Attached file: shot.png (image/png)]")
  })

  test("hasNonAcpAssistantHistory locks threads with foreign model turns", () => {
    expect(hasNonAcpAssistantHistory([{ role: "user", content: [{ type: "text", text: "hi" }] }] as any)).toBe(false)
    expect(
      hasNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", content: [{ type: "text", text: "foreign model reply" }] },
      ] as any),
    ).toBe(true)
    expect(
      hasNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "ACP reply" }],
          providerOptions: { "antigravity-acp": { acp: true } },
        },
        { role: "user", content: [{ type: "text", text: "follow-up" }] },
      ] as any),
    ).toBe(false)
  })

  test("resolveAcpAuthMethod honors override, GEMINI_API_KEY, and oauth-personal default", () => {
    expect(resolveAcpAuthMethod({ ANTIGRAVITY_ACP_AUTH_METHOD: "agent-platform" } as any)).toBe("agent-platform")
    expect(resolveAcpAuthMethod({ GEMINI_API_KEY: "key-123" } as any)).toBe("gemini-api-key")
    expect(
      resolveAcpAuthMethod({
        ANTIGRAVITY_ACP_AUTH_METHOD: "gemini-api-key",
        GEMINI_API_KEY: "key-123",
      } as any),
    ).toBe("gemini-api-key")
    expect(resolveAcpAuthMethod({} as any)).toBe("oauth-personal")
  })

  test("thin-mode bridge defaults to Code Mode and hands off non-ACP history without a thread lock", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    const initial = bridge.getState("thin-sess")
    expect(initial.codeModeEnabled).toBe(true)
    expect(initial.relayedToolCount).toBe(0)

    bridge.updateContextSnapshot("thin-sess", {
      systemText: "",
      agent: "build",
      tools: { read: { description: "r", input: { type: "object" } } },
    })
    expect(bridge.getState("thin-sess").relayedToolCount).toBe(0)

    bridge.updateContextSnapshot("thin-sess", {
      systemText: "",
      agent: "build",
      tools: { mytool: { description: "r", input: { type: "object" } } },
    })
    expect(bridge.getState("thin-sess").relayedToolCount).toBe(1)

    const disabled = await bridge.setCodeMode("thin-sess", false)
    expect(disabled.codeModeEnabled).toBe(false)
    expect(disabled.relayedToolCount).toBe(0)
    const enabled = await bridge.setCodeMode("thin-sess", true)
    expect(enabled.codeModeEnabled).toBe(true)
    expect(enabled.relayedToolCount).toBe(1)

    // v0.2.0: non-ACP history no longer returns thin_history_locked. It resets
    // to a fresh agy session and sends a plain-text-only handoff instead.
    // Mock the ACP transport so no real `agy` binary is spawned.
    let resetCalls = 0
    const origSoftReset = (bridge as any).softResetForHandoff.bind(bridge)
    ;(bridge as any).softResetForHandoff = async (sid: string) => {
      resetCalls++
      return origSoftReset(sid)
    }
    let capturedPrompt: any[] | undefined
    ;(bridge as any).ensureAcpSession = async (s: any) => {
      const fakeProc = {
        setModel: async () => {},
        setConfigOption: async () => {},
        prompt: async (_sid: string, prompt: any[]) => {
          capturedPrompt = prompt
          return { stopReason: "end_turn" }
        },
      }
      return { proc: fakeProc, acpSessionId: "acp-fresh", freshSession: true }
    }

    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [
        { role: "user", content: [{ type: "text", text: "hello" }] },
        { role: "assistant", content: [{ type: "text", text: "foreign reply" }] },
        { role: "user", content: [{ type: "text", text: "continue in ACP" }] },
      ],
      headers: { "x-opencode-session-id": "thin-sess" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    const text = parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")
    // Handoff prompt itself isn't echoed; the turn just completes cleanly.
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(resetCalls).toBeGreaterThan(0)
    expect(capturedPrompt).toBeDefined()
    const handoffText = (capturedPrompt as any[]).find((b) => b.type === "text")?.text ?? ""
    expect(handoffText).toContain("Historical conversation context")
    expect(handoffText).toContain("foreign reply")
    expect(JSON.stringify(capturedPrompt)).not.toContain("thin_history_locked")
    expect(bridge.hasSession("thin-sess")).toBe(true)
    await bridge.disposeAll()
  })

  test("buildTextOnlyHandoffPromptBlocks caps at 16k and drops tool/reasoning parts", () => {
    const blocks = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "first question" }] },
        {
          role: "assistant",
          content: [
            { type: "text", text: "foreign answer with tool work" },
            { type: "tool-call", toolName: "bash", input: "{}" },
            { type: "tool-result", toolCallId: "c1", toolName: "bash", output: { type: "text", value: "secret-output" } },
          ],
        } as any,
        {
          role: "assistant",
          content: [{ type: "reasoning", text: "should never leak" }] as any,
        } as any,
        { role: "user", content: [{ type: "text", text: "second question" }] },
        { role: "assistant", content: [{ type: "text", text: "second foreign reply" }] },
        { role: "user", content: [{ type: "text", text: "continue in ACP now" }] },
      ] as any,
      { maxChars: 16_000 },
    )
    const joined = JSON.stringify(blocks)
    expect(blocks[0].type).toBe("text")
    expect((blocks[0] as any).text).toContain(TEXT_ONLY_HANDOFF_HEADER)
    expect((blocks[0] as any).text).toContain("[Historical user]")
    expect((blocks[0] as any).text).toContain("[Historical assistant]")
    expect((blocks[0] as any).text).toContain("foreign answer with tool work")
    // Tool/reasoning internals are dropped, never replayed.
    expect(joined).not.toContain("secret-output")
    expect(joined).not.toContain("should never leak")
    expect(joined).not.toContain("tool-call")
    expect(joined).not.toContain("workspace_tools_bridge")
    expect(joined).not.toContain("workspace_context")
    // Latest raw prompt is appended last.
    expect((blocks[blocks.length - 1] as any).text).toBe("continue in ACP now")

    // 16k cap: oversized history keeps the newest turns and stays bounded.
    const bigText = "x".repeat(20_000)
    const capped = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "old question" }] },
        { role: "assistant", content: [{ type: "text", text: bigText }] },
        { role: "user", content: [{ type: "text", text: "continue in ACP now" }] },
      ] as any,
      { maxChars: 16_000 },
    )
    expect(((capped[0] as any).text as string).length).toBeLessThanOrEqual(16_000)
    expect((capped[capped.length - 1] as any).text).toBe("continue in ACP now")
  })

  test("hasUnseenNonAcpAssistantHistory only fires after a model switch", () => {
    // Normal ACP-to-ACP flow: no handoff.
    expect(
      hasUnseenNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "First ACP prompt" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "ACP reply" }],
          providerOptions: { "antigravity-acp": { acp: true } },
        },
        { role: "user", content: [{ type: "text", text: "follow-up in ACP" }] },
      ] as any),
    ).toBe(false)
    // Muse Spark -> ACP, or ACP -> Muse Spark -> ACP: handoff.
    expect(
      hasUnseenNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "hello" }] },
        { role: "assistant", content: [{ type: "text", text: "foreign reply" }] },
        { role: "user", content: [{ type: "text", text: "continue in ACP" }] },
      ] as any),
    ).toBe(true)
    expect(
      hasUnseenNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "First ACP prompt" }] },
        {
          role: "assistant",
          content: [{ type: "text", text: "ACP reply" }],
          providerOptions: { "antigravity-acp": { acp: true } },
        },
        { role: "user", content: [{ type: "text", text: "ask Muse Spark" }] },
        { role: "assistant", content: [{ type: "text", text: "spark reply" }] },
        { role: "user", content: [{ type: "text", text: "back to ACP" }] },
      ] as any),
    ).toBe(true)
  })

  test("buildAgySpawnEnv scrubs ambient keys only for oauth-personal", () => {
    // Explicit oauth-personal with stray ambient keys: scrubbed (the collision case).
    const oauthEnv = buildAgySpawnEnv({
      ANTIGRAVITY_ACP_AUTH_METHOD: "oauth-personal",
      GEMINI_API_KEY: "k",
      GOOGLE_API_KEY: "g",
      GOOGLE_APPLICATION_CREDENTIALS: "/creds.json",
      OTHER: "keep",
    } as any)
    expect(oauthEnv.GEMINI_API_KEY).toBeUndefined()
    expect(oauthEnv.GOOGLE_API_KEY).toBeUndefined()
    expect(oauthEnv.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(oauthEnv.OTHER).toBe("keep")

    const keyEnv = buildAgySpawnEnv({
      ANTIGRAVITY_ACP_AUTH_METHOD: "gemini-api-key",
      GEMINI_API_KEY: "k",
      GOOGLE_API_KEY: "g",
    } as any)
    expect(keyEnv.GEMINI_API_KEY).toBe("k")
    expect(keyEnv.GOOGLE_API_KEY).toBe("g")

    const platformEnv = buildAgySpawnEnv({
      ANTIGRAVITY_ACP_AUTH_METHOD: "agent-platform",
      GOOGLE_APPLICATION_CREDENTIALS: "/creds.json",
    } as any)
    expect(platformEnv.GOOGLE_APPLICATION_CREDENTIALS).toBe("/creds.json")

    // oauth-business is also a browser OAuth flow: ambient keys are scrubbed too.
    const businessEnv = buildAgySpawnEnv({
      ANTIGRAVITY_ACP_AUTH_METHOD: "oauth-business",
      GEMINI_API_KEY: "k",
      GOOGLE_API_KEY: "g",
      GOOGLE_APPLICATION_CREDENTIALS: "/creds.json",
    } as any)
    expect(businessEnv.GEMINI_API_KEY).toBeUndefined()
    expect(businessEnv.GOOGLE_API_KEY).toBeUndefined()
    expect(businessEnv.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
  })

  test("freshSession fallback sends a text handoff for prior ACP turns, thin for brand-new threads", async () => {
    // Even when all prior turns were ACP-marked (no model switch), a fresh
    // session/new after a failed resume owns no history — hand it off as text
    // so the earlier conversation isn't silently lost.
    const acpPrompt = [
      { role: "user", content: [{ type: "text", text: "First ACP question" }] },
      {
        role: "assistant",
        content: [{ type: "text", text: "ACP answer one" }],
        providerOptions: { "antigravity-acp": { acp: true } },
      },
      { role: "user", content: [{ type: "text", text: "Follow-up in ACP" }] },
    ] as any

    async function runWithFresh(freshSession: boolean) {
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
      let capturedPrompt: any[] | undefined
      ;(bridge as any).ensureAcpSession = async (s: any) => {
        const fakeProc = {
          setModel: async () => {},
          setConfigOption: async () => {},
          prompt: async (_sid: string, prompt: any[]) => {
            capturedPrompt = prompt
            return { stopReason: "end_turn" }
          },
        }
        return { proc: fakeProc, acpSessionId: "acp-fresh", freshSession }
      }
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const res = await lm.doStream({
        prompt: acpPrompt,
        headers: { "x-opencode-session-id": "fresh-sess" },
      } as any)
      const parts = await readAllParts(res.stream)
      expect(parts.some((p) => p.type === "error")).toBe(false)
      expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
      await bridge.disposeAll()
      return capturedPrompt as any[] | undefined
    }

    const handoffPrompt = await runWithFresh(true)
    expect(handoffPrompt).toBeDefined()
    const handoffHead = handoffPrompt!.find((b) => b.type === "text")?.text ?? ""
    expect(handoffHead).toContain(TEXT_ONLY_HANDOFF_HEADER)
    expect(handoffHead).toContain("ACP answer one")
    expect((handoffPrompt![handoffPrompt!.length - 1] as any).text).toBe("Follow-up in ACP")

    // Brand-new conversation (single user turn, nothing prior): raw thin prompt.
    const thinOnly = await (async () => {
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
      let capturedPrompt: any[] | undefined
      ;(bridge as any).ensureAcpSession = async (s: any) => {
        const fakeProc = {
          setModel: async () => {},
          setConfigOption: async () => {},
          prompt: async (_sid: string, prompt: any[]) => {
            capturedPrompt = prompt
            return { stopReason: "end_turn" }
          },
        }
        return { proc: fakeProc, acpSessionId: "acp-new", freshSession: true }
      }
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const res = await lm.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "Hello fresh thread" }] }],
        headers: { "x-opencode-session-id": "brand-new" },
      } as any)
      await readAllParts(res.stream)
      await bridge.disposeAll()
      return capturedPrompt as any[] | undefined
    })()
    expect(thinOnly).toHaveLength(1)
    expect((thinOnly![0] as any).text).toBe("Hello fresh thread")
  })

  test("concurrent starters join one in-flight start; invalidation yields exactly one retry install", async () => {
    const factoryCalls: any[] = []
    let openFirstInit!: () => void
    const makeFakeProc = () => {
      const callIndex = factoryCalls.length
      const state = { disposed: false, closed: false }
      let resolveFirstInit!: () => void
      const firstGate = new Promise<void>((r) => {
        resolveFirstInit = r
      })
      if (callIndex === 0) openFirstInit = () => resolveFirstInit()
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: () => (callIndex === 0 ? firstGate : Promise.resolve()),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: `acp-fan-${callIndex}` }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })
    const s = (bridge as any).getOrCreateSession("fan-sess")

    // Two concurrent starters while the first initialize is gated: single spawn.
    const p1 = (bridge as any).ensureAcpSession(s)
    const p2 = (bridge as any).ensureAcpSession(s)
    await new Promise((r) => setTimeout(r, 20))
    expect(factoryCalls.length).toBe(1)

    // Invalidate mid-flight via a real reset (bumps generation, awaits the lock).
    const pr = bridge.resetSession("fan-sess")
    expect((bridge as any).getOrCreateSession("fan-sess").startGeneration).toBe(1)
    openFirstInit()
    await pr
    const [r1, r2] = await Promise.all([p1, p2])

    // Exactly one retry install; the stale proc was disposed, never installed.
    expect(factoryCalls.length).toBe(2)
    expect(factoryCalls[0].disposed).toBe(true)
    expect(factoryCalls[1].disposed).toBe(false)
    expect(r1.proc).toBe(factoryCalls[1])
    expect(r2.proc).toBe(factoryCalls[1])
    expect(r1.acpSessionId).toBe("acp-fan-1")
    expect((bridge as any).getOrCreateSession("fan-sess").proc).toBe(factoryCalls[1])
    // No orphan procs: only the installed one remains tracked.
    expect((bridge as any).activeProcs.size).toBe(1)
    expect((bridge as any).activeProcs.has(factoryCalls[1])).toBe(true)
    await bridge.disposeAll()
  })

  test("setCodeMode during startup invalidates the stale start and re-ensures with the new mode", async () => {
    const factoryCalls: any[][] = []
    let openFirstInitialize!: () => void
    const makeFakeProc = () => {
      const callIndex = factoryCalls.length
      const state = { disposed: false, newSessionServers: [] as any[], closed: false }
      let resolveFirstInit!: () => void
      const firstGate = new Promise<void>((r) => {
        resolveFirstInit = r
      })
      if (callIndex === 0) openFirstInitialize = () => resolveFirstInit()
      const fake: any = {
        newSessionServers: state.newSessionServers,
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        // First start parks at initialize so the mode flip lands mid-startup;
        // retries resolve immediately.
        initialize: () => (callIndex === 0 ? firstGate : Promise.resolve()),
        authenticate: async () => ({}),
        newSession: async (params: any) => {
          state.newSessionServers.push(params.mcpServers)
          return { sessionId: `acp-${callIndex}` }
        },
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        dispose: async () => {
          state.disposed = true
        },
      }
      factoryCalls.push([fake])
      return fake
    }

    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })
    const s = (bridge as any).getOrCreateSession("race-sess")
    expect(s.startGeneration).toBe(0)

    // Kick off a startup with Code Mode off; it parks at initialize.
    const startP = (bridge as any).ensureAcpSession(s)
    await new Promise((r) => setTimeout(r, 20))
    expect(factoryCalls.length).toBe(1)

    // Flip the mode mid-startup: reset invalidates the in-flight start...
    const modeP = bridge.setCodeMode("race-sess", true)
    expect((bridge as any).getOrCreateSession("race-sess").startGeneration).toBe(1)
    // ...then let the stale start proceed; it must dispose itself, not install.
    openFirstInitialize()
    await modeP
    // The original ensure transparently retried and installed with the new mode.
    const ensured = await startP
    expect(factoryCalls[0][0].disposed).toBe(true)
    expect(factoryCalls.length).toBe(2)
    expect(ensured.acpSessionId).toBe("acp-1")
    expect(factoryCalls[1][0].disposed).toBe(false)
    // Retry installed with the NEW mode: single oc MCP server.
    expect(factoryCalls[1][0].newSessionServers).toHaveLength(1)
    expect(factoryCalls[1][0].newSessionServers[0]).toHaveLength(1)
    expect(factoryCalls[1][0].newSessionServers[0][0].name).toBe("oc")
    expect((bridge as any).getOrCreateSession("race-sess").proc).toBe(factoryCalls[1][0])
    expect(bridge.getState("race-sess").codeModeEnabled).toBe(true)
    await bridge.disposeAll()
  })

  test("warmSession(sessionID) pre-warms so the first turn reuses it without a second spawn", async () => {
    const factoryCalls: any[] = []
    const makeFakeProc = () => {
      const state = { disposed: false, closed: false, prompts: [] as any[] }
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-warm-1" }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async () => {},
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async (_sid: string, prompt: any[]) => {
          state.prompts.push(prompt)
          return { stopReason: "end_turn" }
        },
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
        _prompts: state.prompts,
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    const st = await bridge.warmSession("ses-warm-1")
    expect(st.sessionID).toBe("ses-warm-1")
    await waitFor(() => (bridge as any).getOrCreateSession("ses-warm-1").proc !== undefined)
    expect(factoryCalls.length).toBe(1)
    expect(bridge.getState("ses-warm-1").connected).toBe(true)

    // First real turn must reuse the warmed session — no second spawn.
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello warmed ACP" }] }],
      headers: { "x-opencode-session-id": "ses-warm-1" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(factoryCalls.length).toBe(1)
    expect(factoryCalls[0]._prompts).toHaveLength(1)
    await bridge.disposeAll()
  })

  test("warmed empty tools/list refreshes on first real turn with same proc", async () => {
    const newSessionCalls: any[] = []
    let procInstance: any
    const makeFakeProc = () => {
      const state = { disposed: false, closed: false, prompts: [] as any[] }
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async (params: any) => {
          newSessionCalls.push(params)
          return { sessionId: `acp-sess-${newSessionCalls.length}` }
        },
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async () => {},
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async (_sid: string, prompt: any[]) => {
          state.prompts.push(prompt)
          return { stopReason: "end_turn" }
        },
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
        _prompts: state.prompts,
      }
      procInstance = fake
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    // Warm creates the ACP session before contextSnapshot exists (empty tools).
    await bridge.warmSession("ses-tools-refresh")
    await waitFor(() => (bridge as any).getOrCreateSession("ses-tools-refresh").proc !== undefined)
    expect(newSessionCalls).toHaveLength(1)
    expect(newSessionCalls[0].mcpServers).toHaveLength(1)
    const warmedId = (bridge as any).getOrCreateSession("ses-tools-refresh").acpSessionId
    expect(warmedId).toBe("acp-sess-1")

    // First real turn populates the snapshot (context hook) with a real tool.
    // updateContextSnapshot runs before doStream in the real plugin (index.ts).
    bridge.updateContextSnapshot("ses-tools-refresh", {
      systemText: "",
      agent: "build",
      tools: { mytool: { description: "r", input: { type: "object" } } },
    })

    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello with tools" }] }],
      headers: { "x-opencode-session-id": "ses-tools-refresh" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    // Same proc reused (no extra spawn) but ACP session refreshed for tools.
    expect(newSessionCalls).toHaveLength(2)
    const refreshedId = (bridge as any).getOrCreateSession("ses-tools-refresh").acpSessionId
    expect(refreshedId).toBe("acp-sess-2")
    expect(refreshedId).not.toBe(warmedId)
    expect((bridge as any).getOrCreateSession("ses-tools-refresh").proc).toBe(procInstance)
    await bridge.disposeAll()
  })

  test("warmSession('') parks a spare that the first real session claims; disposeAll cleans unclaimed spares", async () => {
    const factoryCalls: any[] = []
    const makeFakeProc = () => {
      const state = { disposed: false, closed: false, prompts: [] as any[] }
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-claimed-1" }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async (_sid: string, prompt: any[]) => {
          state.prompts.push(prompt)
          return { stopReason: "end_turn" }
        },
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
        _prompts: state.prompts,
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    await bridge.warmSession("")
    await waitFor(() => (bridge as any).warmSpare?.proc !== undefined)
    expect(factoryCalls.length).toBe(1)
    const spare = factoryCalls[0]
    expect(spare.disposed).toBe(false)

    // First real turn with a fresh ses_... id claims the spare — no new spawn.
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "first message in new tab" }] }],
      headers: { "x-opencode-session-id": "ses-claim-1" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(factoryCalls.length).toBe(1)
    expect((bridge as any).warmSpare).toBeUndefined()
    expect((bridge as any).getOrCreateSession("ses-claim-1").proc).toBe(spare)
    expect(spare._prompts).toHaveLength(1)

    // Park another spare, then dispose: the unclaimed spare must be disposed, zero leaks.
    await bridge.warmSession("")
    await waitFor(() => (bridge as any).warmSpare?.proc !== undefined)
    expect(factoryCalls.length).toBe(2)
    const spare2 = factoryCalls[1]
    await bridge.disposeAll()
    expect(spare2.disposed).toBe(true)
    expect((bridge as any).warmSpare).toBeUndefined()
    expect((bridge as any).activeProcs.size).toBe(0)
  })

  test("warmSession stays quiet during circuit-breaker cooldown", async () => {
    let spawns = 0
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        spawns++
        throw new Error("must not spawn during cooldown")
      },
    })
    ;(bridge as any).tripCircuitBreaker("RESOURCE_EXHAUSTED (code 429)")
    expect(bridge.isCircuitOpen()).toBe(true)
    await bridge.warmSession("ses-cool-1")
    await bridge.warmSession("")
    expect(spawns).toBe(0)
    await bridge.disposeAll()
  })

  test("warmSession does not reinstall after a reset invalidates it", async () => {
    const factoryCalls: any[] = []
    let openInit!: () => void
    const makeFakeProc = () => {
      const callIndex = factoryCalls.length
      const state = { disposed: false, closed: false }
      let resolveInit!: () => void
      const gate = new Promise<void>((r) => {
        resolveInit = r
      })
      if (callIndex === 0) openInit = () => resolveInit()
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: () => (callIndex === 0 ? gate : Promise.resolve()),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: `acp-warm-${callIndex}` }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    // Kick off a background warm, then reset while it is still starting.
    const warmP = bridge.warmSession("ses-quiet-1")
    await waitFor(() => factoryCalls.length === 1)
    const resetP = bridge.resetSession("ses-quiet-1")
    expect((bridge as any).getOrCreateSession("ses-quiet-1").startGeneration).toBe(1)
    // Let the stale warm proceed: it must dispose itself and NOT reinstall.
    openInit()
    await resetP
    await warmP
    await new Promise((r) => setTimeout(r, 50))
    expect(factoryCalls.length).toBe(1)
    expect(factoryCalls[0].disposed).toBe(true)
    expect((bridge as any).getOrCreateSession("ses-quiet-1").proc).toBeUndefined()
    expect(bridge.getState("ses-quiet-1").connected).toBe(false)
    await bridge.disposeAll()
  })

  test("quotaBucketForModel maps models to their upstream quota pools", () => {
    expect(quotaBucketForModel("claude-opus-5-5")).toBe("claude-gpt")
    expect(quotaBucketForModel("claude-sonnet-5-5")).toBe("claude-gpt")
    expect(quotaBucketForModel("claude-opus-5-5-medium")).toBe("claude-gpt")
    expect(quotaBucketForModel("gpt-oss-120b-medium")).toBe("claude-gpt")
    expect(quotaBucketForModel("gemini-4-neon")).toBe("gemini")
    expect(quotaBucketForModel("gemini-4-hydrogen-high")).toBe("gemini")
    expect(quotaBucketForModel("gemini-pro-orchestrator-neon")).toBe("gemini")
    expect(quotaBucketForModel("gemini-3.8-flash")).toBe("gemini")
    expect(quotaBucketForModel("some-future-model")).toBe("other")
    expect(quotaBucketForModel("")).toBe("other")
  })

  test("quota trip on claude blocks its pool but preserves the session; gemini proceeds immediately", async () => {
    const factoryCalls: any[] = []
    let failNextPrompt: Error | undefined = new Error(
      "API error (attempt 1): RESOURCE_EXHAUSTED (code 429): Individual quota reached",
    )
    const makeFakeProc = () => {
      const state = { disposed: false, closed: false, prompts: [] as any[], setModels: [] as string[] }
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-quota-1" }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async (sid: string, modelId: string) => {
          state.setModels.push(modelId)
        },
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async (_sid: string, prompt: any[]) => {
          state.prompts.push(prompt)
          if (failNextPrompt) {
            const err = failNextPrompt
            failNextPrompt = undefined
            throw err
          }
          return { stopReason: "end_turn" }
        },
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
        _state: state,
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    // Turn 1 on claude-opus-5-5 hits pool quota.
    const lmClaude = bridge.createLanguageModel("claude-opus-5-5")
    const res1 = await lmClaude.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello claude" }] }],
      headers: { "x-opencode-session-id": "ses-quota-1" },
    } as any)
    const parts1 = await readAllParts(res1.stream)
    expect(parts1.some((p) => p.type === "error")).toBe(false)
    expect(parts1.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    const text1 = parts1.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")
    expect(text1).toContain("quota")
    expect(factoryCalls.length).toBe(1)

    // Proc, session id, and storage all survive a pool-quota halt.
    const s = (bridge as any).getOrCreateSession("ses-quota-1")
    expect(s.proc).toBe(factoryCalls[0])
    expect(s.proc.isClosed).toBe(false)
    expect(s.acpSessionId).toBe("acp-quota-1")
    expect(factoryCalls[0].disposed).toBe(false)
    expect(await (bridge as any).runStorageGet("ses-quota-1")).toBe("acp-quota-1")

    // Same-pool retry is gated without spawning or prompting.
    const promptsBefore = factoryCalls[0]._state.prompts.length
    const lmSonnet = bridge.createLanguageModel("claude-sonnet-5-5")
    const resBlocked = await lmSonnet.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello sonnet" }] }],
      headers: { "x-opencode-session-id": "ses-quota-1" },
    } as any)
    const blockedParts = await readAllParts(resBlocked.stream)
    expect(blockedParts.find((p) => p.type === "finish")?.finishReason?.raw).toBe("circuit_open")
    expect(factoryCalls.length).toBe(1)
    expect(factoryCalls[0]._state.prompts.length).toBe(promptsBefore)
    // Session-bucket cooldown is exposed for the GUI banner.
    expect(bridge.getState("ses-quota-1").cooldownUntil).toBeGreaterThan(Date.now())

    // Other pool proceeds immediately on the SAME live session.
    const lmGemini = bridge.createLanguageModel("gemini-4-hydrogen")
    const resOk = await lmGemini.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello gemini" }] }],
      headers: { "x-opencode-session-id": "ses-quota-1" },
    } as any)
    const okParts = await readAllParts(resOk.stream)
    expect(okParts.some((p) => p.type === "error")).toBe(false)
    expect(okParts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(factoryCalls.length).toBe(1)
    expect((bridge as any).getOrCreateSession("ses-quota-1").proc).toBe(factoryCalls[0])
    expect(factoryCalls[0]._state.prompts.length).toBe(promptsBefore + 1)
    expect(factoryCalls[0]._state.setModels).toContain("gemini-4-hydrogen-high")
    await bridge.disposeAll()
  })

  test("fatal 403 trips the global breaker and tears the session down", async () => {
    const factoryCalls: any[] = []
    const makeFakeProc = () => {
      const state = { disposed: false, closed: false, prompts: [] as any[] }
      const fake: any = {
        get disposed() {
          return state.disposed
        },
        get isClosed() {
          return state.closed
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-fatal-1" }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async () => {},
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        killImmediate: () => {
          state.closed = true
        },
        prompt: async () => {
          throw new Error("API error (attempt 1): PERMISSION_DENIED (code 403): access denied")
        },
        dispose: async () => {
          state.disposed = true
          state.closed = true
        },
      }
      factoryCalls.push(fake)
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeFakeProc(),
    })

    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-fatal-1" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.some((p) => p.type === "error")).toBe(false)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.raw).toBe("api_error_halted")

    // Global path kills the proc, clears the session id + storage.
    const s = (bridge as any).getOrCreateSession("ses-fatal-1")
    expect(s.proc).toBeUndefined()
    expect(s.acpSessionId).toBeUndefined()
    expect(factoryCalls[0].isClosed).toBe(true)
    expect(await (bridge as any).runStorageGet("ses-fatal-1")).toBeUndefined()
    expect(bridge.getState("ses-fatal-1").cooldownUntil).toBeGreaterThan(Date.now())

    // Global cooldown blocks every pool — the turn never reaches prompt.
    const resBlocked = await bridge.createLanguageModel("claude-opus-5-5").doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello again" }] }],
      headers: { "x-opencode-session-id": "ses-fatal-1" },
    } as any)
    const blockedParts = await readAllParts(resBlocked.stream)
    expect(blockedParts.find((p) => p.type === "finish")?.finishReason?.raw).toBe("circuit_open")
    expect(factoryCalls.length).toBe(1)
    await bridge.disposeAll()
  })

  test("sanitizes synthetic restart and cross-provider parts safely", () => {
    expect(
      isSyntheticRestartAfterError([
        {
          role: "assistant",
          content: [{ type: "text", text: "Antigravity ACP halted immediately after 1st upstream error" }],
        },
        {
          role: "user",
          content: [{ type: "text", text: "The server restarted while you were working. Continue." }],
        },
      ] as any),
    ).toBe(true)

    const nonAcpMsgs = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            name: "acp_bash",
            input: { command: "ls" },
            providerExecuted: true,
            providerMetadata: { "antigravity-acp": { acp: true } },
          },
        ],
      },
    ]
    sanitizeForNonAcpModel(nonAcpMsgs)
    expect(nonAcpMsgs[0].content[0].type).toBe("text")

    const acpMsgs = [
      {
        role: "assistant",
        content: [
          { type: "compaction", text: "Summary" },
          { type: "effort", value: "high" },
        ],
      },
    ]
    sanitizeForAcpModel(acpMsgs)
    expect(acpMsgs[0].content).toHaveLength(1)
    expect(acpMsgs[0].content[0].type).toBe("text")
  })
})

describe("CodeRabbit review findings: races, handoffs, scrubbing, budgets", () => {
  const SESSION_KEY_PREFIX = "antigravity-acp:session:"

  function makeIdleFakeProc(onPrompt?: (prompt: any[]) => Promise<any>) {
    const state = {
      disposed: false,
      closed: false,
      prompts: [] as any[],
      setModels: [] as string[],
    }
    const fake: any = {
      get disposed() {
        return state.disposed
      },
      get isClosed() {
        return state.closed
      },
      initialize: async () => ({}),
      authenticate: async () => ({}),
      newSession: async () => ({ sessionId: `acp-test-${Math.random().toString(36).slice(2, 8)}` }),
      resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
      setModel: async (_sid: string, modelId: string) => {
        state.setModels.push(modelId)
      },
      setMode: async () => {},
      setConfigOption: async () => {},
      closeSession: async () => {},
      notifyCancel: () => {},
      cancel: async () => {},
      prompt: async (_sid: string, prompt: any[]) => {
        state.prompts.push(prompt)
        if (onPrompt) return onPrompt(prompt)
        return { stopReason: "end_turn" }
      },
      dispose: async () => {
        state.disposed = true
        state.closed = true
      },
      _state: state,
    }
    return fake
  }

  test("finding 1: stale-start retry waits for reset cleanup before reading storage", async () => {
    const events: string[] = []
    const SESSION_ID = "ses-race-barrier"
    const SESSION_KEY = `${SESSION_KEY_PREFIX}${SESSION_ID}`
    let releaseRemove!: () => void
    const removeGate = new Promise<void>((r) => {
      releaseRemove = r
    })
    const ctx = makeMockCtx({ [SESSION_KEY]: "acp-stale" })
    const rawGet = ctx.storage.get.bind(ctx.storage)
    const rawRemove = ctx.storage.remove.bind(ctx.storage)
    ctx.storage.get = ((key: string) => {
      if (String(key) === SESSION_KEY) events.push(`get:${key}`)
      return rawGet(key)
    }) as any
    ctx.storage.remove = ((key: string) => {
      if (String(key) !== SESSION_KEY) return rawRemove(key)
      return Effect.promise(async () => {
        events.push(`remove-start:${key}`)
        await removeGate
        events.push(`remove-end:${key}`)
        await Effect.runPromise(rawRemove(key) as Effect.Effect<unknown>)
      }) as any
    }) as any

    const factoryCalls: any[] = []
    let openInit!: () => void
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const callIndex = factoryCalls.length
        const state = { disposed: false, closed: false }
        let resolveInit!: () => void
        const gate = new Promise<void>((r) => {
          resolveInit = r
        })
        if (callIndex === 0) openInit = () => resolveInit()
        const fake: any = {
          get disposed() {
            return state.disposed
          },
          get isClosed() {
            return state.closed
          },
          initialize: () => (callIndex === 0 ? gate : Promise.resolve()),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: `acp-race-${callIndex}` }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setMode: async () => {},
          setConfigOption: async () => {},
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: async () => ({ stopReason: "end_turn" }),
          dispose: async () => {
            state.disposed = true
            state.closed = true
          },
        }
        factoryCalls.push(fake)
        return fake
      },
    })

    // Start 1 parks at initialize; a reset invalidates it mid-flight.
    const s = (bridge as any).getOrCreateSession(SESSION_ID)
    const startP = (bridge as any).ensureAcpSession(s)
    await waitFor(() => factoryCalls.length === 1)
    const resetP = bridge.resetSession(SESSION_ID)
    expect((bridge as any).getOrCreateSession(SESSION_ID).startGeneration).toBe(1)
    openInit()
    await new Promise((r) => setTimeout(r, 50))
    // The stale start disposed itself; the retry is parked on the reset
    // barrier: exactly one spawn, and nothing reads storage while the reset
    // cleanup is still in flight.
    const removeStartIdx = events.indexOf(`remove-start:${SESSION_KEY}`)
    expect(removeStartIdx).toBeGreaterThanOrEqual(0)
    expect(factoryCalls.length).toBe(1)
    expect(factoryCalls[0].disposed).toBe(true)
    expect(events.slice(removeStartIdx).filter((e) => e === `get:${SESSION_KEY}`)).toHaveLength(0)
    // Release cleanup; the retry may now spawn fresh.
    releaseRemove()
    const ensured = await startP
    await resetP
    expect(factoryCalls.length).toBe(2)
    expect(ensured.proc).toBe(factoryCalls[1])
    expect((bridge as any).getOrCreateSession(SESSION_ID).proc).toBe(factoryCalls[1])
    const removeEndIdx = events.indexOf(`remove-end:${SESSION_KEY}`)
    expect(removeEndIdx).toBeGreaterThanOrEqual(0)
    // Nothing reads the record while the reset cleanup is in flight: the
    // retry's own read (the surviving ACP id it resumes) happens only after
    // the barrier releases.
    expect(
      events.slice(removeStartIdx, removeEndIdx).filter((e) => e === `get:${SESSION_KEY}`),
    ).toHaveLength(0)
    await bridge.disposeAll()
  })

  test("finding 2: concurrent cooldown loads share one in-flight read", async () => {
    const getCalls: string[] = []
    let releaseReads!: () => void
    const readGate = new Promise<void>((r) => {
      releaseReads = r
    })
    const ctx = makeMockCtx({
      "antigravity-acp:cooldown:global": { until: Date.now() + 60_000, reason: "test-quota" },
    })
    const rawGet = ctx.storage.get.bind(ctx.storage)
    ctx.storage.get = ((key: string) => {
      getCalls.push(String(key))
      return Effect.promise(async () => {
        await readGate
        return await Effect.runPromise(rawGet(key))
      }) as any
    }) as any
    let spawns = 0
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: (() => {
        spawns++
        throw new Error("must not spawn during cooldown")
      }) as any,
    })
    const p1 = bridge.warmSession("ses-shared-a")
    const p2 = bridge.warmSession("ses-shared-b")
    await new Promise((r) => setTimeout(r, 50))
    // Both wait on the same in-flight load: no proc spawned while hydrating.
    expect(spawns).toBe(0)
    releaseReads()
    const [s1, s2] = await Promise.all([p1, p2])
    expect(s1.cooldownUntil).not.toBeNull()
    expect(s2.cooldownUntil).not.toBeNull()
    // Exactly one read pass over the cooldown keys (legacy + 4 buckets).
    expect(getCalls.filter((k) => k.startsWith("antigravity-acp:cooldown")).length).toBe(5)
    await bridge.disposeAll()
  })

  test("finding 3: idle warmed sessions are LRU-capped; active turns are never evicted", async () => {
    const factoryCalls: any[] = []
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const fake = makeIdleFakeProc()
        factoryCalls.push(fake)
        return fake as any
      },
    })
    for (const sid of ["w1", "w2", "w3"]) {
      await bridge.warmSession(sid)
      await waitFor(() => bridge.getState(sid).connected)
    }
    // Cap is 2: the oldest idle session was torn down.
    await waitFor(() => factoryCalls[0].disposed)
    expect(bridge.getState("w1").connected).toBe(false)
    expect(bridge.getState("w2").connected).toBe(true)
    expect(bridge.getState("w3").connected).toBe(true)
    // Pin w2 with an active turn: eviction must skip it.
    ;(bridge as any).getOrCreateSession("w2").activeTurn = { bufferedParts: [] } as any
    for (const sid of ["w4", "w5"]) {
      await bridge.warmSession(sid)
      await waitFor(() => bridge.getState(sid).connected)
    }
    await waitFor(() => factoryCalls[3].disposed)
    expect(bridge.getState("w2").connected).toBe(true)
    expect(factoryCalls[1].disposed).toBe(false)
    expect(bridge.getState("w5").connected).toBe(true)
    expect(bridge.getState("w4").connected).toBe(false)
    expect(factoryCalls[3].disposed).toBe(true)
    expect(factoryCalls[2].disposed).toBe(true)
    ;(bridge as any).getOrCreateSession("w2").activeTurn = undefined
    await bridge.disposeAll()
  })

  test("finding 4: warm-installed fresh session triggers text handoff on first turn", async () => {
    const SESSION_ID = "ses-handoff-warm"
    const ctx = makeMockCtx({ [`antigravity-acp:session:${SESSION_ID}`]: "acp-stale" })
    let captured: any[] | undefined
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const fake = makeIdleFakeProc((prompt) => {
          captured = prompt
          return Promise.resolve({ stopReason: "end_turn" })
        })
        fake.resumeSession = async () => {
          throw new Error("session gone")
        }
        return fake as any
      },
    })
    await bridge.warmSession(SESSION_ID)
    await waitFor(() => bridge.getState(SESSION_ID).connected)
    // Resume failed during warm → fresh install armed the handoff flag.
    expect((bridge as any).getOrCreateSession(SESSION_ID).pendingFreshHandoff).toBe(true)

    const acpPrompt = [
      { role: "user", content: [{ type: "text", text: "First ACP question" }] },
      {
        role: "assistant",
        content: [{ type: "text", text: "ACP answer one" }],
        providerOptions: { "antigravity-acp": { acp: true } },
      },
      { role: "user", content: [{ type: "text", text: "Back to ACP now" }] },
    ] as any
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({ prompt: acpPrompt, headers: { "x-opencode-session-id": SESSION_ID } } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    const head = (captured ?? []).find((b) => b.type === "text")?.text ?? ""
    expect(head).toContain(TEXT_ONLY_HANDOFF_HEADER)
    expect(head).toContain("First ACP question")
    expect(head).toContain("ACP answer one")
    expect((captured ?? [])[(captured ?? []).length - 1].text).toBe("Back to ACP now")
    // The flag is consumed by the first real turn.
    expect((bridge as any).getOrCreateSession(SESSION_ID).pendingFreshHandoff).toBeFalsy()
    await bridge.disposeAll()

    // Control: resume succeeds → no flag, raw thin prompt.
    let captured2: any[] | undefined
    const ctx2 = makeMockCtx({ "antigravity-acp:session:ses-handoff-ok": "acp-live" })
    const bridge2 = new SessionBridgeManager(ctx2, "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const fake = makeIdleFakeProc((prompt) => {
          captured2 = prompt
          return Promise.resolve({ stopReason: "end_turn" })
        })
        return fake as any
      },
    })
    await bridge2.warmSession("ses-handoff-ok")
    await waitFor(() => bridge2.getState("ses-handoff-ok").connected)
    expect((bridge2 as any).getOrCreateSession("ses-handoff-ok").pendingFreshHandoff).toBeFalsy()
    const lm2 = bridge2.createLanguageModel("gemini-4-neon")
    const res2 = await lm2.doStream({
      prompt: acpPrompt,
      headers: { "x-opencode-session-id": "ses-handoff-ok" },
    } as any)
    await readAllParts(res2.stream)
    expect(captured2).toHaveLength(1)
    expect(JSON.stringify(captured2)).not.toContain(TEXT_ONLY_HANDOFF_HEADER)
    await bridge2.disposeAll()
  })

  test("finding 5: file parts accept data URIs and raw inline base64, reject URLs/paths/plain text", () => {
    const rawB64 = Buffer.from("x".repeat(48)).toString("base64")
    expect(rawB64.length % 4).toBe(0)
    const paddedB64 = Buffer.from("y".repeat(47)).toString("base64")
    expect(paddedB64).toContain("=")
    const blocks = buildThinAcpPromptBlocks(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            { type: "file", data: `data:image/png;base64,${rawB64}`, mediaType: "image/png", filename: "a.png" },
            { type: "file", data: rawB64, mediaType: "image/png", filename: "b.png" },
            { type: "file", data: paddedB64, mediaType: "image/png", filename: "b2.png" },
            { type: "file", data: "https://example.com/i.png", mediaType: "image/png", filename: "c.png" },
            { type: "file", data: "http://example.com/i.png", mediaType: "image/png", filename: "c2.png" },
            { type: "file", data: "/tmp/i.png", mediaType: "image/png", filename: "d.png" },
            { type: "file", data: "hello", mediaType: "text/plain", filename: "e.txt" },
          ],
        },
      ] as any,
    )
    const images = blocks.filter((b) => b.type === "image")
    expect(images).toHaveLength(3)
    expect(images.map((b: any) => b.mimeType)).toEqual(["image/png", "image/png", "image/png"])
    const texts = blocks
      .filter((b) => b.type === "text")
      .map((b) => (b as any).text)
      .join("\n")
    expect(texts).toContain("[Attached file: c.png")
    expect(texts).toContain("[Attached file: c2.png")
    expect(texts).toContain("[Attached file: d.png")
    expect(texts).toContain("[Attached file: e.txt")
    expect(JSON.stringify(blocks)).not.toContain("https://example.com")
  })

  test("finding 6: follow-up turn waits for a cancelled prompt to settle before sending a new prompt", async () => {
    const order: string[] = []
    let resolveFirst!: (v: any) => void
    const factoryCalls: any[] = []
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const fake: any = {
          get isClosed() {
            return false
          },
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: "acp-settle-1" }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setModel: async () => {},
          setMode: async () => {},
          setConfigOption: async () => {},
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: async () => {
            if (order.length === 0) {
              order.push("p1-sent")
              const v = await new Promise<any>((r) => {
                resolveFirst = r
              })
              order.push("p1-settled")
              return v
            }
            order.push("p2-sent")
            return { stopReason: "end_turn" }
          },
          dispose: async () => {},
        }
        factoryCalls.push(fake)
        return fake
      },
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const sid = "ses-settle-order"
    const r1 = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "one" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    await waitFor(() => order.length === 1)
    // Turn 2 starts while turn 1's prompt is still unsettled server-side.
    const p2 = lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "two" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    await new Promise((r) => setTimeout(r, 100))
    expect(order).toEqual(["p1-sent"])
    expect(factoryCalls.length).toBe(1)
    resolveFirst({ stopReason: "end_turn" })
    const r2 = await p2
    const parts2 = await readAllParts(r2.stream)
    expect(parts2.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(order).toEqual(["p1-sent", "p1-settled", "p2-sent"])
    expect(factoryCalls.length).toBe(1)
    // The superseded turn's stream terminates with an error part instead of
    // hanging forever (regression: interrupt used to orphan the controller).
    const r1parts = await readAllParts(r1.stream)
    expect(r1parts.some((p) => p.type === "error")).toBe(true)
    await bridge.disposeAll()
  })

  test("finding 6: wedged prompt is torn down after the settle timeout so the next turn starts fresh", async () => {
    const factoryCalls: any[] = []
    let promptCalls = 0
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const state = { disposed: false, closed: false }
        const fake: any = {
          get disposed() {
            return state.disposed
          },
          get isClosed() {
            return state.closed
          },
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: `acp-hang-${factoryCalls.length}` }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setModel: async () => {},
          setMode: async () => {},
          setConfigOption: async () => {},
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: async () => {
            promptCalls++
            if (promptCalls === 1) {
              // Only the very first prompt wedges forever: the replacement
              // proc must answer normally so the follow-up turn can finish.
              await new Promise(() => {})
            }
            return { stopReason: "end_turn" }
          },
          dispose: async () => {
            state.disposed = true
            state.closed = true
          },
        }
        factoryCalls.push(fake)
        return fake
      },
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const sid = "ses-settle-hang"
    const r1 = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "one" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    void readAllParts(r1.stream).catch(() => {})
    const t0 = Date.now()
    const r2 = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "two" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    const parts2 = await readAllParts(r2.stream)
    // Bounded wait (not forever): the wedged proc is torn down and replaced.
    expect(Date.now() - t0).toBeLessThan(10000)
    expect(parts2.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(factoryCalls.length).toBe(2)
    expect(factoryCalls[0].disposed).toBe(true)
    expect((bridge as any).getOrCreateSession(sid).proc).toBe(factoryCalls[1])
    expect(bridge.getState(sid).connected).toBe(true)
    await bridge.disposeAll()
  }, 15000)

  test("finding 7: local status streams carry localStatus marker and never suppress handoff", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    ;(bridge as any).tripCircuitBreaker("RESOURCE_EXHAUSTED (code 429)", "gemini")
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-local-marker" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.raw).toBe("circuit_open")
    for (const p of parts) {
      if (p.type === "text-start" || p.type === "text-end" || p.type === "finish") {
        expect((p as any).providerMetadata?.["antigravity-acp"]?.localStatus).toBe(true)
      }
    }
    await bridge.disposeAll()
    // A history containing only a localStatus-marked cooldown notice is skipped:
    // neither a foreign handoff nor an ACP checkpoint.
    expect(
      hasUnseenNonAcpAssistantHistory([
        { role: "user", content: [{ type: "text", text: "hello" }] },
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Antigravity ACP cooldown active (12s remaining)",
              providerMetadata: { "antigravity-acp": { localStatus: true } },
            },
          ],
        },
        { role: "user", content: [{ type: "text", text: "now?" }] },
      ] as any),
    ).toBe(false)
  })

  test("finding 10: context snapshot rebuilds when descriptions or schemas change", async () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    await bridge.setCodeMode("sess-sig", true)
    const inputA = {
      description: "does A",
      input: { type: "object", properties: { x: { type: "string" } } },
    }
    bridge.updateContextSnapshot("sess-sig", {
      systemText: "",
      agent: "build",
      tools: { mytool: inputA },
    } as any)
    const snapA = (bridge as any).sessions.get("sess-sig").contextSnapshot
    expect(snapA.mcpDescriptors).toHaveLength(1)
    expect(snapA.mcpDescriptors[0].description).toBe("does A")
    // Same keys, new description → must rebuild (old signature ignored it).
    bridge.updateContextSnapshot("sess-sig", {
      systemText: "",
      agent: "build",
      tools: { mytool: { description: "does B", input: inputA.input } },
    } as any)
    const snapB = (bridge as any).sessions.get("sess-sig").contextSnapshot
    expect(snapB).not.toBe(snapA)
    expect(snapB.mcpDescriptors[0].description).toBe("does B")
    // Same keys + description, new schema → must rebuild.
    const inputC = { type: "object", properties: { y: { type: "number" } } }
    bridge.updateContextSnapshot("sess-sig", {
      systemText: "",
      agent: "build",
      tools: { mytool: { description: "does B", input: inputC } },
    } as any)
    const snapC = (bridge as any).sessions.get("sess-sig").contextSnapshot
    expect(snapC).not.toBe(snapB)
    expect(snapC.mcpDescriptors[0].inputSchema).toEqual(inputC)
    // Identical input → no rebuild (same snapshot object).
    bridge.updateContextSnapshot("sess-sig", {
      systemText: "",
      agent: "build",
      tools: { mytool: { description: "does B", input: inputC } },
    } as any)
    expect((bridge as any).sessions.get("sess-sig").contextSnapshot).toBe(snapC)
    await bridge.disposeAll()
  })

  test("finding 11: buildAgySpawnEnv scrubs case-insensitively on win32 only", () => {
    const src = {
      ANTIGRAVITY_ACP_AUTH_METHOD: "oauth-personal",
      gemini_api_key: "k",
      GOOGLE_api_KEY: "g",
      OTHER: "x",
    } as any
    const win = buildAgySpawnEnv(src, "win32")
    expect(win.gemini_api_key).toBeUndefined()
    expect(win["GOOGLE_api_KEY"]).toBeUndefined()
    expect(win.OTHER).toBe("x")
    const nix = buildAgySpawnEnv(src, "linux")
    // Exact match on Unix: mixed-case keys survive.
    expect(nix.gemini_api_key).toBe("k")
    expect(nix["GOOGLE_api_KEY"]).toBe("g")
    // Non-OAuth methods are untouched even on win32.
    const keyWin = buildAgySpawnEnv(
      { ANTIGRAVITY_ACP_AUTH_METHOD: "gemini-api-key", gemini_api_key: "k" } as any,
      "win32",
    )
    expect(keyWin.gemini_api_key).toBe("k")
  })

  test("finding 12: handoff block (excluding latest prompt) never exceeds maxChars", () => {
    const userText = "y".repeat(400)
    const longPrompt = "z".repeat(1000)
    const blocks = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: userText }] },
        { role: "assistant", content: [{ type: "text", text: userText }] },
        { role: "user", content: [{ type: "text", text: longPrompt }] },
      ] as any,
      { maxChars: 500 },
    )
    const head = (blocks[0] as any).text as string
    expect(head.startsWith(TEXT_ONLY_HANDOFF_HEADER)).toBe(true)
    expect(head.length).toBeLessThanOrEqual(500)
    // Latest user prompt is exempt from the cap and intact.
    expect((blocks[blocks.length - 1] as any).text).toBe(longPrompt)
    // Single oversized line is truncated with the marker, still within budget.
    const huge = "q".repeat(2000)
    const capped = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "q?" }] },
        { role: "assistant", content: [{ type: "text", text: huge }] },
        { role: "user", content: [{ type: "text", text: "go" }] },
      ] as any,
      { maxChars: 300 },
    )
    const chead = (capped[0] as any).text as string
    expect(chead).toContain("\n... [truncated]")
    expect(chead.length).toBeLessThanOrEqual(300)
    expect((capped[capped.length - 1] as any).text).toBe("go")
    // Degenerate budget: no handoff block, just the live prompt.
    const tiny = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "q?" }] },
        { role: "assistant", content: [{ type: "text", text: huge }] },
        { role: "user", content: [{ type: "text", text: "go" }] },
      ] as any,
      { maxChars: 10 },
    )
    expect(tiny).toHaveLength(1)
    expect((tiny[0] as any).text).toBe("go")
  })
})

describe("Remaining fixes regression", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  test("/9j/ JPEG base64 accepted, filesystem paths rejected", () => {
    // Real JPEG base64 starts with /9j/ — must be accepted as inline image bytes.
    const jpegB64 = "/9j/" + "A".repeat(28)
    expect(jpegB64.length).toBe(32)
    expect(jpegB64.length % 4).toBe(0)
    const blocks = buildThinAcpPromptBlocks(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            { type: "file", data: jpegB64, mediaType: "image/png", filename: "photo.jpg" },
            { type: "file", data: "/tmp/foo.png", mediaType: "image/png", filename: "a.png" },
            { type: "file", data: "/Users/a/b.png", mediaType: "image/png", filename: "b.png" },
            { type: "file", data: "./img.png", mediaType: "image/png", filename: "c.png" },
            { type: "file", data: "file:///tmp/x.png", mediaType: "image/png", filename: "d.png" },
            { type: "file", data: "https://example.com/i.png", mediaType: "image/png", filename: "e.png" },
          ],
        },
      ] as any,
    )
    const images = blocks.filter((b) => b.type === "image")
    expect(images).toHaveLength(1)
    expect((images[0] as any).data).toBe(jpegB64)
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => (b as any).text)
      .join("\n")
    expect(text).toContain("[Attached file: a.png")
    expect(text).toContain("[Attached file: b.png")
    expect(text).toContain("[Attached file: c.png")
    expect(text).toContain("[Attached file: d.png")
    expect(text).toContain("[Attached file: e.png")
    expect(JSON.stringify(blocks)).not.toContain("/tmp/foo.png")
    expect(JSON.stringify(blocks)).not.toContain("https://example.com")
  })

  test("LRU eviction preserves persisted acpSessionId in storage", async () => {
    const factoryCalls: any[] = []
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const idx = factoryCalls.length
        const state = { disposed: false, closed: false }
        const fake: any = {
          get disposed() {
            return state.disposed
          },
          get isClosed() {
            return state.closed
          },
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: `acp-lru-${idx}` }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setMode: async () => {},
          setConfigOption: async () => {},
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: async () => ({ stopReason: "end_turn" }),
          dispose: async () => {
            state.disposed = true
            state.closed = true
          },
        }
        factoryCalls.push(fake)
        return fake
      },
    })
    for (const sid of ["lr1", "lr2", "lr3"]) {
      await bridge.warmSession(sid)
      await waitFor(() => bridge.getState(sid).connected)
    }
    await waitFor(() => factoryCalls[0].disposed)
    // Oldest proc disposed, session disconnected...
    expect(bridge.getState("lr1").connected).toBe(false)
    // ...but the persisted acpSessionId survives eviction (no resetSession wipe).
    const s1 = (bridge as any).getOrCreateSession("lr1")
    expect(s1.proc).toBeUndefined()
    expect(s1.acpSessionId).toBe("acp-lru-0")
    expect(await (bridge as any).runStorageGet("lr1")).toBe("acp-lru-0")
    expect(bridge.getState("lr2").connected).toBe(true)
    expect(bridge.getState("lr3").connected).toBe(true)
    await bridge.disposeAll()
  })

  test("foreground reservation protects against LRU eviction during setModel", async () => {
    const factoryCalls: any[] = []
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const idx = factoryCalls.length
        const state = { disposed: false, closed: false }
        const fake: any = {
          get disposed() {
            return state.disposed
          },
          get isClosed() {
            return state.closed
          },
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: `acp-fg-${idx}` }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setMode: async () => {},
          setConfigOption: async () => {},
          setModel: async () => {
            await new Promise((r) => setTimeout(r, 50))
          },
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: async () => ({ stopReason: "end_turn" }),
          dispose: async () => {
            state.disposed = true
            state.closed = true
          },
        }
        factoryCalls.push(fake)
        return fake
      },
    })
    await bridge.warmSession("fg1")
    await waitFor(() => bridge.getState("fg1").connected)
    await bridge.warmSession("fg2")
    await waitFor(() => bridge.getState("fg2").connected)
    // Simulate a doStream foreground reservation on the oldest session.
    const s1 = (bridge as any).getOrCreateSession("fg1")
    s1.foregroundCount = 1
    await bridge.warmSession("fg3")
    await waitFor(() => bridge.getState("fg3").connected)
    await new Promise((r) => setTimeout(r, 50))
    // fg1 reserved: eviction must skip it and take fg2 instead.
    expect(bridge.getState("fg1").connected).toBe(true)
    expect(factoryCalls[0].disposed).toBe(false)
    expect(bridge.getState("fg3").connected).toBe(true)
    await waitFor(() => factoryCalls[1].disposed)
    expect(bridge.getState("fg2").connected).toBe(false)
    // Storage for the evicted idle session is still preserved.
    expect(await (bridge as any).runStorageGet("fg2")).toBe("acp-fg-1")
    s1.foregroundCount = 0
    await bridge.disposeAll()
  })

  test("local cooldown notices create neither foreign handoff nor ACP checkpoint", async () => {
    const local = (text: string) => ({
      role: "assistant",
      content: [
        { type: "text", text, providerMetadata: { "antigravity-acp": { localStatus: true } } },
      ],
    })
    const acpReply = (text: string) => ({
      role: "assistant",
      content: [{ type: "text", text }],
      providerOptions: { "antigravity-acp": { acp: true } },
    })
    const foreign = (text: string) => ({
      role: "assistant",
      content: [{ type: "text", text }],
    })
    const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] })

    // Local-only: skipped entirely → no handoff.
    expect(hasUnseenNonAcpAssistantHistory([user("hi"), local("cooldown 12s"), user("now?")] as any)).toBe(false)
    // ACP + local: local is not a foreign turn → no handoff.
    expect(
      hasUnseenNonAcpAssistantHistory([user("a"), acpReply("acp one"), local("cooldown"), user("b")] as any),
    ).toBe(false)
    // Foreign + local: real foreign turn still triggers handoff (local doesn't suppress it).
    expect(
      hasUnseenNonAcpAssistantHistory([user("a"), foreign("spark reply"), local("cooldown"), user("b")] as any),
    ).toBe(true)
    // Local must not count as an ACP checkpoint hiding an earlier foreign turn.
    expect(
      hasUnseenNonAcpAssistantHistory([user("a"), foreign("spark reply"), local("cooldown"), user("back")] as any),
    ).toBe(true)
  })
})

describe("CodeRabbit final 8 findings", () => {
  test("fileData rejects path-shaped and bad data-URI payloads, accepts /9j/ JPEG", () => {
    const blocks = buildThinAcpPromptBlocks(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            {
              type: "file",
              data: "/workspace/assets/screenshots/abcdef",
              mediaType: "image/png",
              filename: "path.png",
            },
            {
              type: "file",
              data: "data:image/png;base64,not base64!",
              mediaType: "image/png",
              filename: "bad.png",
            },
            { type: "file", data: `/9j/${"A".repeat(28)}`, mediaType: "image/png", filename: "photo.jpg" },
          ],
        },
      ] as any,
    )
    const images = blocks.filter((b) => b.type === "image")
    expect(images).toHaveLength(1)
    expect((images[0] as any).data).toBe(`/9j/${"A".repeat(28)}`)
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => (b as any).text)
      .join("\n")
    expect(text).toContain("[Attached file: path.png")
    expect(text).toContain("[Attached file: bad.png")
    expect(JSON.stringify(blocks)).not.toContain("/workspace/assets/screenshots/abcdef")
    expect(JSON.stringify(blocks)).not.toContain("not base64!")
  })

  test("buildTextOnlyHandoff skips localStatus assistant lines", () => {
    const blocks = buildTextOnlyHandoffPromptBlocks(
      [
        { role: "user", content: [{ type: "text", text: "first q" }] },
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Antigravity ACP cooldown active (60s remaining)",
              providerMetadata: { "antigravity-acp": { localStatus: true } },
            },
          ],
        } as any,
        { role: "assistant", content: [{ type: "text", text: "real foreign answer" }] } as any,
        { role: "user", content: [{ type: "text", text: "continue in ACP" }] },
      ] as any,
    )
    const head = (blocks[0] as any).text as string
    expect(head).toContain(TEXT_ONLY_HANDOFF_HEADER)
    expect(head).toContain("real foreign answer")
    expect(head).not.toContain("cooldown active")
    expect((blocks[blocks.length - 1] as any).text).toBe("continue in ACP")
  })

  test("cooldown recheck after settlingPrompt blocks tripped pool, other pools proceed", async () => {
    const promptCalls: string[] = []
    const makeProc = () => {
      const fake: any = {
        get isClosed() {
          return false
        },
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "acp-recheck-1" }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async () => {},
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async () => {
          promptCalls.push("prompt")
          return { stopReason: "end_turn" }
        },
        dispose: async () => {},
      }
      return fake
    }
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeProc() as any,
    })
    const sid = "ses-recheck-1"
    const s = (bridge as any).getOrCreateSession(sid)
    // Install a live proc so ensureAcpSession joins immediately.
    const proc = makeProc()
    s.proc = proc
    s.acpSessionId = "acp-recheck-1"
    ;(bridge as any).activeProcs.add(proc)
    // Controlled settling barrier: the follow-up must wait on it.
    let releaseSettling!: () => void
    const gate = new Promise<void>((r) => {
      releaseSettling = r
    })
    s.settlingPrompt = gate

    const lmGemini = bridge.createLanguageModel("gemini-4-neon")
    const p2 = lmGemini.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "follow-up gemini" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    await new Promise((r) => setTimeout(r, 50))
    // Still waiting on the barrier: no prompt yet.
    expect(promptCalls).toHaveLength(0)
    // The settling prompt trips the gemini pool breaker while we wait.
    ;(bridge as any).tripCircuitBreaker("RESOURCE_EXHAUSTED (code 429)", "gemini")
    releaseSettling()
    const r2 = await p2
    const parts2 = await readAllParts(r2.stream)
    expect(parts2.find((p) => p.type === "finish")?.finishReason?.raw).toBe("circuit_open")
    expect(promptCalls).toHaveLength(0)

    // Unrelated pool proceeds on the same live session.
    const lmClaude = bridge.createLanguageModel("claude-opus-5-5")
    const r3 = await lmClaude.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello claude" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    const parts3 = await readAllParts(r3.stream)
    expect(parts3.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    expect(promptCalls).toHaveLength(1)
    await bridge.disposeAll()
  })

  test("setModel reset revalidation retries setup instead of prompting disposed proc", async () => {
    const promptCalls: string[] = []
    let bridgeRef: any
    const factoryCalls: any[] = []
    const makeProc = (idx: number) => {
      const fake: any = {
        get isClosed() {
          return false
        },
        _idx: idx,
        initialize: async () => ({}),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: `acp-reval-${idx}` }),
        resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
        setModel: async () => {
          if (idx === 0) {
            // Simulate a user reset landing mid-setModel: disposes proc0.
            await bridgeRef.resetSession("ses-reval-1")
          }
        },
        setMode: async () => {},
        setConfigOption: async () => {},
        closeSession: async () => {},
        notifyCancel: () => {},
        cancel: async () => {},
        prompt: async () => {
          promptCalls.push(`prompt-${idx}`)
          return { stopReason: "end_turn" }
        },
        dispose: async () => {},
      }
      factoryCalls.push(fake)
      return fake
    }
    let n = 0
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: () => makeProc(n++),
    })
    bridgeRef = bridge
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-reval-1" },
    } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    // Retried setup: the disposed proc0 was never prompted; proc1 served the turn.
    expect(factoryCalls.length).toBe(2)
    expect(promptCalls).toEqual(["prompt-1"])
    await bridge.disposeAll()
  })

  test("warmup pendingFreshHandoff survives simulated restart before turn 1", async () => {
    const SESSION_ID = "ses-restart-handoff"
    const SESSION_KEY = `antigravity-acp:session:${SESSION_ID}`
    const store = new Map<string, unknown>([[SESSION_KEY, "acp-stale-restart"]])
    const ctx: any = {
      location: { directory: "/tmp/acp-test-dir" },
      storage: {
        get: (k: string) => Effect.succeed(store.get(k)),
        set: (k: string, v: unknown) => Effect.sync(() => void store.set(k, v)),
        remove: (k: string) => Effect.sync(() => void store.delete(k)),
      },
      session: {
        get: () => Effect.succeed({ location: { directory: "/tmp/acp-test-dir" } }),
        update: () => Effect.void,
      },
      permission: { assert: () => Effect.void },
    }
    const failingResume = () => ({
      initialize: async () => ({}),
      authenticate: async () => ({}),
      newSession: async () => ({ sessionId: "acp-fresh-restart" }),
      resumeSession: async () => {
        throw new Error("session gone")
      },
      setModel: async () => {},
      setMode: async () => {},
      setConfigOption: async () => {},
      closeSession: async () => {},
      notifyCancel: () => {},
      cancel: async () => {},
      prompt: async () => ({ stopReason: "end_turn" }),
      dispose: async () => {},
      get isClosed() {
        return false
      },
    })
    const bridge1 = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => failingResume() as any,
    })
    await bridge1.warmSession(SESSION_ID)
    await waitFor(() => (bridge1 as any).getOrCreateSession(SESSION_ID).proc !== undefined)
    expect((bridge1 as any).getOrCreateSession(SESSION_ID).pendingFreshHandoff).toBe(true)
    // Deferred persist: storage still holds the prior id, not the fresh one.
    expect(store.get(SESSION_KEY)).toBe("acp-stale-restart")
    await bridge1.disposeAll()

    // Simulated restart: fresh manager, same storage. First real turn must
    // still deliver prior history via handoff (resume fails again → fresh).
    let captured: any[] | undefined
    const bridge2 = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      createProc: () => {
        const base: any = failingResume()
        const origPrompt = base.prompt
        base.prompt = async (_sid: string, prompt: any[]) => {
          captured = prompt
          return origPrompt()
        }
        return base
      },
    })
    const lm = bridge2.createLanguageModel("gemini-4-neon")
    const acpPrompt = [
      { role: "user", content: [{ type: "text", text: "First ACP question" }] },
      {
        role: "assistant",
        content: [{ type: "text", text: "ACP answer one" }],
        providerOptions: { "antigravity-acp": { acp: true } },
      },
      { role: "user", content: [{ type: "text", text: "Back to ACP now" }] },
    ] as any
    const res = await lm.doStream({ prompt: acpPrompt, headers: { "x-opencode-session-id": SESSION_ID } } as any)
    const parts = await readAllParts(res.stream)
    expect(parts.find((p) => p.type === "finish")?.finishReason?.unified).toBe("stop")
    const head = (captured ?? []).find((b) => b.type === "text")?.text ?? ""
    expect(head).toContain(TEXT_ONLY_HANDOFF_HEADER)
    expect(head).toContain("ACP answer one")
    await bridge2.disposeAll()
  })
})

describe("Token/context window usage reporting", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  function makeUsageBridge(promptImpl: (onUpdate: any) => (sid: string, prompt: any[]) => Promise<any>) {
    let onUpdateRef: any
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: ({ onUpdate }) => {
        onUpdateRef = onUpdate
        return {
          isClosed: false,
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: "acp-usage-1" }),
          resumeSession: async (params: any) => ({ sessionId: params.sessionId }),
          setModel: async () => {},
          setMode: async () => {},
          setConfigOption: async () => {},
          closeSession: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          prompt: promptImpl(onUpdate),
          dispose: async () => {},
        } as any
      },
    })
    return { bridge, getOnUpdate: () => onUpdateRef }
  }

  test("a) session/prompt usage wins over usage_update (used:0 and used=input+output)", async () => {
    const fullUsage = {
      inputTokens: 1000,
      outputTokens: 200,
      cachedReadTokens: 300,
      cachedWriteTokens: 100,
      thoughtTokens: 50,
      totalTokens: 1200,
    }
    for (const used of [0, 1200]) {
      const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
        onUpdate?.(sid, { sessionUpdate: "usage_update", used })
        return { stopReason: "end_turn", usage: { ...fullUsage } }
      })
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const res = await lm.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        headers: { "x-opencode-session-id": `ses-usage-a-${used}` },
      } as any)
      const parts = await readAllParts(res.stream)
      const finish = parts.find((p) => p.type === "finish")
      expect(finish).toBeDefined()
      expect(finish.usage.inputTokens.total).toBe(1000)
      expect(finish.usage.outputTokens.total).toBe(200)
      expect(finish.usage.outputTokens.text).toBe(150)
      expect(finish.usage.outputTokens.reasoning).toBe(50)
      expect(finish.usage.inputTokens.cacheRead).toBe(300)
      expect(finish.usage.inputTokens.cacheWrite).toBe(100)
      expect(finish.usage.inputTokens.noCache).toBe(600)
      await bridge.disposeAll()
    }

    // snake_case variant
    const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
      onUpdate?.(sid, { sessionUpdate: "usage_update", used: 0 })
      return {
        stopReason: "end_turn",
        usage: {
          input_tokens: 1000,
          output_tokens: 200,
          cached_read_tokens: 300,
          cached_write_tokens: 100,
          thought_tokens: 50,
          total_tokens: 1200,
        },
      }
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-usage-a-snake" },
    } as any)
    const parts = await readAllParts(res.stream)
    const finish = parts.find((p) => p.type === "finish")
    expect(finish.usage.inputTokens.total).toBe(1000)
    expect(finish.usage.outputTokens.text).toBe(150)
    expect(finish.usage.inputTokens.noCache).toBe(600)
    await bridge.disposeAll()
  })

  test("b) usage_update used as fallback when prompt omits usage; used:0 ignored", async () => {
    // Fallback: used > 0
    {
      const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
        onUpdate?.(sid, { sessionUpdate: "usage_update", used: 4567 })
        return { stopReason: "end_turn" }
      })
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const res = await lm.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        headers: { "x-opencode-session-id": "ses-usage-b-fallback" },
      } as any)
      const parts = await readAllParts(res.stream)
      const finish = parts.find((p) => p.type === "finish")
      expect(finish.usage.inputTokens.total).toBe(4567)
      await bridge.disposeAll()
    }
    // Ignored: used = 0
    {
      const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
        onUpdate?.(sid, { sessionUpdate: "usage_update", used: 0 })
        return { stopReason: "end_turn" }
      })
      const lm = bridge.createLanguageModel("gemini-4-neon")
      const res = await lm.doStream({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        headers: { "x-opencode-session-id": "ses-usage-b-zero" },
      } as any)
      const parts = await readAllParts(res.stream)
      const finish = parts.find((p) => p.type === "finish")
      expect(finish.usage.inputTokens.total).toBeUndefined()
      await bridge.disposeAll()
    }
  })

  test("c) lastContextUsed cleared at start of new turn (no bleed into turn 2)", async () => {
    let calls = 0
    const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
      calls++
      if (calls === 1) {
        onUpdate?.(sid, { sessionUpdate: "usage_update", used: 9999 })
        return { stopReason: "end_turn" }
      }
      return { stopReason: "end_turn" }
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const sid = "ses-usage-c"
    const res1 = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "turn one" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    const parts1 = await readAllParts(res1.stream)
    expect(parts1.find((p) => p.type === "finish")?.usage.inputTokens.total).toBe(9999)

    const res2 = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "turn two" }] }],
      headers: { "x-opencode-session-id": sid },
    } as any)
    const parts2 = await readAllParts(res2.stream)
    expect(parts2.find((p) => p.type === "finish")?.usage.inputTokens.total).toBeUndefined()
    await bridge.disposeAll()
  })

  test("d) finishTurnCleanStop preserves lastContextUsed after interrupt/error", async () => {
    const { bridge } = makeUsageBridge((onUpdate) => async (sid: string) => {
      onUpdate?.(sid, { sessionUpdate: "usage_update", used: 7777 })
      throw new Error("API error (attempt 1): RESOURCE_EXHAUSTED (code 429): Individual quota reached")
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const res = await lm.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      headers: { "x-opencode-session-id": "ses-usage-d" },
    } as any)
    const parts = await readAllParts(res.stream)
    const finish = parts.find((p) => p.type === "finish")
    expect(finish?.finishReason?.raw).toBe("quota_cooldown")
    expect(finish?.usage.inputTokens.total).toBe(7777)
    await bridge.disposeAll()
  })
})

describe("Antigravity questions via OpenCode's question tool", () => {
  afterEach(() => {
    resetSharedCatalogForTests()
  })

  // Captured from `agy acp` 1.5.13 (single + multi-select), plus a free-form
  // question and Go's lexicographic key order.
  const agyForm = {
    mode: "form",
    message: "The agent has 3 questions.",
    requestedSchema: {
      type: "object",
      properties: {
        q1: {
          type: "string",
          title: "What is your favorite color?",
          oneOf: [
            { const: "1", title: "(Recommended) Blue" },
            { const: "2", title: "Red" },
          ],
        },
        q1_other: { type: "string", title: "Other", description: "Optional free-form answer to: What is your favorite color?" },
        q10_other: { type: "string", title: "Anything else?" },
        q2: {
          type: "array",
          title: "Which pets?",
          items: {
            anyOf: [
              { const: "1", title: "Cat" },
              { const: "2", title: "Dog, small" },
            ],
          },
        },
        q2_other: { type: "string", title: "Other", description: "Optional free-form answer to: Which pets?" },
      },
    },
  }

  test("maps agy ask_question forms to OpenCode questions and answers back", () => {
    const bridged = elicitationToQuestions(agyForm)!
    expect(bridged.questions).toEqual([
      {
        header: "Question 1",
        question: "What is your favorite color?",
        options: [
          { label: "(Recommended) Blue", description: "" },
          { label: "Red", description: "" },
        ],
      },
      {
        header: "Question 2",
        question: "Which pets?",
        options: [
          { label: "Cat", description: "" },
          { label: "Dog, small", description: "" },
        ],
        multiple: true,
      },
      { header: "Question 3", question: "Anything else?", options: [] },
    ])
    expect(bridged.respond([["Red"], ["Cat", "Dog, small", "a fish"], ["no"]])).toEqual({
      q1: "2",
      q2: ["1", "2"],
      q2_other: "a fish",
      q10_other: "no",
    })
    // OpenCode semantics: typed text replaces a single choice.
    expect(bridged.respond([["Purple"], [], []])).toEqual({ q1_other: "Purple" })
  })

  test("declines forms it cannot ask", () => {
    expect(elicitationToQuestions({ mode: "url", url: "https://example.com" })).toBeUndefined()
    expect(
      elicitationToQuestions({ requestedSchema: { type: "object", properties: { x: { type: "object" } } } }),
    ).toBeUndefined()
  })

  test("parses OpenCode question tool output with labels that contain commas", () => {
    const questions = elicitationToQuestions(agyForm)!.questions
    const text =
      'User has answered your questions: "What is your favorite color?"="Unanswered", ' +
      '"Which pets?"="Dog, small, a fish, really", "Anything else?"="yes, \\"quoted\\"". ' +
      "You can now continue with the user's answers in mind."
    expect(parseQuestionToolAnswers(text, questions)).toEqual([[], ["Dog, small", "a fish, really"], ['yes, \\"quoted\\"']])
    expect(parseQuestionToolAnswers("something else", questions)).toBeUndefined()
  })

  function makeQuestionBridge(
    withQuestionTool = true,
    beforeAsk?: (onUpdate: (sid: string, update: AcpSessionUpdate) => void, sid: string) => void,
  ) {
    const responses: any[] = []
    let releasePrompt!: () => void
    const promptDone = new Promise<void>((r) => (releasePrompt = r))
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      createProc: ({ onUpdate, onElicitation }) =>
        ({
          isClosed: false,
          initialize: async () => ({}),
          authenticate: async () => ({}),
          newSession: async () => ({ sessionId: "acp-question" }),
          setModel: async () => {},
          setMode: async () => {},
          notifyCancel: () => {},
          cancel: async () => {},
          closeSession: async () => {},
          dispose: async () => {},
          prompt: async (sessionId: string) => {
            if (beforeAsk) beforeAsk(onUpdate!, sessionId)
            else
              onUpdate?.(sessionId, {
                sessionUpdate: "tool_call",
                toolCallId: "ask",
                kind: "other",
                status: "in_progress",
                rawInput: { questions: [{ question: "What is your favorite color?" }] },
              })
            responses.push(await onElicitation!(agyForm))
            onUpdate?.(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "ask", status: "completed" })
            onUpdate?.(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Thanks" } })
            releasePrompt()
            return { stopReason: "end_turn" }
          },
        }) as any,
    })
    const SESSION = "ses-question"
    bridge.updateContextSnapshot(SESSION, {
      systemText: "",
      agent: "build",
      tools: withQuestionTool ? { question: { description: "Ask", input: {} } } : {},
    })
    const lm = bridge.createLanguageModel("gemini-4-neon")
    const headers = { "x-opencode-session-id": SESSION }
    const user = { role: "user", content: [{ type: "text", text: "Ask me" }] }
    return { bridge, lm, headers, user, responses, promptDone }
  }

  test("asks through OpenCode's question tool and answers the elicitation", async () => {
    const { bridge, lm, headers, user, responses } = makeQuestionBridge()
    const first = await readAllParts((await lm.doStream({ prompt: [user], headers } as any)).stream)

    // agy's own open ask_question call is closed so the question can be dispatched.
    expect(first.find((p) => p.type === "tool-result")).toMatchObject({ toolCallId: "ask", isError: false })
    const call = first.find((p) => p.type === "tool-call" && p.toolName === "question")
    expect(JSON.parse(call.input).questions).toHaveLength(3)
    expect(first.at(-1)).toMatchObject({ type: "finish", finishReason: { unified: "tool-calls" } })

    const output =
      'User has answered your questions: "What is your favorite color?"="(Recommended) Blue", ' +
      '"Which pets?"="Cat", "Anything else?"="Unanswered". You can now continue with the user\'s answers in mind.'
    const second = await readAllParts(
      (
        await lm.doStream({
          prompt: [
            user,
            { role: "assistant", content: [{ type: "tool-call", toolCallId: call.toolCallId, toolName: "question", input: {} }] },
            {
              role: "tool",
              content: [{ type: "tool-result", toolCallId: call.toolCallId, toolName: "question", output: { type: "text", value: output } }],
            },
          ],
          headers,
        } as any)
      ).stream,
    )

    expect(responses).toEqual([{ action: "accept", content: { q1: "1", q2: ["1"] } }])
    // Updates for agy's settled ask_question call are ignored.
    expect(second.filter((p) => p.type === "tool-result")).toHaveLength(0)
    expect(second.find((p) => p.type === "text-delta")?.delta).toBe("Thanks")
    await bridge.disposeAll()
  })

  test("closes only agy's ask_question call and waits for other running tools", async () => {
    const { bridge, lm, headers, user } = makeQuestionBridge(true, (onUpdate, sid) => {
      onUpdate(sid, {
        sessionUpdate: "tool_call",
        toolCallId: "ask",
        kind: "other",
        status: "in_progress",
        rawInput: { questions: [{ question: "What is your favorite color?" }] },
      })
      // Opened after ask_question, so "newest open call" alone would pick it.
      onUpdate(sid, { sessionUpdate: "tool_call", toolCallId: "run", name: "run_command", status: "in_progress" })
      setTimeout(() => {
        onUpdate(sid, { sessionUpdate: "tool_call_update", toolCallId: "run", status: "completed", rawOutput: "done" })
      }, 100)
    })
    const parts = await readAllParts((await lm.doStream({ prompt: [user], headers } as any)).stream)
    const results = parts.filter((p) => p.type === "tool-result")
    expect(results.map((p) => [p.toolCallId, p.isError])).toEqual([
      ["ask", false],
      ["run", false],
    ])
    expect(results[1].result).toBe("done")
    // The question is dispatched only after the other tool finished.
    const questionIndex = parts.findIndex((p) => p.type === "tool-call" && p.toolName === "question")
    expect(questionIndex).toBeGreaterThan(parts.indexOf(results[1]))
    await bridge.handleInterrupt("ses-question")
    await bridge.disposeAll()
  })

  test("cancels when the user dismisses the question", async () => {
    const { bridge, lm, headers, user, responses } = makeQuestionBridge()
    const first = await readAllParts((await lm.doStream({ prompt: [user], headers } as any)).stream)
    const call = first.find((p) => p.type === "tool-call" && p.toolName === "question")
    await readAllParts(
      (
        await lm.doStream({
          prompt: [
            user,
            {
              role: "tool",
              content: [
                { type: "tool-result", toolCallId: call.toolCallId, toolName: "question", output: { type: "error-text", value: "dismissed" } },
              ],
            },
          ],
          headers,
        } as any)
      ).stream,
    )
    expect(responses).toEqual([{ action: "cancel" }])
    await bridge.disposeAll()
  })

  test("cancels without asking when the question tool is unavailable", async () => {
    const { bridge, lm, headers, user, responses, promptDone } = makeQuestionBridge(false)
    const parts = await readAllParts((await lm.doStream({ prompt: [user], headers } as any)).stream)
    await promptDone
    expect(parts.find((p) => p.type === "tool-call" && p.toolName === "question")).toBeUndefined()
    expect(responses).toEqual([{ action: "cancel" }])
    await bridge.disposeAll()
  })

  test("never settles an unrelated native tool when the elicitation arrives first", async () => {
    // Elicitation arrives before agy's ask_question tool_call update, so only
    // an unrelated running tool is visible. The bridge must not fabricate that
    // tool's result; the question is still asked.
    const { bridge, lm, headers, user, responses } = makeQuestionBridge(true, (onUpdate, sid) => {
      onUpdate(sid, { sessionUpdate: "tool_call", toolCallId: "run", name: "run_command", status: "in_progress" })
    })
    const parts = await readAllParts((await lm.doStream({ prompt: [user], headers } as any)).stream)
    expect(parts.find((p) => p.type === "tool-call" && p.toolName === "question")).toBeDefined()
    expect(parts.find((p) => p.type === "tool-result" && p.toolCallId === "run")).toBeUndefined()
    await bridge.disposeAll()
    // Never answered: the elicitation is cancelled, not invented.
    expect(responses).toEqual([{ action: "cancel" }])
  })

  test("parses answers when a question title contains quotes", async () => {
    const { parseQuestionToolAnswers } = await import("../src/question-bridge.js")
    const questions = [
      { header: "Q", question: 'What does "foo" mean?', options: [{ label: "A", description: "" }] },
      { header: "Q", question: "Second?", options: [{ label: "B", description: "" }] },
    ]
    const text =
      'User has answered your questions: "What does "foo" mean?"="A", "Second?"="B". ' +
      "You can now continue with the user's answers in mind."
    expect(parseQuestionToolAnswers(text, questions)).toEqual([["A"], ["B"]])
  })

  test("respond refuses to accept an empty answer set", async () => {
    const { elicitationToQuestions } = await import("../src/question-bridge.js")
    const bridged = elicitationToQuestions(agyForm)!
    expect(bridged.respond([[], [], []])).toBeUndefined()
  })
})

describe("set_timer filtering & agym account resolution", () => {
  test("hides set_timer from relayed MCP tools while preserving native subagent tools", () => {
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
    bridge.updateContextSnapshot("ses-tools", {
      systemText: "",
      agent: "build",
      tools: {
        set_timer: { description: "timer", input: { type: "object", properties: {} } },
        websearch: { description: "websearch", input: { type: "object", properties: {} } },
        webfetch: { description: "webfetch", input: { type: "object", properties: {} } },
        searxng_web_search: { description: "searxng", input: { type: "object", properties: {} } },
        crawl4ai_crawl: { description: "crawl4ai", input: { type: "object", properties: {} } },
        // OpenCode's native async subagent is relayed: agy uses it to spawn
        // agy-<name> children instead of the removed extended-subagent spawn.
        subagent: { description: "subagent", input: { type: "object", properties: {} } },
        agent_list: { description: "list", input: { type: "object", properties: {} } },
        agent_read: { description: "read", input: { type: "object", properties: {} } },
        agent_send: { description: "send", input: { type: "object", properties: {} } },
        agent_stop: { description: "stop", input: { type: "object", properties: {} } },
        broadcast: { description: "broadcast", input: { type: "object", properties: {} } },
        allow_peer_messaging: { description: "peer", input: { type: "object", properties: {} } },
        mesh_models: { description: "models", input: { type: "object", properties: {} } },
      },
    })
    const st = bridge.getState("ses-tools")
    expect(st.relayedToolCount).toBe(8)
    // Verify via McpRelayServer handlers by inspecting getTools through a second call
    const descs = (bridge as any).sessions.get("ses-tools").contextSnapshot.mcpDescriptors
    const relayedNames = descs.map((d: any) => d.name)
    expect(relayedNames).not.toContain("set_timer")
    expect(relayedNames).toContain("subagent")
    expect(relayedNames).toContain("agent_list")
    expect(relayedNames).toContain("agent_read")
    expect(relayedNames).toContain("agent_send")
    expect(relayedNames).toContain("agent_stop")
    expect(relayedNames).toContain("broadcast")
    expect(relayedNames).toContain("allow_peer_messaging")
    expect(relayedNames).toContain("mesh_models")
  })

  test("resolves agym account names and sudo spawn targets", () => {
    const main = getMainUsername()
    expect(resolveAgymAccount("0")).toBe(main)
    expect(resolveAgymAccount("main")).toBe(main)
    expect(resolveAgymAccount(main)).toBe(main)
    expect(resolveAgymAccount("1")).toBe("agy1")
    expect(resolveAgymAccount("agy2")).toBe("agy2")
    expect(() => resolveAgymAccount("bad user!")).toThrow()

    const direct = resolveAgyBinaryForAccount(main, "/custom/agy")
    expect(direct.useSudo).toBe(false)
    expect(direct.command).toBe("/custom/agy")
    expect(direct.prefixArgs).toEqual([])

    const sub = resolveAgyBinaryForAccount("agy1", "/custom/agy")
    expect(sub.useSudo).toBe(true)
    expect(sub.command).toBe("sudo")
    expect(sub.prefixArgs.slice(0, 4)).toEqual(["-n", "-H", "-u", "agy1"])
    expect(sub.prefixArgs[4]).toMatch(/\/\.local\/bin\/agy$/)
  })
})

describe("SessionBridgeManager account & agent selection", () => {
  const makeFakeProc = () =>
    ({
      isClosed: false,
      initialize: async () => ({}),
      authenticate: async () => ({}),
      dispose: async () => {},
    }) as any

  async function withFakeAgy(agents: string[], fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-agent-test-"))
    const fakeBin = path.join(tmpDir, "agy")
    fs.writeFileSync(
      fakeBin,
      `#!/bin/sh\ncase "$1" in\n  agent) printf '${agents.join("\\n")}\\n' ;;\n  *) exit 0 ;;\nesac\n`,
    )
    fs.chmodSync(fakeBin, 0o755)
    const prev = process.env.AGY_BIN
    process.env.AGY_BIN = fakeBin
    try {
      await fn()
    } finally {
      if (prev === undefined) delete process.env.AGY_BIN
      else process.env.AGY_BIN = prev
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  test("setAgent accepts a valid agent, persists it, and spawns with --agent", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = makeMockCtx()
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeFakeProc()
        },
      })

      const st = await bridge.setAgent("reviewer", "ses-agent-1")
      expect(st.agent).toBe("reviewer")
      expect(st.availableAgents).toEqual(["director", "reviewer"])

      // The choice is per-session: it lives in the session record, so a
      // reload restores it without touching the manager-wide default.
      const record = (ctx as any).__store.get("antigravity-acp:session:ses-agent-1")
      expect(record?.agent).toBe("reviewer")
      const reloaded = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
      expect((await reloaded.getStateHydrated("ses-agent-1")).agent).toBe("reviewer")
      expect(await reloaded.loadSavedAgent()).toBe("director")

      await bridge.warmSession("ses-agent-1")
      await waitFor(() => optionsSeen.length > 0)
      expect(optionsSeen[0].agent).toBe("reviewer")

      await reloaded.disposeAll()
      await bridge.disposeAll()
    })
  })

  test("setAgent('none') clears the agent so createProc gets no --agent", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeFakeProc()
        },
      })

      const st = await bridge.setAgent("None", "ses-agent-2")
      expect(st.agent).toBeNull()

      // Per-session override: the session spawns without `--agent`, while the
      // manager-wide default is untouched.
      await bridge.warmSession("ses-agent-2")
      await waitFor(() => optionsSeen.length > 0)
      expect(optionsSeen[0].agent).toBeUndefined()

      await bridge.disposeAll()
    })
  })

  test("setAgent without a session sets the default so a new conversation's first turn can use none", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = makeMockCtx()
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeFakeProc()
        },
      })

      // No session context (home / new-conversation screen): the choice lands
      // on the manager-wide default instead of a per-session override.
      const st = await bridge.setAgent("None")
      expect(st.agent).toBeNull()
      expect((ctx as any).__store.get("antigravity-acp:agent:v1")).toBe("none")

      // A session created afterwards inherits the default, so its very first
      // turn spawns without `--agent`.
      await bridge.warmSession("ses-new-first")
      await waitFor(() => optionsSeen.length > 0)
      expect(optionsSeen[0].agent).toBeUndefined()

      await bridge.disposeAll()
    })
  })

  test("setAgent rejects an unknown agent and keeps the previous one", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")

      await expect(bridge.setAgent("bogus", "ses-agent-3")).rejects.toThrow(
        /Unknown agent "bogus".*director, reviewer, none/,
      )
      expect(bridge.getState("ses-agent-3").agent).toBe("director")

      await bridge.disposeAll()
    })
  })

  test("setAgent matches available agents case-insensitively and canonicalizes casing", async () => {
    await withFakeAgy(["Director", "Reviewer"], async () => {
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir")
      try {
        const st = await bridge.setAgent("REVIEWER", "ses-agent-ci")
        expect(st.agent).toBe("Reviewer")
        expect(st.availableAgents).toEqual(["Director", "Reviewer"])
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  function makeAgentFakeProc(
    opts: {
      newSessionId?: string
      resumeCalls?: string[]
      newSessionCalls?: { count: number }
      setModels?: string[]
      closeCalls?: string[]
      newSessionGate?: Promise<void>
      onNewSessionStart?: () => void
    } = {},
  ): any {
    const state = { disposed: false, closed: false }
    const fake: any = {
      get disposed() {
        return state.disposed
      },
      get isClosed() {
        return state.closed
      },
      initialize: async () => ({}),
      authenticate: async () => ({}),
      resumeSession: async (params: any) => {
        opts.resumeCalls?.push(params.sessionId)
        return { sessionId: params.sessionId }
      },
      newSession: async () => {
        opts.onNewSessionStart?.()
        if (opts.newSessionGate) await opts.newSessionGate
        if (opts.newSessionCalls) opts.newSessionCalls.count++
        return { sessionId: opts.newSessionId ?? "acp-live" }
      },
      setModel: async (_sid: string, modelId: string) => {
        opts.setModels?.push(modelId)
      },
      setMode: async () => {},
      setConfigOption: async () => {},
      closeSession: async (sid: string) => {
        opts.closeCalls?.push(sid)
      },
      notifyCancel: () => {},
      cancel: async () => {},
      prompt: async () => ({ stopReason: "end_turn" }),
      dispose: async () => {
        state.disposed = true
        state.closed = true
      },
      _state: state,
    }
    return fake
  }

  function turn(bridge: SessionBridgeManager, sessionID: string, text: string, agent?: string) {
    return bridge.createLanguageModel("gemini-4-hydrogen").doStream({
      prompt: [{ role: "user", content: [{ type: "text", text }] }],
      headers: {
        "x-opencode-session-id": sessionID,
        ...(agent === undefined ? {} : { "x-opencode-agent": agent }),
      },
    } as any)
  }

  test("setAgent on a live session drops the acp session so the new agent's toolset applies", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-agent-resume"
      const sessionKey = `antigravity-acp:session:${sessionID}`
      const ctx = makeMockCtx()
      const optionsSeen: any[] = []
      const procs: any[] = []
      const resumeCalls: string[] = []
      const newSessionCalls = { count: 0 }
      const closeCalls: string[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          const proc = makeAgentFakeProc({ resumeCalls, newSessionCalls, closeCalls })
          procs.push(proc)
          return proc
        },
      })
      try {
        await readAllParts((await turn(bridge, sessionID, "hello")).stream)
        const s = (bridge as any).getOrCreateSession(sessionID)
        expect(s.proc).toBe(procs[0])
        expect(newSessionCalls.count).toBe(1)
        const acpId = s.acpSessionId as string
        expect(acpId).toBe("acp-live")
        expect((ctx as any).__store.get(sessionKey).acpSessionId).toBe(acpId)

        await bridge.setAgent("reviewer", sessionID)

        // The old ACP session is closed and its proc disposed. Resuming it
        // would restore the PREVIOUS agent's toolset — agy keeps the agent on
        // the session, so `session/resume` ignores the new `--agent` flag.
        expect(procs[0].disposed).toBe(true)
        expect(closeCalls).toEqual([acpId])
        expect(s.proc).toBeUndefined()
        expect(s.acpSessionId).toBeUndefined()
        expect((ctx as any).__store.get(sessionKey)?.acpSessionId).toBeUndefined()

        await readAllParts((await turn(bridge, sessionID, "next turn")).stream)
        expect(optionsSeen).toHaveLength(2)
        expect(optionsSeen[1].agent).toBe("reviewer")
        expect(procs[1]).toBe(s.proc)
        // A fresh session/new — never a resume of the old agent's session.
        expect(resumeCalls).toEqual([])
        expect(newSessionCalls.count).toBe(2)
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAgent clears lastModelId so setModel is re-applied on the resumed session", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-agent-model"
      const setModels: string[][] = []
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        createProc: () => {
          const models: string[] = []
          setModels.push(models)
          return makeAgentFakeProc({ setModels: models })
        },
      })
      try {
        await readAllParts((await turn(bridge, sessionID, "hello")).stream)
        const s = (bridge as any).getOrCreateSession(sessionID)
        expect(s.lastModelId).toBeTruthy()

        await bridge.setAgent("reviewer", sessionID)
        expect(s.lastModelId).toBeUndefined()

        await readAllParts((await turn(bridge, sessionID, "next turn")).stream)
        expect(setModels[1]).toContain("gemini-4-hydrogen-high")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAgent('none') on a live session starts a fresh session without --agent", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-agent-none-live"
      const optionsSeen: any[] = []
      const procs: any[] = []
      const resumeCalls: string[] = []
      const newSessionCalls = { count: 0 }
      const closeCalls: string[] = []
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          const proc = makeAgentFakeProc({ resumeCalls, newSessionCalls, closeCalls })
          procs.push(proc)
          return proc
        },
      })
      try {
        await bridge.setAgent("reviewer", sessionID)
        await readAllParts((await turn(bridge, sessionID, "hello")).stream)
        expect(optionsSeen[0].agent).toBe("reviewer")
        const s = (bridge as any).getOrCreateSession(sessionID)
        const acpId = s.acpSessionId as string

        await bridge.setAgent("none", sessionID)
        expect(procs[0].disposed).toBe(true)
        expect(closeCalls).toEqual([acpId])
        // Dropped: the next turn must create a new session so agy applies the
        // no-`--agent` (full) toolset instead of resuming the old one.
        expect(s.acpSessionId).toBeUndefined()

        await readAllParts((await turn(bridge, sessionID, "next turn")).stream)
        expect(optionsSeen[1].agent).toBeUndefined()
        expect(procs[1]).toBe(s.proc)
        expect(resumeCalls).toEqual([])
        expect(newSessionCalls.count).toBe(2)
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAgent during an in-flight start invalidates the old-agent start", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-agent-inflight"
      const optionsSeen: any[] = []
      const procs: any[] = []
      let releaseNewSession!: () => void
      const newSessionGate = new Promise<void>((resolve) => {
        releaseNewSession = resolve
      })
      let newSessionStarted!: () => void
      const started = new Promise<void>((resolve) => {
        newSessionStarted = resolve
      })
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          const index = procs.length
          const proc = makeAgentFakeProc({
            newSessionGate: index === 0 ? newSessionGate : undefined,
            onNewSessionStart: index === 0 ? newSessionStarted : undefined,
          })
          procs.push(proc)
          return proc
        },
      })
      try {
        const firstTurn = turn(bridge, sessionID, "hello")
        await started
        expect(optionsSeen[0].agent).toBe("director")

        const switching = bridge.setAgent("reviewer", sessionID)
        // Wait until the restart has invalidated the in-flight start, then let
        // the old start finish so its stale install is rejected.
        await waitFor(
          () => ((bridge as any).sessions.get(sessionID)?.startGeneration ?? 0) >= 1,
        )
        releaseNewSession()
        await switching
        await readAllParts((await firstTurn).stream)

        const s = (bridge as any).getOrCreateSession(sessionID)
        expect(procs[0].disposed).toBe(true)
        expect(optionsSeen).toHaveLength(2)
        expect(optionsSeen[1].agent).toBe("reviewer")
        expect(s.proc).toBe(procs[1])
        expect(procs[1]._state.disposed).toBe(false)
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("rejected setAgent leaves live sessions and procs untouched", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-agent-reject-live"
      const sessionKey = `antigravity-acp:session:${sessionID}`
      const ctx = makeMockCtx()
      const procs: any[] = []
      const closeCalls: string[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: () => {
          const proc = makeAgentFakeProc({ closeCalls })
          procs.push(proc)
          return proc
        },
      })
      try {
        await readAllParts((await turn(bridge, sessionID, "hello")).stream)
        const s = (bridge as any).getOrCreateSession(sessionID)
        const acpId = s.acpSessionId as string
        const stored = (ctx as any).__store.get(sessionKey)

        await expect(bridge.setAgent("bogus", sessionID)).rejects.toThrow(/Unknown agent "bogus"/)

        expect(procs[0].disposed).toBe(false)
        expect(closeCalls).toEqual([])
        expect(s.proc).toBe(procs[0])
        expect(s.acpSessionId).toBe(acpId)
        expect((ctx as any).__store.get(sessionKey)).toBe(stored)
        expect(bridge.getState(sessionID).agent).toBe("director")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAccount refreshes agents and passes the account to model discovery", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const discoveryCalls: Array<{ cwd: string; account?: string }> = []
      let resolveDiscovery!: () => void
      const discovered = new Promise<void>((resolve) => {
        resolveDiscovery = resolve
      })
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        discoverModels: async (cwd, account) => {
          discoveryCalls.push({ cwd, account })
          resolveDiscovery()
          return [...FALLBACK_MODELS]
        },
      })
      try {
        ;(bridge as any).defaultAgent = "reviewer"
        const st = await bridge.setAccount("0", "ses-account-1")
        expect(st.account).toBe(getMainUsername())
        expect(st.availableAgents).toEqual(["director", "reviewer"])
        // Still valid for this account: kept, canonicalized by listAgents.
        expect(st.agent).toBe("reviewer")
        await discovered
        expect(discoveryCalls[0].cwd).toBe("/tmp/acp-test-dir")
        expect(discoveryCalls[0].account).toBe(getMainUsername())
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAccount resets an agent the new account does not offer", async () => {
    await withFakeAgy(["director"], async () => {
      const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
        discoverModels: async () => [...FALLBACK_MODELS],
      })
      try {
        ;(bridge as any).defaultAgent = "reviewer"
        const st = await bridge.setAccount("0", "ses-account-2")
        expect(st.availableAgents).toEqual(["director"])
        expect(st.agent).toBe("director")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("setAccount persists the reconciled agent so a reload cannot restore an invalid one", async () => {
    await withFakeAgy(["director"], async () => {
      const ctx = makeMockCtx({ "antigravity-acp:agent:v1": "reviewer" })
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        discoverModels: async () => [...FALLBACK_MODELS],
      })
      try {
        ;(bridge as any).defaultAgent = "reviewer"
        const st = await bridge.setAccount("0", "ses-account-persist")
        expect(st.agent).toBe("director")
        expect((ctx as any).__store.get("antigravity-acp:agent:v1")).toBe("director")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("loadSavedAccount falls back to main when the persisted account no longer exists", async () => {
    const ctx = makeMockCtx({ "antigravity-acp:account:v1": "no_such_agy_account_zz" })
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
    try {
      expect(await bridge.loadSavedAccount()).toBe(getMainUsername())
    } finally {
      await bridge.disposeAll()
    }
  })

  test("refreshModels never joins an in-flight discovery started for another account", async () => {
    resetSharedCatalogForTests()
    const calls: string[] = []
    let releaseMain!: () => void
    let releaseSecond!: () => void
    const bridge = new SessionBridgeManager(makeMockCtx(), "/tmp/acp-test-dir", undefined, {
      discoverModels: async (_cwd, account) => {
        calls.push(account ?? "main")
        if (calls.length === 1) {
          await new Promise<void>((resolve) => {
            releaseMain = resolve
          })
        } else {
          await new Promise<void>((resolve) => {
            releaseSecond = resolve
          })
        }
        return [...FALLBACK_MODELS]
      },
    })
    try {
      const first = bridge.refreshModels({ force: true })
      await waitFor(() => calls.length === 1)
      // Simulate setAccount(): a forced refresh for a different account must
      // start its own discovery instead of awaiting the previous account's.
      ;(bridge as any).activeAccount = "agy2"
      const second = bridge.refreshModels({ force: true })
      await waitFor(() => calls.length === 2)
      expect(calls[1]).toBe("agy2")
      releaseSecond!()
      await second
      releaseMain!()
      await first
    } finally {
      releaseMain?.()
      releaseSecond?.()
      resetSharedCatalogForTests()
      await bridge.disposeAll()
    }
  })

  function ctxWithSessionInfos(infos: Record<string, any>) {
    const ctx = makeMockCtx()
    ;(ctx as any).session.get = (input: any) =>
      Effect.succeed(
        infos[input?.sessionID] ?? { location: { directory: "/tmp/acp-test-dir" } },
      )
    return ctx
  }

  test("native child sessions use no --agent for built-in OpenCode agents", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = ctxWithSessionInfos({
        "ses-child-general": {
          location: { directory: "/tmp/acp-test-dir" },
          parentID: "ses-root",
          agent: "general",
        },
        "ses-child-explore": {
          location: { directory: "/tmp/acp-test-dir" },
          parentID: "ses-root",
          agent: "explore",
        },
      })
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeAgentFakeProc()
        },
      })
      try {
        // Before any turn, hydration already knows this is a child session, so
        // the reported agent is "none" — not the root director default.
        expect((await bridge.getStateHydrated("ses-child-general")).agent).toBeNull()
        await readAllParts((await turn(bridge, "ses-child-general", "hi", "general")).stream)
        await readAllParts((await turn(bridge, "ses-child-explore", "hi", "explore")).stream)
        expect(optionsSeen).toHaveLength(2)
        // A child session must NEVER inherit the manager's director default:
        // "general"/"explore" mean agy runs without `--agent`.
        expect(optionsSeen[0].agent).toBeUndefined()
        expect(optionsSeen[1].agent).toBeUndefined()
        expect(bridge.getState("ses-child-general").agent).toBeNull()
        expect(await bridge.getStateHydrated("ses-child-explore")).toMatchObject({
          agent: null,
        })
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("native child sessions map `agy-<name>` to the agy agent before the first spawn", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = ctxWithSessionInfos({
        "ses-child-director": {
          location: { directory: "/tmp/acp-test-dir" },
          parentID: "ses-root",
          agent: "general",
        },
      })
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeAgentFakeProc()
        },
      })
      try {
        await readAllParts(
          (await turn(bridge, "ses-child-director", "hi", "agy-director")).stream,
        )
        expect(optionsSeen).toHaveLength(1)
        expect(optionsSeen[0].agent).toBe("director")
        expect(bridge.getState("ses-child-director").agent).toBe("director")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("root sessions keep the manager default when the OpenCode agent is built-in", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = ctxWithSessionInfos({
        "ses-root-general": {
          location: { directory: "/tmp/acp-test-dir" },
          agent: "build",
        },
      })
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeAgentFakeProc()
        },
      })
      try {
        await readAllParts((await turn(bridge, "ses-root-general", "hi", "build")).stream)
        expect(optionsSeen).toHaveLength(1)
        expect(optionsSeen[0].agent).toBe("director")
        expect(bridge.getState("ses-root-general").agent).toBe("director")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("explicit setAgent beats the mapped OpenCode agy agent", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const ctx = ctxWithSessionInfos({
        "ses-child-explicit": {
          location: { directory: "/tmp/acp-test-dir" },
          parentID: "ses-root",
          agent: "general",
        },
      })
      const optionsSeen: any[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          return makeAgentFakeProc()
        },
      })
      try {
        await bridge.setAgent("reviewer", "ses-child-explicit")
        await readAllParts(
          (await turn(bridge, "ses-child-explicit", "hi", "agy-director")).stream,
        )
        expect(optionsSeen).toHaveLength(1)
        expect(optionsSeen[0].agent).toBe("reviewer")
        expect(bridge.getState("ses-child-explicit").agent).toBe("reviewer")
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("switching to another agy-<name> resets the live session; unrelated OpenCode agents do not", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      const sessionID = "ses-child-switch"
      const ctx = ctxWithSessionInfos({
        [sessionID]: {
          location: { directory: "/tmp/acp-test-dir" },
          parentID: "ses-root",
          agent: "general",
        },
      })
      const optionsSeen: any[] = []
      const procs: any[] = []
      const closeCalls: string[] = []
      const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
        createProc: (options) => {
          optionsSeen.push(options)
          const proc = makeAgentFakeProc({ closeCalls })
          procs.push(proc)
          return proc
        },
      })
      try {
        await readAllParts((await turn(bridge, sessionID, "first", "general")).stream)
        expect(optionsSeen).toHaveLength(1)
        expect(optionsSeen[0].agent).toBeUndefined()

        // general -> explore: both resolve to "none". The live session and its
        // proc must survive untouched.
        await readAllParts((await turn(bridge, sessionID, "second", "explore")).stream)
        expect(optionsSeen).toHaveLength(1)
        expect(procs[0].disposed).toBe(false)
        expect(closeCalls).toEqual([])

        // explore -> agy-director: the effective agy agent changes, so the
        // session restarts exactly like the setAgent RPC does.
        await readAllParts((await turn(bridge, sessionID, "third", "agy-director")).stream)
        expect(procs[0].disposed).toBe(true)
        expect(closeCalls).toEqual(["acp-live"])
        expect(optionsSeen).toHaveLength(2)
        expect(optionsSeen[1].agent).toBe("director")

        // Same effective agent again: no further reset.
        await readAllParts((await turn(bridge, sessionID, "fourth", "agy-director")).stream)
        expect(optionsSeen).toHaveLength(2)
        expect(procs[1].disposed).toBe(false)
      } finally {
        await bridge.disposeAll()
      }
    })
  })

  test("ctx.agent.transform registers agy-<name> subagents and leaves other agents alone", async () => {
    await withFakeAgy(["director", "reviewer"], async () => {
      resetSharedCatalogForTests()
      const store = new Map<string, unknown>([
        [
          "antigravity-acp:model-catalog:v1",
          { version: 1, updatedAt: Date.now(), models: [...FALLBACK_MODELS] },
        ],
      ])
      let agentTransform: ((editor: any) => void) | undefined
      const registration = Effect.succeed({ dispose: Effect.void })
      const ctx: any = {
        location: { directory: "/tmp/acp-test-dir" },
        storage: {
          get: (k: string) => Effect.succeed(store.get(k)),
          set: (k: string, v: unknown) => Effect.sync(() => void store.set(k, v)),
          remove: (k: string) => Effect.sync(() => void store.delete(k)),
        },
        session: {
          get: () => Effect.succeed({ location: { directory: "/tmp/acp-test-dir" } }),
          hook: () => registration,
        },
        provider: { transform: () => registration, reload: () => Effect.void },
        aisdk: { hook: () => registration },
        agent: {
          transform: (cb: (editor: any) => void) => {
            agentTransform = cb
            return registration
          },
          reload: () => Effect.void,
        },
        rpc: {
          register: () =>
            Effect.succeed({ events: { emit: () => Effect.void } }),
        },
        event: { subscribe: () => Stream.empty },
      }

      try {
        await Effect.runPromise(Effect.scoped(acpPlugin.effect(ctx)))
        expect(typeof agentTransform).toBe("function")

        // Mirror the real Agent editor: `update` creates a default agent when
        // the id does not exist yet, then applies the mutation.
        const agents = new Map<string, any>()
        const editor = {
          list: () => [...agents.values()],
          get: (id: string) => agents.get(id),
          default: () => {},
          update: (id: string, mutate: (agent: any) => void) => {
            let agent = agents.get(id)
            if (!agent) {
              agent = {
                id,
                name: id,
                description: "",
                mode: "primary",
                hidden: false,
                permissions: [],
                request: { settings: {}, headers: {}, body: {} },
              }
              agents.set(id, agent)
            }
            mutate(agent)
            agent.id = id
          },
          remove: (id: string) => agents.delete(id),
        }
        agentTransform!(editor)

        expect(agents.get("agy-director")).toMatchObject({
          name: "agy-director",
          mode: "subagent",
          hidden: false,
        })
        expect(agents.get("agy-reviewer")).toMatchObject({
          name: "agy-reviewer",
          mode: "subagent",
        })
        const director = agents.get("agy-director")
        expect(typeof director.description).toBe("string")
        expect(director.description).toContain("agy --agent director")
        // Non-agy agents are never created or modified by this transform.
        expect(agents.has("build")).toBe(false)
        expect(agents.has("general")).toBe(false)
      } finally {
        resetSharedCatalogForTests()
      }
    })
  })
})

describe("relayed oc catalog shadowing", () => {
  test("command execution is left to agy's own run_command", () => {
    // Bridging OpenCode's shell as well would give an agent two competing
    // execution paths; agents without a shell must be fixed by switching agent.
    expect(isShadowedToolName("shell")).toBe(true)
    expect(isShadowedToolName("bash")).toBe(true)
  })

  test("file/browse tools agy provides natively stay shadowed", () => {
    expect(isShadowedToolName("read")).toBe(true)
    expect(isShadowedToolName("write")).toBe(true)
    expect(isShadowedToolName("edit")).toBe(true)
    expect(isShadowedToolName("grep")).toBe(true)
    expect(isShadowedToolName("glob")).toBe(true)
  })

  test("agy-native search MCPs and the bridged question tool stay shadowed", () => {
    expect(isShadowedToolName("question")).toBe(true)
    expect(isShadowedToolName("searxng_web_search")).toBe(true)
    expect(isShadowedToolName("crawl4ai_md")).toBe(true)
    // Native OpenCode subagents are how agy spawns `agy-<name>` children, so
    // the `subagent` tool must be relayed, not shadowed.
    expect(isShadowedToolName("subagent")).toBe(false)
    expect(isShadowedToolName("execute")).toBe(false)
  })
})

describe("relayed oc call detection (call_mcp_tool deadlock guard)", () => {
  test("direct mcp_oc_ names are relayed", () => {
    expect(isRelayedOcCall("mcp_oc_execute", undefined, undefined)).toBe(true)
    expect(isRelayedOcCall("mcp_oc_spawn", {}, undefined)).toBe(true)
  })

  test("agy's lazy wrapper targeting oc is relayed", () => {
    expect(
      isRelayedOcCall("call_mcp_tool", { ServerName: "oc", ToolName: "execute" }, undefined),
    ).toBe(true)
    expect(
      isRelayedOcCall("call_mcp_tool", { serverName: "oc", toolName: "subagent" }, undefined),
    ).toBe(true)
    expect(isRelayedOcCall("call_mcp_tool", { server: "oc" }, undefined)).toBe(true)
  })

  test("wrapper updates without structured input fall back to the title", () => {
    expect(
      isRelayedOcCall("call_mcp_tool", undefined, "call_mcp_tool [ServerName=oc, ToolName=execute]"),
    ).toBe(true)
    expect(
      isRelayedOcCall("call_mcp_tool", undefined, "call_mcp_tool [ServerName=searxng, ToolName=search]"),
    ).toBe(false)
  })

  test("an unresolved wrapper target stays relayed so it never blocks the flush", () => {
    expect(isRelayedOcCall("call_mcp_tool", '{"ServerName":"oc"}', undefined)).toBe(true)
  })

  test("agy's own native tools are not relayed", () => {
    expect(isRelayedOcCall("read_file", { path: "/tmp/x" }, "read_file")).toBe(false)
    expect(isRelayedOcCall("acp_read_file", undefined, undefined)).toBe(false)
  })
})

describe("slash command shell output", () => {
  test("single-line output uses echo with POSIX quoting", () => {
    expect(buildShellEchoCommand("Current agent: director")).toBe("echo 'Current agent: director'")
    expect(buildShellEchoCommand("it's")).toBe("echo 'it'\\''s'")
  })

  test("multi-line output uses printf with one quoted argument per line", () => {
    expect(buildShellEchoCommand("a\nb")).toBe("printf '%s\\n' 'a' 'b'")
  })

  test("shellQuote escapes embedded single quotes", () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'")
  })
})

describe("SessionBridgeManager.getStateHydrated", () => {
  test("restores the persisted record before reporting state", async () => {
    const ctx = makeMockCtx({
      "antigravity-acp:session:ses-hydrate": { acpSessionId: "acp-persisted", agent: null },
    })
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")

    // Without hydration the session is unknown and the persisted id is absent.
    expect(bridge.getState("ses-hydrate").acpSessionId).toBeNull()

    const hydrated = await bridge.getStateHydrated("ses-hydrate")
    expect(hydrated.acpSessionId).toBe("acp-persisted")
    expect(hydrated.agent).toBeNull()

    await bridge.disposeAll()
  })

  test("is a no-op for an empty session id", async () => {
    const ctx = makeMockCtx()
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir")
    const state = await bridge.getStateHydrated("")
    expect(state.sessionID).toBe("")
    await bridge.disposeAll()
  })
})

describe("tui formatAcpStatusLine & paletteOf", () => {
  const baseState = (overrides: Record<string, unknown> = {}): any => ({
    sessionID: "ses-tui",
    mode: "auto",
    codeModeEnabled: true,
    account: "ithea",
    availableAccounts: ["ithea"],
    agent: "director",
    availableAgents: ["director"],
    starting: false,
    acpSessionId: "acp-1",
    connected: true,
    busy: false,
    modelCount: 9,
    relayedToolCount: 0,
    lastError: null,
    cooldownUntil: null,
    ...overrides,
  })

  test("null state renders the placeholder", () => {
    expect(formatAcpStatusLine(null)).toBe("ACP · agent: …")
  })

  test("connected state lists agent and mode label", () => {
    expect(formatAcpStatusLine(baseState())).toBe("ACP · agent: director · Auto · Connected")
  })

  test("maps the default mode to its display label", () => {
    expect(formatAcpStatusLine(baseState({ mode: "default" }))).toContain("Ask")
    expect(formatAcpStatusLine(baseState({ mode: "plan" }))).toContain("Plan")
    expect(formatAcpStatusLine(baseState({ mode: "accept-edits" }))).toContain("Accept edits")
  })

  test("falls back to 'none' for a missing agent", () => {
    expect(formatAcpStatusLine(baseState({ agent: null }))).toContain("ACP · agent: none ·")
  })

  test("prioritizes busy/starting/cooldown/error/standby", () => {
    const now = 1_000_000
    expect(formatAcpStatusLine(baseState({ busy: true }), now)).toContain("· Running")
    expect(formatAcpStatusLine(baseState({ starting: true }), now)).toContain("· Starting...")
    expect(
      formatAcpStatusLine(baseState({ connected: false, cooldownUntil: now + 500 }), now),
    ).toContain("· Cooldown")
    expect(formatAcpStatusLine(baseState({ connected: false, lastError: "boom" }), now)).toContain(
      "· Error",
    )
    expect(formatAcpStatusLine(baseState({ connected: false }), now)).toContain("· Standby")
  })

  test("paletteOf resolves dark/light variant colors", () => {
    const theme = {
      text: { dark: "#101010", light: "#f0f0f0" },
      textMuted: { dark: "#404040", light: "#b0b0b0" },
    }
    expect(paletteOf(theme, "dark").text).toBe("#101010")
    expect(paletteOf(theme, "light").text).toBe("#f0f0f0")
    expect(paletteOf(theme, "dark").textMuted).toBe("#404040")
  })

  test("paletteOf resolves the host API shape (colors under .current)", () => {
    const theme = {
      current: {
        text: { base: "#abcdef", muted: "#123456" },
      },
    }
    expect(paletteOf(theme, "dark").text).toBe("#abcdef")
    expect(paletteOf(theme, "dark").textMuted).toBe("#123456")
  })

  test("paletteOf accepts RGBA-like color objects", () => {
    const theme = { current: { text: { r: 1, g: 2, b: 3 } } }
    const pal = paletteOf(theme, "dark")
    expect(pal.text).toEqual({ r: 1, g: 2, b: 3 })
  })
})

describe("agy usage parsing & sidebar quota formatting", () => {
  const TSV = [
    "Gemini Models\tWeekly Limit Remaining\t63%\t2026-12-22T13:22:26Z",
    "Gemini Models\tFive Hour Limit Remaining\t90%\t2026-12-19T12:16:32Z",
    "Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-22T13:50:44Z",
    "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\t",
  ].join("\n")

  const STRUCTURED = JSON.stringify({
    status: "SUCCESS",
    response: TSV,
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            description: "Gemini group",
            buckets: [
              {
                id: "gemini-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remaining_fraction: 0.6305,
                reset_time: "2026-12-22T13:22:26Z",
              },
              {
                id: "gemini-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                remaining_fraction: 0.899,
                reset_time: "2026-12-19T12:16:32Z",
              },
            ],
          },
          {
            name: "Claude and GPT models",
            description: "Claude/GPT group",
            buckets: [
              {
                id: "3p-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remaining_fraction: 0,
                reset_time: "2026-12-22T13:50:44Z",
              },
              {
                id: "3p-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                disabled: true,
                remaining_fraction: 0,
              },
            ],
          },
        ],
      },
    },
  })

  test("parses structured command.data.groups", () => {
    const snap = parseAgyUsageJson(STRUCTURED)
    expect(snap).not.toBeNull()
    expect(snap!.groups.map((g) => g.name)).toEqual(["Gemini Models", "Claude and GPT models"])
    const gemini = snap!.groups[0].buckets
    expect(gemini.map((b) => b.window)).toEqual(["weekly", "5h"])
    expect(gemini[0].remainingFraction).toBeCloseTo(0.6305)
    expect(gemini[0].resetTime).toBe("2026-12-22T13:22:26Z")
    expect(gemini[0].disabled).toBe(false)
    const claude5h = snap!.groups[1].buckets[1]
    expect(claude5h.disabled).toBe(true)
    expect(claude5h.resetTime).toBeNull()
  })

  test("accepts a top-level groups array", () => {
    const raw = JSON.stringify({
      groups: [
        {
          name: "Gemini Models",
          buckets: [{ id: "gemini-weekly", remaining_fraction: 0.5 }],
        },
      ],
    })
    const snap = parseAgyUsageJson(raw)
    expect(snap?.groups[0].buckets[0].window).toBe("weekly")
    expect(snap?.groups[0].buckets[0].remainingFraction).toBe(0.5)
  })

  test("derives the window from the bucket id when JSON omits it", () => {
    const raw = JSON.stringify({
      groups: [
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-5h", remaining_fraction: 0.25 },
            { id: "3p-weekly", remaining_fraction: 0.75 },
          ],
        },
      ],
    })
    const buckets = parseAgyUsageJson(raw)!.groups[0].buckets
    expect(buckets[0].window).toBe("5h")
    expect(buckets[1].window).toBe("weekly")
  })

  test("falls back to the tab-separated response text", () => {
    const raw = JSON.stringify({ status: "SUCCESS", response: TSV })
    const snap = parseAgyUsageJson(raw)
    expect(snap!.groups.map((g) => g.name)).toEqual(["Gemini Models", "Claude and GPT models"])
    const gemini = snap!.groups[0].buckets
    expect(gemini[0].window).toBe("weekly")
    expect(gemini[0].remainingFraction).toBeCloseTo(0.63)
    expect(gemini[1].window).toBe("5h")
    expect(gemini[1].remainingFraction).toBeCloseTo(0.9)
    const claude = snap!.groups[1].buckets
    expect(claude[1].disabled).toBe(true)
  })

  test("clamps out-of-range fractions and rejects malformed payloads", () => {
    const raw = JSON.stringify({
      groups: [{ name: "G", buckets: [{ id: "g-weekly", remaining_fraction: 1.7 }] }],
    })
    expect(parseAgyUsageJson(raw)!.groups[0].buckets[0].remainingFraction).toBe(1)
    expect(parseAgyUsageJson("not json")).toBeNull()
    expect(parseAgyUsageJson("{}")).toBeNull()
    expect(parseAgyUsageJson(JSON.stringify({ status: "SUCCESS", response: "" }))).toBeNull()
  })

  test("usageGroupForModel picks the pool matching the selected model", () => {
    const snap = parseAgyUsageJson(STRUCTURED)!
    expect(usageGroupForModel(snap.groups, "gemini-4-hydrogen-high")?.name).toBe("Gemini Models")
    expect(usageGroupForModel(snap.groups, "gemini-pro-orchestrator-neon")?.name).toBe("Gemini Models")
    expect(usageGroupForModel(snap.groups, "claude-opus-5-5")?.name).toBe("Claude and GPT models")
    expect(usageGroupForModel(snap.groups, "gpt-oss-120b")?.name).toBe("Claude and GPT models")
    // Unknown pools still show something useful instead of an empty block.
    expect(usageGroupForModel(snap.groups, "future-model")?.name).toBe("Gemini Models")
    expect(usageGroupForModel([], "gemini-4")).toBeUndefined()
  })

  test("shortUsageGroupName compacts agy group names", () => {
    expect(shortUsageGroupName("Gemini Models")).toBe("Gemini")
    expect(shortUsageGroupName("Claude and GPT models")).toBe("Claude/GPT")
    expect(shortUsageGroupName("Something")).toBe("Something")
  })

  test("formatUsageLine shows remaining percent and reset time", () => {
    const bucket = {
      id: "gemini-weekly",
      window: "weekly",
      remainingFraction: 0.6305,
      resetTime: "2026-12-22T13:22:26Z",
      disabled: false,
    }
    const line = formatUsageLine("Gemini Models", bucket)
    expect(line).toMatch(/^Gemini weekly 63% left · reset \d{4}-\d{2}-\d{2} \d{2}:\d{2}$|^Gemini weekly 63% left · reset \d{2}-\d{2} \d{2}:\d{2}$/)
    expect(formatUsageLine("Claude and GPT models", bucket)).toContain("Claude/GPT weekly 63% left · reset ")
  })

  test("formatUsageLine renders disabled windows without a percentage", () => {
    const line = formatUsageLine(
      "Claude and GPT models",
      { id: "3p-5h", window: "5h", remainingFraction: 0, resetTime: null, disabled: true },
    )
    expect(line).toBe("Claude/GPT 5h · disabled")
  })

  test("formatUsageResetAt renders local time and tolerates missing data", () => {
    expect(formatUsageResetAt(null)).toBeNull()
    expect(formatUsageResetAt("not-a-date")).toBeNull()
    const now = Date.parse("2026-12-19T00:00:00Z")
    expect(formatUsageResetAt("2026-12-22T13:22:26Z", now)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
    // A reset in a different calendar year carries the year for clarity.
    const yearEnd = Date.parse("2026-12-31T00:00:00Z")
    expect(formatUsageResetAt("2027-01-03T09:00:00Z", yearEnd)).toMatch(/^2027-\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  test("bridge getUsage caches reads and dedupes concurrent fetches", async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const snapshot = {
      fetchedAt: 111,
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remainingFraction: 0.5,
              resetTime: null,
              disabled: false,
            },
          ],
        },
      ],
    }
    const ctx = makeMockCtx()
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      readUsage: async () => {
        calls += 1
        await gate
        return snapshot
      },
    })
    const a = bridge.getUsage()
    const b = bridge.getUsage()
    release()
    const [first, second] = await Promise.all([a, b])
    expect(calls).toBe(1)
    expect(first.groups.length).toBe(1)
    expect(second.groups.length).toBe(1)
    // Passive and forced reads inside the refresh floor reuse the cache.
    await bridge.getUsage()
    await bridge.getUsage({ force: true })
    expect(calls).toBe(1)
    await bridge.disposeAll()
  })

  test("bridge getUsage returns an empty snapshot when the fetch fails", async () => {
    const ctx = makeMockCtx()
    const bridge = new SessionBridgeManager(ctx, "/tmp/acp-test-dir", undefined, {
      readUsage: async () => null,
    })
    const snap = await bridge.getUsage()
    expect(snap).toEqual({ fetchedAt: 0, groups: [] })
    await bridge.disposeAll()
  })
})
