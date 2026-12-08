import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Productlane → Attio support routing (ENG-8892): the rules, free of I/O so the verify script runs them.
 * `support-routing-server.ts` does the Productlane, Attio, Graph and database calls around them.
 *
 * Productlane's payload and timeline shapes below follow the integration plan and are not yet
 * confirmed against a live delivery (the plan's open question). Every field read from Productlane
 * goes through `parseProductlaneEvent` and `readTimeline`, so a correction stays in those two places.
 */

/** Deliveries older than this are rejected, so a captured request cannot be replayed later. */
export const MAX_DELIVERY_AGE_MS = 5 * 60 * 1000;
/** Channels the Productlane Agent answers first. A new thread anywhere else needs a person at once. */
export const AGENT_CHANNELS = ['widget'];
/** Timeline entry Productlane writes when the Agent hands a thread to the team. */
export const HANDOFF_TIMELINE_TYPE = 'handoff';
export const STATUS_CHANGE_TIMELINE_TYPE = 'status_changed';
const AGENT_AUTHOR_TYPE = 'ai';
const STATS_WINDOW_DAYS = 90;
const MS_PER_HOUR = 60 * 60 * 1000;

export type SignatureCheck = 'ok' | 'bad_signature' | 'stale';

/**
 * Productlane sends `Productlane-Signature: t=<timestamp>,v1=<hex HMAC-SHA256>`. The signed string is
 * assumed to be `${t}.${rawBody}` (the docs name the parts, not the string); several v1 values are allowed.
 */
export function verifyProductlaneSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  nowMs: number
): SignatureCheck {
  const parts = (signatureHeader ?? '').split(',').map(part => part.trim().split('='));
  const timestamp = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => Buffer.from(value ?? '', 'hex'));
  if (!timestamp || signatures.length === 0) return 'bad_signature';
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest();
  if (!signatures.some(received => received.length === expected.length && timingSafeEqual(received, expected))) {
    return 'bad_signature';
  }
  // Seconds or milliseconds: both are accepted until a live delivery shows which one Productlane sends.
  const sentMs = Number(timestamp) < 1e12 ? Number(timestamp) * 1000 : Number(timestamp);
  if (!Number.isFinite(sentMs) || Math.abs(nowMs - sentMs) > MAX_DELIVERY_AGE_MS) return 'stale';
  return 'ok';
}

export interface ProductlaneEvent {
  type: string;
  threadId: string;
  occurredAt: string;
  /** thread.created */
  contactEmail?: string;
  productlaneCompanyId?: string;
  channel?: string;
  subject?: string;
  /** thread.status_changed */
  status?: string;
  /** thread.assigned */
  assigneeEmail?: string;
  /** message.* */
  authorType?: string;
  authorEmail?: string;
  authorName?: string;
  text?: string;
}

type Json = Record<string, unknown>;

function asObject(value: unknown): Json {
  if (value && typeof value === 'object') return value as Json;
  return {};
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return undefined;
}

/** Returns null when the body carries no thread id: such an event cannot be routed. */
export function parseProductlaneEvent(body: unknown, receivedAt: string): ProductlaneEvent | null {
  const root = asObject(body);
  const data = asObject(root.data);
  const type = asString(root.type) || asString(root.event) || '';
  const isMessage = type.startsWith('message.');
  const threadId = isMessage ? asString(data.thread_id) : asString(data.id) || asString(data.thread_id);
  if (!type || !threadId) return null;

  const contact = asObject(data.contact);
  const company = asObject(data.company);
  const assignee = asObject(data.assignee);
  const author = asObject(data.author);
  return {
    type,
    threadId,
    occurredAt: asString(data.updated_at) || asString(data.created_at) || receivedAt,
    contactEmail: asString(contact.email)?.toLowerCase(),
    productlaneCompanyId: asString(company.id),
    channel: asString(data.origin),
    subject: asString(data.title),
    status: asString(data.status),
    assigneeEmail: asString(assignee.email)?.toLowerCase(),
    authorType: asString(data.author_type) || asString(author.type),
    authorEmail: asString(author.email)?.toLowerCase(),
    authorName: asString(author.name) || asString(author.email),
    text: asString(data.text),
  };
}

export interface TimelineEntry {
  type: string;
  actorId: string | null;
  createdAt: string;
}

export function parseTimeline(body: unknown): TimelineEntry[] {
  const items = asObject(body).data;
  if (!Array.isArray(items)) return [];
  return items.map(item => {
    const entry = asObject(item);
    return {
      type: asString(entry.type) || '',
      actorId: asString(entry.actor_id) || null,
      createdAt: asString(entry.created_at) || '',
    };
  });
}

export interface TimelineFacts {
  resolvedByAgent: boolean;
  /** A handoff entry newer than `since`: the Agent handed the thread over, or the client asked for a person. */
  handedOff: boolean;
}

export function readTimeline(entries: TimelineEntry[], agentActorId: string, since: string): TimelineFacts {
  const ordered = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const lastStatusChange = ordered.filter(entry => entry.type === STATUS_CHANGE_TIMELINE_TYPE).at(-1);
  const handedOff = ordered.some(entry => entry.type === HANDOFF_TIMELINE_TYPE && entry.createdAt >= since);
  return {
    resolvedByAgent: !!agentActorId && lastStatusChange?.actorId === agentActorId,
    handedOff,
  };
}

/** One row of `productlane_threads`. */
export interface SupportThread {
  thread_id: string;
  attio_company_id: string | null;
  productlane_company_id: string | null;
  contact_email: string;
  channel: string;
  subject: string;
  status: 'open' | 'done';
  agent_replied: boolean;
  assignee_email: string | null;
  created_at: string;
  handed_off_at: string | null;
  first_response_at: string | null;
  resolved_at: string | null;
  resolved_by_agent: boolean;
}

export type NotificationKind = 'action_needed' | 'resolved_by_agent';

export interface EventOutcome {
  thread: SupportThread;
  notify: NotificationKind | null;
  /** Why nothing changed, for the delivery log. */
  skipped?: string;
}

export class ThreadNotStoredError extends Error {
  constructor(threadId: string) {
    super(`Thread ${threadId} is not stored yet; its thread.created event has not been processed`);
  }
}

function hasAgent(channel: string): boolean {
  return AGENT_CHANNELS.includes(channel);
}

/**
 * The state change and email one event causes. `attioCompanyId` is only read for thread.created,
 * `managerEmails` only for messages and `facts` only for status changes. Throws ThreadNotStoredError
 * when an event arrives before its thread.created, so the caller keeps it for a retry.
 */
export function applyProductlaneEvent(
  event: ProductlaneEvent,
  current: SupportThread | null,
  attioCompanyId: string | null,
  managerEmails: string[],
  facts: TimelineFacts | null
): EventOutcome {
  if (event.type === 'thread.created') {
    if (current) return { thread: current, notify: null, skipped: 'thread already stored' };
    const channel = event.channel || 'unknown';
    const needsPerson = !hasAgent(channel);
    const thread: SupportThread = {
      thread_id: event.threadId,
      attio_company_id: attioCompanyId,
      productlane_company_id: event.productlaneCompanyId || null,
      contact_email: event.contactEmail || '',
      channel,
      subject: event.subject || '(no subject)',
      status: 'open',
      agent_replied: false,
      assignee_email: event.assigneeEmail || null,
      created_at: event.occurredAt,
      handed_off_at: needsPerson ? event.occurredAt : null,
      first_response_at: null,
      resolved_at: null,
      resolved_by_agent: false,
    };
    return { thread, notify: needsPerson ? 'action_needed' : null };
  }

  if (!current) throw new ThreadNotStoredError(event.threadId);

  if (event.type.startsWith('message.')) {
    if (event.authorType === AGENT_AUTHOR_TYPE) return { thread: { ...current, agent_replied: true }, notify: null };
    // An account manager's email joins the thread through the support address on CC.
    const fromManager = !!event.authorEmail && managerEmails.map(email => email.toLowerCase()).includes(event.authorEmail);
    const waiting = current.status === 'open' && !!current.handed_off_at && !current.first_response_at;
    if (!fromManager || !waiting || Date.parse(event.occurredAt) <= Date.parse(current.handed_off_at!)) {
      return { thread: current, notify: null, skipped: 'not a first response' };
    }
    return { thread: { ...current, first_response_at: event.occurredAt }, notify: null };
  }

  if (event.type === 'thread.assigned') {
    return { thread: { ...current, assignee_email: event.assigneeEmail || null }, notify: null };
  }

  if (event.type !== 'thread.status_changed') return { thread: current, notify: null, skipped: `unhandled event ${event.type}` };

  if (event.status === 'done') {
    if (current.status === 'done') return { thread: current, notify: null, skipped: 'already done' };
    const resolvedByAgent = !!facts?.resolvedByAgent;
    const thread: SupportThread = {
      ...current,
      status: 'done',
      resolved_at: event.occurredAt,
      resolved_by_agent: resolvedByAgent,
    };
    return { thread, notify: resolvedByAgent ? 'resolved_by_agent' : null };
  }

  if (event.status !== 'open') return { thread: current, notify: null, skipped: `status ${event.status ?? 'missing'} ignored` };

  const reopened = current.status === 'done';
  const thread: SupportThread = { ...current, status: 'open' };
  if (reopened) {
    thread.resolved_at = null;
    thread.resolved_by_agent = false;
  }
  // A reopened thread on a channel without the Agent needs a person, as a new one would.
  const agentHandoff = hasAgent(current.channel) && current.agent_replied && !!facts?.handedOff;
  const needsPerson = agentHandoff || (reopened && !hasAgent(current.channel));
  const alreadyWaiting = !reopened && !!current.handed_off_at && !current.first_response_at;
  if (!needsPerson || alreadyWaiting) {
    return { thread, notify: null, skipped: reopened ? undefined : 'no handoff' };
  }
  thread.handed_off_at = event.occurredAt;
  thread.first_response_at = null;
  return { thread, notify: 'action_needed' };
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).toLowerCase();
}

export interface ConversationMessage {
  author: string;
  text: string;
  at: string;
}

export interface NotificationInput {
  kind: NotificationKind;
  thread: SupportThread;
  clientName: string;
  managerEmails: string[];
  conversation: ConversationMessage[];
  threadUrl: string;
  supportMailbox: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toRecipient(address: string) {
  return { emailAddress: { address } };
}

/**
 * Microsoft Graph `message` for the account managers. Reply-To is the account managers only, so a
 * reply to the notification never reaches the support mailbox and never opens a Productlane thread.
 */
export function buildNotificationMessage(input: NotificationInput) {
  const { kind, thread, clientName, managerEmails, conversation, threadUrl, supportMailbox } = input;
  const managers = managerEmails.map(email => email.toLowerCase());
  const assignee = thread.assignee_email?.toLowerCase();
  const recipients = assignee && !managers.includes(assignee) ? [...managers, assignee] : managers;

  const label = kind === 'action_needed' ? 'Action needed' : 'Resolved by the Agent, no action needed';
  const subject = `Fwd: [${label}] ${clientName}: ${thread.subject}`;
  const replyLink = `mailto:${thread.contact_email}?cc=${encodeURIComponent(supportMailbox)}&subject=${encodeURIComponent(`Re: ${thread.subject}`)}`;

  const intro = kind === 'action_needed'
    ? '<p>This Productlane thread needs a person. Reply to the client from your own Outlook and keep the support address on CC.</p>'
    : '<p>The Productlane Agent resolved this thread. No action is needed.</p>';
  const replyLine = kind === 'action_needed' ? `<p><a href="${escapeHtml(replyLink)}">Reply to the client</a></p>` : '';
  const messages = conversation
    .map(message => `<p><b>${escapeHtml(message.author)}</b> (${escapeHtml(message.at)}):<br>${escapeHtml(message.text).replace(/\n/g, '<br>')}</p>`)
    .join('');

  const html = [
    intro,
    '<p>',
    `Client: ${escapeHtml(clientName)}<br>`,
    `Contact: ${escapeHtml(thread.contact_email)}<br>`,
    `Channel: ${escapeHtml(thread.channel)}<br>`,
    `Subject: ${escapeHtml(thread.subject)}`,
    '</p>',
    `<p><a href="${escapeHtml(threadUrl)}">Open the thread in Productlane</a></p>`,
    replyLine,
    '<hr>',
    messages || '<p>(No messages yet.)</p>',
  ].join('');

  return {
    subject,
    body: { contentType: 'HTML', content: html },
    toRecipients: recipients.map(toRecipient),
    replyTo: managers.map(toRecipient),
  };
}

export interface CrmEmail {
  from: string;
  recipients: string[];
  sentAt: string;
}

/**
 * Nightly fallback for replies sent without the support address on CC: when an account manager
 * first wrote to the thread's contact after the handoff, from Attio's synced emails. Agent replies and
 * emails between the account managers never match: the sender must be a manager and the contact a recipient.
 */
export function firstManagerReplyAt(
  emails: CrmEmail[],
  managerEmails: string[],
  contactEmail: string,
  since: string
): string | null {
  const managers = managerEmails.map(email => email.toLowerCase());
  const contact = contactEmail.toLowerCase();
  const replies = emails
    .filter(email => managers.includes(email.from.toLowerCase()))
    .filter(email => email.recipients.some(recipient => recipient.toLowerCase() === contact))
    .filter(email => Date.parse(email.sentAt) > Date.parse(since))
    .map(email => email.sentAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return replies[0] ?? null;
}

/** The values Orbit keeps on an Attio company. Recomputed from the stored threads, never incremented. */
export interface CompanySupportStats {
  awaiting_first_response: boolean;
  last_ticket_at: string | null;
  open_tickets: number;
  resolved_by_agent_total: number;
  tickets_last_90_days: number;
  resolved_by_agent_last_90_days: number;
  avg_first_response_hours_90_days: number | null;
}

export function companySupportStats(threads: SupportThread[], nowMs: number): CompanySupportStats {
  const windowStart = nowMs - STATS_WINDOW_DAYS * 24 * MS_PER_HOUR;
  const inWindow = (iso: string | null) => !!iso && Date.parse(iso) >= windowStart;

  const responseHours = threads
    .filter(thread => inWindow(thread.handed_off_at) && thread.first_response_at)
    .map(thread => (Date.parse(thread.first_response_at!) - Date.parse(thread.handed_off_at!)) / MS_PER_HOUR);
  let avgHours: number | null = null;
  if (responseHours.length) {
    const totalHours = responseHours.reduce((sum, hours) => sum + hours, 0);
    avgHours = Math.round((totalHours / responseHours.length) * 10) / 10;
  }
  const lastTicketMs = Math.max(...threads.map(thread => Date.parse(thread.created_at)));

  return {
    awaiting_first_response: threads.some(thread => thread.status === 'open' && !!thread.handed_off_at && !thread.first_response_at),
    last_ticket_at: threads.length ? new Date(lastTicketMs).toISOString() : null,
    open_tickets: threads.filter(thread => thread.status === 'open').length,
    resolved_by_agent_total: threads.filter(thread => thread.resolved_by_agent).length,
    tickets_last_90_days: threads.filter(thread => inWindow(thread.created_at)).length,
    resolved_by_agent_last_90_days: threads.filter(thread => thread.resolved_by_agent && inWindow(thread.resolved_at)).length,
    avg_first_response_hours_90_days: avgHours,
  };
}

/** Productlane link to write, or null to leave the company's existing link alone. */
export function productlaneLinkToSet(existingLink: string | null, urlTemplate: string, productlaneCompanyId: string | null): string | null {
  if (existingLink || !urlTemplate || !productlaneCompanyId) return null;
  return urlTemplate.replace('{companyId}', encodeURIComponent(productlaneCompanyId));
}
