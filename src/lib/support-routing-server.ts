import { SupabaseClient } from '@supabase/supabase-js';
import { getVaultSecret, setVaultSecret } from '@/lib/integrations/server';
import {
  graphCreateInboxRule,
  graphCreateSubscription,
  graphDeleteInboxRule,
  graphDeleteSubscription,
  graphGetMailboxMessage,
  graphGetMessage,
  graphListInboxRules,
  graphMessagesFrom,
  graphRenewSubscription,
  graphSendMail,
  graphSendMime,
  graphUpdateInboxRule,
} from '@/lib/integrations/outlook';
import { randomBytes } from 'node:crypto';
import { getAttioKey } from '@/lib/integrations/attio';
import {
  applyMailReply,
  buildClientReplyMime,
  buildManagerCopyMime,
  ClientEmail,
  EMAIL_CHANNEL,
  latestClientEmail,
  replyWithAuthor,
  applyProductlaneEvent,
  buildNotificationMessage,
  companySupportStats,
  CompanySupportStats,
  ConversationMessage,
  CrmEmail,
  emailDomain,
  firstManagerReplyAt,
  MAIL_MISSED_EVENT,
  MAIL_REPLY_EVENT,
  MailReply,
  MissedEmail,
  missedEmailThread,
  missedManagerEmail,
  REDIRECT_RULE_NAME,
  redirectRule,
  redirectScopes,
  NotificationKind,
  parseProductlaneEvent,
  parseTimeline,
  productlaneLinkToSet,
  messageAuthor,
  messageRecipients,
  messageText,
  needsMessageAuthor,
  needsTimeline,
  parseMailboxEmail,
  parseMailReply,
  readTimeline,
  SupportThread,
  ThreadNotStoredError,
  TimelineFacts,
  WorkspaceMember,
} from '@/lib/support-routing';

/**
 * I/O around the support-routing rules: Productlane API, Attio API, Graph mail and Orbit's tables.
 * Secrets live in Supabase Vault; the non-secret settings in `integration_settings` (provider
 * `productlane`).
 */

const ATTIO_API = 'https://api.attio.com/v2';
const PRODUCTLANE_API = 'https://productlane.com/api/v2';
const REQUEST_TIMEOUT_MS = 15_000;
/** An event that failed this many times stays failed and needs a person. */
export const MAX_EVENT_ATTEMPTS = 5;
/** A claim older than this belongs to a run that died; the retry job takes the event back. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

export const WEBHOOK_SECRET_NAME = 'productlane:webhook_secret';
export const PRODUCTLANE_KEY_NAME = 'productlane:api_key';
/** Graph echoes this in every reply-mailbox notification; Orbit makes it once and keeps it in the vault. */
const REPLY_CLIENT_STATE_NAME = 'productlane:reply_client_state';
const DAY_MS = 86_400_000;
const REPLY_SUBSCRIPTION_DAYS = 6;
const REPLY_RENEW_WITHIN_MS = 48 * 3_600_000;
/** The non-secret settings rows under provider `productlane`, edited in Settings > Integrations. */
export const PRODUCTLANE_SETTING_KEYS = ['support_mailbox', 'reply_mailbox', 'thread_url_template', 'company_url_template'] as const;

const ACCOUNT_MANAGER_SLUGS = ['account_manager', 'second_account_manager'];

/** The company attributes Orbit owns in Attio, created by `ensureCompanyAttributes`. */
export const COMPANY_ATTRIBUTES = [
  { api_slug: 'productlane_link', title: 'Productlane link', type: 'text' },
  { api_slug: 'awaiting_first_response', title: 'Awaiting first response', type: 'checkbox' },
  { api_slug: 'last_ticket_at', title: 'Last ticket at', type: 'timestamp' },
  { api_slug: 'open_tickets', title: 'Open tickets', type: 'number' },
  { api_slug: 'resolved_by_agent_total', title: 'Resolved by Agent, total', type: 'number' },
  { api_slug: 'tickets_last_90_days', title: 'Tickets last 90 days', type: 'number' },
  { api_slug: 'resolved_by_agent_last_90_days', title: 'Resolved by Agent, last 90 days', type: 'number' },
  { api_slug: 'avg_first_response_hours_90_days', title: 'Avg first response, last 90 days (hours)', type: 'number' },
];

export interface SupportRoutingConfig {
  attioKey: string;
  productlaneKey: string;
  supportMailbox: string;
  threadUrlTemplate: string;
  companyUrlTemplate: string;
  /** Optional: without it account managers reply from Outlook with the support address on CC. */
  replyMailbox: string;
}

export async function loadSupportRoutingConfig(admin: SupabaseClient): Promise<SupportRoutingConfig> {
  const [attioKey, productlaneKey, settings] = await Promise.all([
    getAttioKey(admin),
    getVaultSecret(admin, PRODUCTLANE_KEY_NAME),
    admin.from('integration_settings').select('key,value').eq('provider', 'productlane'),
  ]);
  if (settings.error) throw new Error(`Could not read productlane settings: ${settings.error.message}`);
  const values = new Map((settings.data || []).map(row => [row.key as string, String(row.value ?? '')]));
  const config: SupportRoutingConfig = {
    attioKey: attioKey || '',
    productlaneKey: productlaneKey || '',
    supportMailbox: values.get('support_mailbox') || '',
    threadUrlTemplate: values.get('thread_url_template') || '',
    companyUrlTemplate: values.get('company_url_template') || '',
    replyMailbox: values.get('reply_mailbox') || '',
  };
  const missing = Object.entries(config).filter(([name, value]) => !value && name !== 'replyMailbox').map(([name]) => name);
  if (missing.length) throw new Error(`Support routing is not configured: missing ${missing.join(', ')}`);
  return config;
}

// ---------- Attio ----------

async function attio(config: SupportRoutingConfig, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const response = await fetch(`${ATTIO_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.attioKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Attio ${init.method || 'GET'} ${path} failed with HTTP ${response.status}: ${detail.slice(0, 200)}`);
  }
  return response.json();
}

type AttioValues = Record<string, Array<Record<string, unknown>>>;

async function findCompanyIdByDomain(config: SupportRoutingConfig, domain: string): Promise<string | null> {
  const result = await attio(config, '/objects/companies/records/query', {
    method: 'POST',
    body: JSON.stringify({ filter: { domains: { domain: { $eq: domain } } }, limit: 1 }),
  });
  const records = result.data as Array<{ id: { record_id: string } }>;
  return records[0]?.id.record_id ?? null;
}

async function getCompanyValues(config: SupportRoutingConfig, companyId: string): Promise<AttioValues> {
  const result = await attio(config, `/objects/companies/records/${companyId}`);
  const record = result.data as { values: AttioValues };
  return record.values;
}

async function updateCompany(config: SupportRoutingConfig, companyId: string, values: Record<string, unknown>): Promise<void> {
  await attio(config, `/objects/companies/records/${companyId}`, {
    method: 'PATCH',
    body: JSON.stringify({ data: { values } }),
  });
}

async function workspaceMemberEmails(config: SupportRoutingConfig): Promise<Map<string, string>> {
  const result = await attio(config, '/workspace_members');
  const members = result.data as Array<{ id: { workspace_member_id: string }; email_address: string }>;
  return new Map(members.map(member => [member.id.workspace_member_id, member.email_address.toLowerCase()]));
}

interface ClientAccount {
  name: string;
  managerEmails: string[];
}

async function getClientAccount(config: SupportRoutingConfig, companyId: string, members: Map<string, string>): Promise<ClientAccount> {
  const values = await getCompanyValues(config, companyId);
  const managerEmails = ACCOUNT_MANAGER_SLUGS
    .map(slug => values[slug]?.[0]?.referenced_actor_id as string | undefined)
    .map(memberId => (memberId ? members.get(memberId) : undefined))
    .filter((email): email is string => !!email);
  const name = (values.name?.[0]?.value as string | undefined) || 'Unknown client';
  return { name, managerEmails };
}

/** Emails Attio synced with the contact since the handoff. Endpoint and shape still to be confirmed against Attio's API reference. */
async function listEmailsWithContact(config: SupportRoutingConfig, contactEmail: string, since: string): Promise<CrmEmail[]> {
  const query = new URLSearchParams({ participant_email_address: contactEmail, sent_at_gt: since, limit: '100' });
  const result = await attio(config, `/emails?${query.toString()}`);
  const emails = result.data as Array<{
    sent_at: string;
    from: { email_address: string };
    to?: Array<{ email_address: string }>;
    cc?: Array<{ email_address: string }>;
  }>;
  return emails.map(email => ({
    from: email.from.email_address,
    recipients: [...(email.to || []), ...(email.cc || [])].map(recipient => recipient.email_address),
    sentAt: email.sent_at,
  }));
}

/** Creates the Orbit-owned company attributes that do not exist yet. Safe to run on every daily job. */
export async function ensureCompanyAttributes(config: SupportRoutingConfig): Promise<string[]> {
  const result = await attio(config, '/objects/companies/attributes');
  const existing = new Set((result.data as Array<{ api_slug: string }>).map(attribute => attribute.api_slug));
  const missing = COMPANY_ATTRIBUTES.filter(attribute => !existing.has(attribute.api_slug));
  for (const attribute of missing) {
    await attio(config, '/objects/companies/attributes', {
      method: 'POST',
      body: JSON.stringify({
        data: {
          ...attribute,
          description: 'Maintained by Orbit from Productlane. Do not edit.',
          is_required: false,
          is_unique: false,
          is_multiselect: false,
          config: {},
        },
      }),
    });
  }
  return missing.map(attribute => attribute.api_slug);
}

function statsToAttioValues(stats: CompanySupportStats): Record<string, unknown> {
  return {
    awaiting_first_response: stats.awaiting_first_response,
    last_ticket_at: stats.last_ticket_at ?? [],
    open_tickets: stats.open_tickets,
    resolved_by_agent_total: stats.resolved_by_agent_total,
    tickets_last_90_days: stats.tickets_last_90_days,
    resolved_by_agent_last_90_days: stats.resolved_by_agent_last_90_days,
    avg_first_response_hours_90_days: stats.avg_first_response_hours_90_days ?? [],
  };
}

/** Rewrites the company's support attributes from Orbit's thread table, and sets the Productlane link if empty. */
export async function syncCompany(admin: SupabaseClient, config: SupportRoutingConfig, companyId: string): Promise<void> {
  const { data, error } = await admin.from('productlane_threads').select('*').eq('attio_company_id', companyId);
  if (error) throw new Error(`Could not read threads of Attio company ${companyId}: ${error.message}`);
  const threads = (data || []) as SupportThread[];

  const values = statsToAttioValues(companySupportStats(threads, Date.now()));
  const companyValues = await getCompanyValues(config, companyId);
  const existingLink = (companyValues.productlane_link?.[0]?.value as string | undefined) || null;
  const productlaneCompanyId = threads.find(thread => thread.productlane_company_id)?.productlane_company_id ?? null;
  const link = productlaneLinkToSet(existingLink, config.companyUrlTemplate, productlaneCompanyId);
  if (link) values.productlane_link = link;

  await updateCompany(config, companyId, values);
}

// ---------- Productlane ----------

async function productlane(config: SupportRoutingConfig, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const method = body === undefined ? 'GET' : 'POST';
  const response = await fetch(`${PRODUCTLANE_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.productlaneKey}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) throw new ProductlaneNotFoundError(path);
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Productlane ${method} ${path} failed with HTTP ${response.status} ${detail.slice(0, 300)}`);
  }
  return response.json();
}

/** A thread deleted in Productlane answers 404; its events can never succeed. */
class ProductlaneNotFoundError extends Error {
  constructor(path: string) {
    super(`Productlane ${path} failed with HTTP 404`);
  }
}

const THREAD_GONE = 'skipped: thread deleted in Productlane';

/** Skips every waiting event of a thread that no longer exists in Productlane. */
async function skipThreadEvents(admin: SupabaseClient, threadId: string): Promise<void> {
  const { error } = await admin
    .from('productlane_events')
    .update({ status: 'skipped', result: THREAD_GONE, processed_at: new Date().toISOString() })
    .eq('thread_id', threadId)
    .in('status', ['pending', 'failed', 'processing']);
  if (error) throw new Error(`Could not skip the events of deleted thread ${threadId}: ${error.message}`);
}

/**
 * Productlane retries a delivery only 3 times, so a thread.created can be lost. For a thread with
 * events but neither a stored row nor a thread.created event, store its current state from the API
 * as that event. shortcut: a thread.created delivered during this call can still race it; the
 * thread row upsert keeps one row, at worst one duplicate email.
 */
async function recoverMissingThreads(admin: SupabaseClient, config: SupportRoutingConfig, threadIds: string[]): Promise<void> {
  const [stored, created] = await Promise.all([
    admin.from('productlane_threads').select('thread_id').in('thread_id', threadIds),
    admin.from('productlane_events').select('thread_id').in('thread_id', threadIds).eq('event_type', 'thread.created'),
  ]);
  const lookupError = stored.error || created.error;
  if (lookupError) throw new Error(`Could not check stored threads: ${lookupError.message}`);
  const known = new Set([...(stored.data || []), ...(created.data || [])].map(row => row.thread_id as string));
  for (const threadId of threadIds.filter(id => !known.has(id))) {
    try {
      const snapshot = await productlane(config, `/threads/${encodeURIComponent(threadId)}`);
      const { error } = await admin.from('productlane_events').upsert(
        {
          event_id: `recovered-${threadId}`,
          event_type: 'thread.created',
          thread_id: threadId,
          payload: { type: 'thread.created', created_at: snapshot.created_at, data: snapshot },
        },
        { onConflict: 'event_id', ignoreDuplicates: true }
      );
      if (error) throw new Error(error.message);
      console.info('productlane thread recovered from the API', threadId);
    } catch (failure) {
      if (failure instanceof ProductlaneNotFoundError) {
        await skipThreadEvents(admin, threadId);
        continue;
      }
      console.warn('productlane thread recovery failed', threadId, failure instanceof Error ? failure.message : failure);
    }
  }
}

// shortcut: one page each (100 activities, 100 messages); enough for a support thread, page through if threads grow longer.
async function threadTimeline(config: SupportRoutingConfig, threadId: string) {
  const body = await productlane(config, `/threads/${encodeURIComponent(threadId)}/activities?limit=100`);
  return parseTimeline(body);
}

async function threadMessages(config: SupportRoutingConfig, threadId: string): Promise<unknown[]> {
  const body = await productlane(config, `/threads/${encodeURIComponent(threadId)}/messages?limit=100`);
  return Array.isArray(body.data) ? body.data : [];
}

async function productlaneMembers(config: SupportRoutingConfig): Promise<WorkspaceMember[]> {
  const body = await productlane(config, '/members?limit=100');
  const members = (Array.isArray(body.data) ? body.data : []) as Array<{ id: string; email?: string; name?: string }>;
  return members.map(member => ({ id: member.id, email: member.email || '', name: member.name || '' }));
}

// ---------- Events ----------

interface StoredEvent {
  event_id: string;
  event_type: string;
  thread_id: string;
  payload: unknown;
  received_at: string;
  attempts: number;
}

/** Stores a verified delivery. Returns false for a duplicate Productlane-Event-Id. */
export async function storeEvent(admin: SupabaseClient, eventId: string, body: unknown): Promise<{ stored: boolean; threadId: string | null }> {
  const receivedAt = new Date().toISOString();
  const event = parseProductlaneEvent(body, receivedAt);
  const row = {
    event_id: eventId,
    event_type: event?.type || 'unknown',
    thread_id: event?.threadId ?? null,
    payload: body,
    received_at: receivedAt,
    status: event ? 'pending' : 'skipped',
    result: event ? null : 'no thread id in payload',
  };
  const { data, error } = await admin
    .from('productlane_events')
    .upsert(row, { onConflict: 'event_id', ignoreDuplicates: true })
    .select('event_id');
  if (error) throw new Error(`Could not store Productlane event ${eventId}: ${error.message}`);
  return { stored: (data || []).length > 0, threadId: event?.threadId ?? null };
}

async function finishEvent(admin: SupabaseClient, eventId: string, status: 'processed' | 'skipped' | 'failed', result: string): Promise<void> {
  const { error } = await admin
    .from('productlane_events')
    .update({ status, result, processed_at: new Date().toISOString() })
    .eq('event_id', eventId);
  if (error) console.error('productlane event result not saved', eventId, error.message);
}

async function conversationOf(config: SupportRoutingConfig, threadId: string, members: WorkspaceMember[]): Promise<ConversationMessage[]> {
  const messages = await threadMessages(config, threadId);
  return messages
    .map(message => ({ author: messageAuthor(message, members), text: messageText(message), at: String((message as { created_at?: string }).created_at ?? '') }))
    .filter(message => message.author.type !== 'system' && message.text)
    .map(message => ({ author: message.author.name, text: message.text, at: message.at }));
}

async function notifyAccountManagers(
  config: SupportRoutingConfig,
  members: WorkspaceMember[],
  kind: NotificationKind,
  thread: SupportThread,
  client: ClientAccount
): Promise<void> {
  const conversation = await conversationOf(config, thread.thread_id, members);
  const message = buildNotificationMessage({
    kind,
    thread,
    clientName: client.name,
    managerEmails: client.managerEmails,
    conversation,
    threadUrl: config.threadUrlTemplate.replace('{threadId}', encodeURIComponent(thread.thread_id)),
    supportMailbox: config.supportMailbox,
    replyMailbox: config.replyMailbox,
  });
  const sent = await graphSendMail(config.supportMailbox, message);
  if (!sent.ok) throw new Error(`Graph sendMail for thread ${thread.thread_id} failed with HTTP ${sent.status} ${sent.code ?? ''}`);
}

/** Resolves the Attio company of a new thread's contact; null means "client not mapped". */
async function mapClient(config: SupportRoutingConfig, contactEmail: string | undefined): Promise<string | null> {
  const domain = contactEmail ? emailDomain(contactEmail) : null;
  if (!domain) return null;
  return findCompanyIdByDomain(config, domain);
}

/**
 * Posts an account manager's emailed reply into its Productlane thread. State and stats are saved
 * first and the post is the last step, so a retry never posts the reply twice.
 */
async function postMailReply(
  admin: SupabaseClient,
  config: SupportRoutingConfig,
  stored: StoredEvent,
  current: SupportThread | null,
  members: MemberLookups
): Promise<string> {
  const reply = (stored.payload as { data: MailReply }).data;
  if (!current) throw new ThreadNotStoredError(reply.threadId);
  const client = current.attio_company_id ? await getClientAccount(config, current.attio_company_id, await members.attio()) : null;
  const outcome = applyMailReply(reply, current, client?.managerEmails ?? []);
  if (!outcome.post) return `skipped: ${outcome.skipped}`;
  if (outcome.thread !== current) {
    const { error } = await admin.from('productlane_threads').upsert(outcome.thread, { onConflict: 'thread_id' });
    if (error) throw new Error(`Could not save thread ${current.thread_id}: ${error.message}`);
    await syncCompany(admin, config, current.attio_company_id!);
  }
  if (current.channel === EMAIL_CHANNEL) {
    const notSent = await emailClientAsManager(config, current, reply);
    if (!notSent) return `processed: reply from ${reply.from} emailed to the client from their mailbox`;
    console.warn('productlane reply: could not email as the account manager, posting to Productlane instead', current.thread_id, reply.from, notSent);
  }
  await productlane(config, `/threads/${encodeURIComponent(current.thread_id)}/messages`, { content: replyWithAuthor(reply) });
  return `processed: reply from ${reply.from} posted to Productlane`;
}

/** How far before a thread's creation the client's first email may have arrived in the support mailbox. */
const CLIENT_EMAIL_LOOKBACK_MS = 60 * 60 * 1000;

/**
 * The client's latest email of a thread in the support mailbox, which Productlane has, so an email
 * answering it lands in the same thread. A string says why it could not be found.
 */
async function clientEmailInSupport(config: SupportRoutingConfig, thread: SupportThread): Promise<ClientEmail | string> {
  const since = new Date(Date.parse(thread.created_at) - CLIENT_EMAIL_LOOKBACK_MS).toISOString();
  const found = await graphMessagesFrom(config.supportMailbox, thread.contact_email, since);
  if (!found.ok) return `reading ${config.supportMailbox} failed: HTTP ${found.status} ${found.code ?? ''}`.trim();
  const messages = (found.event?.value as unknown[] | undefined) || [];
  const original = latestClientEmail(messages, thread.subject);
  return original ?? `no email from ${thread.contact_email} with this subject in ${config.supportMailbox}`;
}

/**
 * Emails the reply to the client from the account manager's own mailbox, as an answer to the client's
 * latest email, with the support mailbox on CC so Productlane adds it to the thread under their name.
 * Returns why it could not, or null once sent.
 */
async function emailClientAsManager(config: SupportRoutingConfig, thread: SupportThread, reply: MailReply): Promise<string | null> {
  const original = await clientEmailInSupport(config, thread);
  if (typeof original === 'string') return original;
  const mime = buildClientReplyMime({ reply, to: thread.contact_email, cc: config.supportMailbox, original });
  const sent = await graphSendMime(reply.from, mime);
  if (!sent.ok) return `sending as ${reply.from} failed: HTTP ${sent.status} ${sent.code ?? ''}`.trim();
  return null;
}

/**
 * Adds an account manager's email to the client that skipped the support mailbox to its Productlane
 * thread, as a copy sent as them to the support mailbox only.
 */
async function recordMissedEmail(
  config: SupportRoutingConfig,
  stored: StoredEvent,
  current: SupportThread | null,
  members: MemberLookups
): Promise<string> {
  const email = (stored.payload as { data: MissedEmail }).data;
  if (!current) throw new ThreadNotStoredError(email.threadId);
  const client = current.attio_company_id ? await getClientAccount(config, current.attio_company_id, await members.attio()) : null;
  const allowed = [...(client?.managerEmails ?? []), current.assignee_email]
    .filter((address): address is string => !!address)
    .map(address => address.toLowerCase());
  if (!allowed.includes(email.mailbox)) return `skipped: ${email.mailbox} is not an account manager or the assignee of this client`;

  // Graph gives no threading headers for sent mail, so the copy answers the client's latest email Productlane has.
  const original = await clientEmailInSupport(config, current);
  if (typeof original === 'string') throw new Error(`Cannot thread ${email.mailbox}'s email: ${original}`);
  const anchored: MissedEmail = { ...email, inReplyTo: original.internetMessageId, references: original.references };
  const sent = await graphSendMime(email.mailbox, buildManagerCopyMime(anchored, config.supportMailbox, original.fromName));
  if (!sent.ok) throw new Error(`Could not copy ${email.mailbox}'s email to ${config.supportMailbox}: HTTP ${sent.status} ${sent.code ?? ''}`);
  return `processed: ${email.mailbox}'s email to the client copied to ${config.supportMailbox}`;
}

interface MemberLookups {
  attio: () => Promise<Map<string, string>>;
  productlane: () => Promise<WorkspaceMember[]>;
}

async function processEvent(admin: SupabaseClient, config: SupportRoutingConfig, stored: StoredEvent, members: MemberLookups): Promise<string> {
  const event = parseProductlaneEvent(stored.payload, stored.received_at);
  if (!event) return 'skipped: no thread id in payload';

  const { data: currentRow, error } = await admin.from('productlane_threads').select('*').eq('thread_id', event.threadId).maybeSingle();
  if (error) throw new Error(`Could not read thread ${event.threadId}: ${error.message}`);
  const current = currentRow as SupportThread | null;

  if (event.type === MAIL_REPLY_EVENT) return postMailReply(admin, config, stored, current, members);
  if (event.type === MAIL_MISSED_EVENT) return recordMissedEmail(config, stored, current, members);

  if (event.type === 'thread.deleted') {
    await skipThreadEvents(admin, event.threadId);
    if (!current) return 'skipped: thread deleted before it was stored';
    const { error: deleteError } = await admin.from('productlane_threads').delete().eq('thread_id', event.threadId);
    if (deleteError) throw new Error(`Could not delete thread ${event.threadId}: ${deleteError.message}`);
    if (current.attio_company_id) await syncCompany(admin, config, current.attio_company_id);
    return 'processed: thread deleted';
  }

  const attioCompanyId = event.type === 'thread.created' && !current ? await mapClient(config, event.contactEmail) : null;
  let facts: TimelineFacts | null = null;
  if (needsTimeline(event, current)) {
    const timeline = await threadTimeline(config, event.threadId);
    facts = readTimeline(timeline, current!.handed_off_at ?? current!.created_at);
  }
  if (needsMessageAuthor(event, current)) {
    const message = (await threadMessages(config, event.threadId)).find(item => (item as { id?: string }).id === event.messageId);
    if (!message) throw new Error(`Message ${event.messageId} not found on thread ${event.threadId}`);
    const author = messageAuthor(message, await members.productlane());
    event.authorType = author.type;
    event.authorEmail = author.email;
    event.recipientEmails = messageRecipients(message);
  }

  const companyId = current ? current.attio_company_id : attioCompanyId;
  let client: ClientAccount | null = null;
  if (companyId) client = await getClientAccount(config, companyId, await members.attio());

  const outcome = applyProductlaneEvent(event, current, attioCompanyId, client?.managerEmails ?? [], facts);
  if (outcome.skipped) return `skipped: ${outcome.skipped}`;

  const mapped = !!client && client.managerEmails.length > 0;
  if (outcome.notify && mapped) {
    // Sent before the state is saved: a failure leaves the event for a retry instead of losing the email.
    await notifyAccountManagers(config, await members.productlane(), outcome.notify, outcome.thread, client!);
  }

  const { error: saveError } = await admin.from('productlane_threads').upsert(outcome.thread, { onConflict: 'thread_id' });
  if (saveError) throw new Error(`Could not save thread ${event.threadId}: ${saveError.message}`);

  if (!mapped) {
    console.warn('productlane thread: client not mapped', event.threadId, outcome.thread.contact_email);
    return 'processed: client not mapped';
  }
  await syncCompany(admin, config, companyId!);
  const emailThreadChanged = outcome.thread.channel === EMAIL_CHANNEL && current?.status !== outcome.thread.status;
  if (emailThreadChanged) {
    // A failed rule update is retried by the nightly job; the thread itself is already saved.
    try {
      await syncRedirectRules(admin, config, await members.attio(), client!.managerEmails);
    } catch (failure) {
      console.error('productlane redirect rules: update failed', event.threadId, failure instanceof Error ? failure.message : String(failure));
    }
  }
  return outcome.notify ? `processed: ${outcome.notify} email sent` : 'processed';
}

/** Claims the event atomically, so concurrent runs never handle one delivery twice. */
async function claimEvent(admin: SupabaseClient, eventId: string): Promise<StoredEvent | null> {
  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString();
  const { data, error } = await admin
    .from('productlane_events')
    .update({ status: 'processing', claimed_at: new Date().toISOString() })
    .eq('event_id', eventId)
    .or(`status.in.(pending,failed),and(status.eq.processing,claimed_at.lt.${staleBefore})`)
    .lt('attempts', MAX_EVENT_ATTEMPTS)
    .select('event_id, event_type, thread_id, payload, received_at, attempts')
    .maybeSingle();
  if (error) throw new Error(`Could not claim Productlane event ${eventId}: ${error.message}`);
  if (!data) return null;
  const attempts = (data.attempts as number) + 1;
  await admin.from('productlane_events').update({ attempts }).eq('event_id', eventId);
  return { ...(data as StoredEvent), attempts };
}

export interface EventRunSummary {
  processed: number;
  skipped: number;
  failed: number;
}

/** Processes the threads' waiting events in the order they arrived, each thread.created first. */
export async function processThreadEvents(admin: SupabaseClient, threadIds: string[]): Promise<EventRunSummary> {
  const summary: EventRunSummary = { processed: 0, skipped: 0, failed: 0 };
  if (!threadIds.length) return summary;

  const config = await loadSupportRoutingConfig(admin);
  let attioMembers: Map<string, string> | null = null;
  let productlaneTeam: WorkspaceMember[] | null = null;
  const members: MemberLookups = {
    attio: async () => (attioMembers ??= await workspaceMemberEmails(config)),
    productlane: async () => (productlaneTeam ??= await productlaneMembers(config)),
  };

  await recoverMissingThreads(admin, config, threadIds);

  for (const threadId of threadIds) {
    const tried = new Set<string>();
    // A run that finds the lock taken leaves its events to the holder, which lists again before it stops.
    while (await lockThread(admin, threadId)) {
      try {
        let batch = await waitingEvents(admin, threadId, tried);
        while (batch.length) {
          for (const eventId of batch) {
            tried.add(eventId);
            await runEvent(admin, config, eventId, members, summary);
          }
          batch = await waitingEvents(admin, threadId, tried);
        }
      } finally {
        await unlockThread(admin, threadId);
      }
      // An event stored after the last listing, by a run that found the lock taken, needs another pass.
      if (!(await waitingEvents(admin, threadId, tried)).length) break;
    }
  }
  return summary;
}

async function lockThread(admin: SupabaseClient, threadId: string): Promise<boolean> {
  const { data, error } = await admin.rpc('productlane_try_lock_thread', { p_thread_id: threadId, p_stale_seconds: STALE_CLAIM_MS / 1000 });
  if (error) throw new Error(`Could not lock thread ${threadId}: ${error.message}`);
  return data === true;
}

async function unlockThread(admin: SupabaseClient, threadId: string): Promise<void> {
  const { error } = await admin.from('productlane_thread_locks').delete().eq('thread_id', threadId);
  if (error) console.error('productlane thread unlock failed', threadId, error.message);
}

/** The thread's events still to process, thread.created first, leaving out those this run already tried. */
async function waitingEvents(admin: SupabaseClient, threadId: string, tried: Set<string>): Promise<string[]> {
  const { data, error } = await admin
    .from('productlane_events')
    .select('event_id, event_type')
    .eq('thread_id', threadId)
    .in('status', ['pending', 'failed', 'processing'])
    .lt('attempts', MAX_EVENT_ATTEMPTS)
    .order('received_at');
  if (error) throw new Error(`Could not list the events of thread ${threadId}: ${error.message}`);
  // Productlane may deliver a thread's events out of order; the others need the stored thread.
  return (data || [])
    .filter(row => !tried.has(row.event_id as string))
    .sort((a, b) => Number(b.event_type === 'thread.created') - Number(a.event_type === 'thread.created'))
    .map(row => row.event_id as string);
}

async function runEvent(admin: SupabaseClient, config: SupportRoutingConfig, eventId: string, members: MemberLookups, summary: EventRunSummary): Promise<void> {
  const stored = await claimEvent(admin, eventId);
  if (!stored) return;
  try {
    const result = await processEvent(admin, config, stored, members);
    const status = result.startsWith('skipped') ? 'skipped' : 'processed';
    summary[status] += 1;
    console.info('productlane event', stored.event_id, stored.event_type, stored.thread_id, result);
    await finishEvent(admin, stored.event_id, status, result);
  } catch (failure) {
    if (failure instanceof ProductlaneNotFoundError) {
      summary.skipped += 1;
      console.info('productlane event', stored.event_id, stored.event_type, stored.thread_id, THREAD_GONE);
      await skipThreadEvents(admin, stored.thread_id);
      return;
    }
    summary.failed += 1;
    const message = failure instanceof Error ? failure.message : String(failure);
    const giveUp = stored.attempts >= MAX_EVENT_ATTEMPTS && !(failure instanceof ThreadNotStoredError);
    const log = giveUp ? console.error : console.warn;
    log('productlane event failed', stored.event_id, stored.event_type, stored.thread_id, `attempt ${stored.attempts}`, message);
    await finishEvent(admin, stored.event_id, 'failed', message);
  }
}

/** Threads with events still waiting, for the nightly retry. */
export async function threadsWithWaitingEvents(admin: SupabaseClient): Promise<string[]> {
  const { data, error } = await admin
    .from('productlane_events')
    .select('thread_id')
    .in('status', ['pending', 'failed', 'processing'])
    .lt('attempts', MAX_EVENT_ATTEMPTS)
    .not('thread_id', 'is', null);
  if (error) throw new Error(`Could not list waiting Productlane events: ${error.message}`);
  return [...new Set((data || []).map(row => row.thread_id as string))];
}

// ---------- First response (nightly fallback) ----------

export interface FirstResponseSummary {
  checked: number;
  answered: number;
  failed: number;
}

/**
 * The message webhook records replies sent with the support address on CC. This catches the rest
 * from Attio's synced emails. The nightly stats run afterwards writes the result to Attio.
 */
export async function checkFirstResponses(admin: SupabaseClient): Promise<FirstResponseSummary> {
  const summary: FirstResponseSummary = { checked: 0, answered: 0, failed: 0 };
  const { data, error } = await admin
    .from('productlane_threads')
    .select('*')
    .eq('status', 'open')
    .not('handed_off_at', 'is', null)
    .is('first_response_at', null)
    .not('attio_company_id', 'is', null);
  if (error) throw new Error(`Could not list threads awaiting a first response: ${error.message}`);
  const waiting = (data || []) as SupportThread[];
  if (!waiting.length) return summary;

  const config = await loadSupportRoutingConfig(admin);
  const members = await workspaceMemberEmails(config);

  for (const thread of waiting) {
    summary.checked += 1;
    try {
      const client = await getClientAccount(config, thread.attio_company_id!, members);
      const emails = await listEmailsWithContact(config, thread.contact_email, thread.handed_off_at!);
      const repliedAt = firstManagerReplyAt(emails, client.managerEmails, thread.contact_email, thread.handed_off_at!);
      if (!repliedAt) continue;
      const { error: saveError } = await admin
        .from('productlane_threads')
        .update({ first_response_at: repliedAt })
        .eq('thread_id', thread.thread_id);
      if (saveError) throw new Error(saveError.message);
      summary.answered += 1;
    } catch (failure) {
      summary.failed += 1;
      console.error('productlane first-response check failed', thread.thread_id, failure instanceof Error ? failure.message : String(failure));
    }
  }
  return summary;
}

// ---------- Daily stats ----------

export interface DailyStatsSummary {
  createdAttributes: string[];
  synced: number;
  failed: number;
}

/** Creates missing attributes, then rewrites every mapped company so the 90-day windows move on. */
export async function recomputeDailyStats(admin: SupabaseClient): Promise<DailyStatsSummary> {
  const config = await loadSupportRoutingConfig(admin);
  const createdAttributes = await ensureCompanyAttributes(config);
  const { data, error } = await admin.from('productlane_threads').select('attio_company_id').not('attio_company_id', 'is', null);
  if (error) throw new Error(`Could not list mapped companies: ${error.message}`);
  const companyIds = [...new Set((data || []).map(row => row.attio_company_id as string))];

  const summary: DailyStatsSummary = { createdAttributes, synced: 0, failed: 0 };
  for (const companyId of companyIds) {
    try {
      await syncCompany(admin, config, companyId);
      summary.synced += 1;
    } catch (failure) {
      summary.failed += 1;
      console.error('productlane attio company sync failed', companyId, failure instanceof Error ? failure.message : String(failure));
    }
  }
  return summary;
}

// ---------- Replies from the account managers' email ----------

async function saveSettings(admin: SupabaseClient, values: Record<string, string>): Promise<void> {
  const rows = Object.entries(values).map(([key, value]) => ({ provider: 'productlane', key, value }));
  const { error } = await admin.from('integration_settings').upsert(rows, { onConflict: 'provider,key' });
  if (error) throw new Error(`Could not save the reply subscription: ${error.message}`);
}

async function replyClientState(admin: SupabaseClient): Promise<string> {
  const existing = await getVaultSecret(admin, REPLY_CLIENT_STATE_NAME);
  if (existing) return existing;
  const created = randomBytes(32).toString('hex');
  if (!(await setVaultSecret(admin, REPLY_CLIENT_STATE_NAME, created))) throw new Error('Could not store the reply client state in the vault');
  return created;
}

/**
 * Keeps a Graph subscription on new mail in the reply mailbox. Graph lets it lapse after a few days,
 * so the nightly job renews it before that and re-creates one Graph no longer knows.
 */
export async function ensureReplySubscription(admin: SupabaseClient): Promise<string> {
  const config = await loadSupportRoutingConfig(admin);
  if (!config.replyMailbox) return 'skipped: no reply mailbox';
  const notificationUrl = `${(process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/v1/webhooks/productlane-replies`;
  if (!notificationUrl.startsWith('https://')) return 'skipped: NEXT_PUBLIC_APP_URL is not a public https:// address';

  const { data, error } = await admin.from('integration_settings').select('key,value').eq('provider', 'productlane')
    .in('key', ['reply_subscription_id', 'reply_subscription_expires_at', 'reply_subscription_mailbox']);
  if (error) throw new Error(`Could not read the reply subscription: ${error.message}`);
  const values = new Map((data || []).map(row => [row.key as string, String(row.value ?? '')]));
  const currentId = values.get('reply_subscription_id');
  const expirationDateTime = new Date(Date.now() + REPLY_SUBSCRIPTION_DAYS * DAY_MS).toISOString();

  // A changed mailbox needs a new subscription; the old one lapses on its own.
  if (currentId && values.get('reply_subscription_mailbox') === config.replyMailbox) {
    const expiresAt = Date.parse(values.get('reply_subscription_expires_at') || '') || 0;
    if (expiresAt - Date.now() > REPLY_RENEW_WITHIN_MS) return 'active';
    const renewed = await graphRenewSubscription(currentId, expirationDateTime);
    if (renewed.ok) {
      await saveSettings(admin, { reply_subscription_expires_at: String(renewed.event?.expirationDateTime || expirationDateTime) });
      return 'renewed';
    }
    if (renewed.status !== 404) throw new Error(`Graph could not renew the reply subscription: HTTP ${renewed.status} ${renewed.code ?? ''}`);
  }

  const created = await graphCreateSubscription({
    changeType: 'created',
    resource: `/users/${config.replyMailbox}/mailFolders('Inbox')/messages`,
    notificationUrl,
    clientState: await replyClientState(admin),
    expirationDateTime,
  });
  if (!created.ok) throw new Error(`Graph could not subscribe to ${config.replyMailbox}: HTTP ${created.status} ${created.code ?? ''} ${created.message ?? ''}`);
  await saveSettings(admin, {
    reply_subscription_id: String(created.event?.id),
    reply_subscription_expires_at: String(created.event?.expirationDateTime || expirationDateTime),
    reply_subscription_mailbox: config.replyMailbox,
  });
  return 'created';
}

/**
 * Handles a Graph notification for the reply mailbox: stores each new reply as a `mail.reply` event
 * of its thread, then processes the thread's events. Notifications without our client state are ignored.
 */
export async function handleReplyNotification(admin: SupabaseClient, body: unknown): Promise<void> {
  const value = (body as { value?: unknown } | null)?.value;
  if (!Array.isArray(value) || !value.length) return;
  const clientState = await getVaultSecret(admin, REPLY_CLIENT_STATE_NAME);
  if (!clientState) return;
  const messageIds = value
    .filter(entry => entry?.clientState === clientState && typeof entry?.resourceData?.id === 'string')
    .map(entry => entry.resourceData.id as string);
  if (!messageIds.length) return;

  const config = await loadSupportRoutingConfig(admin);
  const threadIds = new Set<string>();
  for (const messageId of messageIds) {
    const fetched = await graphGetMessage(config.replyMailbox, messageId);
    if (!fetched.ok) {
      console.error('productlane reply: could not read message', messageId, fetched.status, fetched.code);
      continue;
    }
    const reply = parseMailReply(fetched.event);
    if (!reply) {
      console.warn('productlane reply ignored: no [ref:…] tag or no text', messageId);
      continue;
    }
    const { error } = await admin.from('productlane_events').upsert(
      {
        event_id: `mail-${reply.messageId || messageId}`,
        event_type: MAIL_REPLY_EVENT,
        thread_id: reply.threadId,
        payload: { type: MAIL_REPLY_EVENT, created_at: reply.receivedAt, data: { thread_id: reply.threadId, ...reply } },
      },
      { onConflict: 'event_id', ignoreDuplicates: true }
    );
    if (error) throw new Error(`Could not store reply ${messageId}: ${error.message}`);
    threadIds.add(reply.threadId);
  }
  if (threadIds.size) await processThreadEvents(admin, [...threadIds]);
}

/** Account manager mailbox subscriptions, by Graph subscription id. */
type MailboxWatches = Record<string, { mailbox: string; folder: string; expiresAt: string }>;

const MAILBOX_WATCH_KEY = 'mailbox_watch_subscriptions';
const WATCHED_FOLDERS = ['SentItems'];

async function readMailboxWatches(admin: SupabaseClient): Promise<MailboxWatches> {
  const { data, error } = await admin.from('integration_settings').select('value').eq('provider', 'productlane').eq('key', MAILBOX_WATCH_KEY).maybeSingle();
  if (error) throw new Error(`Could not read the mailbox subscriptions: ${error.message}`);
  if (!data?.value) return {};
  return JSON.parse(String(data.value)) as MailboxWatches;
}

/** Every account manager of a client Orbit has seen a thread from. */
async function accountManagerMailboxes(admin: SupabaseClient, config: SupportRoutingConfig): Promise<Set<string>> {
  const { data, error } = await admin.from('productlane_threads').select('attio_company_id').not('attio_company_id', 'is', null);
  if (error) throw new Error(`Could not list the mapped clients: ${error.message}`);
  const companyIds = new Set((data || []).map(row => row.attio_company_id as string));
  const members = await workspaceMemberEmails(config);
  const mailboxes = new Set<string>();
  // shortcut: one Attio read per client, fine for tens of clients; batch it if that grows.
  for (const companyId of companyIds) {
    const client = await getClientAccount(config, companyId, members);
    client.managerEmails.forEach(email => mailboxes.add(email.toLowerCase()));
  }
  return mailboxes;
}

/**
 * Keeps a Graph subscription on every account manager's Sent Items and their redirect rule, so emails
 * between a manager and a client that leave the support mailbox out still reach the thread. Run by
 * the nightly job: it renews subscriptions before they lapse, adds new managers and drops old ones.
 */
export async function ensureMailboxWatch(admin: SupabaseClient): Promise<string> {
  const config = await loadSupportRoutingConfig(admin);
  if (!config.supportMailbox) return 'skipped: no support mailbox';
  const notificationUrl = `${(process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/v1/webhooks/productlane-mailboxes`;
  if (!notificationUrl.startsWith('https://')) return 'skipped: NEXT_PUBLIC_APP_URL is not a public https:// address';

  const wanted = await accountManagerMailboxes(admin, config);
  const watches = await readMailboxWatches(admin);
  const kept: MailboxWatches = {};
  const counts = { created: 0, renewed: 0, removed: 0, failed: 0 };
  const expirationDateTime = new Date(Date.now() + REPLY_SUBSCRIPTION_DAYS * DAY_MS).toISOString();
  const clientState = await replyClientState(admin);

  for (const [id, watch] of Object.entries(watches)) {
    if (wanted.has(watch.mailbox) && WATCHED_FOLDERS.includes(watch.folder)) continue;
    const removed = await graphDeleteSubscription(id);
    if (!removed.ok && removed.status !== 404) console.warn('productlane mailbox watch: could not remove', watch.mailbox, watch.folder, removed.status, removed.code);
    counts.removed += 1;
  }

  for (const mailbox of wanted) {
    for (const folder of WATCHED_FOLDERS) {
      const existing = Object.entries(watches).find(([, watch]) => watch.mailbox === mailbox && watch.folder === folder);
      if (existing) {
        const [id, watch] = existing;
        if (Date.parse(watch.expiresAt) - Date.now() > REPLY_RENEW_WITHIN_MS) {
          kept[id] = watch;
          continue;
        }
        const renewed = await graphRenewSubscription(id, expirationDateTime);
        if (renewed.ok) {
          kept[id] = { ...watch, expiresAt: String(renewed.event?.expirationDateTime || expirationDateTime) };
          counts.renewed += 1;
          continue;
        }
      }
      const created = await graphCreateSubscription({
        changeType: 'created',
        resource: `/users/${mailbox}/mailFolders('${folder}')/messages`,
        notificationUrl,
        clientState,
        expirationDateTime,
      });
      if (!created.ok) {
        console.error('productlane mailbox watch: could not subscribe', mailbox, folder, created.status, created.code, created.message);
        counts.failed += 1;
        continue;
      }
      kept[String(created.event?.id)] = { mailbox, folder, expiresAt: String(created.event?.expirationDateTime || expirationDateTime) };
      counts.created += 1;
    }
  }

  await saveSettings(admin, { [MAILBOX_WATCH_KEY]: JSON.stringify(kept) });
  const rules = await syncRedirectRules(admin, config, await workspaceMemberEmails(config), [...wanted]);
  return `${wanted.size} mailboxes: ${counts.created} created, ${counts.renewed} renewed, ${counts.removed} removed, ${counts.failed} failed; rules: ${rules}`;
}

/**
 * Handles a Graph notification for an account manager's Sent Items: an email from the manager to the
 * contact of an email thread that left the support mailbox out is stored as a `mail.missed` event of
 * that thread, then the thread's events are processed. Everything else is ignored without being stored.
 */
export async function handleMailboxNotification(admin: SupabaseClient, body: unknown): Promise<void> {
  const value = (body as { value?: unknown } | null)?.value;
  if (!Array.isArray(value) || !value.length) return;
  const clientState = await getVaultSecret(admin, REPLY_CLIENT_STATE_NAME);
  if (!clientState) return;
  const watches = await readMailboxWatches(admin);
  const notifications = value.filter(entry => entry?.clientState === clientState && typeof entry?.resourceData?.id === 'string' && watches[entry?.subscriptionId]);
  if (!notifications.length) return;

  const config = await loadSupportRoutingConfig(admin);
  const threadIds = new Set<string>();
  for (const notification of notifications) {
    const mailbox = watches[notification.subscriptionId].mailbox;
    const messageId = notification.resourceData.id as string;
    const fetched = await graphGetMailboxMessage(mailbox, messageId);
    if (!fetched.ok) {
      console.error('productlane mailbox watch: could not read message', mailbox, messageId, fetched.status, fetched.code);
      continue;
    }
    const email = parseMailboxEmail(fetched.event);
    if (!email) continue;
    const counterparts = missedManagerEmail(email, mailbox, config.supportMailbox);
    if (!counterparts) continue;
    const { data, error } = await admin.from('productlane_threads').select('*').eq('channel', EMAIL_CHANNEL).in('contact_email', counterparts);
    if (error) throw new Error(`Could not find the thread of ${messageId}: ${error.message}`);
    const thread = missedEmailThread(email, counterparts, (data || []) as SupportThread[]);
    if (!thread) continue;

    const missed: MissedEmail = { ...email, mailbox, threadId: thread.thread_id };
    const { error: storeError } = await admin.from('productlane_events').upsert(
      {
        event_id: `mail-missed-${email.internetMessageId}`,
        event_type: MAIL_MISSED_EVENT,
        thread_id: thread.thread_id,
        payload: { type: MAIL_MISSED_EVENT, created_at: email.sentAt, data: { thread_id: thread.thread_id, ...missed } },
      },
      { onConflict: 'event_id', ignoreDuplicates: true }
    );
    if (storeError) throw new Error(`Could not store email ${messageId}: ${storeError.message}`);
    console.info('productlane mailbox watch: manager email skipped support', thread.thread_id, mailbox);
    threadIds.add(thread.thread_id);
  }
  if (threadIds.size) await processThreadEvents(admin, [...threadIds]);
}

/**
 * Writes the redirect rule of each mailbox in `mailboxes` from the open email threads it answers for:
 * created or updated while it has threads, deleted once it has none. Returns a summary for the log.
 */
async function syncRedirectRules(
  admin: SupabaseClient,
  config: SupportRoutingConfig,
  attioMembers: Map<string, string>,
  mailboxes: string[]
): Promise<string> {
  if (!config.supportMailbox || !mailboxes.length) return 'none';
  const { data, error } = await admin.from('productlane_threads').select('*').eq('channel', EMAIL_CHANNEL).eq('status', 'open');
  if (error) throw new Error(`Could not list the open email threads: ${error.message}`);
  const threads = (data || []) as SupportThread[];
  const managersByCompany = new Map<string, string[]>();
  for (const companyId of new Set(threads.map(thread => thread.attio_company_id).filter((id): id is string => !!id))) {
    managersByCompany.set(companyId, (await getClientAccount(config, companyId, attioMembers)).managerEmails);
  }
  const scopes = redirectScopes(threads, managersByCompany);

  const counts = { written: 0, deleted: 0, failed: 0 };
  for (const mailbox of new Set(mailboxes.map(address => address.toLowerCase()))) {
    const listed = await graphListInboxRules(mailbox);
    if (!listed.ok) {
      console.error('productlane redirect rules: could not read', mailbox, listed.status, listed.code, listed.message);
      counts.failed += 1;
      continue;
    }
    const existing = ((listed.event?.value as Array<{ id: string; displayName?: string }> | undefined) || [])
      .find(rule => rule.displayName === REDIRECT_RULE_NAME);
    const scope = scopes.get(mailbox);
    let result;
    if (!scope) {
      if (!existing) continue;
      result = await graphDeleteInboxRule(mailbox, existing.id);
      if (result.ok) counts.deleted += 1;
    } else {
      const rule = redirectRule(scope, config.supportMailbox);
      result = existing ? await graphUpdateInboxRule(mailbox, existing.id, rule) : await graphCreateInboxRule(mailbox, rule);
      if (result.ok) counts.written += 1;
    }
    if (!result.ok) {
      console.error('productlane redirect rules: could not write', mailbox, result.status, result.code, result.message);
      counts.failed += 1;
    }
  }
  return `${counts.written} written, ${counts.deleted} deleted, ${counts.failed} failed`;
}
