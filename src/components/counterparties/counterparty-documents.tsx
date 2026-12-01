"use client";

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { notifySuccess, notifyValidation } from '@/lib/validation-modal';
import type { Contract, CounterpartyDocument, CounterpartyDocumentCategory } from '@/lib/types';
import {
  COUNTERPARTY_DOCUMENTS_BUCKET,
  COUNTERPARTY_DOCUMENT_CATEGORIES,
  COUNTERPARTY_DOCUMENT_MAX_BYTES,
  counterpartyDocumentCategoryLabel,
  createCounterpartyDocumentUrl,
} from '@/lib/counterparty-documents';
import { Badge, Button, Modal } from '@/components/ui/primitives';
import { DatePicker } from '@/components/ui/date-picker';
import { formatDate, todayKey } from '@/lib/date';
import { dataUrlToObjectUrl } from '@/components/ui/document-preview-modal';
import { Copy, Download, ExternalLink, Eye, FileText, Loader2, Search, Trash2, Upload } from 'lucide-react';

/** Contract copies are attached on the contract dossier; this register only files offers and other documents. */
const UPLOAD_CATEGORIES: Array<{ value: CounterpartyDocumentCategory; label: string }> = COUNTERPARTY_DOCUMENT_CATEGORIES
  .filter(option => option.value !== 'contract');

function emptyForm() {
  return {
    category: 'offer' as CounterpartyDocumentCategory,
    title: '',
    documentDate: todayKey(),
    notes: '',
  };
}

function formatFileSize(bytes?: number | null): string {
  const size = Number(bytes) || 0;
  if (size <= 0) return '—';
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function emptyListMessage(hasDocuments: boolean): string {
  if (hasDocuments) return 'No documents match these filters.';
  return 'No documents filed for this counterparty yet.';
}

function documentDateLabel(value?: string | null): string {
  if (!value) return '—';
  return formatDate(value);
}

function categoryBadgeVariant(category: CounterpartyDocumentCategory): 'info' | 'success' | 'neutral' {
  if (category === 'offer') return 'info';
  if (category === 'contract') return 'success';
  return 'neutral';
}

function filterButtonClass(active: boolean): string {
  const base = 'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-[11px] font-bold transition-colors cursor-pointer';
  if (active) {
    return `${base} bg-[var(--accent)] text-white border-[var(--accent)]`;
  }
  return `${base} bg-white text-slate-600 border-slate-200 hover:border-slate-300`;
}

function filterCountClass(active: boolean): string {
  if (active) return 'font-mono text-white/80';
  return 'font-mono text-slate-400';
}

function copyIconClass(copied: boolean): string {
  if (copied) return 'w-3 h-3 text-emerald-600';
  return 'w-3 h-3 text-slate-400';
}

function deleteIcon(busy: boolean) {
  if (busy) return <Loader2 className="w-3 h-3 animate-spin" />;
  return <Trash2 className="w-3 h-3" />;
}

function uploadIcon(uploading: boolean) {
  if (uploading) return <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />;
  return <Upload className="w-3.5 h-3.5 mr-1.5" />;
}

function uploadButtonLabel(uploading: boolean): string {
  if (uploading) return 'Uploading…';
  return 'Upload document';
}

interface CounterpartyDocumentsProps {
  counterpartyId: string;
  counterpartyName: string;
  contracts: Contract[];
}

/**
 * Document register for one counterparty: the offers we sent, the files attached to its contracts,
 * and anything else we hold. Files live in Supabase Storage; each row carries a random reference.
 */
export function CounterpartyDocuments({ counterpartyId, counterpartyName, contracts }: CounterpartyDocumentsProps) {
  const { currentUser } = useAuth();
  const isAdmin = currentUser.role === 'admin';

  const [documents, setDocuments] = useState<CounterpartyDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | CounterpartyDocumentCategory>('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [file, setFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [previewDocument, setPreviewDocument] = useState<CounterpartyDocument | null>(null);
  const [copiedReference, setCopiedReference] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await getSupabaseBrowserClient()
      .from('counterparty_documents')
      .select('*')
      .eq('counterparty_id', counterpartyId)
      .order('document_date', { ascending: false, nullsFirst: false })
      .order('uploaded_at', { ascending: false });
    if (error) {
      notifyValidation({ type: 'error', title: 'Could not load documents', message: error.message });
      setDocuments([]);
    } else {
      setDocuments((data || []) as CounterpartyDocument[]);
    }
    setLoading(false);
  }, [counterpartyId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() only sets state after awaiting the query
    void load();
  }, [load]);

  const contractById = useMemo(() => new Map(contracts.map(contract => [contract.id, contract])), [contracts]);

  const counts = useMemo(() => ({
    all: documents.length,
    offer: documents.filter(doc => doc.category === 'offer').length,
    contract: documents.filter(doc => doc.category === 'contract').length,
    other: documents.filter(doc => doc.category === 'other').length,
  }), [documents]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return documents.filter(doc => {
      if (filter !== 'all' && doc.category !== filter) return false;
      if (!term) return true;
      let contractReference = '';
      if (doc.contract_id) {
        const contract = contractById.get(doc.contract_id);
        if (contract) {
          contractReference = contract.reference;
        }
      }
      const haystack = [
        doc.reference,
        doc.title,
        doc.file_name,
        doc.notes || '',
        contractReference,
      ].join(' ').toLowerCase();
      return haystack.includes(term);
    });
  }, [documents, filter, search, contractById]);

  const copyReference = (reference: string) => {
    navigator.clipboard.writeText(reference);
    setCopiedReference(reference);
    setTimeout(() => setCopiedReference(null), 2000);
  };

  const upload = async () => {
    if (!file) {
      notifyValidation({ type: 'warning', title: 'No file chosen', message: 'Pick the document file to upload.' });
      return;
    }
    if (!form.title.trim()) {
      notifyValidation({ type: 'warning', title: 'Title required', message: 'Give the document a name, e.g. "ATLAS EMS offer 2026".' });
      return;
    }
    if (file.size > COUNTERPARTY_DOCUMENT_MAX_BYTES) {
      notifyValidation({ type: 'warning', title: 'File too large', message: 'The limit is 50 MB per document.' });
      return;
    }

    setUploading(true);
    const supabase = getSupabaseBrowserClient();
    const safeName = file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
    const storagePath = `${counterpartyId}/${crypto.randomUUID()}_${safeName}`;

    const { error: uploadError } = await supabase.storage
      .from(COUNTERPARTY_DOCUMENTS_BUCKET)
      .upload(storagePath, file, { upsert: false });
    if (uploadError) {
      setUploading(false);
      notifyValidation({ type: 'error', title: 'Upload failed', message: uploadError.message });
      return;
    }

    const { error: insertError } = await supabase.from('counterparty_documents').insert({
      counterparty_id: counterpartyId,
      category: form.category,
      title: form.title.trim(),
      document_date: form.documentDate || null,
      notes: form.notes.trim() || null,
      file_name: file.name,
      storage_bucket: COUNTERPARTY_DOCUMENTS_BUCKET,
      storage_path: storagePath,
      file_size: file.size,
      mime_type: file.type || null,
      uploaded_by: currentUser.id,
    });
    if (insertError) {
      // The file is already in the bucket; drop it so a failed save leaves nothing behind.
      await supabase.storage.from(COUNTERPARTY_DOCUMENTS_BUCKET).remove([storagePath]);
      setUploading(false);
      notifyValidation({ type: 'error', title: 'Could not save the document', message: insertError.message });
      return;
    }

    setForm(emptyForm());
    setFile(null);
    setFileInputKey(key => key + 1);
    setUploading(false);
    await load();
    notifySuccess(`${file.name} added to the ${counterpartyName} register.`);
  };

  const remove = async (doc: CounterpartyDocument) => {
    if (doc.category === 'contract') return;
    if (!confirm(`Delete "${doc.title}" (${doc.reference})? The file is removed from storage as well.`)) return;

    setBusyId(doc.id);
    const supabase = getSupabaseBrowserClient();
    const isStoredObject = !doc.storage_path.startsWith('data:') && !/^https?:/i.test(doc.storage_path);
    if (isStoredObject) {
      const { error: storageError } = await supabase.storage.from(doc.storage_bucket).remove([doc.storage_path]);
      if (storageError) {
        setBusyId(null);
        notifyValidation({ type: 'error', title: 'Could not delete the file', message: storageError.message });
        return;
      }
    }
    const { error } = await supabase.from('counterparty_documents').delete().eq('id', doc.id);
    setBusyId(null);
    if (error) {
      notifyValidation({ type: 'error', title: 'Could not delete the document', message: error.message });
      return;
    }
    notifySuccess(`Document ${doc.reference} deleted.`);
    await load();
  };

  const download = async (doc: CounterpartyDocument) => {
    const result = await createCounterpartyDocumentUrl(doc, doc.file_name);
    if (!result.url) {
      notifyValidation({ type: 'error', title: 'Could not download the file', message: result.error || 'The file is missing.' });
      return;
    }
    const anchor = window.document.createElement('a');
    anchor.href = result.url;
    anchor.download = doc.file_name;
    anchor.target = '_blank';
    anchor.rel = 'noopener';
    anchor.click();
  };

  const fieldClass = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-700 focus:outline-none focus:ring-1 focus:ring-[var(--accent)]';
  const labelClass = 'block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1';

  const filterOptions: Array<{ value: 'all' | CounterpartyDocumentCategory; label: string }> = [
    { value: 'all', label: 'All documents' },
    { value: 'offer', label: 'Offers' },
    { value: 'contract', label: 'Contracts' },
    { value: 'other', label: 'Other' },
  ];

  let documentsBody: React.ReactNode;
  if (loading) {
    documentsBody = (
      <div className="flex items-center gap-2 text-xs text-slate-400 py-10 justify-center">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading documents…
      </div>
    );
  } else if (filtered.length === 0) {
    documentsBody = (
      <div className="text-center py-10 text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl bg-slate-50/50">
        {emptyListMessage(documents.length > 0)}
      </div>
    );
  } else {
    documentsBody = (
      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full min-w-[860px] text-xs border-collapse">
          <thead>
            <tr className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 text-left">
              <th className="p-3 font-bold">Reference</th>
              <th className="p-3 font-bold">Document</th>
              <th className="p-3 font-bold">Category</th>
              <th className="p-3 font-bold">Date</th>
              <th className="p-3 font-bold">Contract</th>
              <th className="p-3 font-bold">Size</th>
              <th className="p-3 font-bold text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map(doc => {
              let contract: Contract | undefined;
              if (doc.contract_id) {
                contract = contractById.get(doc.contract_id);
              }
              const busy = busyId === doc.id;
              const categoryLabel = counterpartyDocumentCategoryLabel(doc.category);
              return (
                <tr key={doc.id} className="hover:bg-slate-50/70 align-top">
                  <td className="p-3">
                    {doc.reference && (
                      <button
                        type="button"
                        onClick={() => copyReference(doc.reference)}
                        title="Copy the document reference"
                        className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold text-slate-700 hover:text-[var(--accent)] cursor-pointer"
                      >
                        {doc.reference}
                        <Copy className={copyIconClass(copiedReference === doc.reference)} />
                      </button>
                    )}
                    {!doc.reference && <span className="font-mono text-[11px] text-slate-400">—</span>}
                  </td>
                  <td className="p-3">
                    <div className="flex items-start gap-2">
                      <FileText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-800">{doc.title}</div>
                        <div className="font-mono text-[10px] text-slate-400 truncate max-w-[260px]">{doc.file_name}</div>
                        {doc.notes && <div className="text-[10px] text-slate-500 italic mt-0.5">{doc.notes}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="p-3">
                    <Badge variant={categoryBadgeVariant(doc.category)} className="text-[9px] px-1.5 py-0">{categoryLabel.toUpperCase()}</Badge>
                  </td>
                  <td className="p-3 text-slate-600">{documentDateLabel(doc.document_date)}</td>
                  <td className="p-3">
                    {contract && (
                      <Link href={`/contracts/${contract.id}`} className="font-mono text-[11px] font-bold text-[var(--accent)] hover:underline">
                        {contract.reference}
                      </Link>
                    )}
                    {!contract && <span className="text-slate-400">—</span>}
                  </td>
                  <td className="p-3 text-slate-600 font-mono text-[11px]">{formatFileSize(doc.file_size)}</td>
                  <td className="p-3">
                    <div className="flex items-center justify-end gap-1.5">
                      <Button size="sm" variant="outline" onClick={() => setPreviewDocument(doc)} className="cursor-pointer">
                        <Eye className="w-3 h-3 mr-1" /> Preview
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void download(doc)} title="Download the file" className="cursor-pointer">
                        <Download className="w-3 h-3" />
                      </Button>
                      {doc.category !== 'contract' && (
                        <Button size="sm" variant="ghost" onClick={() => void remove(doc)} disabled={busy} title="Delete the document" className="cursor-pointer text-rose-700">
                          {deleteIcon(busy)}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="space-y-4 pt-3 animate-fadeIn">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterOptions.map(option => (
            <button
              key={option.value}
              type="button"
              onClick={() => setFilter(option.value)}
              className={filterButtonClass(filter === option.value)}
            >
              {option.label}
              <span className={filterCountClass(filter === option.value)}>{counts[option.value]}</span>
            </button>
          ))}
        </div>
        <div className="relative w-full lg:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Find by reference, title or file name…"
            className="w-full h-9 pl-9 pr-3 text-xs rounded-lg border border-slate-200 bg-white text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          />
        </div>
      </div>

      {documentsBody}

      {isAdmin && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700">
            <Upload className="w-3.5 h-3.5 text-[var(--accent)]" /> Add a document for {counterpartyName}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className={labelClass} htmlFor="cp-doc-category">Kind</label>
              <select
                id="cp-doc-category"
                value={form.category}
                onChange={event => setForm(prev => ({ ...prev, category: event.target.value as CounterpartyDocumentCategory }))}
                className={fieldClass}
              >
                {UPLOAD_CATEGORIES.map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="cp-doc-title">Title</label>
              <input
                id="cp-doc-title"
                type="text"
                value={form.title}
                onChange={event => setForm(prev => ({ ...prev, title: event.target.value }))}
                placeholder="e.g. ATLAS EMS offer 2026"
                className={fieldClass}
              />
            </div>
            <div>
              <span className={labelClass}>Document date</span>
              <DatePicker value={form.documentDate} onChange={next => setForm(prev => ({ ...prev, documentDate: next }))} aria-label="Document date" />
            </div>
            <div>
              <label className={labelClass} htmlFor="cp-doc-file">File</label>
              <input
                key={fileInputKey}
                id="cp-doc-file"
                type="file"
                onChange={event => setFile(event.target.files?.[0] || null)}
                accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.png,.jpg,.jpeg"
                className="w-full text-[11px] text-slate-600 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-md file:border-0 file:text-[11px] file:font-semibold file:bg-[var(--accent)]/10 file:text-[var(--accent)] hover:file:bg-[var(--accent)]/20 cursor-pointer"
              />
            </div>
          </div>
          <div>
            <label className={labelClass} htmlFor="cp-doc-notes">Notes <span className="normal-case font-medium text-slate-400">(optional)</span></label>
            <input
              id="cp-doc-notes"
              type="text"
              value={form.notes}
              onChange={event => setForm(prev => ({ ...prev, notes: event.target.value }))}
              placeholder="What was sent, to whom, any follow-up"
              className={fieldClass}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[10px] text-slate-400">Up to 50 MB. The file goes to Supabase Storage; the register keeps only its metadata and reference.</span>
            <Button variant="primary" size="sm" onClick={() => void upload()} disabled={uploading} className="cursor-pointer">
              {uploadIcon(uploading)}
              {uploadButtonLabel(uploading)}
            </Button>
          </div>
        </div>
      )}

      {previewDocument && (
        <CounterpartyDocumentPreview
          key={previewDocument.id}
          document={previewDocument}
          onClose={() => setPreviewDocument(null)}
        />
      )}
    </div>
  );
}

/** PDFs and images render inline; anything else is offered as a download. */
function CounterpartyDocumentPreview({ document: doc, onClose }: { document: CounterpartyDocument; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void createCounterpartyDocumentUrl(doc).then(result => {
      if (cancelled) return;
      setUrl(result.url);
      setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [doc]);

  const isImage = (doc.mime_type || '').startsWith('image/');
  const isPdf = doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name);

  const resolvedUrl = useMemo(() => {
    if (!url) return null;
    if (url.startsWith('data:') && !isImage) return dataUrlToObjectUrl(url) || url;
    return url;
  }, [url, isImage]);

  useEffect(() => () => {
    if (resolvedUrl?.startsWith('blob:') && url?.startsWith('data:')) {
      URL.revokeObjectURL(resolvedUrl);
    }
  }, [resolvedUrl, url]);

  const download = async () => {
    const result = await createCounterpartyDocumentUrl(doc, doc.file_name);
    if (!result.url) {
      setError(result.error);
      return;
    }
    const link = window.document.createElement('a');
    link.href = result.url;
    link.download = doc.file_name;
    link.rel = 'noopener';
    link.click();
  };

  let previewBody: React.ReactNode;
  if (error) {
    previewBody = <p className="text-xs text-rose-700">{error}</p>;
  } else if (!resolvedUrl) {
    previewBody = (
      <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Preparing preview…
      </div>
    );
  } else if (isPdf) {
    previewBody = (
      <iframe
        src={resolvedUrl}
        title={doc.title}
        className="w-full h-[72vh] rounded-lg border border-slate-200 bg-white"
      />
    );
  } else if (isImage) {
    previewBody = (
      // eslint-disable-next-line @next/next/no-img-element -- short-lived signed storage URL
      <img src={resolvedUrl} alt={doc.title} className="max-h-[72vh] mx-auto rounded-lg border border-slate-200" />
    );
  } else {
    previewBody = (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-xs text-slate-500">
        This file cannot be previewed in the browser. Download it to read it.
      </div>
    );
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={doc.title}
      eyebrow={`${doc.reference || 'No reference'} · ${counterpartyDocumentCategoryLabel(doc.category)}`}
      size="6xl"
    >
      {previewBody}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
        <span className="text-[11px] font-mono text-slate-500 truncate">{doc.file_name}</span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => resolvedUrl && window.open(resolvedUrl, '_blank', 'noopener')}
            disabled={!resolvedUrl}
            className="cursor-pointer"
          >
            <ExternalLink className="w-3 h-3 mr-1" /> Open in new tab
          </Button>
          <Button size="sm" variant="primary" onClick={download} className="cursor-pointer">
            <Download className="w-3 h-3 mr-1" /> Download
          </Button>
        </div>
      </div>
    </Modal>
  );
}
