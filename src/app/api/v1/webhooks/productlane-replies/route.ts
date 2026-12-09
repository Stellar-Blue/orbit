import { after, NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/integrations/server';
import { handleReplyNotification } from '@/lib/support-routing-server';

export const maxDuration = 300;

/**
 * Microsoft Graph notifications for new mail in the Productlane reply mailbox. Answers at once:
 * Graph drops a subscription whose endpoint is slow, so reading and posting the reply run after.
 * The client state check happens in `handleReplyNotification`.
 */
export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('validationToken');
  if (token) return new NextResponse(token, { status: 200, headers: { 'Content-Type': 'text/plain' } });

  const body = await request.json().catch(() => null);
  after(async () => {
    try {
      await handleReplyNotification(getAdminClient(), body);
    } catch (failure) {
      console.error('productlane reply notification failed', failure);
    }
  });
  return new NextResponse(null, { status: 202 });
}
