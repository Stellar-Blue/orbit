/**
 * Verification for the Productlane → Attio support-routing rules (ENG-8892).
 *
 *   node --import ./scripts/lib/ts-alias-loader.mjs scripts/verify-support-routing.mjs
 *
 * Delivery dedupe (the Productlane-Event-Id primary key) and the Attio/Graph calls are checked
 * against dev, not here.
 */

import { createHmac } from 'node:crypto';
import {
  applyMailReply,
  applyProductlaneEvent,
  buildClientReplyMime,
  buildManagerCopyMime,
  buildNotificationMessage,
  companySupportStats,
  firstManagerReplyAt,
  latestClientEmail,
  messageAuthor,
  missedEmailThread,
  missedManagerEmail,
  needsTimeline,
  parseMailboxEmail,
  parseMailReply,
  parseTimeline,
  productlaneLinkToSet,
  readTimeline,
  redirectRule,
  redirectScopes,
  replyWithAuthor,
  ThreadNotStoredError,
  verifyProductlaneSignature,
} from '@/lib/support-routing';

let passed = 0;
let failed = 0;

function assert(condition, name, details = '') {
  if (condition) {
    console.log(`✅ [PASS] ${name}`);
    if (details) console.log(`          └─ ${details}`);
    passed++;
  } else {
    console.error(`❌ [FAIL] ${name}`);
    if (details) console.error(`          └─ ${details}`);
    failed++;
  }
}

console.log('================================================================');
console.log('🚀 ORBIT PRODUCTLANE SUPPORT ROUTING - VERIFICATION');
console.log('================================================================\n');

// ---------- Signature ----------
const secret = 'whsec_test';
const body = '{"type":"thread.created"}';
const nowMs = Date.parse('2026-12-04T10:00:00Z');
const timestamp = String(nowMs / 1000);
const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
const header = (t, sig) => `t=${t},v1=${sig}`;
assert(verifyProductlaneSignature(body, header(timestamp, signature), secret, nowMs) === 'ok', 'A correctly signed, fresh delivery is accepted');
assert(verifyProductlaneSignature(body, `${header(timestamp, 'ab'.repeat(32))},v1=${signature}`, secret, nowMs) === 'ok', 'Any one matching v1 signature is enough');
assert(verifyProductlaneSignature(body, header(timestamp, signature), 'other', nowMs) === 'bad_signature', 'A delivery signed with another secret is rejected');
assert(verifyProductlaneSignature(`${body} `, header(timestamp, signature), secret, nowMs) === 'bad_signature', 'A tampered body is rejected');
assert(verifyProductlaneSignature(body, `v1=${signature}`, secret, nowMs) === 'bad_signature', 'A signature without a timestamp is rejected');
assert(verifyProductlaneSignature(body, header(timestamp, signature), secret, nowMs + 6 * 60 * 1000) === 'stale', 'A delivery older than 5 minutes is rejected');

// ---------- Thread lifecycle ----------
const created = '2026-12-04T09:00:00.000Z';
const newThread = (origin) => ({
  type: 'thread.created',
  threadId: 'th-1',
  occurredAt: created,
  contactEmail: 'client@acme.example',
  channel: origin,
  subject: 'Prices missing',
});
const noFacts = { resolvedByAgent: false, handedOff: false, handoffAt: null };

const widget = applyProductlaneEvent(newThread('live_chat'), null, 'co-1', [], null);
assert(widget.notify === null && widget.thread.handed_off_at === null, 'A new live chat thread waits for the Agent: no email, no first-response tracking');
const email = applyProductlaneEvent(newThread('email'), null, 'co-1', [], null);
assert(email.notify === 'action_needed' && email.thread.handed_off_at === created, 'A new email thread needs a person at once');
const recoveredDone = applyProductlaneEvent({ ...newThread('email'), status: 'done', occurredAt: '2026-12-04T11:00:00.000Z', createdAt: created }, null, 'co-1', [], null);
assert(recoveredDone.notify === null && recoveredDone.thread.handed_off_at === null, 'A thread recovered after it was closed sends nothing');

const agentReplied = applyProductlaneEvent({ type: 'message.sent', threadId: 'th-1', occurredAt: created, authorType: 'ai' }, widget.thread, null, [], null).thread;
const handoff = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:10:00.000Z', status: 'open' },
  agentReplied, null, [], { resolvedByAgent: false, handedOff: true, handoffAt: '2026-12-04T09:09:58.000Z' }
);
assert(handoff.notify === 'action_needed' && handoff.thread.handed_off_at === '2026-12-04T09:09:58.000Z', 'An Agent handoff sends Action needed and starts first-response tracking at the handoff');
assert(
  applyProductlaneEvent({ type: 'thread.updated', threadId: 'th-1', occurredAt: '2026-12-04T09:10:00.000Z', status: 'open' }, agentReplied, null, [], { resolvedByAgent: false, handedOff: true, handoffAt: '2026-12-04T09:09:58.000Z' }).notify === 'action_needed',
  'A handoff seen on thread.updated also sends Action needed'
);
assert(
  companySupportStats([handoff.thread], nowMs).awaiting_first_response === true,
  'A handoff turns on Awaiting first response'
);
const noHandoff = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:10:00.000Z', status: 'open' },
  agentReplied, null, [], noFacts
);
assert(noHandoff.notify === null, 'A live chat thread moving to open without a handoff entry sends nothing');

const resolved = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:20:00.000Z', status: 'done' },
  agentReplied, null, [], { resolvedByAgent: true, handedOff: false }
);
assert(resolved.notify === 'resolved_by_agent' && resolved.thread.resolved_by_agent, 'A thread the Agent resolves sends the no-action email');
const statsAfterAgent = companySupportStats([resolved.thread], nowMs);
assert(
  companySupportStats([widget.thread], nowMs).open_tickets === 1 && statsAfterAgent.open_tickets === 0 && statsAfterAgent.resolved_by_agent_total === 1,
  'An Agent-resolved thread raises and then lowers Open tickets and counts as resolved by the Agent'
);
const resolvedByPerson = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:20:00.000Z', status: 'done' },
  handoff.thread, null, [], noFacts
);
assert(resolvedByPerson.notify === null && !resolvedByPerson.thread.resolved_by_agent, 'A thread a person resolves sends nothing and does not count for the Agent');
assert(
  companySupportStats([resolvedByPerson.thread], nowMs).awaiting_first_response === false,
  'A thread resolved before anyone replied no longer waits for a first response'
);

const reopened = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:30:00.000Z', status: 'open' },
  resolved.thread, null, [], noFacts
);
assert(reopened.notify === null && companySupportStats([reopened.thread], nowMs).open_tickets === 1, 'A reopened live chat thread adds one to Open tickets and waits for the Agent');

let outOfOrder = false;
try {
  applyProductlaneEvent({ type: 'thread.assigned', threadId: 'th-9', occurredAt: created }, null, null, [], null);
} catch (failure) {
  outOfOrder = failure instanceof ThreadNotStoredError;
}
assert(outOfOrder, 'An event that arrives before its thread.created is kept for a retry');

// ---------- First response from the message webhook ----------
const accountManagers = ['am1@stellarblue.example', 'am2@stellarblue.example'];
const message = (authorEmail, authorType, occurredAt) => ({ type: 'message.sent', threadId: 'th-1', occurredAt, authorEmail, authorType });
const managerReply = applyProductlaneEvent(message('am2@stellarblue.example', 'person', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null);
assert(
  managerReply.thread.first_response_at === '2026-12-04T09:40:00.000Z' && !companySupportStats([managerReply.thread], nowMs).awaiting_first_response,
  'An account manager reply in the thread is the first response and clears the flag'
);
assert(
  applyProductlaneEvent(message(null, 'ai', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'An Agent reply does not count as a first response'
);
assert(
  applyProductlaneEvent(message('client@acme.example', 'contact', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null
    && applyProductlaneEvent(message('engineer@stellarblue.example', 'person', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'A client message or a reply by someone other than the account managers does not count'
);
assert(
  applyProductlaneEvent(message('am1@stellarblue.example', 'person', '2026-12-04T09:05:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'A manager message from before the handoff does not count'
);

// ---------- Message authors ----------
const team = [{ id: 'u-1', email: 'AM1@stellarblue.example', name: 'Anna Manager' }];
assert(
  messageAuthor({ type: 'email', direction: 'outbound', user_id: 'u-1', from: { email: 'support@stellarblue.example' } }, team).email === 'am1@stellarblue.example',
  'An email sent by a teammate in Productlane is that teammate\'s reply'
);
assert(messageAuthor({ type: 'live_chat', role: 'ai', content: 'Hi' }, team).type === 'ai', 'A live chat message with role ai is the Agent');
const ccReply = messageAuthor({ type: 'email', direction: 'inbound', from: { email: 'AM2@stellarblue.example', name: 'AM 2' } }, team);
assert(
  applyProductlaneEvent({ ...message(ccReply.email, ccReply.type, '2026-12-04T09:40:00.000Z') }, handoff.thread, null, accountManagers, null).thread.first_response_at !== null,
  'An account manager\'s own email reaching the thread through CC is a first response'
);

// ---------- Activities ----------
const activities = parseTimeline({
  data: [
    { event_type: 'thread_marked_done', actor_id: null, payload: { source: 'ai_agent' }, created_at: '2026-12-04T09:19:00.000Z' },
    { event_type: 'ai_handoff', actor_id: null, payload: { reason: 'agent_decision' }, created_at: '2026-12-04T09:05:00.000Z' },
  ],
});
assert(readTimeline(activities, created).resolvedByAgent, 'A thread marked done by the Agent counts as resolved by the Agent');
assert(
  !readTimeline([{ ...activities[0], actorId: 'member-1', source: null }], created).resolvedByAgent,
  'A thread a teammate marks done does not count for the Agent'
);
assert(readTimeline(activities, created).handoffAt === '2026-12-04T09:05:00.000Z', 'A handoff after the last one handled is a new handoff');
assert(!readTimeline(activities, '2026-12-04T09:05:00.000Z').handedOff, 'The handoff already handled is not a new handoff');
assert(
  needsTimeline({ type: 'thread.updated', threadId: 'th-1', occurredAt: created, status: 'open' }, widget.thread)
    && !needsTimeline({ type: 'thread.updated', threadId: 'th-1', occurredAt: created, status: 'open' }, email.thread),
  'Only an open thread on a chat channel the Agent answers is checked for a handoff'
);

// ---------- Notification ----------
const notification = buildNotificationMessage({
  kind: 'action_needed',
  thread: { ...handoff.thread, assignee_email: 'engineer@stellarblue.example' },
  clientName: 'Acme <Energy>',
  managerEmails: ['am1@stellarblue.example', 'AM2@stellarblue.example'],
  conversation: [{ author: 'Client', text: '<script>x</script>', at: created }],
  threadUrl: 'https://pl.example/threads/th-1',
  supportMailbox: 'support@stellarblue.example',
  replyMailbox: '',
});
const to = notification.toRecipients.map(r => r.emailAddress.address);
const replyTo = notification.replyTo.map(r => r.emailAddress.address);
assert(to.includes('am1@stellarblue.example') && to.includes('am2@stellarblue.example'), 'Both account managers receive the notification');
assert(to.includes('engineer@stellarblue.example') && !replyTo.includes('engineer@stellarblue.example'), 'A handoff assigned to an engineer also reaches that engineer');
assert(
  !replyTo.includes('support@stellarblue.example') && replyTo.length === 2,
  'Reply-To is the account managers only, so a reply never opens a Productlane thread'
);
assert(
  notification.body.content.includes('mailto:client@acme.example?cc=support%40stellarblue.example') && !notification.body.content.includes('<script>'),
  'The reply link puts the client in To and support in CC, and client text is escaped'
);

// ---------- Replies by email through the reply mailbox ----------
const viaReplyMailbox = buildNotificationMessage({
  kind: 'action_needed',
  thread: handoff.thread,
  clientName: 'Acme',
  managerEmails: ['am1@stellarblue.example', 'am2@stellarblue.example'],
  conversation: [],
  threadUrl: 'https://pl.example/threads/th-1',
  supportMailbox: 'support@stellarblue.example',
  replyMailbox: 'replies@stellarblue.example',
});
assert(
  viaReplyMailbox.replyTo.map(r => r.emailAddress.address).join() === 'replies@stellarblue.example' && viaReplyMailbox.subject.endsWith('[ref:th-1]'),
  'With a reply mailbox, a reply to the notification goes to that mailbox only and its subject names the thread'
);
const graphReply = (overrides = {}) => ({
  id: 'msg-1',
  subject: 'RE: Fwd: [Action needed] Acme: Prices missing [ref:0f4c1a2b-1111-4222-8333-944445555666]',
  from: { emailAddress: { address: 'AM2@stellarblue.example' } },
  uniqueBody: { content: '<p>We are on it.</p>' },
  receivedDateTime: '2026-12-04T09:40:00Z',
  internetMessageHeaders: [],
  ...overrides,
});
const mailReply = parseMailReply(graphReply());
assert(mailReply?.threadId === '0f4c1a2b-1111-4222-8333-944445555666' && mailReply.from === 'am2@stellarblue.example', 'A reply names its thread through the [ref:…] tag in the subject');
assert(parseMailReply(graphReply({ subject: 'RE: something else' })) === null, 'A mail without the tag is ignored');
const waitingThread = { ...handoff.thread, thread_id: mailReply.threadId };
const managerOutcome = applyMailReply(mailReply, waitingThread, accountManagers);
assert(managerOutcome.post && managerOutcome.thread.first_response_at === '2026-12-04T09:40:00Z', 'An account manager\'s emailed reply is posted and is the first response');
assert(
  !applyMailReply(parseMailReply(graphReply({ from: { emailAddress: { address: 'someone@outside.example' } } })), waitingThread, accountManagers).post,
  'A reply from anyone but the account managers or the assignee is never posted to the client'
);
const assigneeOutcome = applyMailReply(
  parseMailReply(graphReply({ from: { emailAddress: { address: 'engineer@stellarblue.example' } } })),
  { ...waitingThread, assignee_email: 'engineer@stellarblue.example' }, accountManagers
);
assert(assigneeOutcome.post && assigneeOutcome.thread.first_response_at === null, 'The assignee may reply, but only an account manager\'s reply is the first response');
assert(
  !applyMailReply(parseMailReply(graphReply({ internetMessageHeaders: [{ name: 'Auto-Submitted', value: 'auto-replied' }] })), waitingThread, accountManagers).post,
  'An out-of-office reply is never posted to the client'
);

// ---------- Replying to an email client from the account manager's mailbox ----------
const supportCopy = (overrides = {}) => ({
  subject: 'Prices missing',
  internetMessageId: '<first@acme.example>',
  receivedDateTime: '2026-12-04T09:00:00Z',
  internetMessageHeaders: [],
  ...overrides,
});
const clientEmails = [
  supportCopy(),
  supportCopy({
    subject: 'Re: Prices missing',
    internetMessageId: '<second@acme.example>',
    receivedDateTime: '2026-12-04T10:00:00Z',
    internetMessageHeaders: [{ name: 'References', value: '<first@acme.example> <pl-reply@productlane.example>' }],
    from: { emailAddress: { address: 'client@acme.example', name: 'Client <Acme>' } },
    toRecipients: [{ emailAddress: { address: 'support@stellarblue.example' } }],
    body: { content: '<html><head></head><body><p>Still no prices for tomorrow.</p></body></html>' },
  }),
  supportCopy({ subject: 'Invoice question', internetMessageId: '<other@acme.example>', receivedDateTime: '2026-12-04T11:00:00Z' }),
];
const clientEmail = latestClientEmail(clientEmails, 'Prices missing');
assert(clientEmail?.internetMessageId === '<second@acme.example>', 'The reply answers the client\'s latest email of this thread, not a newer email about something else');
assert(latestClientEmail(clientEmails, 'Contract renewal') === null, 'With no email of this thread in the support mailbox, Orbit does not email the client as the manager');
const mime = buildClientReplyMime({
  reply: { ...mailReply, fromName: 'Account Manager' },
  to: 'client@acme.example',
  cc: 'support@stellarblue.example',
  original: clientEmail,
});
assert(
  mime.includes('From: Account Manager <am2@stellarblue.example>')
    && mime.includes('In-Reply-To: <second@acme.example>')
    && mime.includes('References: <first@acme.example> <pl-reply@productlane.example> <second@acme.example>')
    && mime.includes('Cc: support@stellarblue.example')
    && mime.includes('Reply-To: Account Manager <am2@stellarblue.example>, support@stellarblue.example')
    && mime.includes('Subject: Re: Prices missing\r\n'),
  'The email to the client comes from the account manager, answers the client\'s email, and both copies and replies go to the support mailbox'
);
const bodyBase64 = mime.split('\r\n\r\n')[1].replace(/\r\n/g, '');
const sentBody = Buffer.from(bodyBase64, 'base64').toString('utf8');
assert(
  sentBody.indexOf('We are on it.') < sentBody.indexOf('Still no prices for tomorrow.')
    && sentBody.includes('Client &lt;Acme&gt; &lt;client@acme.example&gt;')
    && !sentBody.includes('<html>'),
  'The reply carries the client\'s email under it as the ticket\'s history'
);

assert(
  replyWithAuthor({ ...mailReply, fromName: 'Maria <AM>' }).startsWith('<p><strong>Maria &lt;AM&gt;, StellarBlue:</strong></p>')
    && replyWithAuthor(mailReply).includes('am2@stellarblue.example, StellarBlue:'),
  'A reply posted through Productlane opens with the name of the account manager who wrote it'
);

// ---------- Emails between an account manager and the client that skip support ----------
const mailboxMessage = (overrides = {}) => ({
  internetMessageId: '<client-plain-reply@acme.example>',
  subject: 'RE: Prices missing',
  from: { emailAddress: { address: 'Client@acme.example', name: 'Client' } },
  toRecipients: [{ emailAddress: { address: 'am2@stellarblue.example' } }],
  ccRecipients: [],
  uniqueBody: { content: '<p>Ah ok, thanks</p>' },
  sentDateTime: '2026-12-04T10:48:00Z',
  internetMessageHeaders: [
    { name: 'In-Reply-To', value: '<am-direct@stellarblue.example>' },
    { name: 'References', value: '<first@acme.example> <am-direct@stellarblue.example>' },
  ],
  ...overrides,
});
const emailThread = { ...handoff.thread, thread_id: 'th-email', channel: 'email', contact_email: 'client@acme.example', subject: 'Prices missing' };
const otherThread = { ...emailThread, thread_id: 'th-other', subject: 'Invoice question' };
const clientPlainReply = parseMailboxEmail(mailboxMessage());
const scopes = redirectScopes(
  [emailThread, otherThread, { ...emailThread, thread_id: 'th-done', status: 'done', subject: 'Old question' }, { ...emailThread, thread_id: 'th-chat', channel: 'live_chat', subject: 'Chat' }],
  new Map([[emailThread.attio_company_id, ['AM2@stellarblue.example']]])
);
assert(
  JSON.stringify(scopes.get('am2@stellarblue.example')) === JSON.stringify({ contacts: ['client@acme.example'], subjects: ['invoice question', 'prices missing'] }),
  'An account manager\'s redirect rule covers the contacts and subjects of their open email threads only'
);
const rule = redirectRule(scopes.get('am2@stellarblue.example'), 'support@stellarblue.example');
assert(
  rule.conditions.fromAddresses[0].emailAddress.address === 'client@acme.example'
    && rule.exceptions.recipientContains[0] === 'support@stellarblue.example'
    && rule.actions.redirectTo[0].emailAddress.address === 'support@stellarblue.example',
  'The rule redirects the client\'s emails to support, except those that already have support on them'
);
assert(missedManagerEmail(clientPlainReply, 'am2@stellarblue.example', 'support@stellarblue.example') === null, 'A client\'s email is left to the redirect rule, never copied by Orbit');
assert(
  missedManagerEmail(parseMailboxEmail(mailboxMessage({ from: { emailAddress: { address: 'am2@stellarblue.example' } }, toRecipients: [{ emailAddress: { address: 'client@acme.example' } }], ccRecipients: [{ emailAddress: { address: 'support@stellarblue.example' } }] })), 'am2@stellarblue.example', 'support@stellarblue.example') === null,
  'An account manager\'s email with support on it is not copied again'
);
assert(
  missedEmailThread(parseMailboxEmail(mailboxMessage({ subject: 'Lunch on Friday?' })), ['client@acme.example'], [emailThread]) === null
    && missedEmailThread(clientPlainReply, ['client@acme.example'], [{ ...emailThread, channel: 'live_chat' }]) === null
    && missedEmailThread(clientPlainReply, ['client@acme.example'], [otherThread, emailThread])?.thread_id === 'th-email',
  'An email belongs to the email thread with its subject; other emails and chat threads are left alone'
);
const managerDirect = parseMailboxEmail(mailboxMessage({
  internetMessageId: '<am-again@stellarblue.example>',
  from: { emailAddress: { address: 'am2@stellarblue.example', name: 'Account Manager' } },
  toRecipients: [{ emailAddress: { address: 'client@acme.example' } }],
  internetMessageHeaders: [
    { name: 'In-Reply-To', value: '<client-plain-reply@acme.example>' },
    { name: 'References', value: '<first@acme.example> <am-direct@stellarblue.example>' },
  ],
}));
assert(missedManagerEmail(managerDirect, 'am2@stellarblue.example', 'support@stellarblue.example')?.join() === 'client@acme.example', 'An account manager\'s email to the client without support is caught');
const copy = buildManagerCopyMime({ ...managerDirect, mailbox: 'am2@stellarblue.example', threadId: 'th-email' }, 'support@stellarblue.example', 'Client Name');
assert(
  copy.includes('From: Account Manager <am2@stellarblue.example>')
    && copy.includes('To: Client Name <support@stellarblue.example>\r\n')
    && !copy.includes('client@acme.example')
    && copy.includes('References: <first@acme.example> <am-direct@stellarblue.example> <client-plain-reply@acme.example>'),
  'The copy goes to support only, as the account manager, and keeps the email chain so Productlane threads it'
);

// ---------- The client writes again after the account manager answered ----------
const answeredThread = managerReply.thread;
const clientAgain = (overrides = {}) => applyProductlaneEvent(
  { ...message('client@acme.example', 'contact', '2026-12-04T10:30:00.000Z'), ...overrides },
  answeredThread, null, accountManagers, null
);
assert(clientAgain().notify === 'client_message', 'A client message from the widget after a reply notifies the account managers');
assert(
  clientAgain({ recipientEmails: ['am2@stellarblue.example', 'support@stellarblue.example'] }).notify === null,
  'A client email the account managers already got is not forwarded again'
);
assert(
  applyProductlaneEvent(message('client@acme.example', 'contact', '2026-12-04T09:50:00.000Z'), handoff.thread, null, accountManagers, null).notify === null
    && clientAgain({ authorEmail: 'am1@stellarblue.example', authorType: 'person' }).notify === null
    && applyProductlaneEvent(message('client@acme.example', 'contact', '2026-12-04T10:30:00.000Z'), { ...answeredThread, status: 'done' }, null, accountManagers, null).notify === null,
  'No extra email while the first notification is unanswered, for the account managers\' own messages, or on a closed thread'
);
const clientMessageMail = buildNotificationMessage({
  kind: 'client_message', thread: answeredThread, clientName: 'Acme', managerEmails: accountManagers, conversation: [],
  threadUrl: 'https://pl.example/t', supportMailbox: 'support@stellarblue.example', replyMailbox: 'feedback@stellarblue.example',
});
assert(
  clientMessageMail.subject.startsWith('Fwd: [New message from the client] Acme:') && clientMessageMail.subject.includes('[ref:')
    && clientMessageMail.replyTo[0].emailAddress.address === 'feedback@stellarblue.example',
  'The new-message email can be answered like the first notification'
);

// ---------- First response from Attio (nightly fallback) ----------
const managers = ['am1@stellarblue.example', 'am2@stellarblue.example'];
const since = '2026-12-04T09:10:00.000Z';
const internal = { from: 'am1@stellarblue.example', recipients: ['am2@stellarblue.example'], sentAt: '2026-12-04T09:15:00.000Z' };
const tooEarly = { from: 'am1@stellarblue.example', recipients: ['client@acme.example'], sentAt: '2026-12-04T09:00:00.000Z' };
const fromClient = { from: 'client@acme.example', recipients: ['am1@stellarblue.example'], sentAt: '2026-12-04T09:12:00.000Z' };
const reply = { from: 'AM2@stellarblue.example', recipients: ['client@acme.example', 'support@stellarblue.example'], sentAt: '2026-12-04T09:40:00.000Z' };
assert(firstManagerReplyAt([internal, tooEarly, fromClient], managers, 'client@acme.example', since) === null, 'Internal emails, emails before the handoff and client emails are not a first response');
assert(firstManagerReplyAt([internal, reply], managers, 'client@acme.example', since) === reply.sentAt, 'An account manager reply to the client is the first response');

// ---------- Company stats ----------
const answered = { ...handoff.thread, thread_id: 'th-a', first_response_at: '2026-12-04T11:10:00.000Z' };
const waiting = { ...handoff.thread, thread_id: 'th-b' };
assert(companySupportStats([answered, waiting], nowMs).awaiting_first_response, 'With two handed-off threads, the flag stays on until both have a reply');
assert(!companySupportStats([answered], nowMs).awaiting_first_response, 'The flag turns off once every handed-off thread has a reply');

const old = { ...resolved.thread, thread_id: 'th-old', created_at: '2026-08-01T09:00:00.000Z', resolved_at: '2026-08-01T10:00:00.000Z' };
const stats = companySupportStats([answered, resolved.thread, old], nowMs);
assert(
  stats.tickets_last_90_days === 2
    && stats.resolved_by_agent_last_90_days === 1
    && stats.resolved_by_agent_total === 2
    && stats.avg_first_response_hours_90_days === 2,
  'The 90-day counts and average first response leave out older threads',
  JSON.stringify(stats)
);

// ---------- Productlane link ----------
assert(productlaneLinkToSet('https://existing', 'https://pl.example/c/{companyId}', 'c1') === null, 'An existing Productlane link is not overwritten');
assert(productlaneLinkToSet(null, 'https://pl.example/c/{companyId}', 'c1') === 'https://pl.example/c/c1', 'An empty Productlane link is set to the client view');

console.log('\n================================================================');
console.log(`${passed} passed · ${failed} failed`);
console.log('================================================================');
process.exit(failed === 0 ? 0 : 1);
