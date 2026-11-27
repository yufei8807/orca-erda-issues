export function emptyComposer(snapshot: unknown): { id: number; windowId: number | string } | null
export function fillAgentDraft(cli: string, target: { worktreeId: string; sessionId: string }, prompt: string, signal?: AbortSignal): Promise<boolean>
