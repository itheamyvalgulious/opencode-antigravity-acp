/**
 * opencode-antigravity-acp — TUI plugin
 *
 * Surfaces the live ACP bridge state reported by the server plugin (index.ts)
 * in three slots:
 *  - `session.composer.top`: one-line status above the composer
 *  - `sidebar.content`: a two-line Antigravity ACP summary
 *  - `home.footer.status`: status on the home screen footer
 *
 * State comes from the AcpRpc surface (`getState`) and updates arrive through
 * the RPC "updated" event plus OpenCode session lifecycle events.
 * Rendered with OpenTUI primitives (createElement/setProp/insert) so no JSX
 * transform is required.
 */

import type { Plugin as TuiPluginNS } from "@opencode/plugin/tui"
import { createElement, insert, setProp } from "@opentui/solid"
import { createSignal, onCleanup } from "solid-js"
import {
  AcpRpc,
  quotaBucketForModel,
  type AcpMode,
  type AcpSessionState,
  type AcpUsageBucket,
  type AcpUsageGroup,
  type AcpUsageSnapshot,
  type QuotaBucket,
} from "./src/rpc.js"

const ACP_PROVIDER_ID = "antigravity-acp"
const REFRESH_DEBOUNCE_MS = 100
/** Minimum gap between client-driven usage RPCs (the server caches longer). */
const USAGE_CLIENT_REFRESH_MS = 60_000
/** Background usage refresh while an ACP model is active. */
const USAGE_REFRESH_INTERVAL_MS = 5 * 60_000
/**
 * Backoff for the first successful `getState`. A cold start (or a plugin
 * reload) answers "RPC not registered" until the server half finishes
 * loading; without retries the status line sticks at `ACP · agent: …`.
 */
const RETRY_DELAYS_MS = [300, 600, 1000, 1500, 2000, 3000, 5000]

const MODE_LABELS: Record<AcpMode, string> = {
  auto: "Auto",
  "accept-edits": "Accept edits",
  default: "Ask",
  plan: "Plan",
}

// ── Element helpers ───────────────────────────────────────────────────────

type ElementChild = string | number | boolean | null | undefined | object | (() => ElementChild)

const element = (tag: string, props: Record<string, unknown>, children: ElementChild[] = []) => {
  const node = createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) setProp(node, key, value)
  }
  // Insert the complete child list in one Solid operation: repeated
  // `insert(parent, child)` calls without an anchor replace the previous child
  // and corrupt the slot tree.
  insert(node, children)
  return node
}

const text = (props: Record<string, unknown>, children: ElementChild[] = []) =>
  element("text", props, children)

const box = (props: Record<string, unknown>, children: ElementChild[] = []) =>
  element("box", { shouldFill: false, flexGrow: 0, ...props }, children)

// ── Theme helpers ─────────────────────────────────────────────────────────

// The host exposes theme as an API object whose `current` holds the resolved
// flat color map (RGBA values: text, textMuted, ...); older shapes exposed the
// map directly, and raw theme JSON uses {dark, light} variants. Accept every
// known shape so a lookup never silently yields default (white) text.
export type Palette = {
  text: unknown
  textMuted: unknown
  error: unknown
  warning: unknown
  success: unknown
}

/** True for values the renderer accepts as fg: hex strings, ANSI numbers,
 *  and RGBA instances ({r, g, b, ...}). Plain sub-maps are NOT colors —
 *  passing one as fg silently renders default (white) text. */
export const isColorLike = (value: unknown): boolean => {
  if (typeof value === "string" || typeof value === "number") return true
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const o = value as Record<string, unknown>
    return typeof o.r === "number" && typeof o.g === "number" && typeof o.b === "number"
  }
  return false
}

const getPath = (root: Record<string, unknown>, path: readonly string[]): unknown => {
  let cur: unknown = root
  for (const key of path) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

const resolveLeaf = (
  root: Record<string, unknown>,
  paths: readonly (readonly string[])[],
  mode: "dark" | "light",
): unknown => {
  for (const path of paths) {
    let v = getPath(root, path)
    if (v === undefined || v === null) continue
    if (typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>
      if ("dark" in o || "light" in o) {
        v = o[mode] ?? o.dark ?? o.light
        if (v === undefined || v === null) continue
      }
    }
    if (isColorLike(v)) return v
    // A sub-map, function, or anything else: not a color, keep looking.
  }
  return undefined
}

export const paletteOf = (theme: unknown, mode: "dark" | "light"): Palette => {
  const root = (theme && typeof theme === "object" ? theme : {}) as Record<string, unknown>
  // Host API object shape: colors live under .current.
  const current = root.current
  const map = (
    current && typeof current === "object" ? (current as Record<string, unknown>) : root
  ) as Record<string, unknown>
  const pick = (paths: readonly (readonly string[])[]): unknown => resolveLeaf(map, paths, mode)
  const text = pick([
    ["text", "base"], // current design-system shape (installed host)
    ["text"], // flat token (resolved Theme / older hosts)
    ["text", "default"], // legacy nested shape
  ])
  return {
    text,
    textMuted: pick([[`text`, `muted`], [`textMuted`], [`text`, `subdued`]]) ?? text,
    error: pick([[`text`, `feedback`, `error`], [`error`]]) ?? text,
    warning: pick([[`text`, `feedback`, `warning`], [`warning`]]) ?? text,
    success: pick([[`text`, `feedback`, `success`], [`success`]]) ?? text,
  }
}

// ── Formatting ────────────────────────────────────────────────────────────

function statusWord(state: AcpSessionState | null, now: number): string {
  if (!state) return "Standby"
  if (state.busy) return "Running"
  if (state.starting) return "Starting..."
  if (state.cooldownUntil && state.cooldownUntil > now) return "Cooldown"
  if (state.lastError) return "Error"
  if (state.connected) return "Connected"
  return "Standby"
}

/**
 * One-line ACP status rendered by the composer and home footer slots.
 * Exported (pure) for unit tests.
 */
export function formatAcpStatusLine(state: AcpSessionState | null, now = Date.now()): string {
  if (!state) return "ACP · agent: …"
  const agent = state.agent ?? "none"
  const mode = MODE_LABELS[state.mode] ?? state.mode
  return `ACP · agent: ${agent} · ${mode} · ${statusWord(state, now)}`
}

// ── Quota usage formatting ────────────────────────────────────────────────

/** "Gemini Models" → "Gemini"; "Claude and GPT models" → "Claude/GPT". */
export function shortUsageGroupName(name: string): string {
  return name
    .replace(/\s+models?$/i, "")
    .replace(/\s+and\s+/gi, "/")
    .trim()
}

const groupMatchesBucket = (name: string, bucket: QuotaBucket): boolean => {
  const lower = name.toLowerCase()
  if (bucket === "gemini") return lower.includes("gemini") || lower.includes("orchestrator")
  if (bucket === "claude-gpt") return lower.includes("claude") || lower.includes("gpt")
  return true
}

/** Picks the quota pool that serves `modelID`; falls back to the first group. */
export function usageGroupForModel(
  groups: readonly AcpUsageGroup[],
  modelID: string,
): AcpUsageGroup | undefined {
  const bucket = quotaBucketForModel(modelID)
  return groups.find((g) => groupMatchesBucket(g.name, bucket)) ?? groups[0]
}

const pad2 = (n: number): string => String(n).padStart(2, "0")

/** Local `MM-DD HH:mm`, or `YYYY-MM-DD HH:mm` across years; null when unknown. */
export function formatUsageResetAt(resetTime: string | null, now = Date.now()): string | null {
  if (!resetTime) return null
  const ms = Date.parse(resetTime)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const day = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${d.getFullYear()}-${day}`
}

/**
 * One quota line: `Gemini weekly 63% left · reset 12-22 21:22`. The percentage
 * is the REMAINING fraction, matching `agy usage`.
 */
export function formatUsageLine(
  groupName: string,
  bucket: AcpUsageBucket,
  now = Date.now(),
): string {
  const label = `${shortUsageGroupName(groupName)} ${bucket.window}`
  if (bucket.disabled) return `${label} · disabled`
  const pct = Math.round(Math.min(1, Math.max(0, bucket.remainingFraction)) * 100)
  const reset = formatUsageResetAt(bucket.resetTime, now)
  return `${label} ${pct}% left${reset ? ` · reset ${reset}` : ""}`
}

// ── Deterministic slash-command output ────────────────────────────────────

/** Single-quotes a value for POSIX shells. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Builds a shell command that only prints `text`. Slash commands run it in the
 * session's shell, so the result lands in the transcript like `!cmd` output —
 * immediately visible, and with no model turn.
 */
export function buildShellEchoCommand(text: string): string {
  const lines = text.split(/\r?\n/)
  if (lines.length <= 1) return `echo ${shellQuote(lines[0] ?? "")}`
  return `printf '%s\\n' ${lines.map(shellQuote).join(" ")}`
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// ── Slot plumbing ─────────────────────────────────────────────────────────

type SlotProps = { sessionID: string }

type SlotRender = (props: SlotProps) => unknown
type SlotDispose = () => void

const noopDispose: SlotDispose = () => {}

function registerSlotV2(context: TuiPluginNS.Context, name: string, render: SlotRender): SlotDispose {
  const slot = context.ui.slot as unknown as (...args: unknown[]) => unknown
  const dispose = slot.length <= 1 ? slot({ append: name, render }) : slot(name, render)
  return typeof dispose === "function" ? (dispose as SlotDispose) : noopDispose
}

// ── Plugin definition ─────────────────────────────────────────────────────

export default {
  id: "antigravity-acp.tui",
  setup(context) {
    const rpc = context.client.rpc(AcpRpc)

    type SignalEntry = [() => AcpSessionState | null, (next: AcpSessionState | null) => void]
    const signals = new Map<string, SignalEntry>()
    /** Keys whose state has been fetched successfully at least once. */
    const fetched = new Set<string>()
    /** Keys with a fetch currently in flight. */
    const inFlight = new Set<string>()
    /** Consecutive failed fetches per key (cold-start retry state). */
    const attempts = new Map<string, number>()
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const requestSeq = new Map<string, number>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()

    const signalFor = (sessionID: string): SignalEntry => {
      const existing = signals.get(sessionID)
      if (existing) return existing
      const [get, set] = createSignal<AcpSessionState | null>(null)
      const entry: SignalEntry = [get, set]
      signals.set(sessionID, entry)
      return entry
    }

    let alive = true

    const resolveDirectory = (sessionID: string): string | undefined => {
      const info = sessionID
        ? (context.data?.session?.get?.(sessionID) as
            | { location?: { directory?: string }; directory?: string }
            | undefined)
        : undefined
      return info?.location?.directory ?? info?.directory ?? context.location?.directory
    }

    const runRefresh = async (sessionID: string) => {
      if (!alive) return
      const seq = (requestSeq.get(sessionID) ?? 0) + 1
      requestSeq.set(sessionID, seq)
      inFlight.add(sessionID)
      try {
        const directory = resolveDirectory(sessionID)
        const next = await rpc.getState(
          { sessionID },
          directory ? { location: { directory } } : undefined,
        )
        if (!alive || requestSeq.get(sessionID) !== seq) return
        fetched.add(sessionID)
        attempts.delete(sessionID)
        const retry = retryTimers.get(sessionID)
        if (retry !== undefined) {
          clearTimeout(retry)
          retryTimers.delete(sessionID)
        }
        signalFor(sessionID)[1](next as AcpSessionState)
      } catch {
        if (!alive || requestSeq.get(sessionID) !== seq) return
        // A cold start or plugin reload answers "RPC not registered" (400)
        // until the server half finishes loading. Retry with backoff instead
        // of latching on that first failure; otherwise the status line stays
        // at `ACP · agent: …` until some session event happens to fire.
        const attempt = (attempts.get(sessionID) ?? 0) + 1
        attempts.set(sessionID, attempt)
        if (attempt > RETRY_DELAYS_MS.length) return
        const previous = retryTimers.get(sessionID)
        if (previous !== undefined) clearTimeout(previous)
        retryTimers.set(
          sessionID,
          setTimeout(() => {
            retryTimers.delete(sessionID)
            void runRefresh(sessionID)
          }, RETRY_DELAYS_MS[attempt - 1]),
        )
      } finally {
        inFlight.delete(sessionID)
      }
    }

    // First paint must not wait for an event: pull the current state once per
    // key, from whichever slot renders first. `""` is the home-screen key: the
    // bridge reports its manager-wide default for it without creating a
    // session record.
    const ensureFetched = (sessionID: string) => {
      if (!alive || fetched.has(sessionID) || inFlight.has(sessionID)) return
      void runRefresh(sessionID)
    }

    const refresh = (sessionID: string) => {
      if (!alive) return
      // A deliberate event-driven refresh restarts the cold-start backoff.
      attempts.delete(sessionID)
      const existing = timers.get(sessionID)
      if (existing !== undefined) clearTimeout(existing)
      const timer = setTimeout(() => {
        timers.delete(sessionID)
        void runRefresh(sessionID)
      }, REFRESH_DEBOUNCE_MS)
      timers.set(sessionID, timer)
    }

    const isAcpVisible = (sessionID: string, state: AcpSessionState | null): boolean => {
      const currentProvider = context.ui.model.current()?.providerID
      if (currentProvider === ACP_PROVIDER_ID) return true
      const sessionProvider = sessionID
        ? context.data?.session?.get?.(sessionID)?.model?.providerID
        : undefined
      if (sessionProvider === ACP_PROVIDER_ID) return true
      return Boolean(state?.connected || state?.busy || state?.starting)
    }

    const modeOf = (): "dark" | "light" => (context.themeMode === "light" ? "light" : "dark")
    const livePalette = (): Palette => paletteOf(context.theme, modeOf())

    const currentSessionID = (): string => {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : ""
    }

    // ── Slash commands ──────────────────────────────────────────────────
    // Registered here (not on the server) because only the TUI client owns
    // `session.shell`: writing the answer through it produces a normal
    // `!cmd`-style transcript message immediately, with no model turn.
    const rpcOptions = (sessionID: string) => {
      const directory = resolveDirectory(sessionID)
      return directory ? { location: { directory } } : undefined
    }

    // ── Quota usage (`agy usage`) ────────────────────────────────────────
    // The account is manager-wide, so usage is one shared snapshot (not per
    // session). The server caches it for minutes; these guards keep the client
    // from issuing a redundant RPC on every sidebar repaint.
    const [usage, setUsage] = createSignal<AcpUsageSnapshot | null>(null)
    const [usageLoading, setUsageLoading] = createSignal(false)
    let usageLoadedAt = 0
    let usageAccount = ""
    let usageInFlight = false
    let usageSeq = 0

    /** True when the model the prompt is currently on belongs to the ACP provider. */
    const isAcpModel = (sessionID: string): boolean => {
      const current = context.ui.model.current()
      if (current) return current.providerID === ACP_PROVIDER_ID
      return Boolean(sessionID && context.data?.session?.get?.(sessionID)?.model?.providerID === ACP_PROVIDER_ID)
    }

    const currentModelID = (sessionID: string): string =>
      context.ui.model.current()?.modelID ??
      (sessionID ? context.data?.session?.get?.(sessionID)?.model?.id : undefined) ??
      ""

    const ensureUsage = (account: string, force = false) => {
      if (!alive) return
      const accountChanged = usageAccount !== account
      if (
        !force &&
        !accountChanged &&
        usageLoadedAt > 0 &&
        Date.now() - usageLoadedAt < USAGE_CLIENT_REFRESH_MS
      ) {
        return
      }
      if (usageInFlight) return
      usageInFlight = true
      setUsageLoading(true)
      const seq = ++usageSeq
      void rpc
        .getUsage({ force }, rpcOptions(currentSessionID()))
        .then((next) => {
          if (!alive || seq !== usageSeq) return
          usageLoadedAt = Date.now()
          usageAccount = account
          setUsage(next as AcpUsageSnapshot)
          setUsageLoading(false)
        })
        .catch(() => {
          if (!alive || seq !== usageSeq) return
          // Keep the last snapshot; the failure state surfaces as "unavailable"
          // only when there is nothing to show.
          usageLoadedAt = Date.now()
          usageAccount = account
          setUsageLoading(false)
        })
        .finally(() => {
          if (seq === usageSeq) usageInFlight = false
        })
    }

    // Quota moves slowly but does move: refresh in the background while an ACP
    // model is on screen, even if no session event fires for a long time.
    const usageTimer = setInterval(() => {
      if (!alive || !isAcpModel(currentSessionID())) return
      ensureUsage(usageAccount, true)
    }, USAGE_REFRESH_INTERVAL_MS)

    const emitShellMessage = async (sessionID: string, body: string) => {
      const shell = (context.client as unknown as {
        session?: { shell?: (input: { sessionID: string; command: string }) => Promise<unknown> }
      }).session?.shell
      // The home/new-conversation screen has no session yet; there is no
      // transcript to write into, so fall through to a toast instead.
      if (sessionID && typeof shell === "function") {
        try {
          await shell({ sessionID, command: buildShellEchoCommand(body) })
          return
        } catch (err) {
          context.ui.toast.show({
            title: "Antigravity ACP",
            message: `Could not write the command result: ${errorText(err)}`,
            variant: "error",
            duration: 8000,
          })
          return
        }
      }
      // No shell surface: still show the answer instead of losing it.
      context.ui.toast.show({
        title: "Antigravity ACP",
        message: body,
        variant: "info",
        duration: 8000,
        ...(sessionID ? { sessionID } : {}),
      })
    }

    const runAgentCommand = async (raw: string) => {
      // `""` means the home / new-conversation screen: no session exists yet,
      // so the choice lands on the manager-wide default (which is exactly what
      // the soon-to-be-created session will spawn with, including agent "none"
      // for its very first turn).
      const sessionID = currentSessionID()
      const arg = raw.trim()
      const options = rpcOptions(sessionID)
      try {
        if (!arg) {
          const state = (await rpc.getState({ sessionID }, options)) as AcpSessionState
          refresh(sessionID)
          const current = state.agent ?? "none (no --agent flag)"
          const available = [...(state.availableAgents ?? []), "none"].join(", ")
          const head = sessionID
            ? `Current Antigravity ACP agent (this session): ${current}`
            : `Antigravity ACP default agent for new conversations: ${current}`
          await emitShellMessage(
            sessionID,
            `${head}\nAvailable: ${available}\nSwitch with /acp-agent <name|none> or /agy-agent <name|none>.`,
          )
          return
        }
        const next = (await rpc.setAgent(
          sessionID ? { sessionID, agent: arg } : { agent: arg },
          options,
        )) as AcpSessionState
        refresh(sessionID)
        const applied = next.agent ?? "none (no --agent flag)"
        await emitShellMessage(
          sessionID,
          sessionID
            ? `Switched Antigravity ACP agent to ${applied}. agy restarts on the next turn and resumes the session.`
            : `Antigravity ACP default agent for new conversations set to ${applied}. The next conversation starts with it unless a session picks its own agent.`,
        )
      } catch (err) {
        context.ui.toast.show({
          title: "Antigravity ACP",
          message: `Agent command failed: ${errorText(err)}`,
          variant: "error",
          duration: 8000,
        })
      }
    }

    const runAccountCommand = async (raw: string) => {
      // Accounts are manager-wide, so this works from the home screen too
      // (before any session exists).
      const sessionID = currentSessionID()
      const arg = raw.trim()
      const options = rpcOptions(sessionID)
      try {
        if (!arg) {
          const state = (await rpc.getState({ sessionID }, options)) as AcpSessionState
          refresh(sessionID)
          await emitShellMessage(
            sessionID,
            `Current Antigravity ACP account: ${state.account}\nAvailable: ${(state.availableAccounts ?? []).join(", ")}\nSwitch with /acp-account <name|index> or /agy-account <name|index>.`,
          )
          return
        }
        const next = (await rpc.setAccount(
          sessionID ? { sessionID, account: arg } : { account: arg },
          options,
        )) as AcpSessionState
        refresh(sessionID)
        await emitShellMessage(
          sessionID,
          sessionID
            ? `Switched Antigravity ACP account to ${next.account}. Session reset so the next turn uses it.`
            : `Switched Antigravity ACP account to ${next.account}. Live sessions were reset so their next turn uses it.`,
        )
      } catch (err) {
        context.ui.toast.show({
          title: "Antigravity ACP",
          message: `Account command failed: ${errorText(err)}`,
          variant: "error",
          duration: 8000,
        })
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "acp.agent",
          title: "Antigravity ACP: 查看/切换 agent",
          group: "Antigravity ACP",
          slash: { name: "acp-agent", aliases: ["agy-agent"], arguments: true },
          run: (input?: string) => {
            void runAgentCommand(input ?? "")
          },
        },
        {
          id: "acp.account",
          title: "Antigravity ACP: 查看/切换账号",
          group: "Antigravity ACP",
          slash: { name: "acp-account", aliases: ["agy-account"], arguments: true },
          run: (input?: string) => {
            void runAccountCommand(input ?? "")
          },
        },
      ],
    }))

    // Server pushes a compact state update after every bridge mutation.
    const offRpc = rpc.events.on("updated", (ev) => {
      const data = ev?.data as
        | {
            sessionID?: string
            agent?: string | null
            mode?: AcpMode
            connected?: boolean
            busy?: boolean
          }
        | undefined
      const sessionID = data?.sessionID
      if (typeof sessionID !== "string" || !sessionID) return
      const [get, set] = signalFor(sessionID)
      const prev = get()
      if (prev) {
        set({
          ...prev,
          agent: "agent" in (data ?? {}) ? (data?.agent ?? null) : prev.agent,
          mode: data?.mode ?? prev.mode,
          connected: Boolean(data?.connected ?? prev.connected),
          busy: Boolean(data?.busy ?? prev.busy),
        })
      }
      refresh(sessionID)
    })

    // Instant reactive updates from OpenCode session lifecycle events.
    const eventCleanups: Array<() => void> = []
    if (context.data?.on) {
      const onEvent = (event: unknown) => {
        const payload = event as
          | { sessionID?: string; data?: { sessionID?: string } }
          | undefined
        const sessionID = payload?.data?.sessionID ?? payload?.sessionID
        if (typeof sessionID === "string" && sessionID) refresh(sessionID)
      }
      eventCleanups.push(
        context.data.on("session.status", onEvent),
        context.data.on("session.idle", onEvent),
        context.data.on("session.execution.started", onEvent),
        context.data.on("session.execution.succeeded", onEvent),
        context.data.on("session.execution.failed", onEvent),
        context.data.on("session.model.selected", onEvent),
        context.data.on("session.agent.selected", onEvent),
      )
    }

    const composerStatus = (props: SlotProps) =>
      box({ width: "100%", overflow: "hidden" }, [
        () => {
          // Inside the reactive getter: a session switch (reused component)
          // must fetch the new session's state instead of the first one's.
          ensureFetched(props.sessionID)
          const state = signalFor(props.sessionID)[0]()
          if (!isAcpVisible(props.sessionID, state)) return null
          return text({ fg: livePalette().text }, [formatAcpStatusLine(state)])
        },
      ])

    const sidebarStatus = (props: SlotProps) =>
      box({ width: "100%", overflow: "hidden", flexDirection: "column" }, [
        () => {
          ensureFetched(props.sessionID)
          const state = signalFor(props.sessionID)[0]()
          if (!isAcpVisible(props.sessionID, state)) return null
          const pal = livePalette()
          const agent = state ? (state.agent ?? "none") : "…"
          const mode = state ? MODE_LABELS[state.mode] : "Auto"
          const rows: ElementChild[] = [
            text({ fg: pal.text, bold: true }, ["Antigravity ACP"]),
            text({ fg: pal.textMuted }, [
              `  agent: ${agent} · ${mode} · ${statusWord(state, Date.now())}`,
            ]),
          ]
          // Quota is only meaningful for the model actually selected: show the
          // pool this model draws from (weekly + 5-hour windows and reset times).
          if (isAcpModel(props.sessionID)) {
            const account = state?.account ?? ""
            ensureUsage(account, usageAccount !== account && usageAccount !== "")
            const snapshot = usage()
            const group = snapshot
              ? usageGroupForModel(snapshot.groups, currentModelID(props.sessionID))
              : undefined
            if (group) {
              for (const bucket of group.buckets) {
                rows.push(
                  text({ fg: pal.textMuted }, [`  ${formatUsageLine(group.name, bucket)}`]),
                )
              }
            } else if (usageLoading()) {
              rows.push(text({ fg: pal.textMuted }, ["  usage: loading…"]))
            } else {
              rows.push(text({ fg: pal.textMuted }, ["  usage unavailable"]))
            }
          }
          return box({ width: "100%", overflow: "hidden", flexDirection: "column" }, rows)
        },
      ])

    const footerStatus = () =>
      box({ width: "100%", overflow: "hidden" }, [
        () => {
          if (context.ui.model.current()?.providerID !== ACP_PROVIDER_ID) return null
          // The home screen has no session yet; the bridge answers the
          // manager-wide default for the `""` key, so the agent name is
          // visible before the first turn.
          const sid = currentSessionID()
          ensureFetched(sid)
          const state = signalFor(sid)[0]()
          return text({ fg: livePalette().textMuted }, [formatAcpStatusLine(state)])
        },
      ])

    const disposers: SlotDispose[] = [
      registerSlotV2(context, "session.composer.top", composerStatus),
      registerSlotV2(context, "sidebar.content", sidebarStatus),
      registerSlotV2(context, "home.footer.status", footerStatus as unknown as SlotRender),
    ]

    const cleanup = () => {
      alive = false
      clearInterval(usageTimer)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const timer of retryTimers.values()) clearTimeout(timer)
      retryTimers.clear()
      attempts.clear()
      inFlight.clear()
      fetched.clear()
      offRpc()
      for (const dispose of eventCleanups) dispose()
    }

    onCleanup(cleanup)

    return () => {
      cleanup()
      for (const dispose of disposers) dispose()
    }
  },
} satisfies TuiPluginNS.Definition
