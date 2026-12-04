import { NextRequest, NextResponse } from 'next/server';
import { requireCronSecret } from '@/lib/integrations/api-helpers';
import { getAdminClient } from '@/lib/integrations/server';
import { recomputeDailyStats } from '@/lib/support-routing-server';

export const maxDuration = 300;

/** Daily: creates missing Orbit attributes in Attio and recomputes every client's 90-day support stats. */
export async function GET(request: NextRequest) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const admin = getAdminClient();
  try {
    const summary = await recomputeDailyStats(admin);
    console.info('cron/productlane-daily', JSON.stringify(summary));
    return NextResponse.json({ success: true, job: 'cron/productlane-daily', ...summary });
  } catch (failure) {
    console.error('cron/productlane-daily failed', failure);
    return NextResponse.json({ success: false, error: failure instanceof Error ? failure.message : String(failure) }, { status: 500 });
  }
}
