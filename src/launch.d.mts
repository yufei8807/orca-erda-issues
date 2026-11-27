import type { AgentLaunchInput, DraftReceipt, LaunchReceipt, ModelOptions } from './protocol'
export function orcaCli(): string
export function imageSource(mime: string, bytes: Uint8Array): string
export function orcaCommand(args: string[], timeout: number): Promise<unknown>
export function installedAgents(): Promise<{ id: string; name: string; default: boolean }[]>
export function launchAgent(input: AgentLaunchInput): Promise<LaunchReceipt>
export function readAgentModels(input: { workspaceId: string; agent: string }, signal?: AbortSignal): Promise<ModelOptions>
export function agentLaunchArgs(input: AgentLaunchInput): string[]
export function launchReceipt(reply: unknown): LaunchReceipt
export function draftLaunchArgs(input: AgentLaunchInput): string[]
export function openAgentDraft(input: AgentLaunchInput, signal?: AbortSignal,
  launch?: (args: string[], timeout: number) => Promise<unknown>,
  fill?: (cli: string, target: { worktreeId: string; sessionId: string }, prompt: string, signal?: AbortSignal) => Promise<boolean>): Promise<DraftReceipt>
