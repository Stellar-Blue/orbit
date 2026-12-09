import { NextRequest, NextResponse } from 'next/server';
import { requireCronSecret } from '@/lib/integrations/api-helpers';
import { getAdminClient } from '@/lib/integrations/server';
import { checkFirstResponses, ensureMailboxWatch, ensureReplySubscription, processThreadEvents, recomputeDailyStats, threadsWithWaitingEvents } from '@/lib/support-routing-server';

export const maxDuration = 300;

/**
 * Nightly safety net for the Productlane webhook: retries events whose processing failed, picks up
 * account manager replies sent without the support address on CC from Attio, then creates missing
 * Orbit attributes and rewrites every client's support stats in Attio, and keeps the reply mailbox
 * and account manager mailbox subscriptions alive.
 */
export async function GET(request: NextRequest) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const admin = getAdminClient();
  try {
    const waitingThreads = await threadsWithWaitingEvents(admin);
    const events = await processThreadEvents(admin, waitingThreads);
    const firstResponses = await checkFirstResponses(admin);
    const stats = await recomputeDailyStats(admin);
    const replySubscription = await ensureReplySubscription(admin);
    const mailboxWatch = await ensureMailboxWatch(admin);
    const summary = { events, firstResponses, stats, replySubscription, mailboxWatch };
    console.info('cron/productlane-daily', JSON.stringify(summary));
    return NextResponse.json({ success: true, job: 'cron/productlane-daily', ...summary });
  } catch (failure) {
    console.error('cron/productlane-daily failed', failure);
    return NextResponse.json({ success: false, error: failure instanceof Error ? failure.message : String(failure) }, { status: 500 });
  }
}
