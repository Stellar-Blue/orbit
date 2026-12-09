-- ENG-8892: one runner per Productlane thread at a time. Productlane sends several webhooks for one
-- change at the same moment (thread.status_changed and thread.updated); processed in parallel, each
-- saw the same handoff and sent its own email. A run takes the thread's lock before processing it.
CREATE TABLE IF NOT EXISTS public.productlane_thread_locks (
  thread_id TEXT PRIMARY KEY,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.productlane_thread_locks ENABLE ROW LEVEL SECURITY;

-- True when this call took the lock: it was free, or its holder stopped more than p_stale_seconds ago.
CREATE OR REPLACE FUNCTION public.productlane_try_lock_thread(p_thread_id TEXT, p_stale_seconds INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.productlane_thread_locks (thread_id, locked_at) VALUES (p_thread_id, now())
  ON CONFLICT (thread_id) DO UPDATE SET locked_at = now()
    WHERE productlane_thread_locks.locked_at < now() - make_interval(secs => p_stale_seconds);
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.productlane_try_lock_thread(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.productlane_try_lock_thread(TEXT, INT) TO service_role;
