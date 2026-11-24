import { OPENAPI } from '@agex/shared/openapi';
import type { ReactNode } from 'react';

type Schema = Record<string, unknown>;
const schemas = OPENAPI.components.schemas as unknown as Record<string, Schema>;
const ERROR_CODES = (
  (
    (schemas.Error!.properties as Record<string, Schema>).error!.properties as Record<
      string,
      Schema
    >
  ).code!.enum as string[]
).slice();

function resolve(schema: Schema | undefined): Schema {
  if (!schema) return {};
  const ref = schema.$ref as string | undefined;
  if (ref) return resolve(schemas[ref.split('/').pop()!]);
  if (schema.allOf) {
    const merged: Schema = { type: 'object', properties: {}, required: [] };
    for (const part of schema.allOf as Schema[]) {
      const p = resolve(part);
      Object.assign(merged.properties as Schema, p.properties ?? {});
      (merged.required as string[]).push(...((p.required as string[]) ?? []));
    }
    return merged;
  }
  return schema;
}

function typeLabel(schema: Schema): string {
  const s = resolve(schema);
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum)
    return (s.enum as unknown[])
      .filter((v) => v !== null)
      .map((v) => `"${v}"`)
      .join(' | ');
  const t = Array.isArray(s.type)
    ? (s.type as string[]).join(' | ')
    : (s.type as string | undefined);
  if (t === 'array') return `array of ${typeLabel((s.items as Schema) ?? {})}`;
  if (s.format === 'uuid') return 'uuid';
  if (s.format === 'date-time') return t?.includes('null') ? 'datetime | null' : 'datetime';
  return t ?? 'object';
}

/** Flattens an object schema into rows (one level of nesting shown with dotted names). */
function fieldRows(
  schema: Schema,
  prefix = '',
  depth = 0,
): { name: string; type: string; required: boolean; description?: string }[] {
  const s = resolve(schema);
  const props = (s.properties ?? {}) as Record<string, Schema>;
  const required = new Set((s.required as string[]) ?? []);
  return Object.entries(props).flatMap(([name, prop]) => {
    const r = resolve(prop);
    const row = {
      name: `${prefix}${name}`,
      type: typeLabel(prop),
      required: required.has(name),
      description: (prop.description ?? r.description) as string | undefined,
    };
    const nested = depth < 2 && r.properties ? fieldRows(r, `${prefix}${name}.`, depth + 1) : [];
    const arrayItems = resolve(r.items as Schema);
    const nestedArray =
      depth < 2 && r.type === 'array' && arrayItems.properties
        ? fieldRows(arrayItems, `${prefix}${name}[].`, depth + 1)
        : [];
    return [row, ...nested, ...nestedArray];
  });
}

function Fields({ schema }: { schema: Schema }) {
  const rows = fieldRows(schema);
  if (!rows.length) return null;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Field</th>
            <th>Type</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="mono">
                {r.name}
                {r.required ? <span className="muted"> *</span> : null}
              </td>
              <td className="mono small">{r.type}</td>
              <td className="small">
                <Text>{r.description}</Text>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Renders `backtick` spans from spec text as inline code. */
function Text({ children }: { children?: string }) {
  if (!children) return null;
  return (
    <>
      {children
        .split(/(`[^`]+`)/)
        .map((part, i) =>
          part.startsWith('`') && part.endsWith('`') ? (
            <code key={i}>{part.slice(1, -1)}</code>
          ) : (
            part
          ),
        )}
    </>
  );
}

function Code({ children }: { children: string }) {
  return (
    <pre className="code">
      <code>{children}</code>
    </pre>
  );
}

const anchor = (method: string, path: string) =>
  `${method}-${path}`
    .replace(/[{}]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .toLowerCase();

interface Operation {
  method: string;
  path: string;
  op: Schema;
}

const OPERATIONS: Operation[] = Object.entries(
  OPENAPI.paths as unknown as Record<string, Record<string, Schema>>,
).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => ({ method, path, op })),
);
const TAGS = OPENAPI.tags.map((t) => t.name);

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="docs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function OperationDoc({ method, path, op }: Operation) {
  const params = ((op.parameters as Schema[]) ?? []).filter(
    (p) => p.in !== 'header' || p.name === 'Idempotency-Key',
  );
  const body = (op.requestBody as Schema | undefined)?.content as
    Record<string, { schema: Schema }> | undefined;
  const responses = op.responses as Record<string, Schema>;
  const success = Object.entries(responses).find(([code]) => code.startsWith('2'));
  const successSchema = (success?.[1].content as Record<string, { schema: Schema }> | undefined)?.[
    'application/json'
  ]?.schema;
  const errorCodes = Object.entries(responses).filter(([code]) => !code.startsWith('2'));
  return (
    <div id={anchor(method, path)} className="docs-op">
      <h3>
        <span className={`method ${method}`}>{method.toUpperCase()}</span>{' '}
        <span className="mono">{path}</span>
      </h3>
      <p>
        <strong>{op.summary as string}</strong>
        {op.description ? (
          <>
            {' '}
            <Text>{op.description as string}</Text>
          </>
        ) : null}
      </p>
      <p className="small muted">
        Scope: <code>{op['x-scope'] as string}</code>
      </p>
      {params.length ? (
        <>
          <h4>Parameters</h4>
          <div className="table-wrap">
            <table>
              <tbody>
                {params.map((p) => (
                  <tr key={`${p.in}-${p.name}`}>
                    <td className="mono">
                      {p.name as string}
                      {p.required ? <span className="muted"> *</span> : null}
                    </td>
                    <td className="small muted">{p.in as string}</td>
                    <td className="mono small">{typeLabel((p.schema as Schema) ?? {})}</td>
                    <td className="small">
                      <Text>{p.description as string | undefined}</Text>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {body ? (
        <>
          <h4>Request body</h4>
          <Fields schema={body['application/json']!.schema} />
        </>
      ) : null}
      {successSchema ? (
        <>
          <h4>Response {success![0]}</h4>
          <Fields schema={successSchema} />
        </>
      ) : null}
      {errorCodes.length ? (
        <p className="small muted">
          Errors:{' '}
          {errorCodes
            .map(([code, r]) => `${code} ${(r.description as string).replace(/`/g, '')}`)
            .join(' · ')}
        </p>
      ) : null}
    </div>
  );
}

/**
 * API reference, generated from the OpenAPI file. `brand` replaces our name for reseller partners
 * (their docs then use brand-neutral webhook header names, which are sent alongside ours).
 */
export function ApiDocs({
  brand,
  base,
  platform,
}: {
  brand: string;
  base: string;
  platform: boolean;
}) {
  const H = platform ? 'CallingAgex' : 'Webhook';
  return (
    <div className="site-container docs">
      <nav className="docs-nav" aria-label="API reference">
        <strong>Guide</strong>
        <a href="#start">Getting started</a>
        <a href="#auth">Authentication</a>
        <a href="#errors">Errors</a>
        <a href="#limits">Rate limits & retries</a>
        <a href="#pagination">Pagination</a>
        <a href="#webhooks">Webhooks</a>
        {TAGS.map((tag) => (
          <div key={tag} className="stack" style={{ gap: '0.25rem' }}>
            <strong style={{ marginTop: '0.75rem' }}>{tag}</strong>
            {OPERATIONS.filter(({ op }) => (op.tags as string[]).includes(tag)).map(
              ({ method, path }) => (
                <a key={method + path} href={`#${anchor(method, path)}`} className="mono small">
                  {method.toUpperCase()} {path}
                </a>
              ),
            )}
          </div>
        ))}
        {platform ? (
          <a href="/api/v1/openapi.json" style={{ marginTop: '0.75rem' }}>
            OpenAPI file (JSON)
          </a>
        ) : null}
      </nav>

      <div className="docs-body">
        <p className="eyebrow">API v1</p>
        <h1>{brand} API</h1>
        <p className="lead">{OPENAPI.info.description}</p>

        <Section id="start" title="Getting started">
          <ol>
            <li>Ask us to enable API access for your account (Help button in the dashboard).</li>
            <li>
              In the dashboard, go to <strong>Developers</strong> and create a key. Choose
              &quot;Allow starting campaigns&quot; if your system will start calls.
            </li>
            <li>Make sure you have a live agent and enough minutes.</li>
            <li>Start a campaign:</li>
          </ol>
          <Code>{`curl ${base}/campaigns \\
  -H "Authorization: Bearer $API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: crm-batch-2026-11-22" \\
  -d '{
    "name": "Renewals November",
    "agent_id": "AGENT_ID",
    "purpose": "service",
    "contacts": [{ "phone": "+919876543210", "name": "Ravi" }],
    "consent": { "confirmed": true, "version": "VERSION_FROM_GET_/compliance" }
  }'`}</Code>
          <p>
            Base URL: <code>{base}</code>. All requests and responses are JSON. Times are ISO 8601
            (UTC); calling windows are India time.
          </p>
        </Section>

        <Section id="auth" title="Authentication">
          <p>
            Send your key in the <code>Authorization</code> header: <code>Bearer cak_live_…</code>.
            Keep keys on your server; never put them in a website or mobile app.
          </p>
          <ul>
            <li>
              <code>read</code>: balance, agents, campaigns and calls.
            </li>
            <li>
              <code>campaigns:write</code>: create, launch, pause, resume and stop campaigns.
            </li>
          </ul>
          <p>
            A key acts on behalf of the admin who created it. It stops working when it is revoked,
            or when that person leaves the organization or is no longer an admin.
          </p>
        </Section>

        <Section id="errors" title="Errors">
          <p>Errors use HTTP status codes and always have the same body:</p>
          <Code>{`{
  "error": {
    "code": "insufficient_minutes",
    "message": "You need at least 50 minutes to start this campaign.",
    "request_id": "req_…"
  }
}`}</Code>
          <p>
            <code>code</code> is stable and safe to branch on:{' '}
            {ERROR_CODES.map((c, i) => (
              <span key={c}>
                {i ? ', ' : ''}
                <code>{c}</code>
              </span>
            ))}
            . Quote <code>request_id</code> when contacting support.
          </p>
        </Section>

        <Section id="limits" title="Rate limits & retries">
          <p>
            Each key can make <strong>120 requests per minute</strong>. Every response includes{' '}
            <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code> and{' '}
            <code>X-RateLimit-Reset</code>; a <code>429</code> includes <code>Retry-After</code>.
          </p>
          <p>
            POST requests accept an <code>Idempotency-Key</code> header. If a request times out,
            retry it with the same key: within 24 hours you get the original response and the action
            is not repeated. Reusing a key with a different body returns <code>409</code>.
          </p>
        </Section>

        <Section id="pagination" title="Pagination">
          <p>
            <code>GET /calls</code> returns up to <code>limit</code> items (max 100) and a{' '}
            <code>next_cursor</code>. Pass it as <code>cursor</code> to get the next page; it is{' '}
            <code>null</code> on the last page.
          </p>
        </Section>

        {TAGS.map((tag) => (
          <Section key={tag} id={`tag-${tag.toLowerCase()}`} title={tag}>
            {OPERATIONS.filter(({ op }) => (op.tags as string[]).includes(tag)).map((o) => (
              <OperationDoc key={o.method + o.path} {...o} />
            ))}
          </Section>
        ))}

        <Section id="webhooks" title="Webhooks">
          <p>
            Add an https endpoint under <strong>Developers → Webhooks</strong> and choose events. We
            POST JSON like this, and expect any <code>2xx</code> within 10 seconds. Failed
            deliveries are retried after 1, 5, 30, 120, 360, 720 and 1,440 minutes. Events can
            arrive more than once or out of order: use <code>id</code> to ignore duplicates.
          </p>
          <Code>{`POST /your/endpoint
${H}-Event: call.completed
${H}-Delivery: 3b1c…
${H}-Signature: t=1763800000,v1=5f2a…

{
  "id": "e7d4…",
  "type": "call.completed",
  "created_at": "2026-11-22T10:15:00Z",
  "data": { "call_id": "…", "status": "answered", "billed_minutes": 2, … }
}`}</Code>
          {(['call.completed', 'campaign.completed', 'balance.low'] as const).map((event) => {
            const name = {
              'call.completed': 'CallCompletedEvent',
              'campaign.completed': 'CampaignCompletedEvent',
              'balance.low': 'BalanceLowEvent',
            }[event];
            const data = ((resolve(schemas[name]!).properties as Record<string, Schema>).data ??
              {}) as Schema;
            return (
              <div key={event} className="docs-op">
                <h3 className="mono">{event}</h3>
                <p>
                  {
                    (OPENAPI.webhooks as unknown as Record<string, { post: { summary: string } }>)[
                      event
                    ]!.post.summary
                  }
                  .
                </p>
                <Fields schema={data} />
              </div>
            );
          })}
          <h3>Verifying the signature</h3>
          <p>
            Compute an HMAC-SHA256 of <code>{'"<t>.<raw body>"'}</code> with your endpoint&apos;s
            signing secret and compare it with <code>v1</code>. Reject events whose <code>t</code>{' '}
            is more than 5 minutes old.
          </p>
          <Code>{`// Node.js (Express): use the raw body, not parsed JSON
import crypto from 'node:crypto';

function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}`}</Code>
          <Code>{`# Python
import hmac, hashlib, time

def verify(raw_body: bytes, header: str, secret: str) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    if abs(time.time() - int(parts["t"])) > 300:
        return False
    expected = hmac.new(secret.encode(), f"{parts['t']}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts["v1"])`}</Code>
        </Section>
      </div>
    </div>
  );
}
