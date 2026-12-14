-- Free-text notes per project (change request), e.g. the initial CR amount KPMG invoices to EAC
-- when the project's budget value holds the after-commission amount.
ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS notes TEXT;

COMMENT ON COLUMN public.projects.notes IS 'Free-text notes about the project (change request).';
