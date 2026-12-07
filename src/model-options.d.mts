import type { ModelOptions, OrcaRoute } from './protocol'
export function agentModelOptions(cli: string, input: OrcaRoute & { agent: string; workspaceId: string }, signal?: AbortSignal): Promise<ModelOptions>
export function readModelCatalog(client: { call(method: string, params: Record<string, unknown>): Promise<{
  ok: boolean; result?: { listingInProgress?: boolean; waitExpired?: boolean }; error?: { code?: string; message?: string }
}> }, request: { agent: string; worktree: string }, environment: string, signal?: AbortSignal): Promise<unknown>
export function modelLaunchArgs(input: { model?: string; effort?: string }): string[]
export function sanitizeModelOptions(catalog: unknown, saved?: { model?: string; effort?: string }, accepts?: (model: string, effort: string) => boolean): ModelOptions
