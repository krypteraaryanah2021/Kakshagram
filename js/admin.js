import {
  appState,
  closeModal,
  escapeHtml,
  extractYouTubeId,
  formatCountdown,
  formatTimeAgo,
  isAuthorityRole,
  openModal,
  resolvePosterImageUrl,
  sanitizeExternalUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { loadHomeFeed, loadReelsFeed, loadSearchCatalog } from './feed.js';
import { loadTimetable } from './inbox.js';

let adminTabMode = 'pending'; // 'pending' | 'directory' | 'trackers'
let adminBatchFilter = 'ALL';
let cachedProfiles = [];
let cachedCrTasks = [];
let cachedTaskCompletions = [];
const ACTIVE_SEMESTER_STORAGE_KEY = 'active_semester';

function getActiveSemesterLabel() {
  try {
    return localStorage.getItem(ACTIVE_SEMESTER_STORAGE_KEY) || 'SY-Sem4';
  } catch {
    return 'SY-Sem4';
  }
}

function setActiveSemesterLabel(label) {
  try {
    localStorage.setItem(ACTIVE_SEMESTER_STORAGE_KEY, label);
  } catch {
    // Ignore storage quota errors
  }
}

let activeDashboardTask = null;
let dashboardTabMode = 'pending'; // 'pending' | 'completed'

/* ==================== CREATE / EDIT CONTENT MODAL ==================== */

function toLocalDatetimeInputValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function setCreateTypeUI(type) {
  document.getElementById('create-content-type').value = type;

  document.querySelectorAll('#create-type-tabs [data-create-type]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.createType === type);
  });

  const isReel = type === 'reel';
  const isPost = type === 'post';
  document.getElementById('create-batch-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-body-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-drive-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-image-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-cta-row')?.classList.toggle('hidden', isReel);
  document.getElementById('create-deadline-group')?.classList.toggle('hidden', !isPost);
  document.getElementById('create-poll-wrapper')?.classList.toggle('hidden', !isPost);
  document.getElementById('create-youtube-group')?.classList.toggle('hidden', !isReel);

  const bodyInput = document.getElementById('create-body');
  const ytInput = document.getElementById('create-youtube-input');
  if (bodyInput) bodyInput.required = !isReel;
  if (ytInput) ytInput.required = isReel;
}

function resetPollInputs() {
  const toggle = document.getElementById('create-poll-toggle');
  const box = document.getElementById('create-poll-options');
  if (toggle) toggle.checked = false;
  if (box) box.classList.add('hidden');
  [1, 2, 3, 4].forEach((n) => {
    const inp = document.getElementById(`create-poll-opt-${n}`);
    if (inp) inp.value = '';
  });
}

export function openCreateModal(type = 'post', existingItem = null) {
  if (!isAuthorityRole(appState.profile?.role)) {
    showToast('Only CR, ACR, or BR can publish content.', 'error');
    return;
  }

  const form = document.getElementById('form-create-content');
  form?.reset();
  resetPollInputs();

  const editIdInput = document.getElementById('create-edit-id');
  const titleHeading = document.getElementById('modal-create-title');
  const submitBtn = document.getElementById('btn-create-submit');
  const typeTabs = document.getElementById('create-type-tabs');

  if (existingItem) {
    const resolvedType = type === 'reel' ? 'reel' : existingItem.is_story ? 'story' : 'post';
    editIdInput.value = String(existingItem.id);
    if (titleHeading) titleHeading.textContent = `Edit ${resolvedType === 'reel' ? 'Reel' : resolvedType === 'story' ? 'Story' : 'Notice'}`;
    if (submitBtn) submitBtn.textContent = 'Save Changes';
    typeTabs?.classList.add('hidden');

    setCreateTypeUI(resolvedType);
    document.getElementById('create-title').value = existingItem.title || '';
    document.getElementById('create-subject').value = existingItem.subject_tag || '';

    if (resolvedType === 'reel') {
      document.getElementById('create-youtube-input').value = existingItem.youtube_id || '';
    } else {
      const batchCode = existingItem.batches?.batch_code || appState.batchesById[existingItem.batch_id] || 'ALL';
      document.getElementById('create-batch').value = batchCode;
      document.getElementById('create-body').value = existingItem.body || '';
      document.getElementById('create-drive-url').value = existingItem.drive_url || '';
      document.getElementById('create-image-url').value = existingItem.image_url || '';
      document.getElementById('create-cta-label').value = existingItem.cta_label || '';
      document.getElementById('create-cta-url').value = existingItem.cta_url || '';
      document.getElementById('create-deadline-at').value = toLocalDatetimeInputValue(existingItem.deadline_at);

      if (resolvedType === 'post' && Array.isArray(existingItem._pollOptions) && existingItem._pollOptions.length > 0) {
        const toggle = document.getElementById('create-poll-toggle');
        const box = document.getElementById('create-poll-options');
        if (toggle) toggle.checked = true;
        if (box) box.classList.remove('hidden');
        existingItem._pollOptions.slice(0, 4).forEach((opt, idx) => {
          const inp = document.getElementById(`create-poll-opt-${idx + 1}`);
          if (inp) inp.value = opt.option_text || '';
        });
      }
    }
  } else {
    editIdInput.value = '';
    if (titleHeading) titleHeading.textContent = 'Create Content';
    if (submitBtn) submitBtn.textContent = 'Publish';
    typeTabs?.classList.remove('hidden');

    setCreateTypeUI(type);
    const defaultBatch = appState.profile.role === 'BR'
      ? (appState.profile.batches?.batch_code || appState.batchesById[appState.profile.batch_id] || 'ALL')
      : 'ALL';
    document.getElementById('create-batch').value = defaultBatch;
  }

  openModal('modal-create');
}

async function handleCreateSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  const editId = document.getElementById('create-edit-id').value;
  const contentType = document.getElementById('create-content-type').value;
  const title = document.getElementById('create-title').value.trim();
  const subjectTag = document.getElementById('create-subject').value.trim() || 'General';

  setLoading(true);
  try {
    if (contentType === 'reel') {
      const rawYt = document.getElementById('create-youtube-input').value.trim();
      const youtubeId = extractYouTubeId(rawYt);
      if (!youtubeId) {
        showToast('Enter a valid YouTube Shorts URL or 11-character Video ID.', 'error');
        setLoading(false);
        return;
      }

      if (editId) {
        const { error } = await supabase
          .from('reels')
          .update({ title, subject_tag: subjectTag, youtube_id: youtubeId })
          .eq('id', Number(editId));
        if (error) throw error;
        showToast('Reel updated!', 'success');
      } else {
        const { error } = await supabase.from('reels').insert({
          author_id: appState.profile.id,
          title,
          subject_tag: subjectTag,
          youtube_id: youtubeId
        });
        if (error) throw error;
        showToast('Reel published!', 'success');
      }

      closeModal('modal-create');
      await loadReelsFeed();
      return;
    }

    // Notice Post or 24h Story
    const batchCode = document.getElementById('create-batch').value;
    const batchId = batchCode === 'ALL' ? null : (appState.batchesByCode[batchCode] ?? null);
    const body = document.getElementById('create-body').value.trim();
    const rawDrive = document.getElementById('create-drive-url').value.trim();
    const driveUrl = rawDrive ? sanitizeExternalUrl(rawDrive) : null;
    const rawImage = document.getElementById('create-image-url').value.trim();
    const imageUrl = rawImage ? resolvePosterImageUrl(rawImage) : null;
    const ctaLabel = document.getElementById('create-cta-label').value.trim() || null;
    const rawCtaUrl = document.getElementById('create-cta-url').value.trim();
    const ctaUrl = rawCtaUrl ? sanitizeExternalUrl(rawCtaUrl) : null;
    const rawDeadline = document.getElementById('create-deadline-at').value;
    const deadlineAt = (contentType === 'post' && rawDeadline) ? new Date(rawDeadline).toISOString() : null;

    if (rawDrive && !driveUrl) {
      showToast('Drive URL must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (rawImage && !imageUrl) {
      showToast('Poster Image Link must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (rawCtaUrl && !ctaUrl) {
      showToast('CTA Link must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (ctaLabel && !ctaUrl) {
      showToast('Please provide a CTA Link along with the CTA Label.', 'error');
      setLoading(false);
      return;
    }

    const pollEnabled = contentType === 'post' && Boolean(document.getElementById('create-poll-toggle')?.checked);
    const pollOptionTexts = pollEnabled
      ? [1, 2, 3, 4]
          .map((n) => (document.getElementById(`create-poll-opt-${n}`)?.value || '').trim())
          .filter(Boolean)
      : [];

    if (pollEnabled && pollOptionTexts.length < 2) {
      showToast('Please enter at least 2 poll options.', 'error');
      setLoading(false);
      return;
    }

    const isStory = contentType === 'story';
    const expiresAt = isStory ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;

    if (editId) {
      const postId = Number(editId);
      const { error } = await supabase
        .from('posts')
        .update({
          title,
          body,
          subject_tag: subjectTag,
          drive_url: driveUrl,
          image_url: imageUrl,
          cta_label: ctaLabel,
          cta_url: ctaUrl,
          deadline_at: deadlineAt,
          batch_id: batchId,
          poll_options: pollEnabled ? pollOptionTexts : null
        })
        .eq('id', postId);
      if (error) {
        console.error('Posts update error:', error.message, error.details);
        throw error;
      }

      if (contentType === 'post') {
        await syncPostPollOptions(postId, pollEnabled ? pollOptionTexts : []);
      }

      showToast('Updated successfully!', 'success');
    } else {
      const postPayload = {
        author_id: appState.profile.id,
        title,
        body,
        subject_tag: subjectTag,
        drive_url: driveUrl,
        image_url: imageUrl,
        cta_label: ctaLabel,
        cta_url: ctaUrl,
        deadline_at: deadlineAt,
        batch_id: batchId,
        is_story: isStory,
        expires_at: expiresAt,
        semester: getActiveSemesterLabel(),
        is_archived: false,
        poll_options: pollEnabled ? pollOptionTexts : null
      };

      const { data: insertedPost, error } = await insertPostWithFallback(postPayload);
      if (error) {
        console.error('Posts insert error:', error.message, error.details);
        throw error;
      }

      if (pollEnabled && insertedPost?.id) {
        const optionRows = pollOptionTexts.map((text, idx) => ({
          post_id: insertedPost.id,
          option_text: text,
          position: idx
        }));
        const { error: pollErr } = await supabase.from('poll_options').insert(optionRows);
        if (pollErr) {
          console.error('Poll options insert error:', pollErr.message, pollErr.details);
          throw pollErr;
        }
      }

      showToast(isStory ? '24h Story posted!' : 'Notice published!', 'success');
    }

    closeModal('modal-create');
    await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
  } catch (err) {
    console.error('Publish failed:', err.message, err.details);
    showToast(err.message || 'Failed to save content.', 'error');
  } finally {
    setLoading(false);
  }
}

async function insertPostWithFallback(payload) {
  let currentPayload = { ...payload };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await supabase
      .from('posts')
      .insert(currentPayload)
      .select('id')
      .single();

    if (!res.error) return res;

    console.error('Supabase posts insert error:', res.error.message, res.error.details);

    const missingColMatch = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
    if (missingColMatch && missingColMatch[1] && Object.prototype.hasOwnProperty.call(currentPayload, missingColMatch[1])) {
      delete currentPayload[missingColMatch[1]];
      continue;
    }
    return res;
  }
  return { data: null, error: new Error('Failed to insert post.') };
}

async function syncPostPollOptions(postId, optionTexts) {
  const { data: existing, error: fetchErr } = await supabase
    .from('poll_options')
    .select('*')
    .eq('post_id', postId)
    .order('position', { ascending: true })
    .order('id', { ascending: true });

  if (fetchErr) throw fetchErr;
  const oldRows = existing || [];

  if (!optionTexts.length) {
    if (oldRows.length) {
      const { error: delAllErr } = await supabase.from('poll_options').delete().eq('post_id', postId);
      if (delAllErr) throw delAllErr;
    }
    return;
  }

  for (let i = 0; i < optionTexts.length; i += 1) {
    if (oldRows[i]) {
      if (oldRows[i].option_text !== optionTexts[i] || oldRows[i].position !== i) {
        const { error: updErr } = await supabase
          .from('poll_options')
          .update({ option_text: optionTexts[i], position: i })
          .eq('id', oldRows[i].id);
        if (updErr) throw updErr;
      }
    } else {
      const { error: insErr } = await supabase.from('poll_options').insert({
        post_id: postId,
        option_text: optionTexts[i],
        position: i
      });
      if (insErr) throw insErr;
    }
  }

  if (oldRows.length > optionTexts.length) {
    const idsToRemove = oldRows.slice(optionTexts.length).map((r) => r.id);
    const { error: delErr } = await supabase.from('poll_options').delete().in('id', idsToRemove);
    if (delErr) throw delErr;
  }
}

/* ==================== ADMIN APPROVALS & DIRECTORY ==================== */

export async function refreshPendingApprovalBadge() {
  if (!supabase || !isAuthorityRole(appState.profile?.role)) return;

  try {
    const { count, error } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('is_approved', false);

    if (error) return;
    const dot = document.getElementById('admin-pending-dot');
    if (dot) {
      dot.classList.toggle('hidden', !count || count === 0);
    }
  } catch {
    // Non-fatal UI indicator
  }
}

function renderAdminList() {
  const listEl = document.getElementById('admin-list');
  const subtitleEl = document.getElementById('admin-subtitle');
  const trackerControls = document.getElementById('admin-trackers-controls');
  if (!listEl) return;

  const isCR = appState.profile?.role === 'CR';
  if (subtitleEl) {
    if (adminTabMode === 'trackers') {
      subtitleEl.textContent = 'Create & monitor compliance checklists, forms & submissions';
    } else {
      subtitleEl.textContent = isCR
        ? 'CR Super Admin: Approve students & assign ACR/BR roles'
        : 'View-only Directory (Only CR can approve or edit roles)';
    }
  }

  trackerControls?.classList.toggle('hidden', adminTabMode !== 'trackers');

  if (adminTabMode === 'trackers') {
    renderAdminTrackersList(listEl);
    return;
  }

  const targetApproved = adminTabMode === 'directory';
  const filtered = cachedProfiles.filter((user) => {
    if (user.is_approved !== targetApproved) return false;
    const batchCode = user.batches?.batch_code || appState.batchesById[user.batch_id] || '';
    if (adminBatchFilter !== 'ALL' && batchCode !== adminBatchFilter) return false;
    return true;
  });

  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${targetApproved ? 'No approved students found' : 'No pending approvals'}</div>
        <p>${targetApproved ? 'Try switching the batch filter.' : 'All registered @vit.edu students have been verified.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((member) => {
      const batchCode = member.batches?.batch_code || appState.batchesById[member.batch_id] || '—';
      const isSelf = member.id === appState.profile.id;

      return `
        <div class="admin-user-card" data-member-id="${escapeHtml(member.id)}">
          <div class="admin-user-top">
            <div>
              <div class="post-author-line">
                <strong>${escapeHtml(member.full_name)}</strong>
                <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
                <span class="pill-badge pill-role-${escapeHtml(member.role)}">${escapeHtml(member.role)}</span>
              </div>
              <div class="post-subline">${escapeHtml(member.email)}</div>
              <div class="post-subline">PRN: ${escapeHtml(member.prn)} · Roll: ${escapeHtml(member.roll_no)} · ${escapeHtml(member.mobile)}</div>
            </div>
            <span class="post-subline">${escapeHtml(formatTimeAgo(member.created_at))}</span>
          </div>

          ${
            isCR && !member.is_approved
              ? `<div class="admin-user-controls">
                  <button type="button" class="btn btn-success btn-xs" data-approve-user="${escapeHtml(member.id)}">Approve</button>
                  <button type="button" class="btn btn-danger btn-xs" data-reject-user="${escapeHtml(member.id)}">Reject</button>
                </div>`
              : ''
          }

          ${
            isCR && member.is_approved && !isSelf
              ? `<div class="admin-user-controls">
                  <div class="post-tags">
                    <label class="muted-text" for="role-sel-${escapeHtml(member.id)}">Role:</label>
                    <select id="role-sel-${escapeHtml(member.id)}" class="role-select" data-role-select="${escapeHtml(member.id)}">
                      <option value="student" ${member.role === 'student' ? 'selected' : ''}>student</option>
                      <option value="BR" ${member.role === 'BR' ? 'selected' : ''}>BR</option>
                      <option value="ACR" ${member.role === 'ACR' ? 'selected' : ''}>ACR</option>
                      <option value="CR" ${member.role === 'CR' ? 'selected' : ''}>CR</option>
                    </select>
                  </div>
                  <button type="button" class="btn btn-danger btn-xs" data-revoke-user="${escapeHtml(member.id)}">Revoke</button>
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  if (!isCR) return;

  listEl.querySelectorAll('[data-approve-user]').forEach((btn) => {
    btn.addEventListener('click', () => setApprovalStatus(btn.dataset.approveUser, true));
  });

  listEl.querySelectorAll('[data-revoke-user]').forEach((btn) => {
    btn.addEventListener('click', () => setApprovalStatus(btn.dataset.revokeUser, false));
  });

  listEl.querySelectorAll('[data-reject-user]').forEach((btn) => {
    btn.addEventListener('click', () => rejectPendingUser(btn.dataset.rejectUser));
  });

  listEl.querySelectorAll('[data-role-select]').forEach((select) => {
    select.addEventListener('change', () => updateUserRole(select.dataset.roleSelect, select.value));
  });
}

async function fetchAdminProfiles() {
  if (!supabase) return;
  setLoading(true);
  try {
    const [profilesRes, tasksRes, completionsRes] = await Promise.all([
      supabase
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false }),
      supabase
        .from('cr_tasks')
        .select('*')
        .eq('is_archived', false)
        .order('created_at', { ascending: false }),
      supabase
        .from('task_completions')
        .select('*')
    ]);

    if (profilesRes.error) throw profilesRes.error;
    if (tasksRes.error) throw tasksRes.error;
    if (completionsRes.error) throw completionsRes.error;

    const semEl = document.getElementById('active-semester-label');
    if (semEl) semEl.textContent = getActiveSemesterLabel();

    cachedProfiles = profilesRes.data || [];
    cachedCrTasks = tasksRes.data || [];
    cachedTaskCompletions = completionsRes.data || [];

    renderAdminList();
    await refreshPendingApprovalBadge();
  } catch (err) {
    showToast(err.message || 'Failed to load admin panel data.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== CR TRACKERS LIST & STATUS DASHBOARD ==================== */

function getTargetStudentsForTask(task) {
  const targetBatchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  return cachedProfiles
    .filter((p) => {
      if (!p.is_approved) return false;
      if (targetBatchCode === 'ALL') return true;
      const studentBatchCode = p.batch || appState.batchesById[p.batch_id] || '';
      return studentBatchCode === targetBatchCode || (task.batch_id && p.batch_id === task.batch_id);
    })
    .sort((a, b) => {
      const rollCmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, {
        numeric: true,
        sensitivity: 'base'
      });
      if (rollCmp !== 0) return rollCmp;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''));
    });
}

function renderAdminTrackersList(listEl) {
  const filteredTasks = cachedCrTasks.filter((task) => {
    const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
    if (adminBatchFilter !== 'ALL' && batchCode !== adminBatchFilter && batchCode !== 'ALL') {
      return false;
    }
    return true;
  });

  if (!filteredTasks.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No Trackers yet</div>
        <p>Click "+ New Tracker" above to track Feedback forms, Defaulter undertakings, or Submissions.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filteredTasks
    .map((task) => {
      const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
      const targetStudents = getTargetStudentsForTask(task);
      const targetIds = new Set(targetStudents.map((s) => s.id));
      const completedCount = cachedTaskCompletions.filter(
        (c) => c.task_id === task.id && targetIds.has(c.user_id)
      ).length;
      const totalCount = targetStudents.length;
      const canDelete = appState.profile?.role === 'CR' || task.created_by === appState.profile?.id;

      return `
        <article class="tracker-admin-card" data-open-tracker="${task.id}">
          <div class="admin-user-top">
            <div>
              <div class="post-author-line">
                <strong>${escapeHtml(task.title)}</strong>
                <span class="pill-badge pill-cat-${escapeHtml(task.category)}">${escapeHtml(task.category)}</span>
                <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
              </div>
              <div class="post-subline" style="margin-top: 4px;">
                ${completedCount} / ${totalCount} Completed
                ${task.deadline_at ? ` · ${escapeHtml(formatCountdown(task.deadline_at))}` : ''}
              </div>
            </div>
            ${
              canDelete
                ? `<button type="button" class="btn btn-danger btn-xs" data-delete-tracker="${task.id}">Delete</button>`
                : ''
            }
          </div>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-open-tracker]').forEach((card) => {
    card.addEventListener('click', (event) => {
      if (event.target.closest('[data-delete-tracker]')) return;
      const taskId = String(card.dataset.openTracker || '');
      const task = cachedCrTasks.find((t) => String(t.id) === taskId);
      if (task) openTrackerDashboard(task);
    });
  });

  listEl.querySelectorAll('[data-delete-tracker]').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const taskId = String(btn.dataset.deleteTracker || '');
      if (!window.confirm('Delete this Tracker and all completion logs?')) return;
      setLoading(true);
      try {
        const { error } = await supabase.from('cr_tasks').delete().eq('id', taskId);
        if (error) throw error;
        showToast('Tracker deleted.', 'success');
        await fetchAdminProfiles();
        await loadHomeFeed();
      } catch (err) {
        showToast(err.message || 'Could not delete tracker.', 'error');
      } finally {
        setLoading(false);
      }
    });
  });
}

async function handleCreateTrackerSubmit(event) {
  event.preventDefault();
  if (!supabase || !isAuthorityRole(appState.profile?.role)) return;

  const title = document.getElementById('tracker-title').value.trim();
  const category = document.getElementById('tracker-category').value;
  const batchCode = document.getElementById('tracker-batch').value;
  const batchId = appState.batchesByCode[batchCode];
  const rawFormUrl = document.getElementById('tracker-form-url').value.trim();
  const formUrl = rawFormUrl ? sanitizeExternalUrl(rawFormUrl) : null;
  const rawDeadline = document.getElementById('tracker-deadline-at').value;
  const deadlineAt = rawDeadline ? new Date(rawDeadline).toISOString() : null;

  if (rawFormUrl && !formUrl) {
    showToast('Form Link must start with https:// or http://.', 'error');
    return;
  }

  setLoading(true);
  try {
    const { error } = await supabase.from('cr_tasks').insert({
      created_by: appState.profile.id,
      title,
      category,
      form_url: formUrl,
      target_batch: batchCode || 'ALL',
      deadline_at: deadlineAt,
      semester: getActiveSemesterLabel(),
      is_archived: false
    });
    if (error) {
      console.error('CR task insert error:', error.message, error.details);
      throw error;
    }

    document.getElementById('form-create-tracker')?.reset();
    document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
    showToast('Tracker created!', 'success');
    await fetchAdminProfiles();
    await loadHomeFeed();
  } catch (err) {
    showToast(err.message || 'Could not create tracker.', 'error');
  } finally {
    setLoading(false);
  }
}

function buildTrackerDashboardData(task) {
  const targetStudents = getTargetStudentsForTask(task);
  const completionByUser = new Map();
  cachedTaskCompletions
    .filter((c) => c.task_id === task.id)
    .forEach((c) => {
      completionByUser.set(c.user_id, c.completed_at);
    });

  const pending = [];
  const completed = [];

  targetStudents.forEach((student) => {
    const completedAt = completionByUser.get(student.id) || null;
    const entry = {
      ...student,
      batchCode: student.batches?.batch_code || appState.batchesById[student.batch_id] || '—',
      completedAt
    };
    if (completedAt) {
      completed.push(entry);
    } else {
      pending.push(entry);
    }
  });

  return { targetStudents, pending, completed };
}

function renderTrackerDashboard() {
  if (!activeDashboardTask) return;
  const task = activeDashboardTask;
  const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  const { targetStudents, pending, completed } = buildTrackerDashboardData(task);

  const titleEl = document.getElementById('tracker-dash-title');
  const metaEl = document.getElementById('tracker-dash-meta');
  const progressEl = document.getElementById('tracker-dash-progress');
  const listEl = document.getElementById('tracker-dash-list');

  if (titleEl) titleEl.textContent = task.title;
  if (metaEl) {
    metaEl.textContent = `${task.category} · Batch ${batchCode}${task.deadline_at ? ` · ${formatCountdown(task.deadline_at)}` : ''}`;
  }

  const total = targetStudents.length;
  const doneCount = completed.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  if (progressEl) {
    progressEl.innerHTML = `
      <div class="tracker-progress-head">
        <span>${doneCount} / ${total} Completed</span>
        <span>${pct}%</span>
      </div>
      <div class="tracker-progress-track">
        <div class="tracker-progress-bar" style="width: ${pct}%;"></div>
      </div>
    `;
  }

  document.querySelectorAll('#tracker-dash-tabs [data-dash-tab]').forEach((btn) => {
    const isPendingBtn = btn.dataset.dashTab === 'pending';
    btn.textContent = isPendingBtn ? `Pending (${pending.length})` : `Completed (${completed.length})`;
    btn.classList.toggle('active', btn.dataset.dashTab === dashboardTabMode);
  });

  const activeRows = dashboardTabMode === 'pending' ? pending : completed;
  if (!listEl) return;

  if (!activeRows.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${dashboardTabMode === 'pending' ? 'All students completed!' : 'No completions yet'}</div>
        <p>${dashboardTabMode === 'pending' ? 'Zero pending students remaining.' : 'Completions will appear here as students mark Done.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = activeRows
    .map(
      (s) => `
      <div class="admin-user-card">
        <div class="admin-user-top" style="margin-bottom: 0;">
          <div>
            <div class="post-author-line">
              <strong>Roll ${escapeHtml(s.roll_no)} · ${escapeHtml(s.full_name)}</strong>
              <span class="pill-badge pill-batch">${escapeHtml(s.batchCode)}</span>
            </div>
            <div class="post-subline">${escapeHtml(s.email)}</div>
          </div>
          <span class="status-pill ${s.completedAt ? 'status-resolved' : 'status-open'}">
            ${s.completedAt ? escapeHtml(formatTimeAgo(s.completedAt)) : 'Pending'}
          </span>
        </div>
      </div>
    `
    )
    .join('');
}

async function openTrackerDashboard(task) {
  activeDashboardTask = task;
  dashboardTabMode = 'pending';
  openModal('modal-tracker-dashboard');

  setLoading(true);
  try {
    const { data, error } = await supabase
      .from('task_completions')
      .select('*')
      .eq('task_id', task.id);
    if (error) throw error;

    cachedTaskCompletions = [
      ...cachedTaskCompletions.filter((c) => c.task_id !== task.id),
      ...(data || [])
    ];
    renderTrackerDashboard();
  } catch (err) {
    showToast(err.message || 'Could not load tracker status.', 'error');
  } finally {
    setLoading(false);
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

async function handleCopyPendingWhatsApp() {
  if (!activeDashboardTask) return;
  const task = activeDashboardTask;
  const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  const { targetStudents, pending } = buildTrackerDashboardData(task);

  let text = '';
  if (!pending.length) {
    text = `*${task.title} (${batchCode})*\nAll ${targetStudents.length} students have completed this task!`;
  } else {
    const lines = pending.map((s, idx) => `${idx + 1}. Roll ${s.roll_no} - ${s.full_name} (${s.batchCode})`);
    text = `*${task.title} — Pending List (${batchCode})*\nPending: ${pending.length}/${targetStudents.length}\n\n${lines.join('\n')}`;
  }

  try {
    await copyTextToClipboard(text);
    showToast(`Copied ${pending.length} pending student(s) for WhatsApp!`, 'success');
  } catch {
    showToast('Unable to access clipboard.', 'error');
  }
}

function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  return `"${str.replace(/"/g, '""')}"`;
}

function handleExportTrackerCsv() {
  if (!activeDashboardTask) return;
  const task = activeDashboardTask;
  const { pending, completed } = buildTrackerDashboardData(task);

  const rows = [
    ['Name', 'Email', 'Batch', 'Status', 'Timestamp'],
    ...completed.map((s) => [
      s.full_name,
      s.email,
      s.batchCode,
      'Completed',
      s.completedAt ? new Date(s.completedAt).toISOString() : ''
    ]),
    ...pending.map((s) => [
      s.full_name,
      s.email,
      s.batchCode,
      'Pending',
      ''
    ])
  ];

  const csvContent = rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'tracker';

  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}-status.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('CSV exported!', 'success');
}

async function setApprovalStatus(userId, approved) {
  setLoading(true);
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ is_approved: approved })
      .eq('id', userId);

    if (error) throw error;
    showToast(approved ? 'Student approved!' : 'Student access revoked.', 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to update approval status.', 'error');
  } finally {
    setLoading(false);
  }
}

async function rejectPendingUser(userId) {
  if (!window.confirm('Reject and remove this pending onboarding request?')) return;
  setLoading(true);
  try {
    const { error } = await supabase.from('profiles').delete().eq('id', userId);
    if (error) throw error;
    showToast('Pending request removed.', 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to reject student.', 'error');
  } finally {
    setLoading(false);
  }
}

async function updateUserRole(userId, newRole) {
  setLoading(true);
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ role: newRole })
      .eq('id', userId);

    if (error) throw error;
    showToast(`Role updated to ${newRole}.`, 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to update role.', 'error');
  } finally {
    setLoading(false);
  }
}

function suggestNextSemesterLabel(current) {
  const match = String(current || 'SY-Sem4').match(/^(.*?)(\d+)$/);
  if (match) {
    return `${match[1]}${Number(match[2]) + 1}`;
  }
  return 'New-Sem';
}

async function handleArchiveCurrentSemester() {
  if (!supabase || appState.profile?.role !== 'CR') return;

  const currentSemester = getActiveSemesterLabel();
  const confirmed = window.confirm(
    `Archive all current posts and trackers under "${currentSemester}"?\n\nThey will be hidden from students (with is_archived = true) but preserved in Supabase.`
  );
  if (!confirmed) return;

  const suggested = suggestNextSemesterLabel(currentSemester);
  const nextRaw = window.prompt('Enter the new active semester label:', suggested);
  if (nextRaw === null) return;
  const nextLabel = nextRaw.trim();
  if (!nextLabel) {
    showToast('Semester label cannot be empty.', 'error');
    return;
  }

  setLoading(true);
  try {
    const [postsUpd, tasksUpd] = await Promise.all([
      supabase.from('posts').update({ is_archived: true }).eq('is_archived', false),
      supabase.from('cr_tasks').update({ is_archived: true }).eq('is_archived', false)
    ]);

    if (postsUpd.error) throw postsUpd.error;
    if (tasksUpd.error) throw tasksUpd.error;

    setActiveSemesterLabel(nextLabel);
    const semEl = document.getElementById('active-semester-label');
    if (semEl) semEl.textContent = nextLabel;

    showToast(`Archived previous semester. Active semester is now ${nextLabel}.`, 'success');
    await Promise.all([fetchAdminProfiles(), loadHomeFeed(), loadSearchCatalog()]);
  } catch (err) {
    console.error('Archive semester error:', err.message, err.details);
    showToast(err.message || 'Could not archive semester.', 'error');
  } finally {
    setLoading(false);
  }
}

export async function openAdminModal() {
  if (!isAuthorityRole(appState.profile?.role)) return;

  const isCR = appState.profile.role === 'CR';
  document.getElementById('semester-management-card')?.classList.toggle('hidden', !isCR);

  adminTabMode = isCR ? 'pending' : 'directory';
  document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
  document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.adminTab === adminTabMode);
  });

  openModal('modal-admin');
  await fetchAdminProfiles();
}

/* ==================== TIMETABLE MODAL (CR ONLY) ==================== */

export function openTimetableModal(existingSlot = null, defaultBatch = 'B1', defaultDay = 'Monday') {
  if (appState.profile?.role !== 'CR') {
    showToast('Only the CR can edit the timetable.', 'error');
    return;
  }

  const form = document.getElementById('form-timetable');
  form?.reset();

  const editIdEl = document.getElementById('tt-edit-id');
  const titleEl = document.getElementById('modal-tt-title');

  if (existingSlot) {
    editIdEl.value = String(existingSlot.id);
    if (titleEl) titleEl.textContent = 'Edit Timetable Slot';
    document.getElementById('tt-batch').value = appState.batchesById[existingSlot.batch_id] || defaultBatch;
    document.getElementById('tt-day').value = existingSlot.day_of_week || defaultDay;
    document.getElementById('tt-time').value = existingSlot.time_slot || '';
    document.getElementById('tt-end-time').value = existingSlot.end_time ? String(existingSlot.end_time).slice(0, 5) : '';
    document.getElementById('tt-subject').value = existingSlot.subject || '';
    document.getElementById('tt-room').value = existingSlot.room_no || '';
  } else {
    editIdEl.value = '';
    if (titleEl) titleEl.textContent = 'Add Timetable Slot';
    document.getElementById('tt-batch').value = defaultBatch;
    document.getElementById('tt-day').value = defaultDay;
    document.getElementById('tt-end-time').value = '';
  }

  openModal('modal-timetable');
}

async function handleTimetableSubmit(event) {
  event.preventDefault();
  if (!supabase || appState.profile?.role !== 'CR') return;

  const editId = document.getElementById('tt-edit-id').value;
  const batchCode = document.getElementById('tt-batch').value;
  const batchId = appState.batchesByCode[batchCode];
  const dayOfWeek = document.getElementById('tt-day').value;
  const timeSlot = document.getElementById('tt-time').value.trim();
  const subject = document.getElementById('tt-subject').value.trim();
  const roomNo = document.getElementById('tt-room').value.trim();

  setLoading(true);
  try {
    const payload = {
      batch_id: batchId,
      day_of_week: dayOfWeek,
      time_slot: timeSlot,
      subject,
      room_no: roomNo
    };

    if (editId) {
      const { error } = await supabase.from('timetable').update(payload).eq('id', Number(editId));
      if (error) throw error;
      showToast('Timetable slot updated.', 'success');
    } else {
      const { error } = await supabase.from('timetable').insert(payload);
      if (error) throw error;
      showToast('Timetable slot added.', 'success');
    }

    closeModal('modal-timetable');
    await loadTimetable();
  } catch (err) {
    showToast(err.message || 'Could not save timetable slot.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== MODULE INIT ==================== */

export function initAdminModule() {
  document.querySelectorAll('#create-type-tabs [data-create-type]').forEach((btn) => {
    btn.addEventListener('click', () => setCreateTypeUI(btn.dataset.createType));
  });

  document.getElementById('form-create-content')?.addEventListener('submit', handleCreateSubmit);
  document.getElementById('form-timetable')?.addEventListener('submit', handleTimetableSubmit);
  document.getElementById('form-create-tracker')?.addEventListener('submit', handleCreateTrackerSubmit);

  document.getElementById('create-poll-toggle')?.addEventListener('change', (event) => {
    document.getElementById('create-poll-options')?.classList.toggle('hidden', !event.target.checked);
  });

  document.getElementById('btn-open-create-tracker')?.addEventListener('click', () => {
    document.getElementById('tracker-create-form-wrap')?.classList.toggle('hidden');
  });

  document.getElementById('btn-cancel-create-tracker')?.addEventListener('click', () => {
    document.getElementById('form-create-tracker')?.reset();
    document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
  });

  document.getElementById('btn-copy-pending-wa')?.addEventListener('click', handleCopyPendingWhatsApp);
  document.getElementById('btn-export-tracker-csv')?.addEventListener('click', handleExportTrackerCsv);
  document.getElementById('btn-archive-semester')?.addEventListener('click', handleArchiveCurrentSemester);

  document.querySelectorAll('#tracker-dash-tabs [data-dash-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dashboardTabMode = btn.dataset.dashTab;
      renderTrackerDashboard();
    });
  });

  document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminTabMode = btn.dataset.adminTab;
      document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((el) => {
        el.classList.toggle('active', el.dataset.adminTab === adminTabMode);
      });
      renderAdminList();
    });
  });

  document.querySelectorAll('#admin-batch-filter [data-admin-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminBatchFilter = btn.dataset.adminBatch;
      document.querySelectorAll('#admin-batch-filter [data-admin-batch]').forEach((el) => {
        el.classList.toggle('active', el.dataset.adminBatch === adminBatchFilter);
      });
      renderAdminList();
    });
  });
}
