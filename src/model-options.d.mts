import type { ModelOptions } from './protocol'
export function agentModelOptions(cli: string, input: { agent: string; workspaceId: string }, signal?: AbortSignal): Promise<ModelOptions>
export function modelLaunchArgs(input: { model?: string; effort?: string }): string[]
export function sanitizeModelOptions(catalog: unknown, saved?: { model?: string; effort?: string }, accepts?: (model: string, effort: string) => boolean): ModelOptions
