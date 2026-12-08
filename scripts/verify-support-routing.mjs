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
  applyProductlaneEvent,
  buildNotificationMessage,
  companySupportStats,
  firstManagerReplyAt,
  productlaneLinkToSet,
  readTimeline,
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
const noFacts = { resolvedByAgent: false, handedOff: false };

const widget = applyProductlaneEvent(newThread('widget'), null, 'co-1', [], null);
assert(widget.notify === null && widget.thread.handed_off_at === null, 'A new widget thread waits for the Agent: no email, no first-response tracking');
const email = applyProductlaneEvent(newThread('email'), null, 'co-1', [], null);
assert(email.notify === 'action_needed' && email.thread.handed_off_at === created, 'A new email thread needs a person at once');

const agentReplied = applyProductlaneEvent({ type: 'message.sent', threadId: 'th-1', occurredAt: created, authorType: 'ai' }, widget.thread, null, [], null).thread;
const handoff = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:10:00.000Z', status: 'open' },
  agentReplied, null, [], { resolvedByAgent: false, handedOff: true }
);
assert(handoff.notify === 'action_needed' && handoff.thread.handed_off_at === '2026-12-04T09:10:00.000Z', 'An Agent handoff sends Action needed and starts first-response tracking');
assert(
  companySupportStats([handoff.thread], nowMs).awaiting_first_response === true,
  'A handoff turns on Awaiting first response'
);
const noHandoff = applyProductlaneEvent(
  { type: 'thread.status_changed', threadId: 'th-1', occurredAt: '2026-12-04T09:10:00.000Z', status: 'open' },
  agentReplied, null, [], noFacts
);
assert(noHandoff.notify === null, 'A widget thread moving to open without a handoff entry sends nothing');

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
assert(reopened.notify === null && companySupportStats([reopened.thread], nowMs).open_tickets === 1, 'A reopened widget thread adds one to Open tickets and waits for the Agent');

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
const managerReply = applyProductlaneEvent(message('am2@stellarblue.example', 'user', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null);
assert(
  managerReply.thread.first_response_at === '2026-12-04T09:40:00.000Z' && !companySupportStats([managerReply.thread], nowMs).awaiting_first_response,
  'An account manager reply in the thread is the first response and clears the flag'
);
assert(
  applyProductlaneEvent(message(null, 'ai', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'An Agent reply does not count as a first response'
);
assert(
  applyProductlaneEvent(message('client@acme.example', 'user', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null
    && applyProductlaneEvent(message('engineer@stellarblue.example', 'user', '2026-12-04T09:40:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'A client message or a reply by someone other than the account managers does not count'
);
assert(
  applyProductlaneEvent(message('am1@stellarblue.example', 'user', '2026-12-04T09:05:00.000Z'), handoff.thread, null, accountManagers, null).thread.first_response_at === null,
  'A manager message from before the handoff does not count'
);

// ---------- Timeline ----------
const timeline = [
  { type: 'status_changed', actorId: 'agent-1', createdAt: '2026-12-04T09:19:00.000Z' },
  { type: 'handoff', actorId: 'agent-1', createdAt: '2026-12-04T09:05:00.000Z' },
];
assert(readTimeline(timeline, 'agent-1', created).resolvedByAgent, 'The latest status change by the Agent actor means the Agent resolved it');
assert(!readTimeline(timeline, 'agent-1', '2026-12-04T09:06:00.000Z').handedOff, 'A handoff older than the last one handled is not a new handoff');

// ---------- Notification ----------
const notification = buildNotificationMessage({
  kind: 'action_needed',
  thread: { ...handoff.thread, assignee_email: 'engineer@stellarblue.example' },
  clientName: 'Acme <Energy>',
  managerEmails: ['am1@stellarblue.example', 'AM2@stellarblue.example'],
  conversation: [{ author: 'Client', text: '<script>x</script>', at: created }],
  threadUrl: 'https://pl.example/threads/th-1',
  supportMailbox: 'support@stellarblue.example',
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
