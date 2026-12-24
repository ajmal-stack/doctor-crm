-- =============================================================================
-- Phase 3.2 Final Security Hardening: Enable RLS and explicit restrictive deny
-- policy on private.rate_limits while preserving SECURITY DEFINER functions,
-- table ownership bypass (no FORCE ROW LEVEL SECURITY), and private grants.
-- =============================================================================

alter table private.rate_limits enable row level security;

create policy "rate_limits_deny_anon_authenticated"
  on private.rate_limits
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);
