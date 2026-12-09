import { after, NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/integrations/server';
import { handleMailboxNotification } from '@/lib/support-routing-server';

export const maxDuration = 300;

/**
 * Microsoft Graph notifications for new mail in the account managers' Inbox and Sent Items. Answers
 * at once: Graph drops a subscription whose endpoint is slow, so reading the email runs after. The
 * client state check happens in `handleMailboxNotification`.
 */
export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('validationToken');
  if (token) return new NextResponse(token, { status: 200, headers: { 'Content-Type': 'text/plain' } });

  const body = await request.json().catch(() => null);
  after(async () => {
    try {
      await handleMailboxNotification(getAdminClient(), body);
    } catch (failure) {
      console.error('productlane mailbox notification failed', failure);
    }
  });
  return new NextResponse(null, { status: 202 });
}
