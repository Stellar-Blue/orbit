-- Integration settings are read by admin screens only (Settings > Integrations, dashboard health
-- widget). Drop the read-for-everyone policy; policy_integration_settings_admin (FOR ALL, is_admin())
-- still gives admins read and write. Server code uses the service role and is unaffected.
-- Non-admin clients now get no rows and fall back to DEFAULT_SLACK_SETTINGS.
DROP POLICY IF EXISTS policy_integration_settings_read ON public.integration_settings;
