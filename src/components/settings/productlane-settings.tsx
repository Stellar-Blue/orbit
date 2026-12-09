"use client";

import React, { useEffect, useState } from 'react';
import { Card, Button, Badge } from '@/components/ui/primitives';
import { LifeBuoy, KeyRound, Eye, EyeOff, Trash2, CheckCircle2, AlertTriangle, RefreshCw, Copy, Check } from 'lucide-react';

/**
 * Productlane support routing (ENG-8892): the webhook signing secret and API key go to the Supabase
 * vault and never come back to the browser; the mailbox and link templates are plain settings.
 */

type SettingKey = 'support_mailbox' | 'reply_mailbox' | 'thread_url_template' | 'company_url_template';

const EMPTY_SETTINGS: Record<SettingKey, string> = {
  support_mailbox: '',
  reply_mailbox: '',
  thread_url_template: '',
  company_url_template: '',
};

const SETTING_FIELDS: Array<{ key: SettingKey; label: string; placeholder: string; hint: string }> = [
  {
    key: 'support_mailbox',
    label: 'Support mailbox',
    placeholder: 'support@stellarblue.eu',
    hint: 'Notifications are sent as this mailbox. Orbit\'s Microsoft Graph app needs Mail.Send on it.',
  },
  {
    key: 'reply_mailbox',
    label: 'Reply mailbox',
    placeholder: 'support-replies@stellarblue.eu',
    hint: 'Optional. Account managers reply to the notification and Orbit posts the reply into the thread. Needs Graph Mail.Read on this mailbox; must not be the support mailbox.',
  },
  {
    key: 'thread_url_template',
    label: 'Thread link',
    placeholder: 'https://productlane.com/.../threads/{threadId}',
    hint: 'Link to one thread in Productlane. {threadId} is replaced.',
  },
  {
    key: 'company_url_template',
    label: 'Company view link',
    placeholder: 'https://productlane.com/.../companies/{companyId}',
    hint: 'Written to the Productlane link attribute in Attio. {companyId} is replaced.',
  },
];

function SecretInput({ label, configured, value, onChange }: { label: string; configured: boolean; value: string; onChange: (value: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="flex items-center justify-between text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">
        <span>{label}</span>
        <span className={`normal-case font-medium ${configured ? 'text-emerald-600' : 'text-amber-600'}`}>{configured ? 'Stored' : 'Not set'}</span>
      </label>
      <div className="relative">
        <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={configured ? 'Leave empty to keep the stored value' : ''}
          autoComplete="off"
          className="w-full pl-9 pr-10 p-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800 font-mono"
        />
        <button
          type="button"
          onClick={() => setShow(v => !v)}
          className="absolute right-2 top-2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          title={show ? 'Hide' : 'Show'}
          aria-label={show ? `Hide ${label}` : `Show ${label}`}
        >
          {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
}

export function ProductlaneSettings() {
  const [loaded, setLoaded] = useState(false);
  const [webhookSecretConfigured, setWebhookSecretConfigured] = useState(false);
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false);
  const [webhookSecret, setWebhookSecret] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [settings, setSettings] = useState<Record<SettingKey, string>>(EMPTY_SETTINGS);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const webhookUrl = typeof window !== 'undefined' ? `${window.location.origin}/api/v1/webhooks/productlane` : '';

  useEffect(() => {
    let cancelled = false;
    fetch('/api/integrations/productlane')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        setWebhookSecretConfigured(!!data.webhookSecretConfigured);
        setApiKeyConfigured(!!data.apiKeyConfigured);
        setSettings({ ...EMPTY_SETTINGS, ...data.settings });
      })
      .catch(e => console.error('load productlane settings error:', e))
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/integrations/productlane', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhookSecret, apiKey, settings }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (webhookSecret.trim()) setWebhookSecretConfigured(true);
        if (apiKey.trim()) setApiKeyConfigured(true);
        setWebhookSecret('');
        setApiKey('');
        setMessage({ kind: 'ok', text: 'Productlane settings saved. Secrets are stored in the vault.' });
      } else {
        setMessage({ kind: 'error', text: data.error || 'Could not save the settings.' });
      }
    } catch {
      setMessage({ kind: 'error', text: 'Could not reach the server.' });
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (!confirm('Remove the Productlane webhook secret and API key? Orbit will reject every Productlane webhook until they are set again.')) return;
    setClearing(true);
    setMessage(null);
    try {
      const res = await fetch('/api/integrations/productlane', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true }),
      });
      if (res.ok) {
        setWebhookSecretConfigured(false);
        setApiKeyConfigured(false);
        setMessage({ kind: 'ok', text: 'Webhook secret and API key removed.' });
      } else {
        setMessage({ kind: 'error', text: 'Could not remove the secrets.' });
      }
    } finally {
      setClearing(false);
    }
  };

  const copyWebhookUrl = async () => {
    await navigator.clipboard.writeText(webhookUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!loaded) {
    return (
      <Card className="p-5 border-t-4 border-t-sky-500 shadow-sm">
        <div className="flex flex-col items-center justify-center py-10 text-slate-400 space-y-3">
          <RefreshCw className="w-6 h-6 animate-spin text-slate-300" />
          <span className="text-xs font-medium text-slate-500">Loading Productlane configuration...</span>
        </div>
      </Card>
    );
  }

  const ready = webhookSecretConfigured && apiKeyConfigured && Object.entries(settings).every(([key, value]) => key === 'reply_mailbox' || value.trim());

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <Card className="p-5 border-t-4 border-t-sky-500 shadow-sm transition-shadow hover:shadow-md">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <LifeBuoy className="w-4 h-4 text-sky-500" />
            <h4 className="font-bold text-slate-900 text-sm">Productlane Support Routing</h4>
          </div>
          <Badge variant={ready ? 'success' : 'warning'} className={ready ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}>
            {ready ? 'Configured' : 'Not configured'}
          </Badge>
        </div>

        <p className="text-xs text-slate-500 mb-4">
          Emails a client&apos;s account managers when a Productlane thread needs a person, and keeps support stats on the
          client&apos;s company in Attio. It also needs the Attio API key, saved in the <strong>Attio CRM</strong> tab.
        </p>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-[11px] text-slate-600 mb-4 space-y-2">
          <div><strong>Webhook URL:</strong> add it in Productlane for all <code className="font-mono">thread.*</code> and <code className="font-mono">message.*</code> events, with the signing secret below.</div>
          <div className="flex items-center gap-2">
            <code className="flex-1 font-mono bg-white border border-slate-200 px-2 py-1 rounded truncate">{webhookUrl}</code>
            <Button size="sm" variant="outline" onClick={copyWebhookUrl} className="bg-white cursor-pointer" aria-label="Copy webhook URL">
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </Button>
          </div>
          <div>Secrets are stored <strong>encrypted in the vault</strong> and never returned to the browser.</div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SecretInput label="Webhook signing secret" configured={webhookSecretConfigured} value={webhookSecret} onChange={setWebhookSecret} />
          <SecretInput label="Productlane API key" configured={apiKeyConfigured} value={apiKey} onChange={setApiKey} />
          {SETTING_FIELDS.map(field => (
            <div key={field.key}>
              <label htmlFor={`productlane-${field.key}`} className="block text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">{field.label}</label>
              <input
                id={`productlane-${field.key}`}
                value={settings[field.key]}
                onChange={e => setSettings(current => ({ ...current, [field.key]: e.target.value }))}
                placeholder={field.placeholder}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-800"
              />
              <p className="text-[10px] text-slate-400 mt-1">{field.hint}</p>
            </div>
          ))}
        </div>

        {message && (
          <div className={`mt-4 p-3 rounded-xl border text-xs flex items-start gap-2 ${message.kind === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-200 text-rose-900'}`}>
            {message.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />}
            <span>{message.text}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-4">
          {webhookSecretConfigured || apiKeyConfigured ? (
            <Button size="sm" variant="outline" onClick={clear} disabled={clearing} className="text-rose-600 border-rose-200 bg-white cursor-pointer">
              <Trash2 className="w-3.5 h-3.5 mr-1.5" /> {clearing ? 'Removing…' : 'Remove Secrets'}
            </Button>
          ) : <span />}
          <Button size="sm" variant="primary" onClick={save} disabled={saving} className="bg-[var(--accent)] text-white cursor-pointer">
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
