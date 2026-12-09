import { createHmac, timingSafeEqual } from 'node:crypto';
import { ATHENS_TIMEZONE } from '@/lib/integrations/types';

/**
 * Productlane → Attio support routing (ENG-8892): the rules, free of I/O so the verify script runs them.
 * `support-routing-server.ts` does the Productlane, Attio, Graph and database calls around them.
 *
 * Productlane shapes follow its v2 API (https://productlane.com/api/v2/openapi.json) and live data:
 * webhooks carry the thread snapshot or only the message id, so the Agent's resolutions and handoffs
 * come from the thread's activities and a message's author from the thread's messages.
 */

/** Deliveries older than this are rejected, so a captured request cannot be replayed later. */
export const MAX_DELIVERY_AGE_MS = 5 * 60 * 1000;
/** Thread origins the Productlane Agent answers first. A new thread anywhere else needs a person at once. */
export const AGENT_CHANNELS = ['live_chat', 'ai_chat'];
/** Activity Productlane writes when the Agent hands a thread to the team, or the client asks for a person. */
export const HANDOFF_ACTIVITY = 'ai_handoff';
export const MARKED_DONE_ACTIVITY = 'thread_marked_done';
/** `payload.source` of a thread_marked_done the Agent did; a person's has their actor_id instead. */
const AGENT_SOURCE = 'ai_agent';
const AGENT_AUTHOR_TYPE = 'ai';
/** Thread events that carry the thread snapshot, status included. */
const THREAD_STATE_EVENTS = ['thread.status_changed', 'thread.updated'];
const MAX_MESSAGE_CHARS = 2000;
/** Event type Orbit stores for an account manager's reply to a notification, beside Productlane's own. */
export const MAIL_REPLY_EVENT = 'mail.reply';
/** An email between an account manager and a client that left the support mailbox out. */
export const MAIL_MISSED_EVENT = 'mail.missed';
const REPLY_TAG = /\[ref:([0-9a-f-]{36})\]/i;
const STATS_WINDOW_DAYS = 90;
const MS_PER_HOUR = 60 * 60 * 1000;

export type SignatureCheck = 'ok' | 'bad_signature' | 'stale';

/** Productlane sends `Productlane-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}`>`. */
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
  const sentMs = Number(timestamp) * 1000;
  if (!Number.isFinite(sentMs) || Math.abs(nowMs - sentMs) > MAX_DELIVERY_AGE_MS) return 'stale';
  return 'ok';
}

export interface ProductlaneEvent {
  type: string;
  threadId: string;
  occurredAt: string;
  /** thread.* */
  createdAt?: string;
  contactEmail?: string;
  productlaneCompanyId?: string;
  channel?: string;
  subject?: string;
  /** thread.status_changed */
  status?: string;
  /** thread.assigned */
  assigneeEmail?: string;
  /** message.*: the webhook carries only the id; the author is looked up with `messageAuthor`. */
  messageId?: string;
  authorType?: MessageAuthor['type'];
  authorEmail?: string;
  /** To and Cc of an email message, to tell whether the account managers already got it. */
  recipientEmails?: string[];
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
  return {
    type,
    threadId,
    occurredAt: asString(data.updated_at) || asString(data.created_at) || asString(root.created_at) || receivedAt,
    createdAt: asString(data.created_at),
    contactEmail: asString(contact.email)?.toLowerCase(),
    productlaneCompanyId: asString(company.id) || asString(contact.company_id),
    channel: asString(data.origin),
    subject: asString(data.title),
    status: asString(data.status),
    assigneeEmail: asString(assignee.email)?.toLowerCase(),
    messageId: isMessage ? asString(data.message_id) : undefined,
  };
}

export interface WorkspaceMember {
  id: string;
  email: string;
  name: string;
}

export interface MessageAuthor {
  type: 'ai' | 'person' | 'contact' | 'system';
  /** A teammate's or contact's address, when Productlane gives one. */
  email?: string;
  name: string;
}

/**
 * Who wrote one item of `GET /threads/{id}/messages`. Email from Outlook with the support address on CC
 * arrives with the account manager in `from`; replies sent in Productlane carry the teammate's user_id.
 */
export function messageAuthor(message: unknown, members: WorkspaceMember[]): MessageAuthor {
  const item = asObject(message);
  const member = members.find(candidate => candidate.id === asString(item.user_id));
  if (item.type === 'live_chat') {
    if (item.role === 'ai') return { type: 'ai', name: 'Productlane Agent' };
    if (item.role === 'system') return { type: 'system', name: 'Productlane' };
    if (item.role === 'agent') {
      const name = asString(item.from_name) || 'Teammate';
      const byName = members.find(candidate => candidate.name.toLowerCase() === name.toLowerCase());
      return { type: 'person', email: byName?.email.toLowerCase(), name };
    }
    return { type: 'contact', email: asString(item.from_email)?.toLowerCase(), name: asString(item.from_name) || 'Client' };
  }
  if (item.author_type === 'ai' || item.author_type === 'auto_reply') return { type: 'ai', name: 'Productlane Agent' };
  if (member) return { type: 'person', email: member.email.toLowerCase(), name: member.name || member.email };
  const from = asObject(item.from);
  const fromEmail = asString(from.email)?.toLowerCase();
  if (item.direction === 'outbound') return { type: 'ai', name: 'Productlane Agent' };
  return { type: 'contact', email: fromEmail, name: asString(from.name) || fromEmail || asString(item.actor_name) || 'Client' };
}

/** The readable text of one message, for the notification email. */
export function messageText(message: unknown): string {
  const item = asObject(message);
  const text = asString(item.text) || asString(item.content) || '';
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
}

export interface TimelineEntry {
  type: string;
  actorId: string | null;
  source: string | null;
  createdAt: string;
}

/** One page of `GET /threads/{id}/activities`. */
export function parseTimeline(body: unknown): TimelineEntry[] {
  const items = asObject(body).data;
  if (!Array.isArray(items)) return [];
  return items.map(item => {
    const entry = asObject(item);
    return {
      type: asString(entry.event_type) || '',
      actorId: asString(entry.actor_id) || null,
      source: asString(asObject(entry.payload).source) || null,
      createdAt: asString(entry.created_at) || '',
    };
  });
}

export interface TimelineFacts {
  resolvedByAgent: boolean;
  /** A handoff newer than `since`: the Agent handed the thread over, or the client asked for a person. */
  handedOff: boolean;
  /** When that handoff happened; stored as handed_off_at so the next check skips it. */
  handoffAt: string | null;
}

export function readTimeline(entries: TimelineEntry[], since: string): TimelineFacts {
  const ordered = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const lastDone = ordered.filter(entry => entry.type === MARKED_DONE_ACTIVITY).at(-1);
  const lastHandoff = ordered.filter(entry => entry.type === HANDOFF_ACTIVITY && Date.parse(entry.createdAt) > Date.parse(since)).at(-1);
  return {
    resolvedByAgent: lastDone?.source === AGENT_SOURCE,
    handedOff: !!lastHandoff,
    handoffAt: lastHandoff?.createdAt ?? null,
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

export type NotificationKind = 'action_needed' | 'client_message' | 'resolved_by_agent';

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

/** A person was asked to step in and no account manager has replied yet. */
export function awaitingFirstResponse(thread: SupportThread): boolean {
  return thread.status === 'open' && !!thread.handed_off_at && !thread.first_response_at;
}

/** Whether the event needs the thread's activities: a resolution, or a possible Agent handoff. */
export function needsTimeline(event: ProductlaneEvent, current: SupportThread | null): boolean {
  if (!current || !THREAD_STATE_EVENTS.includes(event.type)) return false;
  if (event.status === 'done') return current.status !== 'done';
  return event.status === 'open' && hasAgent(current.channel) && !awaitingFirstResponse(current);
}

/** Whether a message event needs its author looked up: only a reply to a waiting thread can count. */
/** A thread an account manager has already answered: a new client message there needs them again. */
function answeredByPerson(thread: SupportThread): boolean {
  return thread.status === 'open' && !!thread.handed_off_at && !!thread.first_response_at;
}

export function needsMessageAuthor(event: ProductlaneEvent, current: SupportThread | null): boolean {
  return event.type.startsWith('message.') && !!event.messageId && !!current && (awaitingFirstResponse(current) || answeredByPerson(current));
}

/** To and Cc addresses of a message of `GET /threads/{id}/messages`; empty for chat and portal messages. */
export function messageRecipients(message: unknown): string[] {
  const item = asObject(message);
  return [item.to, item.cc]
    .flatMap(list => (Array.isArray(list) ? list : []))
    .map(recipient => asString(asObject(recipient).email)?.toLowerCase())
    .filter((address): address is string => !!address);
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
    // A thread recovered after it was closed needs nobody; its done event follows.
    const needsPerson = !hasAgent(channel) && event.status !== 'done';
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
      created_at: event.createdAt || event.occurredAt,
      handed_off_at: needsPerson ? event.createdAt || event.occurredAt : null,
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
    const fromManager = event.authorType === 'person' || event.authorType === 'contact'
      ? !!event.authorEmail && managerEmails.map(email => email.toLowerCase()).includes(event.authorEmail)
      : false;
    const people = [...managerEmails, current.assignee_email]
      .filter((address): address is string => !!address)
      .map(address => address.toLowerCase());
    // The client wrote again after a reply, through the widget or to the support address only: the
    // account managers would otherwise never see it.
    const clientWroteAgain = event.authorType === 'contact' && !fromManager && answeredByPerson(current)
      && Date.parse(event.occurredAt) > Date.parse(current.first_response_at!)
      && !(event.recipientEmails ?? []).some(address => people.includes(address));
    if (clientWroteAgain) return { thread: current, notify: 'client_message' };
    if (!fromManager || !awaitingFirstResponse(current) || Date.parse(event.occurredAt) <= Date.parse(current.handed_off_at!)) {
      return { thread: current, notify: null, skipped: 'not a first response' };
    }
    return { thread: { ...current, first_response_at: event.occurredAt }, notify: null };
  }

  if (event.type === 'thread.assigned') {
    return { thread: { ...current, assignee_email: event.assigneeEmail || null }, notify: null };
  }

  if (!THREAD_STATE_EVENTS.includes(event.type)) return { thread: current, notify: null, skipped: `unhandled event ${event.type}` };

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
  if (current.status === 'open' && !facts?.handedOff) return { thread: current, notify: null, skipped: 'no change' };

  const reopened = current.status === 'done';
  const thread: SupportThread = { ...current, status: 'open' };
  if (reopened) {
    thread.resolved_at = null;
    thread.resolved_by_agent = false;
  }
  // A reopened thread on a channel without the Agent needs a person, as a new one would.
  const agentHandoff = hasAgent(current.channel) && !!facts?.handedOff;
  const needsPerson = agentHandoff || (reopened && !hasAgent(current.channel));
  const alreadyWaiting = !reopened && awaitingFirstResponse(current);
  if (!needsPerson || alreadyWaiting) {
    return { thread, notify: null, skipped: reopened ? undefined : 'no handoff' };
  }
  thread.handed_off_at = (agentHandoff && facts?.handoffAt) || event.occurredAt;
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
  /** Mailbox Orbit reads replies from; empty keeps the reply-from-Outlook link. */
  replyMailbox: string;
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

/** Marks the notification's subject, so the account manager's reply names its thread. */
export function replyTag(threadId: string): string {
  return `[ref:${threadId}]`;
}

/** The thread a reply belongs to, from the tag its subject kept, or null. */
export function threadIdFromSubject(subject: string): string | null {
  return REPLY_TAG.exec(subject)?.[1]?.toLowerCase() ?? null;
}

/**
 * Microsoft Graph `message` for the account managers. With a reply mailbox, Reply-To is that mailbox:
 * Orbit posts the reply into the thread. Without one, Reply-To is the account managers only, so a
 * reply never reaches the support mailbox and never opens a new Productlane thread.
 */
export function buildNotificationMessage(input: NotificationInput) {
  const { kind, thread, clientName, managerEmails, conversation, threadUrl, supportMailbox, replyMailbox } = input;
  const managers = managerEmails.map(email => email.toLowerCase());
  const assignee = thread.assignee_email?.toLowerCase();
  const recipients = assignee && !managers.includes(assignee) ? [...managers, assignee] : managers;

  const labels: Record<NotificationKind, string> = {
    action_needed: 'Action needed',
    client_message: 'New message from the client',
    resolved_by_agent: 'Resolved by the Agent, no action needed',
  };
  const label = labels[kind];
  const needsReply = kind !== 'resolved_by_agent';
  const opening = kind === 'client_message' ? 'The client wrote again in this Productlane thread.' : 'This Productlane thread needs a person.';
  const subject = `Fwd: [${label}] ${clientName}: ${thread.subject}${replyMailbox ? ` ${replyTag(thread.thread_id)}` : ''}`;
  const replyLink = `mailto:${thread.contact_email}?cc=${encodeURIComponent(supportMailbox)}&subject=${encodeURIComponent(`Re: ${thread.subject}`)}`;

  let intro = '<p>The Productlane Agent resolved this thread. No action is needed.</p>';
  let replyLine = '';
  if (needsReply && replyMailbox) {
    intro = `<p>${opening} Reply to this email and keep the [ref:…] tag in the subject. Orbit adds your reply to the thread; an email client gets it from your own address, other clients through Productlane.</p>`;
  } else if (needsReply) {
    intro = `<p>${opening} Reply to the client from your own Outlook and keep the support address on CC.</p>`;
    replyLine = `<p><a href="${escapeHtml(replyLink)}">Reply to the client</a></p>`;
  }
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
    replyTo: replyMailbox ? [toRecipient(replyMailbox)] : managers.map(toRecipient),
  };
}

/** An account manager's reply to a notification, as Orbit stores it for processing. */
export interface MailReply {
  messageId: string;
  threadId: string;
  from: string;
  /** The sender's display name, so an email sent as them shows their name. */
  fromName?: string;
  html: string;
  receivedAt: string;
  /** Out-of-office and other automatic replies, which must never reach the client. */
  automatic: boolean;
}

/** Reads a Graph `message` from the reply mailbox; null when it names no thread or has no text. */
export function parseMailReply(message: unknown): MailReply | null {
  const item = asObject(message);
  const subject = asString(item.subject) || '';
  const threadId = threadIdFromSubject(subject);
  const html = asString(asObject(item.uniqueBody).content);
  const sender = asObject(asObject(item.from).emailAddress);
  const from = asString(sender.address)?.toLowerCase();
  if (!threadId || !html || !from) return null;
  const headers = Array.isArray(item.internetMessageHeaders) ? item.internetMessageHeaders.map(asObject) : [];
  const autoSubmitted = headers.find(header => asString(header.name)?.toLowerCase() === 'auto-submitted');
  const automaticHeader = !!autoSubmitted && asString(autoSubmitted.value)?.toLowerCase() !== 'no';
  return {
    messageId: asString(item.id) || '',
    threadId,
    from,
    fromName: asString(sender.name),
    html,
    receivedAt: asString(item.receivedDateTime) || new Date().toISOString(),
    automatic: automaticHeader || /^automatic reply:/i.test(subject),
  };
}

/** The channel whose client gets an account manager's reply from that manager's own mailbox. */
export const EMAIL_CHANNEL = 'email';

/** The client's latest email of a thread, as received in the support mailbox. */
export interface ClientEmail {
  internetMessageId: string;
  references: string[];
  subject: string;
  fromAddress: string;
  fromName?: string;
  to: string[];
  receivedAt: string;
  /** The email's whole HTML body, quoted under the reply as the ticket's history. */
  html: string;
}

const REPLY_PREFIX = /^\s*((re|fw|fwd|aw|sv|απ|σχετ)\s*:\s*)+/i;

function baseSubject(subject: string): string {
  return subject.replace(REPLY_PREFIX, '').replace(REPLY_TAG, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The client's latest email whose subject is the thread's, from Graph messages of the support mailbox.
 * Null when none matches: a reply must never be threaded into another conversation.
 */
export function latestClientEmail(messages: unknown[], threadSubject: string): ClientEmail | null {
  const wanted = baseSubject(threadSubject);
  const matches = messages
    .map(asObject)
    .filter(item => asString(item.internetMessageId) && baseSubject(asString(item.subject) || '') === wanted)
    .sort((a, b) => Date.parse(asString(b.receivedDateTime) || '') - Date.parse(asString(a.receivedDateTime) || ''));
  const latest = matches[0];
  if (!latest) return null;
  const headers = Array.isArray(latest.internetMessageHeaders) ? latest.internetMessageHeaders.map(asObject) : [];
  const referencesHeader = headers.find(header => asString(header.name)?.toLowerCase() === 'references');
  const sender = asObject(asObject(latest.from).emailAddress);
  const recipients = (Array.isArray(latest.toRecipients) ? latest.toRecipients : [])
    .map(recipient => asString(asObject(asObject(recipient).emailAddress).address))
    .filter((address): address is string => !!address);
  return {
    internetMessageId: asString(latest.internetMessageId)!,
    references: (asString(referencesHeader?.value) || '').split(/\s+/).filter(Boolean),
    subject: asString(latest.subject) || threadSubject,
    fromAddress: asString(sender.address) || '',
    fromName: asString(sender.name),
    to: recipients,
    receivedAt: asString(latest.receivedDateTime) || '',
    html: asString(asObject(latest.body).content) || '',
  };
}

/** The inside of an HTML document's body, so a quoted email does not nest a second document. */
function bodyContent(html: string): string {
  const match = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html);
  return match ? match[1] : html;
}

function quotedAddress(email: string, name?: string): string {
  return name ? `${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;` : escapeHtml(email);
}

/**
 * A reply posted through the Productlane API shows under the API key's user, so it opens with the
 * name of the person who wrote it.
 */
export function replyWithAuthor(reply: MailReply): string {
  const name = reply.fromName?.trim() || reply.from;
  return `<p><strong>${escapeHtml(name)}, StellarBlue:</strong></p>\n${bodyContent(reply.html)}`;
}

/** The reply followed by the client's email, quoted the way Outlook quotes a reply. */
export function replyWithHistory(replyHtml: string, original: ClientEmail): string {
  const sentAt = original.receivedAt
    ? new Date(original.receivedAt).toLocaleString('en-GB', { timeZone: ATHENS_TIMEZONE, dateStyle: 'full', timeStyle: 'short' })
    : '';
  return [
    `<div>${bodyContent(replyHtml)}</div>`,
    '<hr style="display:inline-block;width:98%">',
    '<div>',
    `<b>From:</b> ${quotedAddress(original.fromAddress, original.fromName)}<br>`,
    `<b>Sent:</b> ${escapeHtml(sentAt)}<br>`,
    `<b>To:</b> ${original.to.map(address => escapeHtml(address)).join('; ')}<br>`,
    `<b>Subject:</b> ${escapeHtml(original.subject)}`,
    '</div><br>',
    `<div>${bodyContent(original.html)}</div>`,
  ].join('\n');
}

function mimeWord(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function mimeAddress(email: string, name?: string): string {
  if (!name) return email;
  return `${mimeWord(name.replace(/["\\]/g, ''))} <${email}>`;
}

/**
 * An account manager's reply to the client as a MIME message, answering the client's email so the
 * client's mail app and Productlane both keep it in the same conversation.
 */
export function buildClientReplyMime(input: {
  reply: MailReply;
  to: string;
  cc: string;
  original: ClientEmail;
}): string {
  const { reply, to, cc, original } = input;
  const subject = /^\s*re\s*:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
  const references = [...original.references, original.internetMessageId].join(' ');
  const body = Buffer.from(replyWithHistory(reply.html, original), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [
    `From: ${mimeAddress(reply.from, reply.fromName)}`,
    `To: ${to}`,
    `Cc: ${cc}`,
    // A plain Reply from the client then still reaches the support mailbox, and so the thread.
    `Reply-To: ${mimeAddress(reply.from, reply.fromName)}, ${cc}`,
    `Subject: ${mimeWord(subject)}`,
    `In-Reply-To: ${original.internetMessageId}`,
    `References: ${references}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

/** An email in an account manager's mailbox, as Orbit reads it to find emails that skipped support. */
export interface MailboxEmail {
  internetMessageId: string;
  from: string;
  fromName?: string;
  to: string[];
  cc: string[];
  subject: string;
  /** Only the new part of the email, without the quoted history. */
  html: string;
  sentAt: string;
  inReplyTo?: string;
  references: string[];
}

function addresses(recipients: unknown): string[] {
  return (Array.isArray(recipients) ? recipients : [])
    .map(recipient => asString(asObject(asObject(recipient).emailAddress).address)?.toLowerCase())
    .filter((address): address is string => !!address);
}

/** Reads a Graph `message`; null when it has no sender, id or text. */
export function parseMailboxEmail(message: unknown): MailboxEmail | null {
  const item = asObject(message);
  const sender = asObject(asObject(item.from).emailAddress);
  const from = asString(sender.address)?.toLowerCase();
  const internetMessageId = asString(item.internetMessageId);
  const html = asString(asObject(item.uniqueBody).content);
  if (!from || !internetMessageId || !html) return null;
  const headers = Array.isArray(item.internetMessageHeaders) ? item.internetMessageHeaders.map(asObject) : [];
  const header = (name: string) => asString(headers.find(entry => asString(entry.name)?.toLowerCase() === name)?.value);
  return {
    internetMessageId,
    from,
    fromName: asString(sender.name),
    to: addresses(item.toRecipients),
    cc: addresses(item.ccRecipients),
    subject: asString(item.subject) || '',
    html,
    sentAt: asString(item.sentDateTime) || asString(item.receivedDateTime) || new Date().toISOString(),
    inReplyTo: header('in-reply-to'),
    references: (header('references') || '').split(/\s+/).filter(Boolean),
  };
}

export interface MissedEmail extends MailboxEmail {
  /** The account manager who sent it. */
  mailbox: string;
  threadId: string;
}

/**
 * The client-side addresses of an account manager's email that left the support mailbox out, or null
 * when support was on it (Productlane already has it) or it is not the manager's own email. Client
 * emails that skip support reach Productlane through the redirect rule instead.
 */
export function missedManagerEmail(email: MailboxEmail, mailbox: string, supportMailbox: string): string[] | null {
  const support = supportMailbox.toLowerCase();
  const owner = mailbox.toLowerCase();
  if (email.from !== owner) return null;
  if ([...email.to, ...email.cc].includes(support)) return null;
  const counterparts = [...email.to, ...email.cc].filter(address => address !== owner);
  return counterparts.length ? counterparts : null;
}

/** Name of the Outlook rule Orbit keeps in each account manager's Inbox. */
export const REDIRECT_RULE_NAME = 'Orbit: Productlane support threads';

/** What an account manager's redirect rule must match: the contacts and subjects of their open email threads. */
export interface RedirectScope {
  contacts: string[];
  subjects: string[];
}

/**
 * The open email threads each account manager answers for, as the contacts and subjects their
 * redirect rule matches. `managersByCompany` holds each client's account managers.
 */
export function redirectScopes(threads: SupportThread[], managersByCompany: Map<string, string[]>): Map<string, RedirectScope> {
  const scopes = new Map<string, { contacts: Set<string>; subjects: Set<string> }>();
  const open = threads.filter(thread => thread.channel === EMAIL_CHANNEL && thread.status === 'open' && thread.attio_company_id);
  for (const thread of open) {
    const subject = baseSubject(thread.subject);
    if (!subject) continue;
    const owners = [...(managersByCompany.get(thread.attio_company_id!) ?? []), thread.assignee_email]
      .filter((address): address is string => !!address)
      .map(address => address.toLowerCase());
    for (const owner of owners) {
      const scope = scopes.get(owner) ?? { contacts: new Set<string>(), subjects: new Set<string>() };
      scope.contacts.add(thread.contact_email.toLowerCase());
      scope.subjects.add(subject);
      scopes.set(owner, scope);
    }
  }
  return new Map([...scopes].map(([owner, scope]) => [owner, { contacts: [...scope.contacts].sort(), subjects: [...scope.subjects].sort() }]));
}

/**
 * The Graph `messageRule` that redirects a client's email about an open thread to the support mailbox
 * when the client left support out. A redirect keeps the email's From and To, so Productlane shows it
 * in the thread as the client's email to the account manager.
 */
export function redirectRule(scope: RedirectScope, supportMailbox: string): Record<string, unknown> {
  const address = (email: string) => ({ emailAddress: { address: email } });
  return {
    displayName: REDIRECT_RULE_NAME,
    sequence: 1,
    isEnabled: true,
    conditions: { fromAddresses: scope.contacts.map(address), subjectContains: scope.subjects },
    exceptions: { recipientContains: [supportMailbox] },
    actions: { redirectTo: [address(supportMailbox)], stopProcessingRules: false },
  };
}

/** The client's email thread an email belongs to: same contact, same subject, the latest one. */
export function missedEmailThread(email: MailboxEmail, counterparts: string[], threads: SupportThread[]): SupportThread | null {
  const wanted = baseSubject(email.subject);
  const matches = threads
    .filter(thread => thread.channel === EMAIL_CHANNEL && counterparts.includes(thread.contact_email.toLowerCase()))
    .filter(thread => baseSubject(thread.subject) === wanted)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return matches[0] ?? null;
}

/**
 * A copy of an account manager's email to the client, sent as the manager to the support mailbox
 * only. It keeps the email's threading headers, so Productlane adds it to the client's thread under
 * the manager's name; the client does not get it again.
 */
export function buildManagerCopyMime(email: MissedEmail, supportMailbox: string, clientName?: string): string {
  const references = [...email.references];
  if (email.inReplyTo && !references.includes(email.inReplyTo)) references.push(email.inReplyTo);
  const body = Buffer.from(email.html, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const lines = [
    `From: ${mimeAddress(email.from, email.fromName)}`,
    // Productlane names the recipient from this header; the client's name shows who the email was for.
    `To: ${mimeAddress(supportMailbox, clientName)}`,
    `Subject: ${mimeWord(email.subject)}`,
  ];
  if (email.inReplyTo) lines.push(`In-Reply-To: ${email.inReplyTo}`);
  if (references.length) lines.push(`References: ${references.join(' ')}`);
  lines.push('MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body);
  return lines.join('\r\n');
}

export interface MailReplyOutcome {
  /** Whether to post the reply into the Productlane thread. */
  post: boolean;
  thread: SupportThread;
  skipped?: string;
}

/**
 * Whether a reply goes to the client. Only the client's account managers and the thread's assignee
 * may answer through Orbit: anyone else could otherwise write to a client from the support address
 * or from a manager's mailbox.
 */
export function applyMailReply(reply: MailReply, current: SupportThread, managerEmails: string[]): MailReplyOutcome {
  if (reply.automatic) return { post: false, thread: current, skipped: 'automatic reply' };
  const managers = managerEmails.map(email => email.toLowerCase());
  const allowed = [...managers, current.assignee_email?.toLowerCase()].filter(Boolean);
  if (!allowed.includes(reply.from)) return { post: false, thread: current, skipped: `sender ${reply.from} is not an account manager or the assignee` };
  const firstResponse = managers.includes(reply.from)
    && awaitingFirstResponse(current)
    && Date.parse(reply.receivedAt) > Date.parse(current.handed_off_at!);
  return { post: true, thread: firstResponse ? { ...current, first_response_at: reply.receivedAt } : current };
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
