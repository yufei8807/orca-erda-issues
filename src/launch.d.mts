import type { AgentLaunchInput, DraftReceipt, LaunchReceipt, ModelOptions, OrcaRoute } from './protocol'
export function orcaCli(): string
export function imageSource(mime: string, bytes: Uint8Array): string
export function environmentSelector(environment?: string): string
export function orcaCommand(args: string[], timeout: number, environment?: string): Promise<unknown>
export function installedAgents(environment?: string): Promise<{ id: string; name: string; default: boolean }[]>
export function launchAgent(input: AgentLaunchInput): Promise<LaunchReceipt>
export function readAgentModels(input: OrcaRoute & { workspaceId: string; agent: string }, signal?: AbortSignal): Promise<ModelOptions>
export function agentLaunchArgs(input: AgentLaunchInput): string[]
export function launchReceipt(reply: unknown): LaunchReceipt
export function draftLaunchArgs(input: AgentLaunchInput): string[]
export function openAgentDraft(input: AgentLaunchInput, signal?: AbortSignal,
  launch?: (args: string[], timeout: number, environment?: string) => Promise<unknown>,
  fill?: (cli: string, target: { worktreeId: string; sessionId: string }, prompt: string, signal?: AbortSignal) => Promise<boolean>): Promise<DraftReceipt>
