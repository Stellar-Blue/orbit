import { after, NextRequest, NextResponse } from 'next/server';
import { getAdminClient, getVaultSecret } from '@/lib/integrations/server';
import { verifyProductlaneSignature } from '@/lib/support-routing';
import { processThreadEvents, storeEvent, WEBHOOK_SECRET_NAME } from '@/lib/support-routing-server';

export const maxDuration = 300;

/**
 * Productlane thread.* and message.* webhooks (ENG-8892). Productlane waits 10 seconds and retries
 * only a few times, so the delivery is verified, stored and acknowledged at once; routing runs after
 * the response. The productlane-first-response cron retries events whose processing failed.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const eventId = request.headers.get('productlane-event-id');
  const admin = getAdminClient();

  const secret = await getVaultSecret(admin, WEBHOOK_SECRET_NAME);
  if (!secret) {
    console.error('productlane webhook: no webhook secret in the vault', eventId);
    return NextResponse.json({ error: 'Webhook is not configured' }, { status: 500 });
  }
  const check = verifyProductlaneSignature(
    rawBody,
    request.headers.get('productlane-timestamp'),
    request.headers.get('productlane-signature'),
    secret,
    Date.now()
  );
  if (check !== 'ok') {
    console.warn('productlane webhook rejected', eventId, check);
    return NextResponse.json({ error: 'Invalid delivery' }, { status: 401 });
  }
  if (!eventId) return NextResponse.json({ error: 'Missing Productlane-Event-Id' }, { status: 400 });

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { stored, threadId } = await storeEvent(admin, eventId, body);
  if (stored && threadId) {
    after(async () => {
      try {
        await processThreadEvents(admin, [threadId]);
      } catch (failure) {
        console.error('productlane webhook processing failed', eventId, threadId, failure);
      }
    });
  }
  return NextResponse.json({ received: true, duplicate: !stored });
}
