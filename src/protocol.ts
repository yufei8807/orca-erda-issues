export type Agent = 'qoder' | 'claude' | 'codex'
export type Project = { org: string; project: string }
export type Session = Project & { configured: boolean }
export type IssueType = 'BUG' | 'TASK' | 'REQUIREMENT' | 'EPIC' | 'TICKET'
export type IssueTab = 'ALL' | 'BUG' | 'TASK' | 'REQUIREMENT'
export type State = { id: string; name: string; kind: string; issueType?: IssueType }
export type Summary = { id: string; type: IssueType; title: string; state: State; priority: string; updatedAt: string }
export type Member = { id: string; name: string }
export type CreateType = Exclude<IssueTab, 'ALL'>
export type CreateField = { id: string; name: string; type: string; required: boolean; options: Member[]; defaults: string[] }
export type CreateForm = { type: CreateType; assignee: string; members: Member[]; stages: Member[]; iterations: Member[];
  labels: string[]; fields: CreateField[]; content: string }
export type CreateInput = { type: CreateType; title: string; content: string; assignee: string; stage: string; estimate: string;
  priority: string; complexity: string; severity: string; iteration: string; startDate: string; endDate: string;
  labels: string[]; fields: Record<string, string[]>; confirmed: boolean }
export type CreateResult = { status: 'created'; id: string; url: string; warning?: string } | { status: 'unknown'; url: string }
export type UploadedAttachment = { name: string; url: string; image: boolean }
export type Detail = Summary & { content: string; target: State | null; workingTarget: State | null; url: string; severity: string;
  assignee: string; creator: string; createdAt: string; planStartedAt: string; planFinishedAt: string;
  startTime: string; finishTime: string; labels: string[] }
export type OrcaRoute = { environment?: string; hostId?: string }
export type SessionIdentity = OrcaRoute & { sessionId?: string; handle?: string; surface?: 'chat' | 'terminal' }
export type LaunchReceipt = OrcaRoute & { handle: string; surface: 'chat' | 'terminal'; delivered: boolean; worktree?: string; worktreeId?: string; sessionId?: string; associationWarning?: string }
export type SessionLink = SessionIdentity & { id: string; agent: string; workspaceId: string; workspaceName: string; createdAt: string; mode: 'draft' | 'sent' | 'manual'; title: string; createdWorktree?: boolean }
export type SessionLinkView = SessionLink & { workspaceState: 'present' | 'deleted' | 'unknown' }
export type SessionCandidate = { sessionId: string; surface: 'chat' | 'terminal'; agent: string; title: string; workspaceId: string; workspaceName: string }
export type WorktreeRepo = OrcaRoute & { id: string; name: string; base?: string; branchPrefix?: string; projectSetupId?: string; projectId?: string }
export type AgentTarget = OrcaRoute & { id: string; updatedAt: string; workspaceId: string; agent: Agent; worktreeRepo?: string; model?: string; effort?: string }
export type AgentLaunchInput = OrcaRoute & { workspaceId: string; agent: string; prompt: string; model?: string; effort?: string }
export type AgentModel = { id: string; name: string; efforts: Member[]; defaultEffort?: string }
export type ModelOptions = { models: AgentModel[]; model?: string; effort?: string }
export type DraftReceipt = ({ kind: 'filled' } | { kind: 'manual'; prompt: string; opened: boolean }) & SessionIdentity & { worktree?: string; worktreeId?: string; associationWarning?: string }
export type Queue = { issues: Summary[]; total: number; page: number; pageSize: number; states: State[] }
export type Transition = { id: string; updatedAt: string; state: string; target: string }
export type Approval = Transition & { evidence?: string; confirmed: boolean }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

declare module 'orca' {
  interface PluginRequests {
    'erda.config': { output: Result<Session> }
    'erda.configure': { input: Project & { account: string; password: string }; output: Result<Session> }
    'erda.list': { input: { page: number; state: string; query: string; tab?: IssueTab; assignee?: string }; output: Result<Queue> }
    'erda.members': { output: Result<Member[]> }
    'erda.create-form': { input: { type: CreateType }; output: Result<CreateForm> }
    'erda.create': { input: CreateInput; output: Result<CreateResult> }
    'erda.attachment.begin': { input: { name: string; size: number }; output: Result<{ id: string }> }
    'erda.attachment.chunk': { input: { id: string; offset: number; data: string }; output: Result<null> }
    'erda.attachment.finish': { input: { id: string }; output: Result<UploadedAttachment> }
    'erda.attachment.discard': { input: { id: string }; output: Result<null> }
    'erda.project': { output: Result<{ project: string; org: string; name: string }> }
    'erda.detail': { input: { id: string }; output: Result<Detail> }
    'erda.workspace': { output: Result<OrcaRoute & { id: string; name: string }> }
    'erda.worktree-repos': { input: OrcaRoute & { workspaceId: string }; output: Result<{ id: string; name: string; base?: string }[]> }
    'erda.worktree-state': { input: OrcaRoute & { id: string }; output: Result<'present' | 'deleted' | 'unknown'> }
    'erda.session-state': { input: { sessionId: string; environment?: string }; output: Result<'present' | 'deleted' | 'unknown'> }
    'erda.agents': { output: Result<{ id: Agent; name: string; default: boolean }[]> }
    'erda.models': { input: OrcaRoute & { workspaceId: string; agent: Agent }; output: Result<ModelOptions> }
    'erda.dispatch': { input: AgentTarget; output: Result<LaunchReceipt> }
    'erda.draft': { input: AgentTarget; output: Result<DraftReceipt> }
    'erda.sessions': { input: { id: string }; output: Result<SessionLinkView[]> }
    'erda.session-candidates': { input: OrcaRoute & { workspaceId: string }; output: Result<SessionCandidate[]> }
    'erda.session-link': { input: OrcaRoute & { id: string; sessionId: string; workspaceId: string }; output: Result<null> }
    'erda.session-open': { input: { id: string; linkId: string }; output: Result<null> }
    'erda.images': { input: { id: string; imageId: string }; output: Result<{ src: string }> }
    'erda.start': { input: Transition; output: Result<Detail> }
    'erda.resolve': { input: Approval; output: Result<Detail> }
  }
}
