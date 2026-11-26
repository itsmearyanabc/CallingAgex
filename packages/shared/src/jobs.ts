/** Background job names shared by the API (which queues them) and the worker (which runs them). */
export const JOBS = {
  holdsExpire: 'holds.expire',
  walletInvariants: 'wallet.invariants',
  agentsSync: 'agents.sync',
  agentsVerifyLink: 'agents.verify_link',
  testCallSend: 'test_calls.send',
  testCallCheck: 'test_calls.check',
  contactsImport: 'contacts.import',
  campaignsScheduler: 'campaigns.scheduler',
  callsTranscripts: 'calls.transcripts',
  callsBackfill: 'calls.backfill',
  walletLowBalance: 'wallet.low_balance',
  staffAlerts: 'staff.alerts',
  dailySummary: 'staff.daily_summary',
  retentionPurge: 'calls.retention_purge',
  webhooksDeliver: 'webhooks.deliver',
  paymentsReconcile: 'payments.reconcile',
  voiceFinalize: 'voice.finalize',
  voiceSweep: 'voice.sweep',
  voiceTestCall: 'voice.test_call',
} as const;

/** Queues the API sends to (it creates them on start-up; the worker does too). */
export const API_QUEUES = [
  JOBS.voiceFinalize,
  JOBS.voiceTestCall,
  JOBS.agentsSync,
  JOBS.agentsVerifyLink,
  JOBS.testCallSend,
  JOBS.contactsImport,
] as const;
