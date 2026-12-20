import { Plugin } from "@opencode/plugin/effect"
import { Effect, Stream } from "effect"
import type { AcpDiscoveredModel } from "./acp-client.js"
import {
  ACP_PROVIDER_ID,
  sanitizeForAcpModel,
  sanitizeForNonAcpModel,
} from "./history-sanitizer.js"
import { AcpRpc } from "./rpc.js"
import { SessionBridgeManager } from "./session-bridge.js"

/**
 * Official USD-per-1M-token list pricing for Antigravity models, in OpenCode v2
 * `cost` array format. Sources: Google Vertex AI Gemini pricing
 * (cloud.google.com/vertex-ai/generative-ai/pricing), Anthropic Claude pricing
 * (via models.dev `anthropic` catalog), and Devin's published GPT-OSS 120B rate.
 * Internal `gemini-pro-orchestrator-*` routes bill at Gemini Pro list pricing.
 */
const ACP_MODEL_COSTS: Readonly<Record<string, readonly unknown[]>> = {
  "gemini-4-neon": [{ input: 3, output: 15, cache: { read: 0.15, write: 0 } }],
  "gemini-4-argon": [{ input: 4, output: 20, cache: { read: 0.2, write: 0 } }],
  "gemini-4-carbon": [{ input: 4, output: 20, cache: { read: 0.2, write: 0 } }],
  "gemini-4-hydrogen": [{ input: 1.5, output: 7.5, cache: { read: 0.075, write: 0 } }],
  "gemini-3.8-flash": [{ input: 1.5, output: 7.5, cache: { read: 0.15, write: 0 } }],
  "gemini-pro-orchestrator-neon": [
    { input: 2, output: 12, cache: { read: 0.2, write: 0 } },
    {
      tier: { type: "context", size: 200000 },
      input: 4,
      output: 18,
      cache: { read: 0.4, write: 0 },
    },
  ],
  "gemini-pro-orchestrator-g1-pro": [
    { input: 2, output: 12, cache: { read: 0.2, write: 0 } },
    {
      tier: { type: "context", size: 200000 },
      input: 4,
      output: 18,
      cache: { read: 0.4, write: 0 },
    },
  ],
  "claude-opus-5-5": [{ input: 4, output: 20, cache: { read: 0.2, write: 5 } }],
  "claude-sonnet-5-5": [{ input: 2, output: 10, cache: { read: 0.1, write: 2.5 } }],
  "gpt-oss-120b-medium": [{ input: 0.15, output: 0.6, cache: { read: 0.07, write: 0 } }],
}

export function modelCostFor(id: string): readonly unknown[] {
  const exact = ACP_MODEL_COSTS[id]
  if (exact) return exact
  // Allow suffixed ids (e.g. "claude-opus-5-5-high") to fall back to the base.
  const base = Object.keys(ACP_MODEL_COSTS)
    .filter((key) => id.startsWith(`${key}-`))
    .sort((a, b) => b.length - a.length)[0]
  return base ? ACP_MODEL_COSTS[base]! : []
}

export function buildModelEntries(models: readonly AcpDiscoveredModel[], bridgeGeneration: string): any[] {
  return models.map((m) => ({
    id: m.id,
    modelID: m.id,
    providerID: ACP_PROVIDER_ID,
    type: "chat",
    family: m.family ?? m.id,
    name: m.name,
    package: "aisdk:antigravity-acp",
    // Per-bridge-generation marker. OpenCode caches LanguageModelV3 objects
    // keyed by {providerID, id, modelID, package, settings, headers, body,
    // limit} and never evicts on plugin reload, so a reloaded plugin would
    // otherwise keep resolving to the disposed bridge's stale LM. Bumping this
    // inert settings field forces a cache miss so turns resolve to the live
    // bridge. Ignored semantically (our sdk/language hooks override everything).
    settings: { antigravityBridgeGeneration: bridgeGeneration },
    capabilities: {
      tools: true,
      input: ["text", "image"],
      output: ["text"],
    },
    variants: m.variants.map((v) => ({ id: v.id })),
    time: { released: 0 },
    cost: modelCostFor(m.family ?? m.id),
    status: "active",
    enabled: true,
    limit: {
      context: 1048576,
      output: 65536,
    },
  }))
}

/**
 * Registers every discovered `agy agent` as a native OpenCode subagent named
 * `agy-<name>`. The native `subagent` tool then runs the child on the parent's
 * `antigravity-acp/*` model with the matching `agy --agent <name>` selection,
 * without `opencode-extended-subagent` having to call `setAgent` first.
 *
 * Only `agy-`-prefixed ids are touched, so user/built-in OpenCode agents are
 * never overwritten. `editor.update` creates the agent when it does not exist.
 */
export function registerAgySubagents(
  editor: { update: (id: string, update: (agent: any) => void) => void },
  agentNames: readonly string[],
): void {
  const seen = new Set<string>()
  for (const raw of agentNames) {
    const name = typeof raw === "string" ? raw.trim() : ""
    if (!name) continue
    const id = `agy-${name}`
    const key = id.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    editor.update(id, (agent) => {
      agent.name = id
      agent.description = `Antigravity agy agent "${name}" — runs \`agy --agent ${name}\` on antigravity-acp/* models.`
      agent.mode = "subagent"
      agent.hidden = false
    })
  }
}

function summarizeTitleFromMessages(messages: readonly any[]): string | undefined {
  for (const msg of messages) {
    if (msg?.role !== "user" || !Array.isArray(msg.content)) continue
    const text = msg.content
      .filter((p: any) => p?.type === "text" && typeof p.text === "string")
      .map((p: any) => p.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
    if (!text) continue
    return text.length > 60 ? `${text.slice(0, 57)}...` : text
  }
  return undefined
}

export default Plugin.define({
  id: ACP_PROVIDER_ID,
  effect: (ctx) =>
    Effect.gen(function* () {
      const bridgeGeneration = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      let emitStateUpdated: ((sessionID: string) => void) | undefined
      const bridge = new SessionBridgeManager(ctx, ctx.location.directory, (sessionID) => emitStateUpdated?.(sessionID), {
        onCatalogChanged: () => {
          Effect.runFork(ctx.provider.reload().pipe(Effect.catch(() => Effect.void)))
        },
        // `agy agent` discovery is lazy/refreshable (account switch, RPC list):
        // re-run transforms so `agy-<name>` subagents track the real list.
        onAgentsChanged: () => {
          Effect.runFork(ctx.agent.reload().pipe(Effect.catch(() => Effect.void)))
        },
      })

      yield* Effect.addFinalizer(() => Effect.promise(() => bridge.disposeAll()))

      const cacheStatus = yield* Effect.promise(() => bridge.loadCachedModels())
      yield* Effect.promise(() => bridge.loadSavedAccount())
      yield* Effect.promise(() => bridge.loadSavedAgent())

      // Native OpenCode subagents: one `agy-<name>` agent per discovered
      // `agy agent`, so `subagent(agent: "agy-director")` on an
      // antigravity-acp/* model resolves to `agy --agent director` with no
      // out-of-band setAgent call. The transform reruns on agent discovery
      // changes (see onAgentsChanged above).
      yield* ctx.agent.transform((editor) => {
        registerAgySubagents(editor, bridge.getAvailableAgents())
      })

      yield* ctx.provider.transform((editor) => {
        if (editor.get(ACP_PROVIDER_ID as any)) {
          editor.remove(ACP_PROVIDER_ID as any)
        }
        editor.add({
          info: {
            id: ACP_PROVIDER_ID as any,
            name: "Antigravity (ACP)",
            activation: "enabled",
            package: "aisdk:antigravity-acp",
          } as any,
          models: buildModelEntries(bridge.getModels(), bridgeGeneration) as any,
        })
      })

      // Both sdk and language AISDK hooks are required when using "aisdk:antigravity-acp"
      yield* ctx.aisdk.hook(
        "sdk",
        (input) =>
          Effect.sync(() => {
            input.sdk = {
              languageModel: (id: string) => bridge.createLanguageModel(id),
            }
          }),
        { providerID: ACP_PROVIDER_ID as any },
      )

      yield* ctx.aisdk.hook(
        "language",
        (input) =>
          Effect.sync(() => {
            const id = String(input.model.modelID ?? input.model.id)
            input.language = bridge.createLanguageModel(id)
          }),
        { providerID: ACP_PROVIDER_ID as any },
      )

      // Thin ACP: zero outer-harness prompt injection. Snapshot the live tool
      // catalog for the Code Mode MCP relay (default), then always clear outer
      // system instructions. `input.tools` is preserved in Code Mode so
      // `mcp_oc_*` round-trips are permitted, cleared (`{}`) in Pure ACP
      // opt-out (schemas are never injected either way).
      yield* ctx.session.hook("context", (input) =>
        Effect.sync(() => {
          if (input.model.providerID === ACP_PROVIDER_ID) {
            sanitizeForAcpModel(input.messages as any[])
            bridge.updateContextSnapshot(input.sessionID, {
              systemText: "",
              agent: input.agent,
              tools: input.tools,
            })
            input.system = []
            // Only clear OpenCode's request tool allowlist in Pure ACP mode;
            // when + Code Mode is enabled, OpenCode needs `input.tools` intact
            // so `mcp_oc_*` tool-call round-trips (e.g. `execute`) are permitted
            // (our `doStream` ignores `options.tools` and never injects schemas).
            // Pure ACP still keeps `question` so agy's ask_question can be answered.
            if (!bridge.getState(input.sessionID).codeModeEnabled) {
              const question = input.tools.question
              input.tools = question ? { question } : {}
            }
          } else {
            sanitizeForNonAcpModel(input.messages as any[])
          }
        }),
      )

      // Pass exact sessionID, request kind, and selected variant into LanguageModelV3.doStream via headers
      yield* ctx.session.hook(
        "model.request",
        (input) =>
          Effect.sync(() => {
            input.headers["x-opencode-session-id"] = input.sessionID
            input.headers["x-opencode-request-kind"] = input.kind
            input.headers["x-opencode-agent"] = input.agent
            input.headers["x-opencode-variant"] = input.model.variant ?? ""
          }),
        { providerID: ACP_PROVIDER_ID as any },
      )

      // Avoid burning an ACP session/turn just to auto-title new threads
      yield* ctx.session.hook(
        "title",
        (input) =>
          Effect.sync(() => {
            if (input.result) return
            const derived = summarizeTitleFromMessages(input.messages as any[])
            if (derived) input.result = derived
          }),
        { providerID: ACP_PROVIDER_ID as any },
      )

      const rpcReg = yield* ctx.rpc.register(AcpRpc, {
        getState: (input) => {
          const { sessionID } = input as { sessionID: string }
          return Effect.promise(() => bridge.getStateHydrated(sessionID))
        },
        listAgents: (input) =>
          Effect.promise(() =>
            bridge.listAvailableAgents((input as { sessionID?: string } | undefined)?.sessionID),
          ),
        setMode: (input) => {
          const { sessionID, mode } = input as {
            sessionID: string
            mode: "auto" | "accept-edits" | "default" | "plan"
          }
          return Effect.promise(() => bridge.setMode(sessionID, mode))
        },
        setCodeMode: (input) => {
          const { sessionID, codeModeEnabled } = input as {
            sessionID: string
            codeModeEnabled: boolean
          }
          return Effect.promise(() => bridge.setCodeMode(sessionID, codeModeEnabled))
        },
        setAccount: (input) => {
          const { sessionID, account } = input as {
            sessionID?: string
            account: string
          }
          return Effect.promise(() => bridge.setAccount(account, sessionID))
        },
        setAgent: (input) => {
          const { sessionID, agent } = input as {
            sessionID?: string
            agent: string
          }
          return Effect.promise(() => bridge.setAgent(agent, sessionID))
        },
        resetSession: (input) => {
          const { sessionID } = input as { sessionID: string }
          return Effect.promise(() => bridge.resetSession(sessionID))
        },
        warmSession: (input) => {
          const { sessionID } = input as { sessionID?: string }
          return Effect.promise(() => bridge.warmSession(sessionID))
        },
        reloadModels: () =>
          Effect.gen(function* () {
            const { models } = yield* Effect.promise(() => bridge.refreshModels({ force: true }))
            yield* ctx.provider.reload()
            return { modelCount: models.length }
          }).pipe(Effect.orDie),
        getUsage: (input) => {
          const force = Boolean((input as { force?: boolean } | undefined)?.force)
          return Effect.promise(() => bridge.getUsage({ force }))
        },
      })

      emitStateUpdated = (sessionID) => {
        const st = bridge.getState(sessionID)
        Effect.runFork(
          rpcReg.events
            .emit("updated", {
              sessionID,
              agent: st.agent,
              mode: st.mode,
              connected: st.connected,
              busy: st.busy,
            })
            .pipe(Effect.catch(() => Effect.void)),
        )
      }

      // The /acp-agent, /agy-agent, /acp-account and /agy-account commands are
      // registered by the TUI half (tui.ts). Only the TUI client owns
      // `session.shell`, which is what writes the deterministic `!cmd`-style
      // transcript message; the server-side Effect context has no shell API,
      // so a command registered here could only queue an invisible synthetic
      // notice. The desktop GUI registers its own Command entries.

      if (cacheStatus.stale) {
        yield* Effect.forkScoped(
          Effect.promise(() => bridge.refreshModelsInBackground()).pipe(
            Effect.catch(() => Effect.void),
          ),
        )
      }

      // Ensure Stop / Esc / failures / session deletion interrupt or dispose `agy acp` cleanly
      yield* Effect.forkScoped(
        ctx.event
          .subscribe({
            types: ["session.execution.interrupted", "session.execution.failed", "session.deleted"],
          })
          .pipe(
            Stream.runForEach((evt: any) => {
              const sid = evt?.data?.sessionID
              if (typeof sid !== "string" || sid.length === 0 || !bridge.hasSession(sid)) {
                return Effect.void
              }
              return Effect.promise(async () => {
                if (evt.type === "session.deleted") {
                  await bridge.deleteSession(sid)
                  return
                }
                await bridge.handleInterrupt(
                  sid,
                  evt.type === "session.execution.interrupted"
                    ? "Interrupted by user"
                    : "Session execution failed",
                )
              })
            }),
            Effect.catch(() => Effect.void),
          ),
      )

      yield* Effect.logInfo("Antigravity ACP plugin loaded", {
        directory: ctx.location.directory,
        models: bridge.getModels().length,
      })
    }).pipe(Effect.orDie),
})
