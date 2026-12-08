import { NextRequest, NextResponse } from 'next/server';
import { isNextResponse, requireApiSession } from '@/lib/integrations/api-helpers';
import { getAdminClient } from '@/lib/integrations/server';
import { clearAttioKey, getAttioKey, setAttioKey } from '@/lib/integrations/attio';

// GET: whether an Attio API key is stored. Never returns the key itself.
export async function GET(request: NextRequest) {
  const session = await requireApiSession(request);
  if (isNextResponse(session)) return session;
  if (!session.isAdmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const key = await getAttioKey(getAdminClient());
  return NextResponse.json({ configured: !!key });
}

// PUT: save (or clear) the Attio API key. Admin only, secret goes to the vault.
export async function PUT(request: NextRequest) {
  const session = await requireApiSession(request);
  if (isNextResponse(session)) return session;
  if (!session.isAdmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { apiKey?: string; clear?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const admin = getAdminClient();

  if (body.clear) {
    await clearAttioKey(admin);
    return NextResponse.json({ ok: true, configured: false });
  }

  const apiKey = (body.apiKey || '').trim();
  if (!apiKey) {
    return NextResponse.json({ error: 'An API key is required' }, { status: 400 });
  }
  // A key Attio rejects is refused here, before it breaks the sync and the Productlane routing.
  const check = await fetch('https://api.attio.com/v2/objects', {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!check) {
    return NextResponse.json({ error: 'Could not reach Attio to check the key. Try again.' }, { status: 502 });
  }
  if (!check.ok) {
    return NextResponse.json({ error: `Attio rejected the key (HTTP ${check.status}).` }, { status: 400 });
  }
  if (!(await setAttioKey(admin, apiKey))) {
    return NextResponse.json({ error: 'Could not store the key in the vault.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, configured: true });
}
