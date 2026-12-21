// ============================================================================
// Kakshagram CR AI — Supabase Edge Function (Deno)
// ============================================================================
// Secrets required (set via CLI — NEVER put keys in frontend JS):
//   supabase secrets set GEMINI_API_KEY=your_key_here
// Deploy:
//   supabase functions deploy cr-ai
//
// STRICT ALLOWLIST ONLY:
//   1. public.posts (active & archived, tagged [ACTIVE] / [AUTO-ARCHIVED] /
//      [MANUALLY-ARCHIVED] + created_at; filtered by user role & batch_id)
//   2. public.cr_ai_documents (Timeline, Exam, Results, Formats, Study)
//   3. public.timetable & active public.user_notes
//   4. public.faculty_directory (name, subject, cabin, official contact only)
//
// STRICT BLOCKLIST (NEVER queried):
//   dm_threads, dm_messages, tasks, problem_reports, poll_options, poll_votes,
//   student emails/mobiles/PRNs/addresses, hidden/nayakas_only/other-batch items.
// ============================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
  });
}

function getPostStatusTag(post: Record<string, unknown>, nowMs: number): string {
  if (post.is_manually_archived) return '[MANUALLY-ARCHIVED]';
  if (post.is_archived) return '[AUTO-ARCHIVED]';
  if (post.deadline_at && !post.keep_pinned_in_feed) {
    const dlMs = new Date(String(post.deadline_at)).getTime();
    if (!Number.isNaN(dlMs) && dlMs <= nowMs) return '[AUTO-ARCHIVED]';
  }
  return '[ACTIVE]';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const geminiApiKey = Deno.env.get('GEMINI_API_KEY') ?? '';

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Server Supabase configuration missing.' }, 500);
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return jsonResponse({ error: 'Unauthorized' }, 401);

  const adminClient = createClient(supabaseUrl, serviceRoleKey);

  // 1. Verify caller identity (no student PII forwarded to LLM)
  const { data: userData, error: userErr } = await adminClient.auth.getUser(token);
  if (userErr || !userData?.user) return jsonResponse({ error: 'Invalid session' }, 401);
  const userId = userData.user.id;

  const { data: profile } = await adminClient
    .from('profiles')
    .select('id, role, batch_id, is_approved, cr_ai_blocked')
    .eq('id', userId)
    .maybeSingle();

  if (!profile || !profile.is_approved) {
    return jsonResponse({ error: 'Account not approved.' }, 403);
  }
  if (profile.cr_ai_blocked) {
    return jsonResponse({ error: 'Your access to CR AI has been paused by Kakṣānāyakaḥ.', blocked: true }, 403);
  }

  let body: { question?: string } = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }
  const question = String(body.question ?? '').trim().slice(0, 500);
  if (question.length < 2) return jsonResponse({ error: 'Question is too short.' }, 400);

  // 2. Atomic daily quota enforcement (3 questions/day IST)
  const { data: quota, error: quotaErr } = await adminClient.rpc('consume_cr_ai_quota', {
    p_user_id: userId,
    p_daily_limit: 3
  });
  if (quotaErr) return jsonResponse({ error: 'Quota check failed.' }, 500);
  if (!quota?.allowed) {
    const msg =
      quota?.reason === 'blocked'
        ? 'Your access to CR AI is currently blocked by Kakṣānāyakaḥ.'
        : 'Daily limit reached (3 / 3 questions used today IST). Resets at 12:00 AM IST.';
    return jsonResponse({ error: msg, quota }, 429);
  }

  const isNayaka = ['CR', 'ACR', 'BR'].includes(String(profile.role));
  const isCr = profile.role === 'CR';
  const myBatchId = profile.batch_id;
  const nowMs = Date.now();

  const canSeeVisibility = (vis: unknown) => {
    const v = String(vis ?? 'public');
    if (isCr) return true;
    if (v === 'nayakas_only') return isNayaka;
    return v === 'public';
  };

  // 3. Query STRICT ALLOWLIST tables ONLY
  const [batchesRes, postsRes, docsRes, ttRes, notesRes, facultyRes] = await Promise.all([
    adminClient.from('batches').select('id, batch_code'),
    adminClient
      .from('posts')
      .select('id, title, body, subject_tag, batch_id, deadline_at, is_archived, is_manually_archived, keep_pinned_in_feed, visibility, extracted_text, created_at')
      .eq('is_story', false)
      .order('created_at', { ascending: false })
      .limit(80),
    adminClient
      .from('cr_ai_documents')
      .select('category, title, url, extracted_text, visibility, semester, created_at')
      .order('created_at', { ascending: false })
      .limit(40),
    adminClient
      .from('timetable')
      .select('batch_id, day_of_week, time_slot, subject, room_no, entry_type, faculty_name')
      .limit(120),
    adminClient
      .from('user_notes')
      .select('body, created_at, expires_at')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(15),
    adminClient
      .from('faculty_directory')
      .select('name, subject, cabin, official_email, official_mobile, visibility')
      .limit(60)
  ]);

  const batchMap = new Map<number, string>();
  (batchesRes.data ?? []).forEach((b) => batchMap.set(b.id, b.batch_code));

  const allowedPosts = (postsRes.data ?? [])
    .filter((p) => {
      if (!canSeeVisibility(p.visibility)) return false;
      if (isNayaka) return true;
      const bCode = p.batch_id ? batchMap.get(p.batch_id) ?? '' : 'ALL';
      return !p.batch_id || p.batch_id === myBatchId || bCode === 'ALL';
    })
    .map((p) => {
      const tag = getPostStatusTag(p, nowMs);
      const bCode = p.batch_id ? batchMap.get(p.batch_id) ?? 'ALL' : 'ALL';
      const dateStr = p.created_at ? String(p.created_at).slice(0, 10) : '';
      const dlStr = p.deadline_at ? ` | Deadline: ${p.deadline_at}` : '';
      const ext = p.extracted_text ? `\n  Doc Extract: ${String(p.extracted_text).slice(0, 600)}` : '';
      return `${tag} [${bCode}] [#${p.subject_tag || 'General'}] ${p.title} (posted ${dateStr}${dlStr})\n  ${String(p.body || '').slice(0, 500)}${ext}`;
    });

  const allowedDocs = (docsRes.data ?? [])
    .filter((d) => canSeeVisibility(d.visibility))
    .map((d) => `[DOC:${d.category}] ${d.title}${d.extracted_text ? `: ${String(d.extracted_text).slice(0, 700)}` : ''}${d.url ? ` (${d.url})` : ''}`);

  const allowedTt = (ttRes.data ?? [])
    .filter((t) => isNayaka || !t.batch_id || t.batch_id === myBatchId)
    .map((t) => {
      const bCode = t.batch_id ? batchMap.get(t.batch_id) ?? 'ALL' : 'ALL';
      return `[${bCode}] ${t.day_of_week} ${t.time_slot} | ${t.subject}${t.entry_type ? ` (${t.entry_type})` : ''}${t.faculty_name ? ` - ${t.faculty_name}` : ''} | Room ${t.room_no}`;
    });

  const allowedNotes = (notesRes.data ?? []).map((n) => `[NOTE] ${n.body}`);

  const allowedFaculty = (facultyRes.data ?? [])
    .filter((f) => canSeeVisibility(f.visibility))
    .map((f) => `[FACULTY] ${f.name} — ${f.subject}${f.cabin ? ` | Cabin ${f.cabin}` : ''}${f.official_email ? ` | ${f.official_email}` : ''}${f.official_mobile ? ` | ${f.official_mobile}` : ''}`);

  const systemPrompt = `You are CR AI, the official class assistant for Kakshagram (VIT SY-C).
Answer ONLY using the verified context provided below.
Rules:
1. For current or upcoming queries, ALWAYS prioritize [ACTIVE] posts over [AUTO-ARCHIVED] or [MANUALLY-ARCHIVED].
2. Use archived posts ONLY when asked about past history OR when no [ACTIVE] entry exists, and explicitly mention that the information is from an archived post (include its posted date).
3. If the answer is NOT present in the provided context, reply with EXACTLY: "FORWARD_TO_CR" followed by a short 1-line summary of what needs CR clarification.
4. Keep answers concise, clear, and accurate. Do not invent deadlines or policies.
5. Never reveal or speculate on private student data, DMs, votes, or problem reports.`;

  const contextBlock = [
    '=== OFFICIAL POSTS ===',
    allowedPosts.join('\n') || '(none)',
    '',
    '=== DOCUMENTS ===',
    allowedDocs.join('\n') || '(none)',
    '',
    '=== TIMETABLE ===',
    allowedTt.join('\n') || '(none)',
    '',
    '=== ACTIVE NOTES ===',
    allowedNotes.join('\n') || '(none)',
    '',
    '=== FACULTY DIRECTORY ===',
    allowedFaculty.join('\n') || '(none)'
  ].join('\n');

  let aiText = '';
  let shouldForward = false;

  if (!geminiApiKey) {
    // Graceful fallback if secret not yet set
    shouldForward = true;
    aiText = 'I have forwarded your question to Kakṣānāyakaḥ for an official reply (CR AI LLM key is not configured yet).';
  } else {
    try {
      const llmRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: `${contextBlock}\n\nStudent Question: ${question}` }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 450 }
          })
        }
      );
      if (!llmRes.ok) {
        shouldForward = true;
        aiText = 'I could not verify that right now, so I forwarded your question to Kakṣānāyakaḥ.';
      } else {
        const llmData = await llmRes.json();
        const raw = llmData?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        if (!raw.trim() || raw.includes('FORWARD_TO_CR')) {
          shouldForward = true;
          aiText = 'I could not find an official answer for this yet, so I have forwarded your question to Kakṣānāyakaḥ. You will see a red badge when replied.';
        } else {
          aiText = raw.trim();
        }
      }
    } catch {
      shouldForward = true;
      aiText = 'I could not reach the assistant right now, so I have forwarded your question to Kakṣānāyakaḥ.';
    }
  }

  // 4. Persist Q&A record (forwarded items appear in Kakṣānāyakaḥ panel)
  const { data: savedRow } = await adminClient
    .from('cr_ai_questions')
    .insert({
      user_id: userId,
      question,
      ai_answer: aiText,
      status: shouldForward ? 'forwarded' : 'answered',
      reply_is_read: true
    })
    .select('*')
    .single();

  return jsonResponse({
    ok: true,
    forwarded: shouldForward,
    answer: aiText,
    quota,
    record: savedRow ?? null
  });
});
