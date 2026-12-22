-- ============================================================================
-- Kakshagram v2 — Non-Destructive Additive SQL Migration (Supabase / PostgreSQL)
-- ============================================================================
-- IMPORTANT:
--   1. This migration is ADDITIVE & IDEMPOTENT (safe to re-run).
--   2. It does NOT drop, truncate, or alter any election / poll tables
--      (`poll_options`, `poll_votes`, or any external mock election tables).
--   3. It does NOT overwrite existing `tasks`, `posts`, `reels`, `profiles`,
--      `timetable`, `app_config`, `story_highlights`, or `attendance_*` data.
--   4. Review the "SCHEMA CONFLICTS & NOTES" section in our pre-flight report
--      before running on production Supabase.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. HELPER FUNCTIONS (ensure idempotent presence, zero breaking changes)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND is_approved = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS VARCHAR
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.profiles
  WHERE id = auth.uid()
    AND is_approved = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_my_batch_id()
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT batch_id
  FROM public.profiles
  WHERE id = auth.uid()
    AND is_approved = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_nayaka(p_user_id UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = p_user_id
      AND is_approved = TRUE
      AND role IN ('CR', 'ACR', 'BR')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_kakshanayaka(p_user_id UUID DEFAULT auth.uid())
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = p_user_id
      AND is_approved = TRUE
      AND role = 'CR'
  );
$$;

CREATE OR REPLACE FUNCTION public.today_ist()
RETURNS DATE
LANGUAGE sql
STABLE
AS $$
  SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE;
$$;

-- ----------------------------------------------------------------------------
-- 1. PROFILES: Bio, Authority Photo, CR AI Block & Privacy-Safe RPCs
-- ----------------------------------------------------------------------------

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS bio TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS authority_avatar_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS ex_role_label TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS can_post BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS can_story BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS can_reel BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS can_moderate BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS can_attendance BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS allowed_batches TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS cr_ai_blocked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS notif_prefs JSONB NOT NULL DEFAULT '{"assignments":true,"deadlines":true,"dms":true,"cr_ai":true}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_profiles_bio_length'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_bio_length
      CHECK (bio IS NULL OR CHAR_LENGTH(bio) <= 100);
  END IF;
END $$;

-- Update protect_profile_fields() trigger cleanly to enforce:
--   - Only CR (Kakṣānāyakaḥ) can modify locked fields, reset anyone's auth photo,
--     clear anyone's bio, or toggle cr_ai_blocked.
--   - Only Nāyakāḥ (CR/ACR/BR) can upload/edit their own authority_avatar_url.
--   - Level 1 students can ONLY update their own avatar_url, bio (<=100), notif_prefs,
--     and onboarding extra fields (no role/approval/authority_avatar_url changes).
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.get_my_role() = 'CR' THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.full_name IS DISTINCT FROM OLD.full_name
     OR NEW.prn IS DISTINCT FROM OLD.prn
     OR NEW.roll_no IS DISTINCT FROM OLD.roll_no
     OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.mobile IS DISTINCT FROM OLD.mobile
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
     OR NEW.can_post IS DISTINCT FROM OLD.can_post
     OR NEW.can_story IS DISTINCT FROM OLD.can_story
     OR NEW.can_reel IS DISTINCT FROM OLD.can_reel
     OR NEW.can_moderate IS DISTINCT FROM OLD.can_moderate
     OR NEW.can_attendance IS DISTINCT FROM OLD.can_attendance
     OR NEW.allowed_batches IS DISTINCT FROM OLD.allowed_batches
     OR NEW.cr_ai_blocked IS DISTINCT FROM OLD.cr_ai_blocked THEN
    RAISE EXCEPTION 'Only Kakṣānāyakaḥ (CR) can modify protected profile fields.';
  END IF;

  -- Authority photo is strictly for Nāyakāḥ (Level 2/3)
  IF NEW.authority_avatar_url IS DISTINCT FROM OLD.authority_avatar_url
     AND NOT public.is_nayaka(auth.uid()) THEN
    RAISE EXCEPTION 'Only Nāyakāḥ can update Authority Photo.';
  END IF;

  -- Only CR and ACR can change comment is_blocked
  IF NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     AND public.get_my_role() <> 'ACR' THEN
    RAISE EXCEPTION 'Only CR or ACR can block or unblock students.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_fields();

-- Tighten profiles SELECT policy so Level 1 students cannot read other students'
-- emails, mobiles, PRNs, or addresses directly via REST.
-- (Nāyakāḥ still see all profiles; Level 1 uses the safe RPCs below.)
DROP POLICY IF EXISTS "profiles_select_self_or_approved" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_privacy_v2" ON public.profiles;
CREATE POLICY "profiles_select_privacy_v2"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = id
    OR public.get_my_role() IN ('CR', 'ACR', 'BR')
  );

-- Safe non-PII RPC for Nāyakāḥ profiles (visible to all approved users)
-- Never exposes email, mobile, prn, personal_email, addresses, or emergency_contact.
CREATE OR REPLACE FUNCTION public.get_nayaka_public_profiles()
RETURNS TABLE (
  id UUID,
  full_name VARCHAR,
  role VARCHAR,
  batch_id INTEGER,
  roll_no VARCHAR,
  avatar_url TEXT,
  authority_avatar_url TEXT,
  bio TEXT,
  ex_role_label TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.full_name,
    p.role,
    p.batch_id,
    p.roll_no,
    p.avatar_url,
    p.authority_avatar_url,
    p.bio,
    p.ex_role_label
  FROM public.profiles p
  WHERE p.is_approved = TRUE
    AND p.role IN ('CR', 'ACR', 'BR')
    AND public.is_approved_user()
  ORDER BY
    CASE p.role WHEN 'CR' THEN 1 WHEN 'ACR' THEN 2 ELSE 3 END,
    p.batch_id ASC,
    p.full_name ASC;
$$;

-- Safe non-PII RPC for display names/avatars in comments, likes, etc.
-- Zero emails, mobiles, PRNs, or addresses!
CREATE OR REPLACE FUNCTION public.get_public_directory_profiles()
RETURNS TABLE (
  id UUID,
  full_name VARCHAR,
  role VARCHAR,
  batch_id INTEGER,
  avatar_url TEXT,
  authority_avatar_url TEXT,
  bio TEXT,
  ex_role_label TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.full_name,
    p.role,
    p.batch_id,
    CASE WHEN p.role IN ('CR', 'ACR', 'BR') OR p.id = auth.uid() THEN p.avatar_url ELSE NULL END,
    CASE WHEN p.role IN ('CR', 'ACR', 'BR') THEN p.authority_avatar_url ELSE NULL END,
    CASE WHEN p.role IN ('CR', 'ACR', 'BR') OR p.id = auth.uid() THEN p.bio ELSE NULL END,
    p.ex_role_label
  FROM public.profiles p
  WHERE p.is_approved = TRUE
    AND public.is_approved_user();
$$;

REVOKE ALL ON FUNCTION public.get_nayaka_public_profiles() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_public_directory_profiles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_nayaka_public_profiles() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_directory_profiles() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. SEMESTERS METADATA (3 States: past | active | upcoming + Visibility RLS)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.semesters_meta (
  label TEXT PRIMARY KEY,
  state VARCHAR(16) NOT NULL DEFAULT 'active'
    CONSTRAINT chk_semester_state CHECK (state IN ('past', 'active', 'upcoming')),
  visibility VARCHAR(20) NOT NULL DEFAULT 'public'
    CONSTRAINT chk_semester_visibility CHECK (visibility IN ('public', 'nayakas_only', 'hidden')),
  launch_date DATE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.semesters_meta (label, state, visibility, launch_date, sort_order)
VALUES
  ('SY-C Semester 3', 'active', 'public', NULL, 10),
  ('SY-C Semester 4', 'upcoming', 'nayakas_only', '2027-01-04', 20)
ON CONFLICT (label) DO NOTHING;

ALTER TABLE public.semesters_meta ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "semesters_meta_select_v2" ON public.semesters_meta;
CREATE POLICY "semesters_meta_select_v2"
  ON public.semesters_meta
  FOR SELECT
  TO authenticated
  USING (
    public.is_approved_user()
    AND (
      visibility = 'public'
      OR (visibility = 'nayakas_only' AND public.is_nayaka())
      OR public.is_kakshanayaka()
    )
  );

DROP POLICY IF EXISTS "semesters_meta_write_cr_only" ON public.semesters_meta;
CREATE POLICY "semesters_meta_write_cr_only"
  ON public.semesters_meta
  FOR ALL
  TO authenticated
  USING (public.is_kakshanayaka())
  WITH CHECK (public.is_kakshanayaka());

-- ----------------------------------------------------------------------------
-- 3. POSTS: Assignments, Manual Archive, Visibility, Extracted Text & Music
-- ----------------------------------------------------------------------------

ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS post_kind VARCHAR(24) NOT NULL DEFAULT 'notice';
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS assignment_type VARCHAR(40);
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS submission_format VARCHAR(40);
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS cta_links JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS extracted_text TEXT;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'public';
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS is_manually_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS archived_by_name TEXT;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS keep_pinned_in_feed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS music_meta JSONB;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS semester TEXT;

-- Backfill semester from legacy semester_label only if semester is null and semester_label exists
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'posts' AND column_name = 'semester_label'
  ) THEN
    EXECUTE 'UPDATE public.posts SET semester = semester_label WHERE semester IS NULL AND semester_label IS NOT NULL';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_posts_post_kind' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT chk_posts_post_kind
      CHECK (post_kind IN ('notice', 'assignment', 'story', 'event'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_posts_visibility' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT chk_posts_visibility
      CHECK (visibility IN ('public', 'nayakas_only', 'hidden'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_posts_no_music_on_assignment' AND conrelid = 'public.posts'::regclass
  ) THEN
    ALTER TABLE public.posts
      ADD CONSTRAINT chk_posts_no_music_on_assignment
      CHECK (post_kind <> 'assignment' OR music_meta IS NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_posts_visibility ON public.posts(visibility);
CREATE INDEX IF NOT EXISTS idx_posts_post_kind ON public.posts(post_kind);
CREATE INDEX IF NOT EXISTS idx_posts_manual_archive ON public.posts(is_manually_archived, archived_at DESC);

-- Trigger: ONLY Kakṣānāyakaḥ (CR) can manually archive/restore posts
-- or change post visibility to hidden/nayakas_only (authors may set draft visibility on insert).
CREATE OR REPLACE FUNCTION public.enforce_post_archive_cr_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_kakshanayaka() THEN
    RETURN NEW;
  END IF;

  IF NEW.is_archived IS DISTINCT FROM OLD.is_archived
     OR NEW.is_manually_archived IS DISTINCT FROM OLD.is_manually_archived
     OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.archived_by_name IS DISTINCT FROM OLD.archived_by_name
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.keep_pinned_in_feed IS DISTINCT FROM OLD.keep_pinned_in_feed THEN
    RAISE EXCEPTION 'Only Kakṣānāyakaḥ (CR) can archive or restore posts.';
  END IF;

  IF NEW.visibility IS DISTINCT FROM OLD.visibility THEN
    RAISE EXCEPTION 'Only Kakṣānāyakaḥ (CR) can change post visibility.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_post_archive_cr_only ON public.posts;
CREATE TRIGGER trg_enforce_post_archive_cr_only
  BEFORE UPDATE ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_post_archive_cr_only();

-- Upgrade posts SELECT RLS to enforce visibility + batch privacy
DROP POLICY IF EXISTS "posts_select_approved" ON public.posts;
DROP POLICY IF EXISTS "posts_select_visibility_v2" ON public.posts;
CREATE POLICY "posts_select_visibility_v2"
  ON public.posts
  FOR SELECT
  TO authenticated
  USING (
    public.is_approved_user()
    AND (
      public.is_kakshanayaka()
      OR (
        visibility = 'nayakas_only'
        AND public.is_nayaka()
      )
      OR (
        visibility = 'public'
        AND (
          public.is_nayaka()
          OR batch_id IS NULL
          OR batch_id = public.get_my_batch_id()
          OR (SELECT batch_code FROM public.batches b WHERE b.id = batch_id) = 'ALL'
        )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. REELS: Manual Archive & Visibility Controls (CR-only trigger)
-- ----------------------------------------------------------------------------

ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS semester TEXT;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS is_manually_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS archived_by_name TEXT;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE public.reels ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'public';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_reels_visibility' AND conrelid = 'public.reels'::regclass
  ) THEN
    ALTER TABLE public.reels
      ADD CONSTRAINT chk_reels_visibility
      CHECK (visibility IN ('public', 'nayakas_only', 'hidden'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_reel_archive_cr_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_kakshanayaka() THEN
    RETURN NEW;
  END IF;

  IF NEW.is_archived IS DISTINCT FROM OLD.is_archived
     OR NEW.is_manually_archived IS DISTINCT FROM OLD.is_manually_archived
     OR NEW.archived_by IS DISTINCT FROM OLD.archived_by
     OR NEW.archived_by_name IS DISTINCT FROM OLD.archived_by_name
     OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
     OR NEW.visibility IS DISTINCT FROM OLD.visibility THEN
    RAISE EXCEPTION 'Only Kakṣānāyakaḥ (CR) can archive, restore, or change visibility of reels.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_reel_archive_cr_only ON public.reels;
CREATE TRIGGER trg_enforce_reel_archive_cr_only
  BEFORE UPDATE ON public.reels
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_reel_archive_cr_only();

DROP POLICY IF EXISTS "reels_select_approved" ON public.reels;
DROP POLICY IF EXISTS "reels_select_visibility_v2" ON public.reels;
CREATE POLICY "reels_select_visibility_v2"
  ON public.reels
  FOR SELECT
  TO authenticated
  USING (
    public.is_approved_user()
    AND (
      visibility = 'public'
      OR (visibility = 'nayakas_only' AND public.is_nayaka())
      OR public.is_kakshanayaka()
    )
  );

-- ----------------------------------------------------------------------------
-- 5. TIMETABLE & CROSS-DEVICE STORY/TIMETABLE SEEN STATE
-- ----------------------------------------------------------------------------

ALTER TABLE public.timetable ADD COLUMN IF NOT EXISTS semester TEXT;
ALTER TABLE public.timetable ADD COLUMN IF NOT EXISTS entry_type VARCHAR(24);
ALTER TABLE public.timetable ADD COLUMN IF NOT EXISTS faculty_name VARCHAR(100);
ALTER TABLE public.timetable ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_timetable_touch_updated_at ON public.timetable;
CREATE TRIGGER trg_timetable_touch_updated_at
  BEFORE UPDATE ON public.timetable
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.story_reads (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  story_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, story_id)
);

CREATE TABLE IF NOT EXISTS public.timetable_reads (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  effective_date DATE NOT NULL,
  version_token TEXT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, effective_date)
);

ALTER TABLE public.story_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "story_reads_own" ON public.story_reads;
CREATE POLICY "story_reads_own"
  ON public.story_reads FOR ALL TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid())
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "timetable_reads_own" ON public.timetable_reads;
CREATE POLICY "timetable_reads_own"
  ON public.timetable_reads FOR ALL TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid())
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 6. NĀYAKĀḤ 24H NOTES (#inbox top row — Level 2/3 only)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_notes (
  id BIGSERIAL PRIMARY KEY,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body VARCHAR(80) NOT NULL
    CONSTRAINT chk_user_note_nonempty CHECK (LENGTH(TRIM(body)) >= 1),
  music_meta JSONB,
  semester TEXT NOT NULL DEFAULT 'SY-C Semester 3',
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_notes_active ON public.user_notes(expires_at DESC);

ALTER TABLE public.user_notes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_notes_select_approved" ON public.user_notes;
CREATE POLICY "user_notes_select_approved"
  ON public.user_notes FOR SELECT TO authenticated
  USING (public.is_approved_user() AND expires_at > NOW());

DROP POLICY IF EXISTS "user_notes_insert_nayakas_only" ON public.user_notes;
CREATE POLICY "user_notes_insert_nayakas_only"
  ON public.user_notes FOR INSERT TO authenticated
  WITH CHECK (
    public.is_nayaka()
    AND author_id = auth.uid()
  );

DROP POLICY IF EXISTS "user_notes_update_own_nayaka" ON public.user_notes;
CREATE POLICY "user_notes_update_own_nayaka"
  ON public.user_notes FOR UPDATE TO authenticated
  USING (public.is_nayaka() AND author_id = auth.uid())
  WITH CHECK (public.is_nayaka() AND author_id = auth.uid());

DROP POLICY IF EXISTS "user_notes_delete_own_or_cr" ON public.user_notes;
CREATE POLICY "user_notes_delete_own_or_cr"
  ON public.user_notes FOR DELETE TO authenticated
  USING (
    public.is_kakshanayaka()
    OR (public.is_nayaka() AND author_id = auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 7. 2-WAY DMs (Semester-Scoped, Blocks Student-to-Student at RLS Level)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.dm_threads (
  id BIGSERIAL PRIMARY KEY,
  semester TEXT NOT NULL DEFAULT 'SY-C Semester 3',
  participant_a UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  participant_b UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  thread_type VARCHAR(24) NOT NULL DEFAULT 'student_nayaka'
    CONSTRAINT chk_dm_thread_type CHECK (thread_type IN ('student_nayaka', 'nayaka_nayaka')),
  status VARCHAR(16) NOT NULL DEFAULT 'open'
    CONSTRAINT chk_dm_thread_status CHECK (status IN ('open', 'resolved')),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dm_distinct_participants CHECK (participant_a <> participant_b),
  CONSTRAINT uq_dm_thread_pair_sem UNIQUE (semester, participant_a, participant_b)
);

CREATE TABLE IF NOT EXISTS public.dm_messages (
  id BIGSERIAL PRIMARY KEY,
  thread_id BIGINT NOT NULL REFERENCES public.dm_threads(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL
    CONSTRAINT chk_dm_body_nonempty CHECK (LENGTH(TRIM(body)) >= 1),
  quoted_note_text TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dm_threads_participants ON public.dm_threads(participant_a, participant_b, semester);
CREATE INDEX IF NOT EXISTS idx_dm_messages_thread_created ON public.dm_messages(thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_dm_messages_unread ON public.dm_messages(recipient_id, is_read) WHERE is_read = FALSE;

ALTER TABLE public.dm_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dm_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "dm_threads_select_participant" ON public.dm_threads;
CREATE POLICY "dm_threads_select_participant"
  ON public.dm_threads FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (participant_a = auth.uid() OR participant_b = auth.uid())
  );

DROP POLICY IF EXISTS "dm_threads_insert_no_student_to_student" ON public.dm_threads;
CREATE POLICY "dm_threads_insert_no_student_to_student"
  ON public.dm_threads FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND (participant_a = auth.uid() OR participant_b = auth.uid())
    AND (
      public.is_nayaka(participant_a)
      OR public.is_nayaka(participant_b)
    )
  );

DROP POLICY IF EXISTS "dm_threads_update_participant_or_nayaka" ON public.dm_threads;
CREATE POLICY "dm_threads_update_participant_or_nayaka"
  ON public.dm_threads FOR UPDATE TO authenticated
  USING (
    public.is_approved_user()
    AND (participant_a = auth.uid() OR participant_b = auth.uid())
  )
  WITH CHECK (
    public.is_approved_user()
    AND (participant_a = auth.uid() OR participant_b = auth.uid())
  );

DROP POLICY IF EXISTS "dm_messages_select_participant" ON public.dm_messages;
CREATE POLICY "dm_messages_select_participant"
  ON public.dm_messages FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (sender_id = auth.uid() OR recipient_id = auth.uid())
  );

DROP POLICY IF EXISTS "dm_messages_insert_no_student_to_student" ON public.dm_messages;
CREATE POLICY "dm_messages_insert_no_student_to_student"
  ON public.dm_messages FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND sender_id = auth.uid()
    AND (
      public.is_nayaka(sender_id)
      OR public.is_nayaka(recipient_id)
    )
  );

DROP POLICY IF EXISTS "dm_messages_mark_read_recipient" ON public.dm_messages;
CREATE POLICY "dm_messages_mark_read_recipient"
  ON public.dm_messages FOR UPDATE TO authenticated
  USING (public.is_approved_user() AND recipient_id = auth.uid())
  WITH CHECK (public.is_approved_user() AND recipient_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 8. REPORT A PROBLEM TICKETS (Strictly CR panel — blocklisted from CR AI)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.problem_reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL
    CONSTRAINT chk_problem_report_nonempty CHECK (LENGTH(TRIM(body)) >= 3),
  status VARCHAR(16) NOT NULL DEFAULT 'open'
    CONSTRAINT chk_problem_report_status CHECK (status IN ('open', 'solved')),
  resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.problem_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "problem_reports_select_own_or_cr" ON public.problem_reports;
CREATE POLICY "problem_reports_select_own_or_cr"
  ON public.problem_reports FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (reporter_id = auth.uid() OR public.is_kakshanayaka())
  );

DROP POLICY IF EXISTS "problem_reports_insert_own" ON public.problem_reports;
CREATE POLICY "problem_reports_insert_own"
  ON public.problem_reports FOR INSERT TO authenticated
  WITH CHECK (public.is_approved_user() AND reporter_id = auth.uid());

DROP POLICY IF EXISTS "problem_reports_update_cr_only" ON public.problem_reports;
CREATE POLICY "problem_reports_update_cr_only"
  ON public.problem_reports FOR UPDATE TO authenticated
  USING (public.is_kakshanayaka())
  WITH CHECK (public.is_kakshanayaka());

-- ----------------------------------------------------------------------------
-- 9. NOTIFICATION READ RECEIPTS (Cross-Device Unread Red Badges)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_reads (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  item_type VARCHAR(24) NOT NULL
    CONSTRAINT chk_notif_item_type CHECK (item_type IN ('post', 'cr_task', 'dm', 'cr_ai')),
  item_id TEXT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, item_type, item_id)
);

ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notification_reads_own" ON public.notification_reads;
CREATE POLICY "notification_reads_own"
  ON public.notification_reads FOR ALL TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid())
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 10. FACULTY DIRECTORY TABLE (No signature photos; CR AI allowlisted)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.faculty_directory (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  subject VARCHAR(80) NOT NULL,
  cabin VARCHAR(60),
  official_email VARCHAR(160),
  official_mobile VARCHAR(30),
  semester TEXT NOT NULL DEFAULT 'SY-C Semester 3',
  visibility VARCHAR(20) NOT NULL DEFAULT 'public'
    CONSTRAINT chk_faculty_visibility CHECK (visibility IN ('public', 'nayakas_only', 'hidden')),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.faculty_directory ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "faculty_directory_select_v2" ON public.faculty_directory;
CREATE POLICY "faculty_directory_select_v2"
  ON public.faculty_directory FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (
      visibility = 'public'
      OR (visibility = 'nayakas_only' AND public.is_nayaka())
      OR public.is_kakshanayaka()
    )
  );

DROP POLICY IF EXISTS "faculty_directory_write_cr_only" ON public.faculty_directory;
CREATE POLICY "faculty_directory_write_cr_only"
  ON public.faculty_directory FOR ALL TO authenticated
  USING (public.is_kakshanayaka())
  WITH CHECK (public.is_kakshanayaka());

-- ----------------------------------------------------------------------------
-- 11. CR AI TABLES & ATOMIC DAILY QUOTA (3 Questions / Day IST)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.cr_ai_documents (
  id BIGSERIAL PRIMARY KEY,
  category VARCHAR(24) NOT NULL
    CONSTRAINT chk_cr_ai_doc_cat CHECK (category IN ('Timeline', 'Exam', 'Results', 'Formats', 'Study')),
  title VARCHAR(160) NOT NULL,
  url TEXT,
  extracted_text TEXT,
  semester TEXT NOT NULL DEFAULT 'SY-C Semester 3',
  visibility VARCHAR(20) NOT NULL DEFAULT 'public'
    CONSTRAINT chk_cr_ai_doc_vis CHECK (visibility IN ('public', 'nayakas_only', 'hidden')),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cr_ai_usage (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  usage_date_ist DATE NOT NULL,
  question_count SMALLINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, usage_date_ist)
);

CREATE TABLE IF NOT EXISTS public.cr_ai_questions (
  id BIGSERIAL PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  ai_answer TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'answered'
    CONSTRAINT chk_cr_ai_q_status CHECK (status IN ('answered', 'forwarded', 'replied')),
  cr_reply TEXT,
  replied_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  replied_at TIMESTAMPTZ,
  reply_is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cr_ai_questions_user ON public.cr_ai_questions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cr_ai_questions_status ON public.cr_ai_questions(status, created_at DESC);

ALTER TABLE public.cr_ai_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_ai_questions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cr_ai_documents_select_v2" ON public.cr_ai_documents;
CREATE POLICY "cr_ai_documents_select_v2"
  ON public.cr_ai_documents FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (
      visibility = 'public'
      OR (visibility = 'nayakas_only' AND public.is_nayaka())
      OR public.is_kakshanayaka()
    )
  );

DROP POLICY IF EXISTS "cr_ai_documents_write_nayakas" ON public.cr_ai_documents;
CREATE POLICY "cr_ai_documents_write_nayakas"
  ON public.cr_ai_documents FOR INSERT TO authenticated
  WITH CHECK (public.is_nayaka());

DROP POLICY IF EXISTS "cr_ai_documents_update_delete_cr" ON public.cr_ai_documents;
CREATE POLICY "cr_ai_documents_update_cr"
  ON public.cr_ai_documents FOR UPDATE TO authenticated
  USING (public.is_kakshanayaka())
  WITH CHECK (public.is_kakshanayaka());

DROP POLICY IF EXISTS "cr_ai_documents_delete_cr" ON public.cr_ai_documents;
CREATE POLICY "cr_ai_documents_delete_cr"
  ON public.cr_ai_documents FOR DELETE TO authenticated
  USING (public.is_kakshanayaka());

DROP POLICY IF EXISTS "cr_ai_usage_select_own_or_cr" ON public.cr_ai_usage;
CREATE POLICY "cr_ai_usage_select_own_or_cr"
  ON public.cr_ai_usage FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (user_id = auth.uid() OR public.is_kakshanayaka())
  );

DROP POLICY IF EXISTS "cr_ai_questions_select_own_or_cr" ON public.cr_ai_questions;
CREATE POLICY "cr_ai_questions_select_own_or_cr"
  ON public.cr_ai_questions FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (user_id = auth.uid() OR public.is_kakshanayaka())
  );

DROP POLICY IF EXISTS "cr_ai_questions_update_own_read_or_cr" ON public.cr_ai_questions;
CREATE POLICY "cr_ai_questions_update_own_read_or_cr"
  ON public.cr_ai_questions FOR UPDATE TO authenticated
  USING (
    public.is_approved_user()
    AND (user_id = auth.uid() OR public.is_kakshanayaka())
  )
  WITH CHECK (
    public.is_approved_user()
    AND (user_id = auth.uid() OR public.is_kakshanayaka())
  );

CREATE OR REPLACE FUNCTION public.protect_cr_ai_question_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_kakshanayaka() THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.question IS DISTINCT FROM OLD.question
     OR NEW.ai_answer IS DISTINCT FROM OLD.ai_answer
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.cr_reply IS DISTINCT FROM OLD.cr_reply
     OR NEW.replied_by IS DISTINCT FROM OLD.replied_by
     OR NEW.replied_at IS DISTINCT FROM OLD.replied_at THEN
    RAISE EXCEPTION 'Only Kakṣānāyakaḥ (CR) can reply to or modify CR AI questions.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_cr_ai_question_fields ON public.cr_ai_questions;
CREATE TRIGGER trg_protect_cr_ai_question_fields
  BEFORE UPDATE ON public.cr_ai_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_cr_ai_question_fields();

-- Atomic server-side quota enforcement RPC (called by Edge Function via service_role)
CREATE OR REPLACE FUNCTION public.consume_cr_ai_quota(
  p_user_id UUID,
  p_daily_limit SMALLINT DEFAULT 3
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::DATE;
  v_blocked BOOLEAN := FALSE;
  v_count SMALLINT := 0;
BEGIN
  SELECT COALESCE(cr_ai_blocked, FALSE)
    INTO v_blocked
    FROM public.profiles
   WHERE id = p_user_id;

  IF v_blocked THEN
    RETURN jsonb_build_object(
      'allowed', FALSE,
      'reason', 'blocked',
      'used', 0,
      'remaining', 0,
      'date_ist', v_today
    );
  END IF;

  INSERT INTO public.cr_ai_usage (user_id, usage_date_ist, question_count, updated_at)
  VALUES (p_user_id, v_today, 0, NOW())
  ON CONFLICT (user_id, usage_date_ist) DO NOTHING;

  UPDATE public.cr_ai_usage
     SET question_count = question_count + 1,
         updated_at = NOW()
   WHERE user_id = p_user_id
     AND usage_date_ist = v_today
     AND question_count < p_daily_limit
  RETURNING question_count INTO v_count;

  IF NOT FOUND THEN
    SELECT question_count INTO v_count
      FROM public.cr_ai_usage
     WHERE user_id = p_user_id
       AND usage_date_ist = v_today;

    RETURN jsonb_build_object(
      'allowed', FALSE,
      'reason', 'quota_exceeded',
      'used', COALESCE(v_count, p_daily_limit),
      'remaining', 0,
      'date_ist', v_today
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'used', v_count,
    'remaining', GREATEST(0, p_daily_limit - v_count),
    'date_ist', v_today
  );
END;
$$;

-- Restrict atomic quota RPC to service_role only (Edge Function)
REVOKE ALL ON FUNCTION public.consume_cr_ai_quota(UUID, SMALLINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_cr_ai_quota(UUID, SMALLINT) TO service_role;

-- ----------------------------------------------------------------------------
-- END OF MIGRATION
-- Note: poll_options, poll_votes, and any election tables are UNTOUCHED.
-- ----------------------------------------------------------------------------
