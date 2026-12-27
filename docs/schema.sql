-- ============================================================================
-- Kakshagram — Normalized PostgreSQL Schema & RLS Policies (Supabase)
-- ============================================================================
-- Run this script in the Supabase SQL Editor (Project -> SQL Editor -> New Query).
-- It creates 6 normalized tables (3NF), constraints, indexes, a reporting view,
-- helper security-definer functions, seed batches, and strict Row-Level Security.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. TABLES
-- ----------------------------------------------------------------------------

-- 1.1 Batches lookup table (B1, B2, B3, and ALL for class-wide notices)
CREATE TABLE IF NOT EXISTS public.batches (
  id SERIAL PRIMARY KEY,
  batch_code VARCHAR(10) UNIQUE NOT NULL
);

-- Seed standard batches
INSERT INTO public.batches (batch_code)
VALUES ('B1'), ('B2'), ('B3'), ('ALL')
ON CONFLICT (batch_code) DO NOTHING;

-- 1.2 Student & Authority Profiles (1:1 with auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email VARCHAR(255) UNIQUE NOT NULL
    CONSTRAINT chk_vit_email CHECK (LOWER(email) LIKE '%@vit.edu'),
  full_name VARCHAR(120) NOT NULL
    CONSTRAINT chk_full_name_nonempty CHECK (LENGTH(TRIM(full_name)) >= 2),
  prn VARCHAR(32) UNIQUE NOT NULL
    CONSTRAINT chk_prn_nonempty CHECK (LENGTH(TRIM(prn)) >= 4),
  roll_no VARCHAR(32) NOT NULL
    CONSTRAINT chk_roll_nonempty CHECK (LENGTH(TRIM(roll_no)) >= 1),
  batch_id INTEGER NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  mobile VARCHAR(20) NOT NULL
    CONSTRAINT chk_mobile_nonempty CHECK (LENGTH(TRIM(mobile)) >= 10),
  role VARCHAR(10) NOT NULL DEFAULT 'student'
    CONSTRAINT chk_profile_role CHECK (role IN ('student', 'BR', 'ACR', 'CR')),
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Safe migration if profiles table already exists
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT FALSE;

-- 1.3 Posts & Stories (Notices, Posters, Deadlines, Drive Links, 24h Stories)
CREATE TABLE IF NOT EXISTS public.posts (
  id SERIAL PRIMARY KEY,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL
    CONSTRAINT chk_post_title_nonempty CHECK (LENGTH(TRIM(title)) >= 2),
  body TEXT NOT NULL
    CONSTRAINT chk_post_body_nonempty CHECK (LENGTH(TRIM(body)) >= 1),
  subject_tag VARCHAR(60) NOT NULL DEFAULT 'General',
  drive_url TEXT,
  image_url TEXT,
  cta_label VARCHAR(80),
  cta_url TEXT,
  deadline_at TIMESTAMPTZ,
  batch_id INTEGER NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  is_story BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  semester_label VARCHAR(40) NOT NULL DEFAULT 'SY-Sem4',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_story_expiry CHECK (
    (is_story = FALSE) OR (is_story = TRUE AND expires_at IS NOT NULL)
  )
);

-- Safe migrations if posts table already exists
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS cta_label VARCHAR(80);
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS cta_url TEXT;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS semester_label VARCHAR(40) NOT NULL DEFAULT 'SY-Sem4';

-- 1.4 Reels (Unlisted YouTube Shorts Academic Clips & Club Poster Ads)
CREATE TABLE IF NOT EXISTS public.reels (
  id SERIAL PRIMARY KEY,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL
    CONSTRAINT chk_reel_title_nonempty CHECK (LENGTH(TRIM(title)) >= 2),
  subject_tag VARCHAR(60) NOT NULL DEFAULT 'General',
  youtube_id VARCHAR(32)
    CONSTRAINT chk_youtube_id_valid CHECK (youtube_id IS NULL OR youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  item_type TEXT DEFAULT 'reel',
  image_url TEXT,
  description TEXT,
  whatsapp_url TEXT,
  external_url TEXT,
  cta_label TEXT,
  semester TEXT DEFAULT 'SY-Sem4',
  is_archived BOOLEAN DEFAULT FALSE,
  author_role_snapshot TEXT,
  is_anonymous_office BOOLEAN DEFAULT FALSE,
  custom_office_label TEXT,
  is_manually_archived BOOLEAN NOT NULL DEFAULT FALSE,
  archived_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  archived_by_name TEXT,
  archived_at TIMESTAMPTZ,
  visibility VARCHAR(20) NOT NULL DEFAULT 'public'
    CONSTRAINT chk_reels_visibility CHECK (visibility IN ('public', 'nayakas_only', 'hidden')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_reels_has_media CHECK (
    (youtube_id IS NOT NULL AND BTRIM(youtube_id) <> '')
    OR (image_url IS NOT NULL AND BTRIM(image_url) <> '')
  )
);

-- 1.5 Tasks (Inbox / Problem Box queries sent to CR, ACR, or BR)
CREATE TABLE IF NOT EXISTS public.tasks (
  id SERIAL PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_role VARCHAR(10) NOT NULL
    CONSTRAINT chk_task_target_role CHECK (target_role IN ('CR', 'ACR', 'BR')),
  batch_id INTEGER NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  problem_text TEXT NOT NULL
    CONSTRAINT chk_problem_nonempty CHECK (LENGTH(TRIM(problem_text)) >= 5),
  status VARCHAR(20) NOT NULL DEFAULT 'open'
    CONSTRAINT chk_task_status CHECK (status IN ('open', 'in_progress', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1.6 Timetable (Batch-wise weekly class schedule)
CREATE TABLE IF NOT EXISTS public.timetable (
  id SERIAL PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  day_of_week VARCHAR(15) NOT NULL
    CONSTRAINT chk_day_of_week CHECK (
      day_of_week IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')
    ),
  time_slot VARCHAR(40) NOT NULL,
  end_time TIME,
  subject VARCHAR(100) NOT NULL,
  room_no VARCHAR(30) NOT NULL
);

-- Safe migration if timetable table already exists
ALTER TABLE public.timetable ADD COLUMN IF NOT EXISTS end_time TIME;

-- ----------------------------------------------------------------------------
-- 2. INDEXES (Performance Optimization)
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_posts_subject_tag ON public.posts(subject_tag);
CREATE INDEX IF NOT EXISTS idx_posts_batch_id ON public.posts(batch_id);
CREATE INDEX IF NOT EXISTS idx_tasks_target_role_status ON public.tasks(target_role, status);

-- Additional supporting indexes for common feed & timetable queries
CREATE INDEX IF NOT EXISTS idx_posts_story_created ON public.posts(is_story, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_archived ON public.posts(is_archived, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_deadline_at ON public.posts(deadline_at) WHERE deadline_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_timetable_batch_day ON public.timetable(batch_id, day_of_week);

-- ----------------------------------------------------------------------------
-- 3. VIEW (DBMS Reporting View)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.open_tasks_dashboard
WITH (security_invoker = true) AS
SELECT
  t.id AS task_id,
  t.target_role,
  t.status,
  t.problem_text,
  t.created_at,
  b.id AS batch_id,
  b.batch_code,
  p.id AS student_id,
  p.full_name AS student_name,
  p.prn AS student_prn,
  p.roll_no AS student_roll_no,
  p.email AS student_email
FROM public.tasks t
JOIN public.profiles p ON p.id = t.student_id
JOIN public.batches b ON b.id = t.batch_id
WHERE t.status IN ('open', 'in_progress')
ORDER BY
  CASE t.status WHEN 'open' THEN 1 ELSE 2 END,
  t.created_at DESC;

-- ----------------------------------------------------------------------------
-- 4. RLS HELPER FUNCTIONS (SECURITY DEFINER to prevent policy recursion)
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

CREATE OR REPLACE FUNCTION public.is_user_blocked()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT is_blocked FROM public.profiles WHERE id = auth.uid() LIMIT 1),
    FALSE
  );
$$;

-- ----------------------------------------------------------------------------
-- 5. ROW-LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------

ALTER TABLE public.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetable ENABLE ROW LEVEL SECURITY;

-- 5.1 batches: readable by authenticated users (needed during onboarding)
DROP POLICY IF EXISTS "batches_select_authenticated" ON public.batches;
CREATE POLICY "batches_select_authenticated"
  ON public.batches
  FOR SELECT
  TO authenticated
  USING (TRUE);

-- 5.2 profiles
DROP POLICY IF EXISTS "profiles_select_self_or_approved" ON public.profiles;
CREATE POLICY "profiles_select_self_or_approved"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = id
    OR public.is_approved_user()
  );

DROP POLICY IF EXISTS "profiles_insert_own_unapproved_student" ON public.profiles;
CREATE POLICY "profiles_insert_own_unapproved_student"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = id
    AND role = 'student'
    AND is_approved = FALSE
    AND LOWER(email) LIKE '%@vit.edu'
  );

DROP POLICY IF EXISTS "profiles_update_cr_only" ON public.profiles;
CREATE POLICY "profiles_update_cr_only"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (public.get_my_role() = 'CR')
  WITH CHECK (public.get_my_role() = 'CR');

DROP POLICY IF EXISTS "profiles_update_own_avatar" ON public.profiles;
CREATE POLICY "profiles_update_own_avatar"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = id
    AND public.is_approved_user()
  )
  WITH CHECK (
    auth.uid() = id
    AND public.is_approved_user()
  );

DROP POLICY IF EXISTS "profiles_update_acr_block" ON public.profiles;
CREATE POLICY "profiles_update_acr_block"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (
    public.get_my_role() = 'ACR'
    AND role = 'student'
  )
  WITH CHECK (
    public.get_my_role() = 'ACR'
    AND role = 'student'
  );

-- Prevent non-CR users from modifying protected profile fields
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Allow Supabase SQL Editor / service role (auth.uid() IS NULL) and CR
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
     OR NEW.is_approved IS DISTINCT FROM OLD.is_approved THEN
    RAISE EXCEPTION 'Only CR can modify protected profile fields.';
  END IF;

  -- Only CR and ACR can change is_blocked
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

DROP POLICY IF EXISTS "profiles_delete_cr_only" ON public.profiles;
CREATE POLICY "profiles_delete_cr_only"
  ON public.profiles
  FOR DELETE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    AND id <> auth.uid()
  );

-- 5.3 posts (notices & stories)
DROP POLICY IF EXISTS "posts_select_approved" ON public.posts;
CREATE POLICY "posts_select_approved"
  ON public.posts
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "posts_insert_authorities" ON public.posts;
CREATE POLICY "posts_insert_authorities"
  ON public.posts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_my_role() IN ('CR', 'ACR', 'BR')
    AND author_id = auth.uid()
  );

DROP POLICY IF EXISTS "posts_update_authorities" ON public.posts;
CREATE POLICY "posts_update_authorities"
  ON public.posts
  FOR UPDATE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  )
  WITH CHECK (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  );

DROP POLICY IF EXISTS "posts_delete_authorities" ON public.posts;
CREATE POLICY "posts_delete_authorities"
  ON public.posts
  FOR DELETE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  );

-- 5.4 reels
DROP POLICY IF EXISTS "reels_select_approved" ON public.reels;
CREATE POLICY "reels_select_approved"
  ON public.reels
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "reels_insert_authorities" ON public.reels;
CREATE POLICY "reels_insert_authorities"
  ON public.reels
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_my_role() IN ('CR', 'ACR', 'BR')
    AND author_id = auth.uid()
  );

DROP POLICY IF EXISTS "reels_update_authorities" ON public.reels;
CREATE POLICY "reels_update_authorities"
  ON public.reels
  FOR UPDATE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  )
  WITH CHECK (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  );

DROP POLICY IF EXISTS "reels_delete_authorities" ON public.reels;
CREATE POLICY "reels_delete_authorities"
  ON public.reels
  FOR DELETE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND author_id = auth.uid())
  );

-- 5.5 tasks (Inbox / Problem Box)
DROP POLICY IF EXISTS "tasks_select_owner_or_target_authority" ON public.tasks;
CREATE POLICY "tasks_select_owner_or_target_authority"
  ON public.tasks
  FOR SELECT
  TO authenticated
  USING (
    public.is_approved_user()
    AND (
      student_id = auth.uid()
      OR public.get_my_role() = 'CR'
      OR (public.get_my_role() = 'ACR' AND target_role = 'ACR')
      OR (
        public.get_my_role() = 'BR'
        AND target_role = 'BR'
        AND batch_id = public.get_my_batch_id()
      )
    )
  );

DROP POLICY IF EXISTS "tasks_insert_approved_student" ON public.tasks;
CREATE POLICY "tasks_insert_approved_student"
  ON public.tasks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND student_id = auth.uid()
    AND status = 'open'
  );

DROP POLICY IF EXISTS "tasks_update_target_authority" ON public.tasks;
CREATE POLICY "tasks_update_target_authority"
  ON public.tasks
  FOR UPDATE
  TO authenticated
  USING (
    public.is_approved_user()
    AND (
      public.get_my_role() = 'CR'
      OR (public.get_my_role() = 'ACR' AND target_role = 'ACR')
      OR (
        public.get_my_role() = 'BR'
        AND target_role = 'BR'
        AND batch_id = public.get_my_batch_id()
      )
    )
  )
  WITH CHECK (
    public.is_approved_user()
    AND (
      public.get_my_role() = 'CR'
      OR (public.get_my_role() = 'ACR' AND target_role = 'ACR')
      OR (
        public.get_my_role() = 'BR'
        AND target_role = 'BR'
        AND batch_id = public.get_my_batch_id()
      )
    )
  );

-- 5.6 timetable
DROP POLICY IF EXISTS "timetable_select_approved" ON public.timetable;
CREATE POLICY "timetable_select_approved"
  ON public.timetable
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "timetable_insert_cr_only" ON public.timetable;
CREATE POLICY "timetable_insert_cr_only"
  ON public.timetable
  FOR INSERT
  TO authenticated
  WITH CHECK (public.get_my_role() = 'CR');

DROP POLICY IF EXISTS "timetable_update_cr_only" ON public.timetable;
CREATE POLICY "timetable_update_cr_only"
  ON public.timetable
  FOR UPDATE
  TO authenticated
  USING (public.get_my_role() = 'CR')
  WITH CHECK (public.get_my_role() = 'CR');

DROP POLICY IF EXISTS "timetable_delete_cr_only" ON public.timetable;
CREATE POLICY "timetable_delete_cr_only"
  ON public.timetable
  FOR DELETE
  TO authenticated
  USING (public.get_my_role() = 'CR');

-- ----------------------------------------------------------------------------
-- 6. CR POWER SUITE TABLES (Polls & Compliance Trackers)
-- ----------------------------------------------------------------------------

-- 6.1 Poll Options attached to a Notice Post
CREATE TABLE IF NOT EXISTS public.poll_options (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  option_text VARCHAR(120) NOT NULL
    CONSTRAINT chk_poll_option_nonempty CHECK (LENGTH(TRIM(option_text)) >= 1),
  sort_order SMALLINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_poll_options_post_id ON public.poll_options(post_id);

-- 6.2 Poll Votes (1 active vote per approved student per post)
CREATE TABLE IF NOT EXISTS public.poll_votes (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  option_id INTEGER NOT NULL REFERENCES public.poll_options(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_poll_vote_per_user UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_poll_votes_post_id ON public.poll_votes(post_id);
CREATE INDEX IF NOT EXISTS idx_poll_votes_option_id ON public.poll_votes(option_id);

-- 6.3 CR Compliance & Submission Trackers
CREATE TABLE IF NOT EXISTS public.cr_tasks (
  id SERIAL PRIMARY KEY,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL
    CONSTRAINT chk_cr_task_title_nonempty CHECK (LENGTH(TRIM(title)) >= 2),
  category VARCHAR(30) NOT NULL DEFAULT 'Form'
    CONSTRAINT chk_cr_task_category CHECK (category IN ('Feedback', 'Defaulter', 'Form', 'Submission')),
  form_url TEXT,
  batch_id INTEGER NOT NULL REFERENCES public.batches(id) ON DELETE RESTRICT,
  deadline_at TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  semester_label VARCHAR(40) NOT NULL DEFAULT 'SY-Sem4',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.cr_tasks ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.cr_tasks ADD COLUMN IF NOT EXISTS semester_label VARCHAR(40) NOT NULL DEFAULT 'SY-Sem4';

CREATE INDEX IF NOT EXISTS idx_cr_tasks_batch_deadline ON public.cr_tasks(batch_id, deadline_at);
CREATE INDEX IF NOT EXISTS idx_cr_tasks_archived ON public.cr_tasks(is_archived, created_at DESC);

-- 6.4 Student Tracker Completions
CREATE TABLE IF NOT EXISTS public.task_completions (
  id SERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES public.cr_tasks(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_task_completion_per_user UNIQUE (task_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_task_completions_task_id ON public.task_completions(task_id);

-- RLS for CR Power Suite tables
ALTER TABLE public.poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cr_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_completions ENABLE ROW LEVEL SECURITY;

-- poll_options policies
DROP POLICY IF EXISTS "poll_options_select_approved" ON public.poll_options;
CREATE POLICY "poll_options_select_approved"
  ON public.poll_options
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "poll_options_write_authorities" ON public.poll_options;
CREATE POLICY "poll_options_write_authorities"
  ON public.poll_options
  FOR ALL
  TO authenticated
  USING (public.get_my_role() IN ('CR', 'ACR', 'BR'))
  WITH CHECK (public.get_my_role() IN ('CR', 'ACR', 'BR'));

-- poll_votes policies
DROP POLICY IF EXISTS "poll_votes_select_approved" ON public.poll_votes;
CREATE POLICY "poll_votes_select_approved"
  ON public.poll_votes
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "poll_votes_insert_own" ON public.poll_votes;
CREATE POLICY "poll_votes_insert_own"
  ON public.poll_votes
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "poll_votes_update_own" ON public.poll_votes;
CREATE POLICY "poll_votes_update_own"
  ON public.poll_votes
  FOR UPDATE
  TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid())
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "poll_votes_delete_own" ON public.poll_votes;
CREATE POLICY "poll_votes_delete_own"
  ON public.poll_votes
  FOR DELETE
  TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

-- cr_tasks policies
DROP POLICY IF EXISTS "cr_tasks_select_approved" ON public.cr_tasks;
CREATE POLICY "cr_tasks_select_approved"
  ON public.cr_tasks
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "cr_tasks_insert_authorities" ON public.cr_tasks;
CREATE POLICY "cr_tasks_insert_authorities"
  ON public.cr_tasks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.get_my_role() IN ('CR', 'ACR', 'BR')
    AND created_by = auth.uid()
  );

DROP POLICY IF EXISTS "cr_tasks_update_authorities" ON public.cr_tasks;
CREATE POLICY "cr_tasks_update_authorities"
  ON public.cr_tasks
  FOR UPDATE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND created_by = auth.uid())
  )
  WITH CHECK (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND created_by = auth.uid())
  );

DROP POLICY IF EXISTS "cr_tasks_delete_authorities" ON public.cr_tasks;
CREATE POLICY "cr_tasks_delete_authorities"
  ON public.cr_tasks
  FOR DELETE
  TO authenticated
  USING (
    public.get_my_role() = 'CR'
    OR (public.get_my_role() IN ('ACR', 'BR') AND created_by = auth.uid())
  );

-- task_completions policies
DROP POLICY IF EXISTS "task_completions_select_approved" ON public.task_completions;
CREATE POLICY "task_completions_select_approved"
  ON public.task_completions
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "task_completions_insert_own" ON public.task_completions;
CREATE POLICY "task_completions_insert_own"
  ON public.task_completions
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "task_completions_delete_own" ON public.task_completions;
CREATE POLICY "task_completions_delete_own"
  ON public.task_completions
  FOR DELETE
  TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 7. INSTAGRAM INTERACTIONS, MODERATION & SEMESTER ARCHIVING
-- ----------------------------------------------------------------------------

-- 7.1 Post Likes
CREATE TABLE IF NOT EXISTS public.post_likes (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_post_like_per_user UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_post_likes_post_id ON public.post_likes(post_id);

-- 7.2 Post Comments
CREATE TABLE IF NOT EXISTS public.post_comments (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL
    CONSTRAINT chk_comment_nonempty CHECK (LENGTH(TRIM(body)) >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_post_comments_post_id ON public.post_comments(post_id, created_at ASC);

-- 7.3 Post Acknowledgements ("Seen / Got It")
CREATE TABLE IF NOT EXISTS public.post_acknowledgements (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_post_ack_per_user UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_post_acks_post_id ON public.post_acknowledgements(post_id);

-- 7.4 Saved / Bookmarked Posts
CREATE TABLE IF NOT EXISTS public.saved_posts (
  id SERIAL PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_saved_post_per_user UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_posts_user_id ON public.saved_posts(user_id, created_at DESC);

-- 7.5 App Settings (Active Semester Label)
CREATE TABLE IF NOT EXISTS public.app_settings (
  key VARCHAR(60) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.app_settings (key, value)
VALUES ('active_semester', 'SY-Sem4')
ON CONFLICT (key) DO NOTHING;

-- RLS for Interactions & Settings
ALTER TABLE public.post_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

-- post_likes
DROP POLICY IF EXISTS "post_likes_select_approved" ON public.post_likes;
CREATE POLICY "post_likes_select_approved"
  ON public.post_likes FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "post_likes_insert_own" ON public.post_likes;
CREATE POLICY "post_likes_insert_own"
  ON public.post_likes FOR INSERT TO authenticated
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "post_likes_delete_own" ON public.post_likes;
CREATE POLICY "post_likes_delete_own"
  ON public.post_likes FOR DELETE TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

-- post_comments
DROP POLICY IF EXISTS "post_comments_select_approved" ON public.post_comments;
CREATE POLICY "post_comments_select_approved"
  ON public.post_comments FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "post_comments_insert_unblocked" ON public.post_comments;
CREATE POLICY "post_comments_insert_unblocked"
  ON public.post_comments FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND user_id = auth.uid()
    AND NOT public.is_user_blocked()
  );

DROP POLICY IF EXISTS "post_comments_delete_mod_or_owner" ON public.post_comments;
CREATE POLICY "post_comments_delete_mod_or_owner"
  ON public.post_comments FOR DELETE TO authenticated
  USING (
    public.get_my_role() IN ('CR', 'ACR', 'BR')
    OR (public.is_approved_user() AND user_id = auth.uid())
  );

-- post_acknowledgements
DROP POLICY IF EXISTS "post_acks_select_approved" ON public.post_acknowledgements;
CREATE POLICY "post_acks_select_approved"
  ON public.post_acknowledgements FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "post_acks_insert_own" ON public.post_acknowledgements;
CREATE POLICY "post_acks_insert_own"
  ON public.post_acknowledgements FOR INSERT TO authenticated
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "post_acks_delete_own" ON public.post_acknowledgements;
CREATE POLICY "post_acks_delete_own"
  ON public.post_acknowledgements FOR DELETE TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

-- saved_posts
DROP POLICY IF EXISTS "saved_posts_select_own" ON public.saved_posts;
CREATE POLICY "saved_posts_select_own"
  ON public.saved_posts FOR SELECT TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "saved_posts_insert_own" ON public.saved_posts;
CREATE POLICY "saved_posts_insert_own"
  ON public.saved_posts FOR INSERT TO authenticated
  WITH CHECK (public.is_approved_user() AND user_id = auth.uid());

DROP POLICY IF EXISTS "saved_posts_delete_own" ON public.saved_posts;
CREATE POLICY "saved_posts_delete_own"
  ON public.saved_posts FOR DELETE TO authenticated
  USING (public.is_approved_user() AND user_id = auth.uid());

-- app_settings
DROP POLICY IF EXISTS "app_settings_select_approved" ON public.app_settings;
CREATE POLICY "app_settings_select_approved"
  ON public.app_settings FOR SELECT TO authenticated
  USING (public.is_approved_user());

DROP POLICY IF EXISTS "app_settings_write_cr_only" ON public.app_settings;
CREATE POLICY "app_settings_write_cr_only"
  ON public.app_settings FOR ALL TO authenticated
  USING (public.get_my_role() = 'CR')
  WITH CHECK (public.get_my_role() = 'CR');

-- ============================================================================
-- BOOTSTRAP FIRST CR (Run manually after your CR signs up & submits onboarding):
-- UPDATE public.profiles
-- SET role = 'CR', is_approved = TRUE
-- WHERE email = 'your.cr.email@vit.edu';
-- ============================================================================
