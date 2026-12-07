import type { SessionCandidate, SessionLink } from './protocol'
import { orcaCommand } from './launch.mjs'
export function agentSessionState(sessionId: string, environment?: string, run?: typeof orcaCommand): Promise<'present' | 'deleted' | 'unknown'>
export function listWorkspaceSessions(workspaceId: string, environment?: string, run?: typeof orcaCommand): Promise<SessionCandidate[]>
export function openLinkedSession(link: SessionLink): Promise<void>
