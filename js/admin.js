import {
  appState,
  closeModal,
  escapeHtml,
  extractYouTubeId,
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

let adminTabMode = 'pending'; // 'pending' | 'directory'
let adminBatchFilter = 'ALL';
let cachedProfiles = [];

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
  document.getElementById('create-youtube-group')?.classList.toggle('hidden', !isReel);

  const bodyInput = document.getElementById('create-body');
  const ytInput = document.getElementById('create-youtube-input');
  if (bodyInput) bodyInput.required = !isReel;
  if (ytInput) ytInput.required = isReel;
}

export function openCreateModal(type = 'post', existingItem = null) {
  if (!isAuthorityRole(appState.profile?.role)) {
    showToast('Only CR, ACR, or BR can publish content.', 'error');
    return;
  }

  const form = document.getElementById('form-create-content');
  form?.reset();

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
    const batchId = appState.batchesByCode[batchCode];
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

    const isStory = contentType === 'story';
    const expiresAt = isStory ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;

    if (editId) {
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
          batch_id: batchId
        })
        .eq('id', Number(editId));
      if (error) throw error;
      showToast('Updated successfully!', 'success');
    } else {
      const { error } = await supabase.from('posts').insert({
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
        expires_at: expiresAt
      });
      if (error) throw error;
      showToast(isStory ? '24h Story posted!' : 'Notice published!', 'success');
    }

    closeModal('modal-create');
    await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
  } catch (err) {
    showToast(err.message || 'Failed to save content.', 'error');
  } finally {
    setLoading(false);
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
  if (!listEl) return;

  const isCR = appState.profile?.role === 'CR';
  if (subtitleEl) {
    subtitleEl.textContent = isCR
      ? 'CR Super Admin: Approve students & assign ACR/BR roles'
      : 'View-only Directory (Only CR can approve or edit roles)';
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
    const { data, error } = await supabase
      .from('profiles')
      .select('*, batches(batch_code)')
      .order('created_at', { ascending: false });

    if (error) throw error;
    cachedProfiles = data || [];
    renderAdminList();
    await refreshPendingApprovalBadge();
  } catch (err) {
    showToast(err.message || 'Failed to load student directory.', 'error');
  } finally {
    setLoading(false);
  }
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

export async function openAdminModal() {
  if (!isAuthorityRole(appState.profile?.role)) return;

  adminTabMode = appState.profile.role === 'CR' ? 'pending' : 'directory';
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
  const rawEndTime = document.getElementById('tt-end-time').value.trim();
  const subject = document.getElementById('tt-subject').value.trim();
  const roomNo = document.getElementById('tt-room').value.trim();

  setLoading(true);
  try {
    const payload = {
      batch_id: batchId,
      day_of_week: dayOfWeek,
      time_slot: timeSlot,
      end_time: rawEndTime || null,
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
