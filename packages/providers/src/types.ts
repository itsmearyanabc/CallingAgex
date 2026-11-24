/**
 * Provider-neutral types. Domain code depends only on these, never on a provider's wire format,
 * so a second voice provider can be added without touching agents, campaigns or billing.
 */

export type AgentState = 'draft' | 'live' | 'paused';

export interface ProviderAgent {
  externalId: string;
  name: string;
  state: AgentState;
  language: string | null;
  gender: string | null;
  phoneNumber: string | null;
  createdAt: Date | null;
}

export type CallStatus = 'answered' | 'no_answer' | 'busy' | 'failed';

export interface ProviderCall {
  externalId: string;
  externalAgentId: string;
  toNumber: string;
  /** Normalised status; unknown provider values become 'failed' (and rawStatus keeps the original). */
  status: CallStatus;
  rawStatus: string;
  durationSeconds: number | null;
  createdAt: Date;
  summary: string | null;
  transcript: string | null;
}

export type DispatchState = 'running' | 'done' | 'stopped' | 'error';

export interface DispatchSnapshot {
  state: DispatchState;
  total: number;
  dispatched: number;
  failed: number;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface Capabilities {
  bulkDispatch: boolean;
  singleCall: boolean;
  perCallVariables: boolean;
  singleCallName: boolean;
  webhooks: boolean;
  transcripts: boolean;
  summaries: boolean;
  recordings: boolean;
  agentManagement: boolean;
  balanceQuery: boolean;
  oneJobPerAgent: boolean;
}

export interface VoiceProvider {
  readonly code: string;
  capabilities(): Capabilities;
  listAgents(): Promise<ProviderAgent[]>;
  getAgent(externalId: string): Promise<ProviderAgent>;
  placeTestCall(externalAgentId: string, number: string, name?: string): Promise<void>;
  startDispatch(externalAgentId: string, numbers: string[]): Promise<DispatchSnapshot>;
  getDispatch(externalAgentId: string): Promise<DispatchSnapshot | null>;
  stopDispatch(externalAgentId: string): Promise<DispatchSnapshot | null>;
  listCalls(
    externalAgentId: string,
    options?: { days?: number; toNumber?: string; cursor?: string },
  ): Promise<{ calls: ProviderCall[]; nextCursor: string | null }>;
  getCall(externalCallId: string): Promise<ProviderCall>;
}

/** Answered calls are billed per started minute; everything else is free (provider rule). */
export function billableMinutes(call: Pick<ProviderCall, 'status' | 'durationSeconds'>): number {
  if (call.status !== 'answered' || !call.durationSeconds || call.durationSeconds <= 0) return 0;
  return Math.ceil(call.durationSeconds / 60);
}

export interface ProviderRequestLog {
  method: string;
  pathTemplate: string;
  statusCode: number | null;
  durationMs: number;
  errorCode: string | null;
  numbersCount?: number;
}
