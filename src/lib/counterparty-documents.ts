import { getSupabaseBrowserClient, SIGNED_URL_TTL_SECONDS } from '@/lib/supabase/client';
import type { CounterpartyDocument, CounterpartyDocumentCategory } from '@/lib/types';

export const COUNTERPARTY_DOCUMENTS_BUCKET = 'counterparty-documents';

/** Contract copies keep living in the bucket they were uploaded to. */
export const CONTRACT_DOCUMENTS_BUCKET = 'contract-documents';

export const COUNTERPARTY_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;

export const COUNTERPARTY_DOCUMENT_CATEGORIES: Array<{ value: CounterpartyDocumentCategory; label: string }> = [
  { value: 'offer', label: 'Offer' },
  { value: 'contract', label: 'Contract' },
  { value: 'other', label: 'Other' },
];

export function counterpartyDocumentCategoryLabel(category: CounterpartyDocumentCategory): string {
  const match = COUNTERPARTY_DOCUMENT_CATEGORIES.find(option => option.value === category);
  if (match) {
    return match.label;
  }
  return 'Document';
}

/**
 * A one-hour signed URL for a stored document; `downloadName` turns the link into an attachment.
 * Legacy rows may hold a public URL from the single-document era or an inline data URL, so those are
 * normalised here rather than backfilled.
 */
export async function createCounterpartyDocumentUrl(
  document: CounterpartyDocument,
  downloadName?: string
): Promise<{ url: string | null; error: string | null }> {
  const publicPrefix = `/storage/v1/object/public/${document.storage_bucket}/`;
  const publicIndex = document.storage_path.indexOf(publicPrefix);

  let storagePath = document.storage_path;
  if (publicIndex !== -1) {
    storagePath = document.storage_path.slice(publicIndex + publicPrefix.length);
  } else if (document.storage_path.startsWith('data:') || /^https?:\/\//i.test(document.storage_path)) {
    return { url: document.storage_path, error: null };
  }

  const { data, error } = await getSupabaseBrowserClient()
    .storage
    .from(document.storage_bucket)
    .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS, signedUrlOptions(downloadName));
  if (error || !data?.signedUrl) {
    return { url: null, error: error?.message || 'The file is no longer in storage.' };
  }
  return { url: data.signedUrl, error: null };
}

function signedUrlOptions(downloadName?: string): { download: string } | undefined {
  if (!downloadName) {
    return undefined;
  }
  return { download: downloadName };
}
