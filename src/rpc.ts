import type { Rpc } from "@opencode/plugin/rpc"

export type AcpMode = "auto" | "accept-edits" | "default" | "plan"

/** Upstream quota pool a model draws from. */
export type QuotaBucket = "claude-gpt" | "gemini" | "other"

/**
 * Maps a model ID to its upstream quota pool. Claude & GPT models share one
 * pool, Gemini & Orchestrator models share another, everything else is "other".
 * The `agy usage` groups report one entry per pool.
 */
export function quotaBucketForModel(modelID: string): QuotaBucket {
  const id = (modelID ?? "").toLowerCase()
  if (id.includes("claude") || id.includes("gpt")) return "claude-gpt"
  if (id.includes("gemini") || id.includes("orchestrator")) return "gemini"
  return "other"
}

/**
 * Normalized `agy usage` quota data. One bucket is a rolling window of a quota
 * pool (weekly or 5-hour); `remainingFraction` is the fraction still available
 * (1 = untouched) and `resetTime` is the ISO timestamp at which the window
 * fully refills (`null` when the bucket is disabled or the time is unknown).
 */
export interface AcpUsageBucket {
  readonly id: string
  readonly window: string
  readonly remainingFraction: number
  readonly resetTime: string | null
  readonly disabled: boolean
}

export interface AcpUsageGroup {
  readonly name: string
  readonly buckets: readonly AcpUsageBucket[]
}

export interface AcpUsageSnapshot {
  /** Epoch ms of the successful `agy usage` call; 0 = never fetched. */
  readonly fetchedAt: number
  readonly groups: readonly AcpUsageGroup[]
}

const usageBucketSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    window: { type: "string" },
    remainingFraction: { type: "number" },
    resetTime: { anyOf: [{ type: "string" }, { type: "null" }] },
    disabled: { type: "boolean" },
  },
  required: ["id", "window", "remainingFraction", "resetTime", "disabled"],
  additionalProperties: false,
} as const

const usageGroupSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    buckets: { type: "array", items: usageBucketSchema },
  },
  required: ["name", "buckets"],
  additionalProperties: false,
} as const

const usageSchema = {
  type: "object",
  properties: {
    fetchedAt: { type: "number" },
    groups: { type: "array", items: usageGroupSchema },
  },
  required: ["fetchedAt", "groups"],
  additionalProperties: false,
} as const

export interface AcpSessionState {
  readonly sessionID: string
  readonly mode: AcpMode
  readonly codeModeEnabled: boolean
  readonly account: string
  readonly availableAccounts: readonly string[]
  readonly agent: string | null
  readonly availableAgents: readonly string[]
  readonly starting: boolean
  readonly acpSessionId: string | null
  readonly connected: boolean
  readonly busy: boolean
  readonly modelCount: number
  readonly relayedToolCount: number
  readonly lastError: string | null
  readonly cooldownUntil: number | null
}

const sessionIdSchema = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
  },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const stateSchema = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    mode: { type: "string", enum: ["auto", "accept-edits", "default", "plan"] },
    codeModeEnabled: { type: "boolean" },
    account: { type: "string" },
    availableAccounts: { type: "array", items: { type: "string" } },
    agent: { anyOf: [{ type: "string" }, { type: "null" }] },
    availableAgents: { type: "array", items: { type: "string" } },
    starting: { type: "boolean" },
    acpSessionId: { anyOf: [{ type: "string" }, { type: "null" }] },
    connected: { type: "boolean" },
    busy: { type: "boolean" },
    modelCount: { type: "number" },
    relayedToolCount: { type: "number" },
    lastError: { anyOf: [{ type: "string" }, { type: "null" }] },
    cooldownUntil: { anyOf: [{ type: "number" }, { type: "null" }] },
  },
  required: [
    "sessionID",
    "mode",
    "codeModeEnabled",
    "account",
    "availableAccounts",
    "agent",
    "availableAgents",
    "starting",
    "acpSessionId",
    "connected",
    "busy",
    "modelCount",
    "relayedToolCount",
    "lastError",
    "cooldownUntil",
  ],
  additionalProperties: false,
} as const

export const AcpRpc = {
  id: "antigravity-acp",
  methods: {
    getState: {
      input: sessionIdSchema,
      output: stateSchema,
    },
    setMode: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          mode: { type: "string", enum: ["auto", "accept-edits", "default", "plan"] },
        },
        required: ["sessionID", "mode"],
        additionalProperties: false,
      },
      output: stateSchema,
    },
    setCodeMode: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          codeModeEnabled: { type: "boolean" },
        },
        required: ["sessionID", "codeModeEnabled"],
        additionalProperties: false,
      },
      output: stateSchema,
    },
    setAccount: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          account: { type: "string" },
        },
        required: ["account"],
        additionalProperties: false,
      },
      output: stateSchema,
    },
    setAgent: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          agent: { type: "string" },
        },
        required: ["agent"],
        additionalProperties: false,
      },
      output: stateSchema,
    },
    listAgents: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          agents: { type: "array", items: { type: "string" } },
          defaultAgent: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        required: ["agents", "defaultAgent"],
        additionalProperties: false,
      },
    },
    resetSession: {
      input: sessionIdSchema,
      output: stateSchema,
    },
    warmSession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        additionalProperties: false,
      },
      output: stateSchema,
    },
    reloadModels: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          modelCount: { type: "number" },
        },
        required: ["modelCount"],
        additionalProperties: false,
      },
    },
    getUsage: {
      input: {
        type: "object",
        properties: {
          force: { type: "boolean" },
        },
        additionalProperties: false,
      },
      output: usageSchema,
    },
  },
  events: {
    updated: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          agent: { anyOf: [{ type: "string" }, { type: "null" }] },
          mode: { type: "string", enum: ["auto", "accept-edits", "default", "plan"] },
          connected: { type: "boolean" },
          busy: { type: "boolean" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
    },
  },
} as const satisfies Rpc.PortableDefinition
