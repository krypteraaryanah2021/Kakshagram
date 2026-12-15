import {
  appState,
  escapeHtml,
  formatTimeAgo,
  getInitials,
  isAuthorityRole,
  loadProfilesCache,
  sanitizeAvatarUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { handleLogout, renderBottomNavAvatar } from './auth.js';
import { openTimetableModal } from './admin.js';
import { renderInboxInstantsBar, loadSavedPostsInto } from './feed.js';

let authorityTaskFilter = 'all';
let inboxMode = 'authority'; // 'authority' | 'student'
let selectedTtBatch = 'B1';
let selectedTtDay = getDefaultWeekday();
let profileSubTab = 'timetable'; // 'timetable' | 'saved'

function getDefaultWeekday() {
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const today = dayNames[new Date().getDay()];
  return today === 'Sunday' ? 'Monday' : today;
}

/* ==================== INBOX / PROBLEM BOX ==================== */

function renderStudentTasks(tasks) {
  const listEl = document.getElementById('student-tasks-list');
  if (!listEl) return;

  if (!tasks.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No queries submitted</div>
        <p>Need help from your CR, ACR, or BR? Submit a query above.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = tasks
    .map(
      (task) => `
      <article class="task-card">
        <div class="task-top">
          <span class="pill-badge pill-role-${escapeHtml(task.target_role)}">To: ${escapeHtml(task.target_role)}</span>
          <span class="status-pill status-${escapeHtml(task.status)}">${escapeHtml(task.status.replace('_', ' '))}</span>
        </div>
        <p class="task-problem">${escapeHtml(task.problem_text)}</p>
        <div class="task-footer">
          <span class="post-subline">Batch ${escapeHtml(task.batches?.batch_code || appState.batchesById[task.batch_id] || '')} · ${escapeHtml(formatTimeAgo(task.created_at))}</span>
        </div>
      </article>
    `
    )
    .join('');
}

function renderAuthorityTasks(tasks) {
  const listEl = document.getElementById('authority-tasks-list');
  if (!listEl) return;

  const filtered =
    authorityTaskFilter === 'all'
      ? tasks
      : tasks.filter((t) => t.status === authorityTaskFilter);

  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No matching tasks</div>
        <p>Student queries assigned to your role will appear here.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((task) => {
      const studentName = task.profiles?.full_name || 'Student';
      const studentPrn = task.profiles?.prn || '';
      const studentRoll = task.profiles?.roll_no || '';
      const batchCode = task.batches?.batch_code || appState.batchesById[task.batch_id] || '';

      return `
        <article class="task-card" data-task-id="${task.id}">
          <div class="task-top">
            <div class="post-author-line">
              <strong>${escapeHtml(studentName)}</strong>
              <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
              <span class="pill-badge pill-role-${escapeHtml(task.target_role)}">${escapeHtml(task.target_role)}</span>
            </div>
            <span class="status-pill status-${escapeHtml(task.status)}">${escapeHtml(task.status.replace('_', ' '))}</span>
          </div>

          <div class="post-subline" style="margin-bottom: 8px;">
            PRN: ${escapeHtml(studentPrn)} · Roll: ${escapeHtml(studentRoll)} · ${escapeHtml(formatTimeAgo(task.created_at))}
          </div>

          <p class="task-problem">${escapeHtml(task.problem_text)}</p>

          <div class="task-footer">
            <div class="post-tags">
              ${
                task.status === 'open'
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-task-status="in_progress" data-id="${task.id}">Mark In Progress</button>`
                  : ''
              }
              ${
                task.status !== 'resolved'
                  ? `<button type="button" class="btn btn-success btn-xs" data-task-status="resolved" data-id="${task.id}">Mark Resolved</button>`
                  : `<span class="muted-text">Completed</span>`
              }
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-task-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const taskId = Number(btn.dataset.id);
      const nextStatus = btn.dataset.taskStatus;
      await updateTaskStatus(taskId, nextStatus);
    });
  });
}

async function updateTaskStatus(taskId, status) {
  if (!supabase) return;
  setLoading(true);
  try {
    const { error } = await supabase
      .from('tasks')
      .update({ status })
      .eq('id', taskId);

    if (error) throw error;
    showToast(`Task marked ${status.replace('_', ' ')}.`, 'success');
    await loadInboxTab();
  } catch (err) {
    showToast(err.message || 'Could not update task status.', 'error');
  } finally {
    setLoading(false);
  }
}

function updateInboxModeUI() {
  const role = appState.profile?.role;
  const authority = isAuthorityRole(role);

  const switcher = document.getElementById('inbox-role-switcher');
  const authSection = document.getElementById('inbox-authority-section');
  const studentSection = document.getElementById('inbox-student-section');

  if (!authority) {
    switcher?.classList.add('hidden');
    authSection?.classList.add('hidden');
    studentSection?.classList.remove('hidden');
    return;
  }

  switcher?.classList.remove('hidden');
  authSection?.classList.toggle('hidden', inboxMode !== 'authority');
  studentSection?.classList.toggle('hidden', inboxMode !== 'student');

  switcher?.querySelectorAll('[data-inbox-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.inboxMode === inboxMode);
  });
}

export async function loadInboxTab() {
  if (!supabase || !appState.profile?.is_approved) return;

  updateInboxModeUI();

  const profile = appState.profile;
  try {
    await renderInboxInstantsBar(true);

    // 1. Always load user's own submitted queries
    const { data: myTasks, error: myErr } = await supabase
      .from('tasks')
      .select('*')
      .eq('student_id', profile.id)
      .order('created_at', { ascending: false });

    if (myErr) throw myErr;
    renderStudentTasks(myTasks || []);

    // 2. If CR/ACR/BR, load consolidated incoming task list for their role/batch
    if (isAuthorityRole(profile.role)) {
      let query = supabase
        .from('tasks')
        .select('*')
        .order('created_at', { ascending: false });

      if (profile.role === 'BR') {
        query = query.eq('target_role', 'BR').eq('batch_id', profile.batch_id);
      } else if (profile.role === 'ACR') {
        query = query.eq('target_role', 'ACR');
      } else if (profile.role === 'CR') {
        query = query.eq('target_role', 'CR');
      }

      const [tasksRes, profilesMap] = await Promise.all([query, loadProfilesCache()]);
      if (tasksRes.error) throw tasksRes.error;
      const authTasks = (tasksRes.data || []).map((t) => ({
        ...t,
        profiles: profilesMap[t.student_id] || null
      }));
      renderAuthorityTasks(authTasks);
    }
  } catch (err) {
    showToast(err.message || 'Failed to load Problem Box.', 'error');
  }
}

async function handleTaskSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  const targetRole = document.getElementById('task-target-role').value;
  const problemText = document.getElementById('task-problem-text').value.trim();

  if (problemText.length < 5) {
    showToast('Please enter at least 5 characters describing your query.', 'error');
    return;
  }

  setLoading(true);
  try {
    const { error } = await supabase.from('tasks').insert({
      student_id: appState.profile.id,
      target_role: targetRole,
      batch_id: appState.profile.batch_id,
      problem_text: problemText,
      status: 'open'
    });

    if (error) throw error;
    document.getElementById('task-problem-text').value = '';
    showToast(`Query sent to ${targetRole}.`, 'success');
    await loadInboxTab();
  } catch (err) {
    showToast(err.message || 'Failed to submit query.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== PROFILE & TIMETABLE ==================== */

async function resizeAndCropAvatarToJpegDataUrl(file) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = objectUrl;
    });

    const size = 150;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const srcMin = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = ((img.naturalWidth || img.width) - srcMin) / 2;
    const sy = ((img.naturalHeight || img.height) - srcMin) / 2;

    ctx.drawImage(img, sx, sy, srcMin, srcMin, 0, 0, size, size);
    return canvas.toDataURL('image/jpeg', 0.75);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function handleAvatarFileChange(event) {
  const file = event.target?.files?.[0];
  if (!file || !supabase || !appState.profile) return;

  if (!file.type.startsWith('image/')) {
    showToast('Please select a valid image file.', 'error');
    return;
  }

  setLoading(true);
  try {
    const dataUrl = await resizeAndCropAvatarToJpegDataUrl(file);

    const { error } = await supabase
      .from('profiles')
      .update({ avatar_url: dataUrl })
      .eq('id', appState.profile.id);

    if (error) throw error;

    appState.profile.avatar_url = dataUrl;
    renderProfileCard();
    renderBottomNavAvatar();
    showToast('Profile photo updated!', 'success');
  } catch (err) {
    showToast(err.message || 'Could not update profile photo.', 'error');
  } finally {
    event.target.value = '';
    setLoading(false);
  }
}

function renderProfileCard() {
  const container = document.getElementById('profile-card');
  const profile = appState.profile;
  if (!container || !profile) return;

  const batchCode = profile.batches?.batch_code || appState.batchesById[profile.batch_id] || '—';
  const avatarUrl = sanitizeAvatarUrl(profile.avatar_url);

  container.innerHTML = `
    <div class="profile-top">
      <div class="profile-avatar-col">
        <div class="profile-avatar-lg">
          <div class="profile-avatar-lg-inner">
            ${
              avatarUrl
                ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(profile.full_name)}" />`
                : escapeHtml(getInitials(profile.full_name))
            }
          </div>
        </div>
        <button id="btn-change-photo" type="button" class="btn-change-photo">Change Photo</button>
        <input id="profile-avatar-input" type="file" accept="image/*" class="hidden" />
      </div>
      <div>
        <div class="post-author-line">
          <span class="profile-name">${escapeHtml(profile.full_name)}</span>
          <span class="pill-badge pill-role-${escapeHtml(profile.role)}">${escapeHtml(profile.role)}</span>
        </div>
        <div class="muted-text">${escapeHtml(profile.email)}</div>
      </div>
    </div>

    <div class="profile-grid">
      <div class="profile-stat">
        <span class="profile-stat-label">PRN</span>
        <span class="profile-stat-val">${escapeHtml(profile.prn)}</span>
      </div>
      <div class="profile-stat">
        <span class="profile-stat-label">Roll No</span>
        <span class="profile-stat-val">${escapeHtml(profile.roll_no)}</span>
      </div>
      <div class="profile-stat">
        <span class="profile-stat-label">Batch</span>
        <span class="profile-stat-val">${escapeHtml(batchCode)}</span>
      </div>
      <div class="profile-stat">
        <span class="profile-stat-label">Mobile</span>
        <span class="profile-stat-val">${escapeHtml(profile.mobile)}</span>
      </div>
    </div>

    <button id="btn-profile-logout" type="button" class="btn btn-secondary btn-full">Logout</button>
  `;

  const fileInput = document.getElementById('profile-avatar-input');
  document.getElementById('btn-change-photo')?.addEventListener('click', () => {
    fileInput?.click();
  });
  fileInput?.addEventListener('change', handleAvatarFileChange);
  document.getElementById('btn-profile-logout')?.addEventListener('click', handleLogout);
}

export async function loadTimetable() {
  if (!supabase || !appState.profile?.is_approved) return;

  const listEl = document.getElementById('timetable-list');
  const subtitleEl = document.getElementById('timetable-subtitle');
  const batchId = appState.batchesByCode[selectedTtBatch];

  document.querySelectorAll('#timetable-batch-chips [data-tt-batch]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ttBatch === selectedTtBatch);
  });
  document.querySelectorAll('#timetable-day-tabs [data-day]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.day === selectedTtDay);
  });

  if (subtitleEl) {
    subtitleEl.textContent = `${selectedTtBatch} · ${selectedTtDay}`;
  }

  if (!listEl || !batchId) return;

  try {
    const { data, error } = await supabase
      .from('timetable')
      .select('*')
      .eq('batch_id', batchId)
      .eq('day_of_week', selectedTtDay)
      .order('time_slot', { ascending: true });

    if (error) throw error;
    const rows = data || [];
    const isCR = appState.profile.role === 'CR';

    if (!rows.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No lectures scheduled</div>
          <p>No timetable slots added for ${escapeHtml(selectedTtBatch)} on ${escapeHtml(selectedTtDay)}.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = rows
      .map(
        (slot) => `
        <div class="tt-card">
          <div>
            <div class="tt-subject">${escapeHtml(slot.subject)}</div>
            <div class="tt-meta">${escapeHtml(slot.time_slot)}</div>
            ${
              isCR
                ? `<div class="post-tags" style="margin-top: 8px;">
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-tt="${slot.id}">Edit</button>
                    <button type="button" class="btn btn-danger btn-xs" data-delete-tt="${slot.id}">Delete</button>
                  </div>`
                : ''
            }
          </div>
          <span class="tt-room">Room ${escapeHtml(slot.room_no)}</span>
        </div>
      `
      )
      .join('');

    if (isCR) {
      listEl.querySelectorAll('[data-edit-tt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const slot = rows.find((r) => r.id === Number(btn.dataset.editTt));
          if (slot) openTimetableModal(slot, selectedTtBatch, selectedTtDay);
        });
      });

      listEl.querySelectorAll('[data-delete-tt]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.deleteTt);
          if (!window.confirm('Delete this timetable slot?')) return;
          setLoading(true);
          try {
            const { error: delErr } = await supabase.from('timetable').delete().eq('id', id);
            if (delErr) throw delErr;
            showToast('Timetable slot deleted.', 'success');
            await loadTimetable();
          } catch (err) {
            showToast(err.message || 'Could not delete slot.', 'error');
          } finally {
            setLoading(false);
          }
        });
      });
    }
  } catch (err) {
    showToast(err.message || 'Failed to load timetable.', 'error');
  }
}

export async function loadProfileTab() {
  if (!appState.profile) return;

  if (!appState.loadedTabs.has('profile')) {
    const userBatch = appState.profile.batches?.batch_code || appState.batchesById[appState.profile.batch_id];
    if (userBatch && ['B1', 'B2', 'B3'].includes(userBatch)) {
      selectedTtBatch = userBatch;
    }
    appState.loadedTabs.add('profile');
  }

  renderProfileCard();

  const addTtBtn = document.getElementById('btn-add-timetable');
  if (addTtBtn) {
    addTtBtn.classList.toggle('hidden', appState.profile.role !== 'CR');
  }

  updateProfileSubTabUI();
  if (profileSubTab === 'saved') {
    await loadSavedPostsInto(document.getElementById('saved-posts-list'));
  } else {
    await loadTimetable();
  }
}

function updateProfileSubTabUI() {
  document.querySelectorAll('#profile-sub-tabs [data-profile-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.profileTab === profileSubTab);
  });
  document.getElementById('profile-timetable-panel')?.classList.toggle('hidden', profileSubTab !== 'timetable');
  document.getElementById('profile-saved-panel')?.classList.toggle('hidden', profileSubTab !== 'saved');
}

/* ==================== MODULE INIT ==================== */

export function initInboxAndProfileModule() {
  document.getElementById('form-submit-task')?.addEventListener('submit', handleTaskSubmit);
  document.getElementById('btn-refresh-inbox')?.addEventListener('click', loadInboxTab);

  document.querySelectorAll('#inbox-role-switcher [data-inbox-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      inboxMode = btn.dataset.inboxMode;
      updateInboxModeUI();
    });
  });

  document.querySelectorAll('#authority-status-chips [data-task-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      authorityTaskFilter = btn.dataset.taskFilter;
      document.querySelectorAll('#authority-status-chips [data-task-filter]').forEach((el) => {
        el.classList.toggle('active', el.dataset.taskFilter === authorityTaskFilter);
      });
      loadInboxTab();
    });
  });

  document.querySelectorAll('#timetable-batch-chips [data-tt-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedTtBatch = btn.dataset.ttBatch;
      loadTimetable();
    });
  });

  document.querySelectorAll('#timetable-day-tabs [data-day]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedTtDay = btn.dataset.day;
      loadTimetable();
    });
  });

  document.getElementById('btn-add-timetable')?.addEventListener('click', () => {
    openTimetableModal(null, selectedTtBatch, selectedTtDay);
  });

  document.querySelectorAll('#profile-sub-tabs [data-profile-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      profileSubTab = btn.dataset.profileTab;
      updateProfileSubTabUI();
      if (profileSubTab === 'saved') {
        await loadSavedPostsInto(document.getElementById('saved-posts-list'));
      } else {
        await loadTimetable();
      }
    });
  });
}
