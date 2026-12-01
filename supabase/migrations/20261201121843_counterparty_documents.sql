-- ==============================================================================
-- Counterparty document register — offers we send, contract copies, and any other
-- document we hold for a counterparty.
--
-- One row per document. The file itself lives in Supabase Storage, never in the
-- database: contract files keep using the private `contract-documents` bucket they
-- were uploaded to, while offers and other counterparty files use the new private
-- `counterparty-documents` bucket. `storage_bucket` records which one so an existing
-- contract file is signed against the right bucket instead of being moved.
--
-- Every row carries a reference number that clients can quote back to us. The number
-- is random rather than sequential, so the reference never reveals how many documents
-- we hold.
--
-- contract_documents is superseded by this table and copied across once. It is left
-- in place for this release; its drop is a follow-up.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.new_document_reference()
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    candidate TEXT;
BEGIN
    -- Serialise generation so two concurrent inserts cannot pick the same number.
    PERFORM pg_advisory_xact_lock(hashtext('counterparty_documents.reference'));
    LOOP
        candidate := 'DOC-' || to_char(now(), 'YYYY') || '-' ||
                     lpad(floor(random() * 1000000)::int::text, 6, '0');
        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM public.counterparty_documents WHERE reference = candidate
        );
    END LOOP;
    RETURN candidate;
END;
$$;

CREATE TABLE IF NOT EXISTS public.counterparty_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference TEXT NOT NULL DEFAULT public.new_document_reference(),
    counterparty_id UUID NOT NULL REFERENCES public.counterparties(id) ON DELETE CASCADE,
    contract_id UUID NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('offer', 'contract', 'other')),
    title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
    document_date DATE,
    notes TEXT,
    file_name TEXT NOT NULL,
    storage_bucket TEXT NOT NULL DEFAULT 'counterparty-documents',
    storage_path TEXT NOT NULL,
    file_size BIGINT,
    mime_type TEXT,
    uploaded_by UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_counterparty_documents_contract CHECK (
        (category = 'contract' AND contract_id IS NOT NULL)
        OR (category <> 'contract' AND contract_id IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_counterparty_documents_reference
    ON public.counterparty_documents (reference);

CREATE INDEX IF NOT EXISTS idx_counterparty_documents_counterparty
    ON public.counterparty_documents (counterparty_id, uploaded_at DESC);

CREATE INDEX IF NOT EXISTS idx_counterparty_documents_contract
    ON public.counterparty_documents (contract_id)
    WHERE contract_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- Copy every contract dossier file into the register, keeping its bucket and metadata.
-- Re-running the migration does not duplicate rows.
-- ------------------------------------------------------------------------------
INSERT INTO public.counterparty_documents (
    counterparty_id,
    contract_id,
    category,
    title,
    document_date,
    file_name,
    storage_bucket,
    storage_path,
    file_size,
    mime_type,
    uploaded_by,
    uploaded_at
)
SELECT
    c.counterparty_id,
    d.contract_id,
    'contract',
    COALESCE(NULLIF(btrim(d.file_name), ''), 'Contract document'),
    d.uploaded_at::date,
    COALESCE(NULLIF(btrim(d.file_name), ''), 'Contract document'),
    'contract-documents',
    d.storage_path,
    d.file_size,
    d.mime_type,
    d.uploaded_by,
    COALESCE(d.uploaded_at, NOW())
FROM public.contract_documents d
JOIN public.contracts c ON c.id = d.contract_id
WHERE NOT EXISTS (
    SELECT 1
    FROM public.counterparty_documents pd
    WHERE pd.storage_bucket = 'contract-documents'
      AND pd.storage_path = d.storage_path
      AND pd.contract_id = d.contract_id
);

ALTER TABLE public.counterparty_documents ENABLE ROW LEVEL SECURITY;

-- A contract file belongs to its contract's counterparty. When a contract is reassigned or merged
-- onto another counterparty, its documents follow instead of being left behind.
CREATE OR REPLACE FUNCTION public.sync_contract_document_counterparty()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id THEN
        UPDATE public.counterparty_documents
           SET counterparty_id = NEW.counterparty_id
         WHERE contract_id = NEW.id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_contract_document_counterparty ON public.contracts;
CREATE TRIGGER trg_sync_contract_document_counterparty
    AFTER UPDATE OF counterparty_id ON public.contracts
    FOR EACH ROW EXECUTE FUNCTION public.sync_contract_document_counterparty();

-- The counterparty registry is an admin screen, so its documents are admin-only too.
DROP POLICY IF EXISTS policy_counterparty_documents_admin ON public.counterparty_documents;
CREATE POLICY policy_counterparty_documents_admin ON public.counterparty_documents
    FOR ALL TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

GRANT EXECUTE ON FUNCTION public.new_document_reference() TO authenticated;
REVOKE ALL ON TABLE public.counterparty_documents FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.counterparty_documents TO authenticated;

DROP TRIGGER IF EXISTS trg_audit_counterparty_documents ON public.counterparty_documents;
CREATE TRIGGER trg_audit_counterparty_documents
    BEFORE INSERT OR UPDATE OR DELETE ON public.counterparty_documents
    FOR EACH ROW EXECUTE FUNCTION audit_trigger_func();

-- ------------------------------------------------------------------------------
-- Storage: private bucket for offers and other counterparty files. Contract files
-- stay in `contract-documents`; both are readable and writable by admins only.
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'counterparty-documents',
    'counterparty-documents',
    false,
    52428800,
    '{"application/pdf","application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.ms-excel","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","text/csv","text/plain","image/png","image/jpeg"}'
)
ON CONFLICT (id) DO UPDATE
    SET public = EXCLUDED.public,
        file_size_limit = EXCLUDED.file_size_limit,
        allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS policy_counterparty_documents_files_admin ON storage.objects;
CREATE POLICY policy_counterparty_documents_files_admin ON storage.objects
    FOR ALL TO authenticated
    USING (bucket_id = 'counterparty-documents' AND public.is_admin())
    WITH CHECK (bucket_id = 'counterparty-documents' AND public.is_admin());
