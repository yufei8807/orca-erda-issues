import type { SessionCandidate, SessionLink } from './protocol'
export function listWorkspaceSessions(workspaceId: string): Promise<SessionCandidate[]>
export function openLinkedSession(link: SessionLink): Promise<void>
