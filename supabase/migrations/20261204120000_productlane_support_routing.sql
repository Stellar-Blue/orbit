-- ENG-8892: Productlane → Attio support routing.
--
-- Secrets are NOT stored here: integration_settings is readable by every employee. Store them in
-- the vault (service role), before the webhook is pointed at Orbit:
--   SELECT public.vault_set_secret('productlane:webhook_secret', '<signing secret>');
--   SELECT public.vault_set_secret('productlane:api_key', '<Productlane API key>');
--   SELECT public.vault_set_secret('attio:api_key', '<Attio API key>');

ALTER TABLE public.integration_settings DROP CONSTRAINT IF EXISTS integration_settings_provider_check;
ALTER TABLE public.integration_settings
  ADD CONSTRAINT integration_settings_provider_check CHECK (provider IN ('slack', 'm365', 'productlane'));

INSERT INTO public.integration_settings (provider, key, value, description) VALUES
  ('productlane', 'support_mailbox', '""', 'Support mailbox the account manager notifications are sent as (Graph Send As)'),
  ('productlane', 'thread_url_template', '""', 'Link to a Productlane thread; {threadId} is replaced'),
  ('productlane', 'company_url_template', '""', 'Link to a client''s company view in Productlane; {companyId} is replaced'),
  ('productlane', 'agent_actor_id', '""', 'actor_id of the Productlane Agent in thread timeline events')
ON CONFLICT (provider, key) DO NOTHING;

-- Every verified delivery and its result. The event id is Productlane-Event-Id, so a redelivery is dropped.
CREATE TABLE IF NOT EXISTS public.productlane_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  thread_id TEXT,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'skipped', 'failed')),
  attempts INT NOT NULL DEFAULT 0,
  result TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS productlane_events_thread_idx ON public.productlane_events (thread_id, received_at);
CREATE INDEX IF NOT EXISTS productlane_events_waiting_idx ON public.productlane_events (status)
  WHERE status IN ('pending', 'processing', 'failed');

-- One row per Productlane thread. attio_company_id NULL means the client is not mapped.
CREATE TABLE IF NOT EXISTS public.productlane_threads (
  thread_id TEXT PRIMARY KEY,
  attio_company_id TEXT,
  productlane_company_id TEXT,
  contact_email TEXT NOT NULL,
  channel TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'done')),
  agent_replied BOOLEAN NOT NULL DEFAULT false,
  assignee_email TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  handed_off_at TIMESTAMPTZ,
  first_response_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by_agent BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS productlane_threads_company_idx ON public.productlane_threads (attio_company_id);
CREATE INDEX IF NOT EXISTS productlane_threads_awaiting_idx ON public.productlane_threads (handed_off_at)
  WHERE status = 'open' AND first_response_at IS NULL;

-- Server-side only (service role), like integration_outbox: no user policies.
ALTER TABLE public.productlane_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.productlane_threads ENABLE ROW LEVEL SECURITY;
