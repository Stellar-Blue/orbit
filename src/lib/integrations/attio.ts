import { NextRequest, NextResponse } from 'next/server';
import { SupabaseClient } from '@supabase/supabase-js';
import { deleteVaultSecret, getAdminClient, getVaultSecret, setVaultSecret } from './server';
import { isNextResponse, requireApiSession } from './api-helpers';

/**
 * The Attio API key lives in Supabase Vault, never in the browser or in `integration_settings`:
 * the Productlane routing jobs run without a user, and the Attio routes use it on an admin's behalf.
 */

export const ATTIO_KEY_SECRET = 'attio:api_key';

export async function getAttioKey(admin: SupabaseClient): Promise<string | null> {
  return getVaultSecret(admin, ATTIO_KEY_SECRET);
}

export async function setAttioKey(admin: SupabaseClient, key: string): Promise<boolean> {
  return !!(await setVaultSecret(admin, ATTIO_KEY_SECRET, key));
}

export async function clearAttioKey(admin: SupabaseClient): Promise<void> {
  await deleteVaultSecret(admin, ATTIO_KEY_SECRET);
}

/** For the Attio routes: the caller must be an admin, and the stored key is returned. */
export async function requireAdminAttioKey(request: NextRequest): Promise<string | NextResponse> {
  const session = await requireApiSession(request);
  if (isNextResponse(session)) return session;
  if (!session.isAdmin) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }
  const key = await getAttioKey(getAdminClient());
  if (!key) {
    return NextResponse.json(
      { success: false, error: 'No Attio API key configured. Save it in Settings > Integrations > Attio CRM.' },
      { status: 400 }
    );
  }
  return key;
}
