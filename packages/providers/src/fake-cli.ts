/**
 * Local demo: runs the fake HumanAwaaz API on http://127.0.0.1:4900 with two demo agents.
 *   pnpm --filter @agex/providers fake-server
 * Point the worker at it with HUMANAWAAZ_BASE_URL=http://127.0.0.1:4900 HUMANAWAAZ_API_KEY=vk_fake_dev
 */
import { startFakeHumanAwaaz } from './fake';

const fake = await startFakeHumanAwaaz({ port: 4900, apiKey: 'vk_fake_dev', callDelayMs: 15_000 });
fake.addAgent({
  agent_id: 'demo-live-agent',
  name: 'Demo agent (live)',
  state: 'live',
  phone_number: '+918000000001',
});
fake.addAgent({
  agent_id: 'demo-draft-agent',
  name: 'Demo agent (draft)',
  state: 'draft',
  phone_number: null,
});
process.stdout.write(
  `Fake HumanAwaaz running at ${fake.url} (key vk_fake_dev). Agents: demo-live-agent, demo-draft-agent.\n` +
    'Test calls complete 15 s after they are placed.\n',
);
