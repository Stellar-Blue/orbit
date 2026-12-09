import { NextRequest, NextResponse } from 'next/server';
import { isNextResponse, requireApiSession } from '@/lib/integrations/api-helpers';
import { deleteVaultSecret, getAdminClient, getVaultSecret, setVaultSecret } from '@/lib/integrations/server';
import { PRODUCTLANE_KEY_NAME, PRODUCTLANE_SETTING_KEYS, WEBHOOK_SECRET_NAME } from '@/lib/support-routing-server';

type SettingKey = typeof PRODUCTLANE_SETTING_KEYS[number];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Each link template must carry its placeholder, or every link would point at the same page. */
const TEMPLATE_PLACEHOLDERS: Partial<Record<SettingKey, string>> = {
  thread_url_template: '{threadId}',
  company_url_template: '{companyId}',
};

// GET: which secrets are stored (never their values) and the non-secret settings.
export async function GET(request: NextRequest) {
  const session = await requireApiSession(request);
  if (isNextResponse(session)) return session;
  if (!session.isAdmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const admin = getAdminClient();
  const [webhookSecret, apiKey, settingsRows] = await Promise.all([
    getVaultSecret(admin, WEBHOOK_SECRET_NAME),
    getVaultSecret(admin, PRODUCTLANE_KEY_NAME),
    admin.from('integration_settings').select('key,value').eq('provider', 'productlane'),
  ]);
  if (settingsRows.error) {
    console.error('productlane settings read failed', settingsRows.error.message);
    return NextResponse.json({ error: 'Could not read the Productlane settings.' }, { status: 500 });
  }
  const settings = Object.fromEntries(PRODUCTLANE_SETTING_KEYS.map(key => [key, '']));
  for (const row of settingsRows.data || []) settings[row.key as string] = String(row.value ?? '');
  return NextResponse.json({ webhookSecretConfigured: !!webhookSecret, apiKeyConfigured: !!apiKey, settings });
}

// PUT: save secrets (to the vault) and settings. Empty secret fields keep the stored value.
export async function PUT(request: NextRequest) {
  const session = await requireApiSession(request);
  if (isNextResponse(session)) return session;
  if (!session.isAdmin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { webhookSecret?: string; apiKey?: string; settings?: Partial<Record<SettingKey, string>>; clear?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const admin = getAdminClient();

  if (body.clear) {
    await Promise.all([deleteVaultSecret(admin, WEBHOOK_SECRET_NAME), deleteVaultSecret(admin, PRODUCTLANE_KEY_NAME)]);
    return NextResponse.json({ ok: true });
  }

  const settings: Array<[SettingKey, string]> = PRODUCTLANE_SETTING_KEYS
    .filter(key => typeof body.settings?.[key] === 'string')
    .map(key => [key, body.settings![key]!.trim()]);
  const mailbox = settings.find(([key]) => key === 'support_mailbox')?.[1];
  if (mailbox && !EMAIL_PATTERN.test(mailbox)) {
    return NextResponse.json({ error: 'The support mailbox must be an email address.' }, { status: 400 });
  }
  const replyMailbox = settings.find(([key]) => key === 'reply_mailbox')?.[1];
  if (replyMailbox && !EMAIL_PATTERN.test(replyMailbox)) {
    return NextResponse.json({ error: 'The reply mailbox must be an email address.' }, { status: 400 });
  }
  if (replyMailbox && mailbox && replyMailbox.toLowerCase() === mailbox.toLowerCase()) {
    return NextResponse.json({ error: 'The reply mailbox must not be the support mailbox: mail to it opens a new Productlane thread.' }, { status: 400 });
  }
  for (const [key, value] of settings) {
    const placeholder = TEMPLATE_PLACEHOLDERS[key];
    if (value && placeholder && (!value.startsWith('https://') || !value.includes(placeholder))) {
      return NextResponse.json({ error: `The ${key.replace(/_/g, ' ')} must start with https:// and contain ${placeholder}.` }, { status: 400 });
    }
  }

  // Validate everything first, then write.
  const webhookSecret = (body.webhookSecret || '').trim();
  const apiKey = (body.apiKey || '').trim();
  if (webhookSecret && !(await setVaultSecret(admin, WEBHOOK_SECRET_NAME, webhookSecret))) {
    return NextResponse.json({ error: 'Could not store the webhook secret in the vault.' }, { status: 500 });
  }
  if (apiKey && !(await setVaultSecret(admin, PRODUCTLANE_KEY_NAME, apiKey))) {
    return NextResponse.json({ error: 'Could not store the API key in the vault.' }, { status: 500 });
  }
  if (settings.length) {
    const rows = settings.map(([key, value]) => ({ provider: 'productlane', key, value }));
    const { error } = await admin.from('integration_settings').upsert(rows, { onConflict: 'provider,key' });
    if (error) {
      console.error('productlane settings save failed', error.message);
      return NextResponse.json({ error: 'Could not save the Productlane settings.' }, { status: 500 });
    }
  }
  return NextResponse.json({ ok: true });
}
