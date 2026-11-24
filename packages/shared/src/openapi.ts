/**
 * Calling Agex public API v1 — OpenAPI 3.1 description.
 * The single source for the /docs page, GET /api/v1/openapi.json and the API contract tests.
 * Branding: Calling Agex only. Never mention infrastructure partners here.
 */

const ts = { type: 'string', format: 'date-time' } as const;
const tsNull = { type: ['string', 'null'], format: 'date-time' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;
const uuidNull = { type: ['string', 'null'], format: 'uuid' } as const;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});
const errors = {
  '400': json(ref('Error'), 'Validation failed (`validation_failed`)'),
  '401': json(ref('Error'), 'Missing, invalid or revoked API key (`unauthenticated`)'),
  '403': json(ref('Error'), 'Missing scope, or API access not enabled (`forbidden`)'),
  '404': json(ref('Error'), 'Not found (`not_found`)'),
  '429': json(ref('Error'), 'Rate limit exceeded (`rate_limited`)'),
};
const idParam = (name: string, what: string) => ({
  name,
  in: 'path',
  required: true,
  description: `The ${what} ID.`,
  schema: uuid,
});
const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description:
    'Any unique string (e.g. a UUID). Retrying with the same key within 24 hours returns the first response instead of doing the action again.',
  schema: { type: 'string', maxLength: 200 },
};

export const OPENAPI = {
  openapi: '3.1.0',
  info: {
    title: 'Calling Agex API',
    version: '1.0.0',
    description:
      'Run AI voice-calling campaigns from your own systems: read your agents and balance, start campaigns, and fetch call results. Calls are billed from your prepaid minutes exactly as in the dashboard.',
  },
  servers: [{ url: '/api/v1', description: 'Calling Agex' }],
  security: [{ apiKey: [] }],
  tags: [
    { name: 'Account', description: 'Balance and the consent statement.' },
    { name: 'Agents', description: 'Your AI voice agents (created and set up in the dashboard).' },
    { name: 'Campaigns', description: 'Start, follow and control calling campaigns.' },
    { name: 'Calls', description: 'Results of individual calls.' },
  ],
  paths: {
    '/balance': {
      get: {
        tags: ['Account'],
        operationId: 'getBalance',
        summary: 'Get your minute balance',
        'x-scope': 'read',
        responses: { '200': json(ref('Balance')), '401': errors['401'], '403': errors['403'] },
      },
    },
    '/compliance': {
      get: {
        tags: ['Account'],
        operationId: 'getCompliance',
        summary: 'Get the consent statement you confirm when launching',
        'x-scope': 'read',
        responses: { '200': json(ref('Compliance')), '401': errors['401'] },
      },
    },
    '/agents': {
      get: {
        tags: ['Agents'],
        operationId: 'listAgents',
        summary: 'List agents',
        'x-scope': 'read',
        responses: {
          '200': json({
            type: 'object',
            required: ['data'],
            properties: { data: { type: 'array', items: ref('Agent') } },
          }),
          '401': errors['401'],
        },
      },
    },
    '/agents/{agent_id}': {
      get: {
        tags: ['Agents'],
        operationId: 'getAgent',
        summary: 'Get an agent',
        'x-scope': 'read',
        parameters: [idParam('agent_id', 'agent')],
        responses: { '200': json(ref('Agent')), '401': errors['401'], '404': errors['404'] },
      },
    },
    '/campaigns': {
      get: {
        tags: ['Campaigns'],
        operationId: 'listCampaigns',
        summary: 'List campaigns',
        'x-scope': 'read',
        parameters: [
          { name: 'status', in: 'query', schema: ref('CampaignStatus') },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          },
        ],
        responses: {
          '200': json({
            type: 'object',
            required: ['data'],
            properties: { data: { type: 'array', items: ref('Campaign') } },
          }),
          '401': errors['401'],
        },
      },
      post: {
        tags: ['Campaigns'],
        operationId: 'createCampaign',
        summary: 'Create (and launch) a campaign',
        description:
          'Creates a contact list from the numbers you send and a campaign that calls them with one of your live agents. By default the campaign launches immediately, which requires `consent` (see GET /compliance). Numbers on your do-not-call list, or who opted out, are skipped. Indian numbers only; 10-digit numbers get +91.',
        'x-scope': 'campaigns:write',
        parameters: [idempotencyHeader],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ref('CreateCampaign') } },
        },
        responses: {
          '201': json(ref('CampaignDetail'), 'Created'),
          '400': errors['400'],
          '401': errors['401'],
          '402': json(ref('Error'), 'Not enough minutes to start (`insufficient_minutes`)'),
          '403': errors['403'],
          '404': errors['404'],
          '409': json(ref('Error'), 'Agent not live, or nobody can be called (`conflict`)'),
          '429': errors['429'],
        },
      },
    },
    '/campaigns/{campaign_id}': {
      get: {
        tags: ['Campaigns'],
        operationId: 'getCampaign',
        summary: 'Get a campaign with progress',
        'x-scope': 'read',
        parameters: [idParam('campaign_id', 'campaign')],
        responses: {
          '200': json(ref('CampaignDetail')),
          '401': errors['401'],
          '404': errors['404'],
        },
      },
    },
    '/campaigns/{campaign_id}/launch': {
      post: {
        tags: ['Campaigns'],
        operationId: 'launchCampaign',
        summary: 'Launch a draft campaign',
        'x-scope': 'campaigns:write',
        parameters: [idParam('campaign_id', 'campaign'), idempotencyHeader],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['consent'],
                properties: { consent: ref('Consent') },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': json(ref('CampaignDetail')),
          '400': errors['400'],
          '402': json(ref('Error'), 'Not enough minutes to start (`insufficient_minutes`)'),
          '404': errors['404'],
          '409': json(
            ref('Error'),
            'Already launched, agent not live, or nobody can be called (`conflict`)',
          ),
        },
      },
    },
    ...Object.fromEntries(
      (['pause', 'resume', 'stop'] as const).map((action) => [
        `/campaigns/{campaign_id}/${action}`,
        {
          post: {
            tags: ['Campaigns'],
            operationId: `${action}Campaign`,
            summary: {
              pause: 'Pause a running campaign',
              resume: 'Resume a paused campaign',
              stop: 'Stop a campaign (people not yet called are cancelled)',
            }[action],
            'x-scope': 'campaigns:write',
            parameters: [idParam('campaign_id', 'campaign'), idempotencyHeader],
            responses: {
              '200': json(ref('CampaignDetail')),
              '404': errors['404'],
              '409': json(ref('Error'), 'Not possible in the current status (`conflict`)'),
            },
          },
        },
      ]),
    ),
    '/calls': {
      get: {
        tags: ['Calls'],
        operationId: 'listCalls',
        summary: 'List calls (newest first)',
        'x-scope': 'read',
        parameters: [
          { name: 'campaign_id', in: 'query', schema: uuid },
          { name: 'status', in: 'query', schema: ref('CallStatus') },
          {
            name: 'from',
            in: 'query',
            description: 'Calls started at or after (ISO 8601).',
            schema: ts,
          },
          { name: 'to', in: 'query', description: 'Calls started before (ISO 8601).', schema: ts },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          },
          {
            name: 'cursor',
            in: 'query',
            description: 'The `next_cursor` from the previous page.',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': json({
            type: 'object',
            required: ['data', 'next_cursor'],
            properties: {
              data: { type: 'array', items: ref('Call') },
              next_cursor: { type: ['string', 'null'] },
            },
          }),
          '401': errors['401'],
        },
      },
    },
    '/calls/{call_id}': {
      get: {
        tags: ['Calls'],
        operationId: 'getCall',
        summary: 'Get a call with its transcript',
        description:
          'The transcript text is included only if the key’s owner may read transcripts under your organization’s setting.',
        'x-scope': 'read',
        parameters: [idParam('call_id', 'call')],
        responses: { '200': json(ref('CallDetail')), '401': errors['401'], '404': errors['404'] },
      },
    },
  },
  webhooks: {
    'call.completed': {
      post: {
        summary: 'A call finished and its billing was decided',
        requestBody: { content: { 'application/json': { schema: ref('CallCompletedEvent') } } },
        responses: { '2XX': { description: 'Return any 2xx status within 10 seconds.' } },
      },
    },
    'campaign.completed': {
      post: {
        summary: 'A campaign finished, was stopped or failed',
        requestBody: { content: { 'application/json': { schema: ref('CampaignCompletedEvent') } } },
        responses: { '2XX': { description: 'Return any 2xx status within 10 seconds.' } },
      },
    },
    'balance.low': {
      post: {
        summary: 'Your minute balance fell to your low-balance threshold',
        requestBody: { content: { 'application/json': { schema: ref('BalanceLowEvent') } } },
        responses: { '2XX': { description: 'Return any 2xx status within 10 seconds.' } },
      },
    },
  },
  components: {
    securitySchemes: {
      apiKey: {
        type: 'http',
        scheme: 'bearer',
        description:
          'Create a key in the dashboard under Developers. Send it as `Authorization: Bearer cak_live_…`. Keys have scopes: `read` and/or `campaigns:write`.',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message', 'request_id'],
            properties: {
              code: {
                type: 'string',
                enum: [
                  'unauthenticated',
                  'forbidden',
                  'not_found',
                  'validation_failed',
                  'conflict',
                  'rate_limited',
                  'org_suspended',
                  'insufficient_minutes',
                  'service_unavailable',
                  'internal_error',
                ],
              },
              message: { type: 'string' },
              request_id: { type: 'string', description: 'Quote this when contacting support.' },
              details: {},
            },
          },
        },
      },
      Balance: {
        type: 'object',
        required: ['available_minutes', 'held_minutes', 'deficit_minutes'],
        properties: {
          available_minutes: { type: 'integer', description: 'Minutes you can use now.' },
          held_minutes: { type: 'integer', description: 'Minutes reserved for calls in progress.' },
          deficit_minutes: {
            type: 'integer',
            description:
              'Minutes owed (calls that ran longer than reserved); taken from your next purchase.',
          },
        },
      },
      Compliance: {
        type: 'object',
        required: ['version', 'text'],
        properties: { version: { type: 'string' }, text: { type: 'string' } },
      },
      Consent: {
        type: 'object',
        required: ['confirmed', 'version'],
        additionalProperties: false,
        properties: {
          confirmed: { const: true },
          version: { type: 'string', description: 'The `version` from GET /compliance.' },
        },
      },
      Agent: {
        type: 'object',
        required: ['id', 'name', 'status', 'language', 'voice', 'created_at', 'updated_at'],
        properties: {
          id: uuid,
          name: { type: 'string' },
          status: {
            type: 'string',
            enum: [
              'draft',
              'submitted',
              'in_setup',
              'changes_requested',
              'live',
              'update_pending',
              'paused',
              'archived',
            ],
            description: 'Only `live` (and `update_pending`) agents can call.',
          },
          language: { type: ['string', 'null'], enum: ['english', 'hindi', 'hinglish', null] },
          voice: { type: ['string', 'null'], enum: ['female', 'male', null] },
          created_at: ts,
          updated_at: ts,
        },
      },
      CampaignStatus: {
        type: 'string',
        enum: ['draft', 'scheduled', 'running', 'paused', 'completed', 'stopped', 'failed'],
      },
      Campaign: {
        type: 'object',
        required: [
          'id',
          'name',
          'status',
          'blocked_reason',
          'purpose',
          'agent_id',
          'schedule_start_at',
          'window_start',
          'window_end',
          'days_of_week',
          'started_at',
          'completed_at',
          'stop_reason',
          'created_at',
        ],
        properties: {
          id: uuid,
          name: { type: 'string' },
          status: ref('CampaignStatus'),
          blocked_reason: {
            type: ['string', 'null'],
            description:
              'Why a running campaign is waiting: `outside_window`, `insufficient_minutes`, `agent_not_live`, `agent_busy`, `platform_paused`, `org_suspended`.',
          },
          purpose: { type: 'string', enum: ['service', 'transactional', 'promotional'] },
          agent_id: uuid,
          schedule_start_at: tsNull,
          window_start: { type: 'string', example: '10:00', description: 'India time.' },
          window_end: { type: 'string', example: '19:00', description: 'India time.' },
          days_of_week: {
            type: 'array',
            items: { type: 'integer', minimum: 0, maximum: 6 },
            description: '0 = Sunday.',
          },
          started_at: tsNull,
          completed_at: tsNull,
          stop_reason: { type: ['string', 'null'] },
          created_at: ts,
        },
      },
      CampaignDetail: {
        allOf: [
          ref('Campaign'),
          {
            type: 'object',
            required: ['progress'],
            properties: {
              progress: {
                type: 'object',
                required: ['total', 'done', 'calls', 'answered', 'billed_minutes', 'by_status'],
                properties: {
                  total: { type: 'integer', description: 'People in the campaign.' },
                  done: { type: 'integer', description: 'People with a final result.' },
                  calls: { type: 'integer' },
                  answered: { type: 'integer' },
                  billed_minutes: { type: 'integer' },
                  by_status: { type: 'object', additionalProperties: { type: 'integer' } },
                },
              },
            },
          },
        ],
      },
      CreateCampaign: {
        type: 'object',
        required: ['name', 'agent_id', 'purpose', 'contacts'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 100 },
          agent_id: uuid,
          purpose: {
            type: 'string',
            enum: ['service', 'transactional', 'promotional'],
            description: 'Promotional campaigns must be enabled for your account first.',
          },
          contacts: {
            type: 'array',
            minItems: 1,
            maxItems: 10000,
            items: {
              type: 'object',
              required: ['phone'],
              additionalProperties: false,
              properties: {
                phone: { type: 'string', example: '+919876543210' },
                name: { type: 'string' },
              },
            },
          },
          launch: { type: 'boolean', default: true },
          consent: ref('Consent'),
          schedule_start_at: tsNull,
          window_start: { type: 'string', example: '10:00' },
          window_end: { type: 'string', example: '19:00' },
          days_of_week: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
          est_minutes_per_call: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
        },
      },
      CallStatus: { type: 'string', enum: ['answered', 'no_answer', 'busy', 'failed'] },
      Call: {
        type: 'object',
        required: [
          'id',
          'campaign_id',
          'agent_id',
          'to',
          'status',
          'duration_seconds',
          'billed_minutes',
          'started_at',
          'summary',
        ],
        properties: {
          id: uuid,
          campaign_id: uuidNull,
          agent_id: uuidNull,
          to: { type: 'string', example: '+919876543210' },
          status: ref('CallStatus'),
          duration_seconds: { type: ['integer', 'null'] },
          billed_minutes: {
            type: 'integer',
            description: 'Answered calls: started minutes. Others: 0.',
          },
          started_at: ts,
          summary: { type: ['string', 'null'] },
        },
      },
      CallDetail: {
        allOf: [
          ref('Call'),
          {
            type: 'object',
            required: ['transcript'],
            properties: {
              transcript: {
                type: 'object',
                required: ['state', 'text'],
                properties: {
                  state: {
                    type: 'string',
                    enum: ['not_available', 'pending', 'available', 'unavailable', 'purged'],
                  },
                  text: { type: ['string', 'null'] },
                },
              },
            },
          },
        ],
      },
      Event: {
        type: 'object',
        required: ['id', 'type', 'created_at', 'data'],
        properties: {
          id: { ...uuid, description: 'Unique per event; use it to ignore duplicates.' },
          type: { type: 'string' },
          created_at: ts,
          data: { type: 'object' },
        },
      },
      CallCompletedEvent: {
        allOf: [
          ref('Event'),
          {
            type: 'object',
            properties: {
              type: { const: 'call.completed' },
              data: {
                type: 'object',
                properties: {
                  call_id: uuid,
                  campaign_id: uuidNull,
                  agent_id: uuidNull,
                  to: { type: 'string' },
                  status: ref('CallStatus'),
                  duration_seconds: { type: ['integer', 'null'] },
                  billed_minutes: { type: 'integer' },
                  started_at: ts,
                  summary: { type: ['string', 'null'] },
                },
              },
            },
          },
        ],
      },
      CampaignCompletedEvent: {
        allOf: [
          ref('Event'),
          {
            type: 'object',
            properties: {
              type: { const: 'campaign.completed' },
              data: {
                type: 'object',
                properties: {
                  campaign_id: uuid,
                  name: { type: 'string' },
                  status: { type: 'string', enum: ['completed', 'stopped', 'failed'] },
                  stop_reason: { type: ['string', 'null'] },
                  completed_at: ts,
                  recipients: { type: 'integer' },
                  answered: { type: 'integer' },
                  billed_minutes: { type: 'integer' },
                },
              },
            },
          },
        ],
      },
      BalanceLowEvent: {
        allOf: [
          ref('Event'),
          {
            type: 'object',
            properties: {
              type: { const: 'balance.low' },
              data: {
                type: 'object',
                properties: {
                  available_minutes: { type: 'integer' },
                  threshold_minutes: { type: 'integer' },
                },
              },
            },
          },
        ],
      },
    },
  },
} as const;

export type OpenApiDocument = typeof OPENAPI;
