/**
 * Kakshagram Phase 3 — CR AI Frontend Client & Kakṣānāyakaḥ Moderation Panel
 * - Calls Supabase Edge Function `cr-ai` (zero API keys in client JS!)
 * - Shows atomic daily quota remaining (3 / day IST)
 * - Marks CR replies read immediately on open (clears red badge on CR AI & More)
 * - Kakṣānāyakaḥ panel: reply to forwarded questions, block/unblock users from CR AI,
 *   and view/solve Report a problem tickets.
 */

import {
  SUPABASE_URL,
  appState,
  escapeHtml,
  formatTimeAgo,
  isLevel3Unlocked,
  openModal,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { refreshUnreadBadges } from './v2_features.js';

let crAiBound = false;

async function fetchCrAiQuotaAndHistory() {
  if (!supabase || !appState.profile) return { remaining: 3, rows: [] };
  const uid = appState.profile.id;
  const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

  const [usageRes, qRes] = await Promise.all([
    supabase
      .from('cr_ai_usage')
      .select('question_count')
      .eq('user_id', uid)
      .eq('usage_date_ist', istToday)
      .maybeSingle(),
    supabase
      .from('cr_ai_questions')
      .select('*')
      .eq('user_id', uid)
      .order('created_at', { ascending: true })
      .limit(40)
  ]);

  const used = usageRes.error ? 0 : (usageRes.data?.question_count || 0);
  const remaining = Math.max(0, 3 - used);
  const rows = qRes.error ? [] : (qRes.data || []);
  return { remaining, rows };
}

function renderCrAiMessages(rows, remaining) {
  const box = document.getElementById('cr-ai-messages');
  const pill = document.getElementById('cr-ai-quota-pill');
  const input = document.getElementById('cr-ai-input');
  const sendBtn = document.getElementById('btn-cr-ai-send');

  if (pill) pill.textContent = `${remaining} / 3 left today`;
  if (input && sendBtn) {
    const blocked = Boolean(appState.profile?.cr_ai_blocked);
    input.disabled = blocked || remaining <= 0;
    sendBtn.disabled = blocked || remaining <= 0;
    if (blocked) input.placeholder = 'Paused by Kakṣānāyakaḥ';
    else if (remaining <= 0) input.placeholder = 'Daily limit reached (resets 12 AM IST)';
    else input.placeholder = 'Ask about notices, deadlines, timetable, faculty...';
  }

  if (!box) return;
  if (!rows.length) {
    box.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">Ask CR AI</div>
        <p>Ask about active/archived notices, deadlines, timetable, active notes, documents, or faculty.</p>
      </div>
    `;
    return;
  }

  box.innerHTML = rows
    .map((r) => {
      const statusBadge =
        r.status === 'forwarded'
          ? `<span class="pill-badge pill-deadline" style="margin-top:4px;display:inline-flex;">Forwarded to Kakṣānāyakaḥ</span>`
          : r.status === 'replied'
          ? `<span class="pill-badge pill-cat-Feedback" style="margin-top:4px;display:inline-flex;">Replied by Kakṣānāyakaḥ</span>`
          : '';
      return `
        <div style="display:flex;flex-direction:column;gap:6px;">
          <div class="dm-bubble-v2 is-mine">${escapeHtml(r.question)}</div>
          <div class="dm-bubble-v2 is-theirs">
            <div>${escapeHtml(r.ai_answer || '')}</div>
            ${statusBadge}
            ${
              r.cr_reply
                ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--kg-border);"><strong>Kakṣānāyakaḥ:</strong> ${escapeHtml(r.cr_reply)}</div>`
                : ''
            }
            <div style="font-size:10px;opacity:0.65;margin-top:4px;">${escapeHtml(formatTimeAgo(r.created_at))}</div>
          </div>
        </div>
      `;
    })
    .join('');

  box.scrollTop = box.scrollHeight;
}

function bindCrAiForm() {
  if (crAiBound) return;
  crAiBound = true;

  document.getElementById('form-cr-ai')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile) return;
    const input = document.getElementById('cr-ai-input');
    const question = (input?.value || '').trim();
    if (question.length < 2) return;

    setLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken) throw new Error('Please sign in again.');

      const res = await fetch(`${SUPABASE_URL}/functions/v1/cr-ai`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({ question })
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload?.error || 'CR AI could not process your question.');
      }

      if (input) input.value = '';
      const { remaining, rows } = await fetchCrAiQuotaAndHistory();
      renderCrAiMessages(rows, remaining);
      if (payload.forwarded) {
        showToast('Forwarded to Kakṣānāyakaḥ!', 'info');
      }
    } catch (err) {
      showToast(err.message || 'CR AI unavailable. Deploy Edge Function first.', 'error');
    } finally {
      setLoading(false);
    }
  });
}

export async function openCrAiModal() {
  bindCrAiForm();
  openModal('modal-cr-ai');
  const box = document.getElementById('cr-ai-messages');
  if (box) box.innerHTML = `<div class="muted-text" style="padding:16px;">Loading CR AI...</div>`;

  try {
    // Clear unread reply badge immediately when opening CR AI
    if (supabase && appState.profile) {
      await supabase
        .from('cr_ai_questions')
        .update({ reply_is_read: true })
        .eq('user_id', appState.profile.id)
        .eq('status', 'replied')
        .eq('reply_is_read', false);
      refreshUnreadBadges();
    }
    const { remaining, rows } = await fetchCrAiQuotaAndHistory();
    renderCrAiMessages(rows, remaining);
  } catch (err) {
    if (box) box.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message || 'Run kakshagram_v2.sql migration first.')}</p></div>`;
  }
}

/* ==================== KAKṢĀNĀYAKAḤ: FORWARDED AI + REPORTS ==================== */

export async function renderCrModerationQueues(containerEl) {
  if (!containerEl || !supabase || !isLevel3Unlocked()) return;

  const [aiRes, repRes] = await Promise.all([
    supabase
      .from('cr_ai_questions')
      .select('*')
      .eq('status', 'forwarded')
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('problem_reports')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40)
  ]);

  const forwarded = aiRes.error ? [] : (aiRes.data || []);
  const reports = repRes.error ? [] : (repRes.data || []);

  containerEl.innerHTML = `
    <div class="card-box stack-form" style="margin-top:10px;">
      <span class="filter-label" style="margin-bottom:0;">Forwarded CR AI Questions (${forwarded.length})</span>
      ${
        forwarded.length
          ? forwarded
              .map(
                (q) => `
              <div class="result-link-card" style="flex-direction:column;align-items:stretch;gap:8px;">
                <div>
                  <strong style="font-size:13px;">${escapeHtml(q.question)}</strong>
                  <div class="post-subline">${escapeHtml(formatTimeAgo(q.created_at))}</div>
                </div>
                <div class="form-row">
                  <input type="text" data-crai-reply-input="${q.id}" placeholder="Type official reply..." />
                  <button type="button" class="btn btn-primary btn-xs" data-crai-reply-send="${q.id}">Send Reply</button>
                </div>
              </div>`
              )
              .join('')
          : `<div class="muted-text" style="font-size:12px;">No forwarded CR AI questions.</div>`
      }
    </div>

    <div class="card-box stack-form" style="margin-top:10px;">
      <span class="filter-label" style="margin-bottom:0;">Report a Problem Tickets (${reports.length})</span>
      ${
        reports.length
          ? reports
              .map(
                (r) => `
              <div class="result-link-card">
                <div class="result-link-main">
                  <div class="result-link-title">${escapeHtml(r.body)}</div>
                  <div class="post-subline">${escapeHtml(formatTimeAgo(r.created_at))} · ${r.status === 'solved' ? 'Solved' : 'Open'}</div>
                </div>
                <button type="button" class="btn ${r.status === 'solved' ? 'btn-secondary' : 'btn-success'} btn-xs" data-toggle-report="${r.id}" data-next-status="${r.status === 'solved' ? 'open' : 'solved'}">
                  ${r.status === 'solved' ? 'Reopen' : 'Mark Solved'}
                </button>
              </div>`
              )
              .join('')
          : `<div class="muted-text" style="font-size:12px;">No problem reports submitted.</div>`
      }
    </div>
  `;

  containerEl.querySelectorAll('[data-crai-reply-send]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.craiReplySend);
      const inp = containerEl.querySelector(`[data-crai-reply-input="${id}"]`);
      const reply = (inp?.value || '').trim();
      if (!reply) return;
      setLoading(true);
      try {
        const { error } = await supabase
          .from('cr_ai_questions')
          .update({
            status: 'replied',
            cr_reply: reply,
            replied_by: appState.profile.id,
            replied_at: new Date().toISOString(),
            reply_is_read: false
          })
          .eq('id', id);
        if (error) throw error;
        showToast('Reply sent! Student will see a red badge.', 'success');
        await renderCrModerationQueues(containerEl);
      } catch (err) {
        showToast(err.message || 'Could not send reply.', 'error');
      } finally {
        setLoading(false);
      }
    });
  });

  containerEl.querySelectorAll('[data-toggle-report]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.toggleReport);
      const nextStatus = btn.dataset.nextStatus;
      setLoading(true);
      try {
        const { error } = await supabase
          .from('problem_reports')
          .update({
            status: nextStatus,
            resolved_by: nextStatus === 'solved' ? appState.profile.id : null,
            resolved_at: nextStatus === 'solved' ? new Date().toISOString() : null
          })
          .eq('id', id);
        if (error) throw error;
        showToast(nextStatus === 'solved' ? 'Marked Solved.' : 'Reopened.', 'success');
        await renderCrModerationQueues(containerEl);
      } catch (err) {
        showToast(err.message || 'Could not update report.', 'error');
      } finally {
        setLoading(false);
      }
    });
  });
}
