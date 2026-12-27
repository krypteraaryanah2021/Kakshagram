-- Non-destructive function hardening migration for Kakshagram (yrknovmasbfnvbtklvlq)
-- Only alters function search_path and EXECUTE privileges; no table/policy changes.

-- #1. Pin search_path on the 6 advisor-warned functions (none use extensions.*)
ALTER FUNCTION public.verify_tier_password(integer, text) SET search_path = public;
ALTER FUNCTION public.update_tier_password(integer, text) SET search_path = public;
ALTER FUNCTION public.rename_semester_secure(text, text, text) SET search_path = public;
ALTER FUNCTION public.delete_semester_secure(text, text) SET search_path = public;
ALTER FUNCTION public.today_ist() SET search_path = public;
ALTER FUNCTION public.touch_updated_at() SET search_path = public;

-- #2. Revoke anonymous execution on sensitive SECURITY DEFINER RPCs
REVOKE EXECUTE ON FUNCTION public.update_tier_password(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_tier_password(integer, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.rename_semester_secure(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rename_semester_secure(text, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.delete_semester_secure(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_semester_secure(text, text) TO authenticated;

-- Unused by frontend, DB functions, policies, or Edge Functions
REVOKE EXECUTE ON FUNCTION public.verify_tier_password(integer, text) FROM PUBLIC, anon, authenticated;

-- #3. Revoke direct execution on trigger-only SECURITY DEFINER functions
REVOKE EXECUTE ON FUNCTION public.enforce_post_archive_cr_only() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_reel_archive_cr_only() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_profile_sensitive_cols() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.kg_guard_dm_update() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.kg_guard_post_archive() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.kg_protect_profile_columns() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_cr_ai_question_fields() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_profile_fields() FROM PUBLIC, anon, authenticated;
