-- Reels media & YouTube ID constraints for Kakshagram (yrknovmasbfnvbtklvlq)
-- Note: public.reels.youtube_id is ALREADY nullable in production (is_nullable = 'YES'),
-- so ALTER COLUMN youtube_id DROP NOT NULL is not required.

BEGIN;

-- Require either a non-blank youtube_id OR a non-blank image_url (no empty ghost reels)
ALTER TABLE public.reels
  DROP CONSTRAINT IF EXISTS chk_reels_has_media;

ALTER TABLE public.reels
  ADD CONSTRAINT chk_reels_has_media CHECK (
    (youtube_id IS NOT NULL AND btrim(youtube_id) <> '')
    OR (image_url IS NOT NULL AND btrim(image_url) <> '')
  );

-- Tighten chk_youtube_id_valid: disallow '' so blank stays strictly NULL (matching JS)
ALTER TABLE public.reels
  DROP CONSTRAINT IF EXISTS chk_youtube_id_valid;

ALTER TABLE public.reels
  ADD CONSTRAINT chk_youtube_id_valid CHECK (
    youtube_id IS NULL OR youtube_id ~ '^[A-Za-z0-9_-]{11}$'
  );

COMMIT;
