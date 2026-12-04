import { NextRequest, NextResponse } from 'next/server';
import { requireCronSecret } from '@/lib/integrations/api-helpers';
import { getAdminClient } from '@/lib/integrations/server';
import { checkFirstResponses, processThreadEvents, threadsWithWaitingEvents } from '@/lib/support-routing-server';

export const maxDuration = 300;

/**
 * Every 15 minutes: retries Productlane events whose processing failed, then records account manager
 * replies synced to Attio and clears Awaiting first response once a client has no thread waiting.
 */
export async function GET(request: NextRequest) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const admin = getAdminClient();
  try {
    const waitingThreads = await threadsWithWaitingEvents(admin);
    const events = await processThreadEvents(admin, waitingThreads);
    const firstResponses = await checkFirstResponses(admin);
    console.info('cron/productlane-first-response', JSON.stringify({ events, firstResponses }));
    return NextResponse.json({ success: true, job: 'cron/productlane-first-response', events, firstResponses });
  } catch (failure) {
    console.error('cron/productlane-first-response failed', failure);
    return NextResponse.json({ success: false, error: failure instanceof Error ? failure.message : String(failure) }, { status: 500 });
  }
}
