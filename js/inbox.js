import {
  appState,
  closeModal,
  escapeHtml,
  formatTimeAgo,
  getActiveSemesterLabel,
  getAuthorAvatarUrl,
  getAvailableSemesters,
  getIastRoleLabel,
  getInitials,
  getViewingSemesterLabel,
  isAuthorityRole,
  isCustomRoleHolder,
  isLevel2Eligible,
  isLevel2Unlocked,
  isLevel3Unlocked,
  isViewingReadOnlySemester,
  loadAppConfigCache,
  loadProfilesCache,
  openModal,
  sanitizeAvatarUrl,
  sanitizeExternalUrl,
  saveAppConfigFields,
  setLoading,
  setViewingSemesterLabel,
  showToast,
  supabase
} from './config.js';
import { openAvatarCropperModal, openDpLightbox } from './v2_features.js';
import {
  handleLogout,
  lockToLevel1,
  openTierUnlockModal,
  renderBottomNavAvatar,
  switchTab
} from './auth.js';
import { openAdminModal, openTimetableModal } from './admin.js';
import {
  attachProfiles,
  bindPostCardActions,
  getCachedPostsForSearch,
  loadPostInteractions,
  loadProfileHighlights,
  loadSavedPostsInto,
  loadSavedReelsInto,
  renderInboxInstantsBar,
  renderPostCardHtml
} from './feed.js';
import { renderNoticesAndResultsTab, renderProfileUserPostsGrid } from './profile_3tab_notices.js';

let authorityTaskFilter = 'all';
let inboxMode = 'authority'; // 'authority' | 'student'
let selectedTtBatch = 'B1';
let selectedTtDay = getDefaultWeekday();
let profileSubTab = 'posts'; // 'posts' | 'notices' | 'saved'
let showingProfileTimetable = false;
let activeChatResourceTab = ''; // '' | 'faculty' | 'formats' | 'notes'
let activeDrawerTab = 'timeline'; // 'timeline' | 'exam' | 'result'
let cachedMyTasks = [];
let cachedAuthorityTasks = [];
let activeDmRole = null; // 'CR' | 'ACR' | 'BR'

function getDefaultWeekday() {
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const today = dayNames[new Date().getDay()];
  return today === 'Sunday' ? 'Monday' : today;
}

/* ==================== INBOX / PROBLEM BOX ==================== */

function formatBucketStatusLabel(status) {
  if (status === 'open') return 'Pending';
  if (status === 'in_progress') return 'Processing';
  if (status === 'resolved') return 'Completed';
  return String(status || 'Pending');
}

function findRepresentativeProfileForRole(targetRole) {
  const profiles = Object.values(appState.profilesById || {});
  const myBatchId = appState.profile?.batch_id;
  if (targetRole === 'BR') {
    const batchBr = profiles.find((p) => p.is_approved && p.role === 'BR' && p.batch_id === myBatchId);
    if (batchBr) return batchBr;
  }
  return profiles.find((p) => p.is_approved && p.role === targetRole) || null;
}

function getAuthorityChatDescriptor(targetRole) {
  if (targetRole === 'CR') return 'CR • Class Representative';
  if (targetRole === 'ACR') return 'ACR • Assistant CR';
  const batchCode = appState.batchesById[appState.profile?.batch_id] || '';
  return `BR • Batch Representative${batchCode ? ` (${batchCode})` : ''}`;
}

function renderAuthorityDmList() {
  const listEl = document.getElementById('inbox-dm-list');
  if (!listEl) return;

  const roles = ['CR', 'ACR', 'BR'];
  listEl.innerHTML = roles
    .map((role) => {
      const rep = findRepresentativeProfileForRole(role);
      const repName = rep?.full_name || getAuthorityChatDescriptor(role);
      const repAvatar = getAuthorAvatarUrl(rep);
      const subLine = getAuthorityChatDescriptor(role);

      const isOwnIncoming = isLevel2Unlocked() && appState.profile?.role === role;
      const relevantMsgs = isOwnIncoming
        ? cachedAuthorityTasks
        : cachedMyTasks.filter((t) => t.target_role === role);
      const latest = relevantMsgs[0] || null;
      const previewText = latest
        ? `${formatBucketStatusLabel(latest.status)} · ${latest.problem_text}`
        : `Tap to message ${role}`;

      return `
        <button type="button" class="dm-row" data-open-dm="${role}">
          <div class="dm-avatar">
            ${repAvatar ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repName)}" referrerpolicy="no-referrer" />` : escapeHtml(role)}
          </div>
          <div class="dm-meta">
            <div class="post-author-line">
              <span class="author-name">${escapeHtml(repName)}</span>
              <span class="pill-badge pill-role-${role}">${role}</span>
            </div>
            <div class="post-subline">${escapeHtml(subLine)}</div>
            <div class="dm-preview">${escapeHtml(previewText)}</div>
          </div>
          ${
            latest
              ? `<span class="post-subline" style="flex-shrink:0;">${escapeHtml(formatTimeAgo(latest.created_at))}</span>`
              : `<span class="muted-text" style="font-size:16px;">&rsaquo;</span>`
          }
        </button>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-open-dm]').forEach((btn) => {
    btn.addEventListener('click', () => openDmChatModal(btn.dataset.openDm));
  });
}

function buildDmMessagesHtml(isOwnIncoming) {
  if (isOwnIncoming) {
    if (!cachedAuthorityTasks.length) {
      return `
        <div class="empty-state">
          <div class="empty-state-title">No incoming student messages</div>
          <p>Messages sent by students to ${escapeHtml(activeDmRole)} will appear here.</p>
        </div>
      `;
    }

    return cachedAuthorityTasks
      .slice()
      .reverse()
      .map((task) => {
        const stuName = task.profiles?.full_name || 'Student';
        const stuRoll = task.profiles?.roll_no || '';
        const stuEmail = task.profiles?.email || '';
        return `
          <div class="dm-msg-bubble incoming">
            <div class="task-top" style="margin-bottom:4px;">
              <strong style="font-size:12.5px;">${escapeHtml(stuName)} (${escapeHtml(stuRoll)})</strong>
              <span class="status-pill status-${escapeHtml(task.status)}">${escapeHtml(formatBucketStatusLabel(task.status))}</span>
            </div>
            ${stuEmail ? `<div class="post-subline" style="margin-bottom:6px;">${escapeHtml(stuEmail)}</div>` : ''}
            <p class="task-problem" style="margin-bottom:6px;">${escapeHtml(task.problem_text)}</p>
            <div class="post-tags">
              ${
                task.status === 'open'
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-dm-status="in_progress" data-id="${task.id}">Processing</button>`
                  : ''
              }
              ${
                task.status !== 'resolved'
                  ? `<button type="button" class="btn btn-success btn-xs" data-dm-status="resolved" data-id="${task.id}">Completed</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');
  }

  const thread = cachedMyTasks
    .filter((t) => t.target_role === activeDmRole)
    .slice()
    .reverse();

  if (!thread.length) {
    return `
      <div class="empty-state">
        <div class="empty-state-title">Start a 1-on-1 chat with ${escapeHtml(activeDmRole)}</div>
        <p>Type your question or issue in the Message... box below.</p>
      </div>
    `;
  }

  return thread
    .map(
      (task) => `
      <div class="dm-msg-bubble">
        <div class="task-top" style="margin-bottom:4px;">
          <span class="status-pill status-${escapeHtml(task.status)}">${escapeHtml(formatBucketStatusLabel(task.status))}</span>
          <span class="post-subline">${escapeHtml(formatTimeAgo(task.created_at))}</span>
        </div>
        <p class="task-problem" style="margin-bottom:0;">${escapeHtml(task.problem_text)}</p>
      </div>
    `
    )
    .join('');
}

function renderDmChatMessagesInto(box, sendBtn, input) {
  if (!box || !activeDmRole) return;

  const isOwnIncoming = isLevel2Unlocked() && appState.profile?.role === activeDmRole;
  const readOnly = isViewingReadOnlySemester();
  if (sendBtn) sendBtn.disabled = readOnly || isOwnIncoming;
  if (input) {
    input.disabled = readOnly || isOwnIncoming;
    input.placeholder = isOwnIncoming
      ? 'Viewing incoming student messages...'
      : readOnly
      ? 'Read-only archive semester'
      : 'Message...';
  }

  box.innerHTML = buildDmMessagesHtml(isOwnIncoming);
  if (isOwnIncoming) {
    box.querySelectorAll('[data-dm-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await updateTaskStatus(Number(btn.dataset.id), btn.dataset.dmStatus);
        renderDmChatMessages();
      });
    });
  }
  box.scrollTop = box.scrollHeight;
}

function renderDmChatMessages() {
  renderDmChatMessagesInto(
    document.getElementById('dm-chat-messages'),
    document.getElementById('btn-dm-send'),
    document.getElementById('dm-chat-input')
  );

  const desktopBox = document.getElementById('kg-dm-chat-messages');
  if (desktopBox) {
    renderDmChatMessagesInto(
      desktopBox,
      document.getElementById('btn-kg-dm-send'),
      document.getElementById('kg-dm-chat-input')
    );
  }
}

function renderDesktopDmThreadPane(targetRole, repName, repAvatar) {
  const pane = document.getElementById('kg-inbox-thread-pane');
  if (!pane) return;

  pane.innerHTML = `
    <div style="display:flex;flex-direction:column;height:100%;min-height:480px;">
      <div class="dm-chat-header" style="padding:16px 20px;border-bottom:1px solid #262626;">
        <div class="dm-avatar" style="width:40px;height:40px;">
          ${repAvatar ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repName)}" referrerpolicy="no-referrer" />` : escapeHtml(targetRole)}
        </div>
        <div class="dm-header-meta">
          <strong style="font-size:15px;">${escapeHtml(repName)}</strong>
          <span class="post-subline">${escapeHtml(getAuthorityChatDescriptor(targetRole))}</span>
        </div>
      </div>
      <div id="kg-dm-chat-messages" class="dm-messages-list" style="flex:1;padding:18px 20px;max-height:none;"></div>
      <form id="form-kg-dm-chat" class="comment-input-row" style="padding:14px 20px;border-top:1px solid #262626;">
        <input id="kg-dm-chat-input" type="text" required minlength="2" maxlength="500" placeholder="Message..." autocomplete="off" />
        <button id="btn-kg-dm-send" type="submit" class="btn btn-primary btn-sm">Send</button>
      </form>
    </div>
  `;

  document.getElementById('form-kg-dm-chat')?.addEventListener('submit', handleDmChatSubmit);
  renderDmChatMessages();
}

function openDmChatModal(targetRole) {
  activeDmRole = targetRole;
  const rep = findRepresentativeProfileForRole(targetRole);
  const repName = rep?.full_name || getAuthorityChatDescriptor(targetRole);
  const repAvatar = getAuthorAvatarUrl(rep);

  document.querySelectorAll('#inbox-dm-list [data-open-dm]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.openDm === targetRole);
  });

  if (window.innerWidth >= 1024 && document.getElementById('kg-inbox-thread-pane')) {
    renderDesktopDmThreadPane(targetRole, repName, repAvatar);
    return;
  }

  const avatarEl = document.getElementById('dm-chat-avatar');
  const nameEl = document.getElementById('dm-chat-name');
  const subEl = document.getElementById('dm-chat-sub');

  if (avatarEl) {
    avatarEl.innerHTML = repAvatar
      ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repName)}" referrerpolicy="no-referrer" />`
      : escapeHtml(targetRole);
  }
  if (nameEl) nameEl.textContent = repName;
  if (subEl) subEl.textContent = getAuthorityChatDescriptor(targetRole);

  renderDmChatMessages();
  openModal('modal-dm-chat');
}

function renderStudentTasks() {
  renderAuthorityDmList();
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
        <div class="empty-state-title">Bucket List clear</div>
        <p>Student helpdesk messages assigned to your role will appear here.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((task) => {
      const studentName = task.profiles?.full_name || 'Student';
      const studentEmail = task.profiles?.email || '';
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
            <span class="status-pill status-${escapeHtml(task.status)}">${escapeHtml(formatBucketStatusLabel(task.status))}</span>
          </div>

          <div class="post-subline" style="margin-bottom: 6px;">
            Roll: ${escapeHtml(studentRoll)} · PRN: ${escapeHtml(studentPrn)}${studentEmail ? ` · ${escapeHtml(studentEmail)}` : ''} · ${escapeHtml(formatTimeAgo(task.created_at))}
          </div>

          <p class="task-problem">${escapeHtml(task.problem_text)}</p>

          <div class="task-footer">
            <div class="post-tags">
              ${
                task.status === 'open'
                  ? `<button type="button" class="btn btn-secondary btn-xs" data-task-status="in_progress" data-id="${task.id}">Mark Processing</button>`
                  : ''
              }
              ${
                task.status !== 'resolved'
                  ? `<button type="button" class="btn btn-success btn-xs" data-task-status="resolved" data-id="${task.id}">Mark Completed</button>`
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
  const authority = isLevel2Unlocked() && isAuthorityRole(role);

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

function renderChatSemesterControls() {
  const selectEl = document.getElementById('chat-semester-select');
  const labelEl = document.getElementById('chat-semester-label');
  const dropdownEl = document.getElementById('chat-semester-dropdown');
  const readonlyBanner = document.getElementById('chat-readonly-banner');

  const active = getActiveSemesterLabel();
  const viewing = getViewingSemesterLabel();
  const semesters = getAvailableSemesters();
  const readOnly = isViewingReadOnlySemester();

  if (labelEl) {
    labelEl.textContent = viewing === active ? viewing : `${viewing} (Archive)`;
  }

  if (selectEl) {
    selectEl.innerHTML = semesters
      .map((sem) => {
        const suffix = sem === active ? ' (Active)' : ' (Archive)';
        return `<option value="${escapeHtml(sem)}" ${sem === viewing ? 'selected' : ''}>${escapeHtml(sem + suffix)}</option>`;
      })
      .join('');
  }

  if (dropdownEl) {
    dropdownEl.innerHTML = semesters
      .map((sem) => {
        const suffix = sem === active ? ' (Active)' : ' (Archive)';
        return `<button type="button" class="chat-semester-option ${sem === viewing ? 'active' : ''}" data-sem-choice="${escapeHtml(sem)}">${escapeHtml(sem + suffix)}</button>`;
      })
      .join('');

    dropdownEl.querySelectorAll('[data-sem-choice]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chosen = btn.dataset.semChoice;
        dropdownEl.classList.add('hidden');
        document.getElementById('chat-semester-trigger')?.setAttribute('aria-expanded', 'false');
        if (!chosen || chosen === getViewingSemesterLabel()) return;
        setViewingSemesterLabel(chosen);
        appState.loadedTabs.clear();
        renderChatSemesterControls();
        if (isViewingReadOnlySemester()) {
          showToast(`Switched to read-only archive (${chosen}).`, 'info');
        } else {
          showToast(`Back on active semester (${chosen}).`, 'success');
        }
        await loadInboxTab();
      });
    });
  }

  readonlyBanner?.classList.toggle('hidden', !readOnly);
}

function renderChatResourceResults() {
  const resultsEl = document.getElementById('chat-resource-results');
  const searchInput = document.getElementById('chat-resource-search');
  if (!resultsEl) return;

  const q = (searchInput?.value || '').trim().toLowerCase();
  const cfg = appState.appConfig || {};
  const faculty = Array.isArray(cfg.faculty_directory) ? cfg.faculty_directory : [];
  const formats = Array.isArray(cfg.format_links) ? cfg.format_links : [];
  const customNotes = Array.isArray(cfg.study_notes_links) ? cfg.study_notes_links : [];

  document.querySelectorAll('#chat-resource-chips [data-chat-res]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.chatRes === activeChatResourceTab);
  });

  if (!q && !activeChatResourceTab) {
    resultsEl.classList.add('hidden');
    resultsEl.innerHTML = '';
    return;
  }

  const cards = [];

  if (!activeChatResourceTab || activeChatResourceTab === 'faculty') {
    const matchedFaculty = faculty.filter((f) => {
      if (!q) return true;
      return `${f.name} ${f.subject} ${f.mobile} ${f.email}`.toLowerCase().includes(q);
    });
    matchedFaculty.forEach((f) => {
      cards.push(`
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(f.name)} · ${escapeHtml(f.subject)}</div>
            <div class="post-subline">${escapeHtml(f.mobile || 'No mobile')} · ${escapeHtml(f.email || 'No email')}</div>
          </div>
          <div class="result-link-actions">
            ${f.mobile ? `<a class="btn btn-secondary btn-xs" href="tel:${escapeHtml(f.mobile)}" style="text-decoration:none;">Call</a>` : ''}
            ${f.email ? `<a class="btn btn-primary btn-xs" href="mailto:${escapeHtml(f.email)}" style="text-decoration:none;">Mail</a>` : ''}
          </div>
        </div>
      `);
    });
    if (activeChatResourceTab === 'faculty' && matchedFaculty.length === 0) {
      cards.push(`<div class="muted-text" style="font-size:12px;">No faculty directory entries found.</div>`);
    }
  }

  if (!activeChatResourceTab || activeChatResourceTab === 'formats') {
    const matchedFormats = formats.filter((f) => {
      if (!q) return true;
      return `${f.title} ${f.category}`.toLowerCase().includes(q);
    });
    matchedFormats.forEach((f) => {
      const safe = sanitizeExternalUrl(f.url);
      cards.push(`
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(f.title)}</div>
            <div class="post-subline">${escapeHtml(f.category || 'Compulsory Format')}</div>
          </div>
          ${safe ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open</a>` : ''}
        </div>
      `);
    });
    if (activeChatResourceTab === 'formats' && matchedFormats.length === 0) {
      cards.push(`<div class="muted-text" style="font-size:12px;">No compulsory format links added yet.</div>`);
    }
  }

  if (!activeChatResourceTab || activeChatResourceTab === 'notes') {
    const activePosts = getCachedPostsForSearch();
    const postDriveNotes = activePosts
      .filter((p) => sanitizeExternalUrl(p.drive_url))
      .map((p) => ({
        title: p.title || 'Study Note',
        subject: p.subject_tag || 'Study Material',
        url: sanitizeExternalUrl(p.drive_url)
      }));
    const allNotes = [
      ...customNotes.map((n) => ({
        title: n.title || 'Study Material',
        subject: n.subject || 'Notes',
        url: sanitizeExternalUrl(n.url)
      })),
      ...postDriveNotes
    ].filter((n) => n.url);

    const matchedNotes = allNotes.filter((n) => {
      if (!q) return true;
      return `${n.title} ${n.subject} notes study material drive`.toLowerCase().includes(q);
    });

    matchedNotes.forEach((n) => {
      cards.push(`
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(n.title)}</div>
            <div class="post-subline">Notes · #${escapeHtml(n.subject)} · @vit.edu Drive</div>
          </div>
          <a class="btn btn-primary btn-xs" href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open</a>
        </div>
      `);
    });
    if (activeChatResourceTab === 'notes' && matchedNotes.length === 0) {
      cards.push(`<div class="muted-text" style="font-size:12px;">No notes or study material Drive links found.</div>`);
    }
  }

  const finalHtml = cards.filter(Boolean).join('');
  resultsEl.classList.remove('hidden');
  resultsEl.innerHTML = finalHtml || `<div class="muted-text" style="font-size:12px;">No matching faculty, formats, or notes.</div>`;
}

export async function loadInboxTab() {
  if (!supabase || !appState.profile?.is_approved) return;

  const chatTier3Btn = document.getElementById('btn-chat-level3-unlock');
  if (chatTier3Btn) {
    chatTier3Btn.classList.toggle('hidden', appState.profile.role !== 'CR');
  }

  renderChatSemesterControls();
  renderChatResourceResults();
  updateInboxModeUI();

  const profile = appState.profile;
  try {
    await Promise.all([loadAppConfigCache(), loadProfilesCache(), renderInboxInstantsBar(true)]);
    renderChatSemesterControls();

    // 1. Always load user's own submitted queries
    const { data: myTasks, error: myErr } = await supabase
      .from('tasks')
      .select('*')
      .eq('student_id', profile.id)
      .order('created_at', { ascending: false });

    if (myErr) throw myErr;
    cachedMyTasks = myTasks || [];

    // 2. In Level 2/3, CR/ACR/BR load consolidated Bucket List for their role/batch
    if (isLevel2Unlocked() && isAuthorityRole(profile.role)) {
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
      cachedAuthorityTasks = (tasksRes.data || []).map((t) => ({
        ...t,
        profiles: profilesMap[t.student_id] || null
      }));
      renderAuthorityTasks(cachedAuthorityTasks);
    } else {
      cachedAuthorityTasks = [];
    }

    renderAuthorityDmList();
    if (
      activeDmRole &&
      (!document.getElementById('modal-dm-chat')?.classList.contains('hidden') || window.innerWidth >= 1024)
    ) {
      renderDmChatMessages();
    }
  } catch (err) {
    showToast(err.message || 'Failed to load Chat.', 'error');
  }
}

async function handleDmChatSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile || !activeDmRole) return;
  if (isViewingReadOnlySemester()) {
    showToast('Switch back to the active semester to send a message.', 'error');
    return;
  }

  const formEl = event.target;
  const input =
    formEl?.querySelector('#kg-dm-chat-input') ||
    formEl?.querySelector('#dm-chat-input') ||
    document.getElementById('dm-chat-input');
  const problemText = (input?.value || '').trim();

  if (problemText.length < 2) {
    showToast('Please type a message first.', 'error');
    return;
  }

  setLoading(true);
  try {
    const { error } = await supabase.from('tasks').insert({
      student_id: appState.profile.id,
      target_role: activeDmRole,
      batch_id: appState.profile.batch_id,
      problem_text: problemText,
      status: 'open'
    });

    if (error) throw error;
    if (input) input.value = '';
    showToast(`Message sent to ${activeDmRole}.`, 'success');
    await loadInboxTab();
  } catch (err) {
    showToast(err.message || 'Failed to send message.', 'error');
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

async function saveCroppedAvatarDataUrl(dataUrl, fieldName = 'avatar_url') {
  if (!supabase || !appState.profile) return;
  if (fieldName === 'authority_avatar_url' && !isAuthorityRole(appState.profile.role)) {
    showToast('Only Nāyakāḥ can upload an Authority Photo.', 'error');
    return;
  }

  setLoading(true);
  try {
    const updatePayload = fieldName === 'authority_avatar_url'
      ? { authority_avatar_url: dataUrl }
      : { avatar_url: dataUrl };

    const { error } = await supabase
      .from('profiles')
      .update(updatePayload)
      .eq('id', appState.profile.id);

    if (error) throw error;

    appState.profile[fieldName] = dataUrl;
    if (appState.profilesById[appState.profile.id]) {
      appState.profilesById[appState.profile.id][fieldName] = dataUrl;
    }
    renderProfileCard();
    renderBottomNavAvatar();
    showToast(
      fieldName === 'authority_avatar_url' ? 'Authority Photo updated!' : 'Profile photo updated!',
      'success'
    );
  } catch (err) {
    showToast(err.message || 'Could not update profile photo.', 'error');
  } finally {
    setLoading(false);
  }
}

async function handleAvatarFileChange(event, fieldName = 'avatar_url') {
  const file = event.target?.files?.[0];
  event.target.value = '';
  if (!file || !supabase || !appState.profile) return;

  if (!file.type.startsWith('image/')) {
    showToast('Please select a valid image file.', 'error');
    return;
  }
  if (fieldName === 'authority_avatar_url' && !isAuthorityRole(appState.profile.role)) {
    showToast('Only Nāyakāḥ can upload an Authority Photo.', 'error');
    return;
  }

  try {
    await openAvatarCropperModal(
      file,
      fieldName === 'authority_avatar_url' ? 'Crop Authority Photo' : 'Crop Profile Photo',
      (dataUrl) => saveCroppedAvatarDataUrl(dataUrl, fieldName)
    );
  } catch (err) {
    showToast(err.message || 'Could not open image cropper.', 'error');
  }
}

function renderProfileCard() {
  const container = document.getElementById('profile-card');
  const profile = appState.profile;
  if (!container || !profile) return;

  const batchCode = profile.batches?.batch_code || appState.batchesById[profile.batch_id] || '—';
  const isNayakaRole = isAuthorityRole(profile.role);
  const useAuthPhoto = isNayakaRole;
  const displayAvatar = useAuthPhoto
    ? (sanitizeAvatarUrl(profile.authority_avatar_url) || sanitizeAvatarUrl(profile.avatar_url))
    : sanitizeAvatarUrl(profile.avatar_url);
  const unlocked3 = isLevel3Unlocked();
  const activeRoleLabel = isLevel2Unlocked() ? getIastRoleLabel(profile.role) : '';
  const bioText = String(profile.bio || '').trim();
  const canResetAuthPhoto = unlocked3 && useAuthPhoto && Boolean(sanitizeAvatarUrl(profile.authority_avatar_url));
  const canClearBio = unlocked3 && Boolean(bioText);

  container.innerHTML = `
    <div class="profile-clean-top">
      <button type="button" id="btn-profile-dp-lightbox" class="profile-clean-avatar-btn" aria-label="View profile photo">
        <div class="profile-clean-avatar-inner">
          ${
            displayAvatar
              ? `<img src="${escapeHtml(displayAvatar)}" alt="${escapeHtml(profile.full_name)}" referrerpolicy="no-referrer" />`
              : escapeHtml(getInitials(profile.full_name))
          }
        </div>
      </button>

      <div class="profile-clean-meta">
        <div class="profile-clean-name-row">
          <span class="profile-clean-name">${escapeHtml(profile.full_name)}</span>
          ${activeRoleLabel ? `<span class="profile-clean-role-badge">${escapeHtml(activeRoleLabel)}</span>` : ''}
        </div>
        <div class="profile-clean-submeta">Roll ${escapeHtml(profile.roll_no || '—')} · ${escapeHtml(batchCode)} · PRN ${escapeHtml(profile.prn || '—')}</div>
        ${bioText ? `<div class="profile-clean-bio">${escapeHtml(bioText)}</div>` : ''}
        <div class="profile-clean-actions">
          <button id="btn-change-photo" type="button" class="btn btn-secondary btn-xs">${useAuthPhoto ? 'Authority Photo' : 'Change Photo'}</button>
          <input id="profile-avatar-input" type="file" accept="image/*" class="hidden" />
          <button id="btn-edit-bio" type="button" class="btn btn-secondary btn-xs">${bioText ? 'Edit Bio' : 'Add Bio'}</button>
          ${canResetAuthPhoto ? `<button id="btn-reset-auth-photo" type="button" class="btn btn-danger btn-xs">Reset Authority Photo</button>` : ''}
          ${canClearBio ? `<button id="btn-clear-bio" type="button" class="btn btn-danger btn-xs">Clear bio</button>` : ''}
        </div>
      </div>
    </div>
  `;

  document.getElementById('btn-profile-dp-lightbox')?.addEventListener('click', () => {
    if (displayAvatar) openDpLightbox(displayAvatar, profile.full_name);
  });

  const fileInput = document.getElementById('profile-avatar-input');
  document.getElementById('btn-change-photo')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', (e) =>
    handleAvatarFileChange(e, useAuthPhoto ? 'authority_avatar_url' : 'avatar_url')
  );

  document.getElementById('btn-edit-bio')?.addEventListener('click', () => {
    const inp = document.getElementById('edit-bio-input');
    const cnt = document.getElementById('edit-bio-count');
    if (inp) inp.value = bioText;
    if (cnt) cnt.textContent = String(bioText.length);
    openModal('modal-edit-bio');
  });

  document.getElementById('btn-reset-auth-photo')?.addEventListener('click', async () => {
    if (!unlocked3 || !window.confirm('Reset Authority Photo back to default?')) return;
    setLoading(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ authority_avatar_url: null })
        .eq('id', profile.id);
      if (error) throw error;
      profile.authority_avatar_url = null;
      if (appState.profilesById[profile.id]) appState.profilesById[profile.id].authority_avatar_url = null;
      renderProfileCard();
      renderBottomNavAvatar();
      showToast('Authority Photo reset.', 'info');
    } catch (err) {
      showToast(err.message || 'Could not reset photo.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-clear-bio')?.addEventListener('click', async () => {
    if (!unlocked3 || !window.confirm('Clear this bio?')) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('profiles').update({ bio: null }).eq('id', profile.id);
      if (error) throw error;
      profile.bio = null;
      if (appState.profilesById[profile.id]) appState.profilesById[profile.id].bio = null;
      renderProfileCard();
      showToast('Bio cleared.', 'info');
    } catch (err) {
      showToast(err.message || 'Could not clear bio.', 'error');
    } finally {
      setLoading(false);
    }
  });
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

  const targetSem = getViewingSemesterLabel();

  if (subtitleEl) {
    subtitleEl.textContent = `${selectedTtBatch} · ${selectedTtDay} · ${targetSem}`;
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
    const rows = (data || []).filter((slot) => (slot.semester || 'SY-C Semester 3') === targetSem);
    const canManageTt = isLevel2Unlocked() && appState.profile.role === 'CR';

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
              canManageTt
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

    if (canManageTt) {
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

async function loadSavedSection() {
  const host = document.getElementById('saved-posts-list');
  if (!host) return;
  host.innerHTML = `
    <div id="saved-posts-sublist"></div>
    <div id="saved-reels-sublist" style="margin-top: 14px;"></div>
  `;
  await Promise.all([
    loadSavedPostsInto(document.getElementById('saved-posts-sublist')),
    loadSavedReelsInto(document.getElementById('saved-reels-sublist'))
  ]);
}

function inferSemesterDocCategory(doc) {
  if (doc?.category === 'exam') return 'exam';
  if (doc?.category === 'timeline') return 'timeline';
  const titleLower = String(doc?.title || '').toLowerCase();
  if (/(exam|cia|assessment|test guideline|midsem|endsem)/i.test(titleLower)) {
    return 'exam';
  }
  return 'timeline';
}

function getSemesterDocsForDrawer(category) {
  const activeSem = getViewingSemesterLabel();
  const docsMap =
    appState.appConfig?.semester_documents && typeof appState.appConfig.semester_documents === 'object'
      ? appState.appConfig.semester_documents
      : {};
  let list = Array.isArray(docsMap[activeSem]) ? [...docsMap[activeSem]] : [];
  const legacyPlan = sanitizeExternalUrl(appState.appConfig?.semester_plan_url);
  if (!list.length && legacyPlan) {
    list = [{ id: 'legacy', title: 'Semester Plan & Timetable PDF', url: legacyPlan, category: 'timeline' }];
  }
  return list
    .map((item, rawIndex) => ({ item, rawIndex, cat: inferSemesterDocCategory(item) }))
    .filter((entry) => entry.cat === category);
}

function renderSemesterDocCategoryList(category, listElId, toggleBtnId, formElId) {
  const listEl = document.getElementById(listElId);
  const toggleBtn = document.getElementById(toggleBtnId);
  const formEl = document.getElementById(formElId);
  if (!listEl) return;

  const canManage = isLevel2Unlocked();
  const activeSem = getViewingSemesterLabel();
  toggleBtn?.classList.toggle('hidden', !canManage);
  if (!canManage) formEl?.classList.add('hidden');

  const items = getSemesterDocsForDrawer(category);
  if (!items.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No ${category === 'exam' ? 'Exam' : 'Timeline'} links yet</div>
        <p>${canManage ? 'Click + Add Link above to add Drive links for ' + escapeHtml(activeSem) + '.' : 'Links added by Nāyakāḥ will appear here.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = items
    .map(({ item, rawIndex }) => {
      const safeUrl = sanitizeExternalUrl(item?.url);
      return `
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(item?.title || 'Document')}</div>
            <div class="post-subline">${escapeHtml(activeSem)} · Google Drive</div>
          </div>
          <div class="result-link-actions">
            ${
              safeUrl
                ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open</a>`
                : ''
            }
            ${
              canManage && item.id !== 'legacy'
                ? `<button type="button" class="btn btn-danger btn-xs" data-remove-drawer-doc="${rawIndex}">Delete</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  if (canManage) {
    listEl.querySelectorAll('[data-remove-drawer-doc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.removeDrawerDoc);
        const docsMap = { ...(appState.appConfig?.semester_documents || {}) };
        const semList = Array.isArray(docsMap[activeSem]) ? [...docsMap[activeSem]] : [];
        semList.splice(idx, 1);
        docsMap[activeSem] = semList;

        setLoading(true);
        try {
          await saveAppConfigFields({ semester_documents: docsMap });
          renderProfileDrawerContent();
          showToast('Document link removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Could not remove link.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }
}

function renderTestResultLinks() {
  const listEl = document.getElementById('test-result-links-list');
  const addToggleBtn = document.getElementById('btn-toggle-add-result-link');
  const addForm = document.getElementById('form-add-result-link');
  if (!listEl) return;

  const canEdit = isLevel3Unlocked();
  addToggleBtn?.classList.toggle('hidden', !canEdit);
  if (!canEdit) addForm?.classList.add('hidden');

  const links = Array.isArray(appState.appConfig?.test_result_links)
    ? appState.appConfig.test_result_links
    : [];

  if (!links.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No test result links yet</div>
        <p>${canEdit ? 'Click + Add Link above to publish an official result Drive folder.' : 'Official result Drive links added by Kakṣānāyakaḥ will appear here.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = links
    .map((item, idx) => {
      const safeUrl = sanitizeExternalUrl(item?.url);
      return `
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(item?.title || 'Test Result Link')}</div>
            <div class="muted-text" style="font-size: 11px;">Google Drive</div>
          </div>
          <div class="result-link-actions">
            ${
              safeUrl
                ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open</a>`
                : ''
            }
            ${
              canEdit
                ? `<button type="button" class="btn btn-danger btn-xs" data-remove-result-link="${idx}">Remove</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  if (canEdit) {
    listEl.querySelectorAll('[data-remove-result-link]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const index = Number(btn.dataset.removeResultLink);
        const nextLinks = links.filter((_, i) => i !== index);
        setLoading(true);
        try {
          await saveAppConfigFields({ test_result_links: nextLinks });
          renderTestResultLinks();
          showToast('Result link removed.', 'success');
        } catch (err) {
          showToast(err.message || 'Could not update result links.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }
}

function updateProfileDrawerTabsUI() {
  document.querySelectorAll('#profile-drawer-tabs [data-drawer-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.drawerTab === activeDrawerTab);
  });
  document.getElementById('drawer-panel-timeline')?.classList.toggle('hidden', activeDrawerTab !== 'timeline');
  document.getElementById('drawer-panel-exam')?.classList.toggle('hidden', activeDrawerTab !== 'exam');
  document.getElementById('drawer-panel-result')?.classList.toggle('hidden', activeDrawerTab !== 'result');
}

function renderProfileDrawerContent() {
  const semLabelEl = document.getElementById('profile-menu-sem-label');
  if (semLabelEl) semLabelEl.textContent = `${getViewingSemesterLabel()} · Timeline, Exam & Results`;

  updateProfileDrawerTabsUI();

  renderSemesterDocCategoryList('timeline', 'drawer-timeline-list', 'btn-toggle-add-timeline-doc', 'form-add-timeline-doc');
  renderSemesterDocCategoryList('exam', 'drawer-exam-list', 'btn-toggle-add-exam-doc', 'form-add-exam-doc');
  renderTestResultLinks();
}

export async function openProfileDrawerAtTab(tabKey = 'timeline') {
  activeDrawerTab = tabKey;
  openModal('modal-profile-menu');
  renderProfileDrawerContent();
  try {
    await loadAppConfigCache(true);
  } catch (err) {
    console.warn('Could not refresh app_config:', err);
  }
  renderProfileDrawerContent();
}

async function openProfileMenuModal() {
  await openProfileDrawerAtTab('timeline');
}

export async function openProfileSavedTab() {
  showingProfileTimetable = false;
  profileSubTab = 'saved';
  await switchTab('profile');
}

export async function openProfileTimetableSubView() {
  showingProfileTimetable = true;
  await switchTab('profile');
}

export async function openNotesFilterInInbox() {
  activeChatResourceTab = 'notes';
  await switchTab('inbox');
  renderChatResourceResults();
}

async function loadActiveProfileSubPanel() {
  if (showingProfileTimetable) {
    await loadTimetable();
    return;
  }
  if (profileSubTab === 'posts') {
    await renderProfileUserPostsGrid(document.getElementById('profile-user-posts-grid'), {
      renderPostCardHtml,
      bindPostCardActions,
      loadPostInteractions,
      attachProfiles
    });
  } else if (profileSubTab === 'notices') {
    await renderNoticesAndResultsTab(document.getElementById('profile-notices-list'));
  } else {
    await loadSavedSection();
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

  const tier2Btn = document.getElementById('btn-profile-level2-unlock');
  const tierPill = document.getElementById('profile-tier-pill');
  const eligible2 = isLevel2Eligible(appState.profile, appState.appConfig);
  const unlocked2 = isLevel2Unlocked();

  if (tier2Btn) {
    tier2Btn.classList.toggle('hidden', !eligible2);
    tier2Btn.title = unlocked2 ? 'Return to Student View' : 'Nāyakaḥ Access';
  }
  if (tierPill) {
    tierPill.classList.add('hidden');
  }

  renderProfileCard();

  const addTtBtn = document.getElementById('btn-add-timetable');
  if (addTtBtn) {
    addTtBtn.classList.toggle('hidden', !(isLevel2Unlocked() && appState.profile.role === 'CR'));
  }

  updateProfileSubTabUI();
  await Promise.all([
    loadProfileHighlights(),
    loadActiveProfileSubPanel()
  ]);
}

function updateProfileSubTabUI() {
  document.querySelectorAll('#profile-sub-tabs [data-profile-tab]').forEach((btn) => {
    btn.classList.toggle('active', !showingProfileTimetable && btn.dataset.profileTab === profileSubTab);
  });
  document.getElementById('profile-posts-panel')?.classList.toggle('hidden', showingProfileTimetable || profileSubTab !== 'posts');
  document.getElementById('profile-notices-panel')?.classList.toggle('hidden', showingProfileTimetable || profileSubTab !== 'notices');
  document.getElementById('profile-saved-panel')?.classList.toggle('hidden', showingProfileTimetable || profileSubTab !== 'saved');
  document.getElementById('profile-timetable-panel')?.classList.toggle('hidden', !showingProfileTimetable);
}

/* ==================== MODULE INIT ==================== */

export function initInboxAndProfileModule() {
  document.getElementById('form-dm-chat')?.addEventListener('submit', handleDmChatSubmit);

  // Stealth Kakṣānāyakaḥ trigger: 2-second long press on Chat semester header (with short-tap dropdown)
  const semTrigger = document.getElementById('chat-semester-trigger');
  const semDropdown = document.getElementById('chat-semester-dropdown');
  let stealthHoldTimer = null;
  let suppressNextSemClick = false;

  const cancelStealthHold = () => {
    if (stealthHoldTimer !== null) {
      clearTimeout(stealthHoldTimer);
      stealthHoldTimer = null;
    }
  };

  if (semTrigger) {
    semTrigger.addEventListener('pointerdown', (event) => {
      if (event.button && event.button !== 0) return;
      suppressNextSemClick = false;
      cancelStealthHold();
      stealthHoldTimer = setTimeout(() => {
        stealthHoldTimer = null;
        suppressNextSemClick = true;
        semDropdown?.classList.add('hidden');
        semTrigger.setAttribute('aria-expanded', 'false');
        if (navigator.vibrate) navigator.vibrate(25);
        if (appState.profile?.role === 'CR') {
          if (isLevel3Unlocked()) {
            openAdminModal();
          } else {
            openTierUnlockModal(3);
          }
        }
      }, 2000);
    });

    semTrigger.addEventListener('pointerup', cancelStealthHold);
    semTrigger.addEventListener('pointercancel', cancelStealthHold);
    semTrigger.addEventListener('pointerleave', cancelStealthHold);
    semTrigger.addEventListener('contextmenu', (e) => e.preventDefault());

    semTrigger.addEventListener('click', (event) => {
      event.stopPropagation();
      if (suppressNextSemClick) {
        suppressNextSemClick = false;
        return;
      }
      const nextOpen = semDropdown?.classList.contains('hidden');
      semDropdown?.classList.toggle('hidden', !nextOpen);
      semTrigger.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    });
  }

  document.addEventListener('click', (event) => {
    if (semDropdown && !semDropdown.classList.contains('hidden')) {
      if (!event.target.closest('.chat-semester-wrap')) {
        semDropdown.classList.add('hidden');
        semTrigger?.setAttribute('aria-expanded', 'false');
      }
    }
  });

  document.getElementById('chat-resource-search')?.addEventListener('input', renderChatResourceResults);
  document.querySelectorAll('#chat-resource-chips [data-chat-res]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.chatRes;
      activeChatResourceTab = activeChatResourceTab === target ? '' : target;
      renderChatResourceResults();
    });
  });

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
      showingProfileTimetable = false;
      profileSubTab = btn.dataset.profileTab || 'posts';
      updateProfileSubTabUI();
      await loadActiveProfileSubPanel();
    });
  });

  document.getElementById('btn-profile-level2-unlock')?.addEventListener('click', () => {
    if (isLevel2Unlocked()) {
      lockToLevel1();
    } else {
      openTierUnlockModal(2);
    }
  });
  document.getElementById('profile-tier-pill')?.addEventListener('click', lockToLevel1);
  document.getElementById('btn-profile-logout-top')?.addEventListener('click', handleLogout);
  document.getElementById('btn-profile-menu')?.addEventListener('click', openProfileMenuModal);

  document.querySelectorAll('#profile-drawer-tabs [data-drawer-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeDrawerTab = btn.dataset.drawerTab || 'timeline';
      renderProfileDrawerContent();
    });
  });

  const wireDrawerDocForm = (category, toggleBtnId, cancelBtnId, formId, titleInputId, urlInputId) => {
    document.getElementById(toggleBtnId)?.addEventListener('click', () => {
      document.getElementById(formId)?.classList.remove('hidden');
    });
    document.getElementById(cancelBtnId)?.addEventListener('click', () => {
      document.getElementById(formId)?.classList.add('hidden');
    });
    document.getElementById(formId)?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!isLevel2Unlocked()) {
        showToast('Unlock Nāyakaḥ access first.', 'error');
        return;
      }
      const title = document.getElementById(titleInputId)?.value.trim() || '';
      const url = sanitizeExternalUrl(document.getElementById(urlInputId)?.value.trim() || '');
      if (!title || !url) {
        showToast('Enter a valid title and Google Drive URL.', 'error');
        return;
      }
      const activeSem = getViewingSemesterLabel();
      const docsMap = { ...(appState.appConfig?.semester_documents || {}) };
      const semList = Array.isArray(docsMap[activeSem]) ? [...docsMap[activeSem]] : [];
      semList.push({ id: String(Date.now()), title, url, category, added_at: new Date().toISOString() });
      docsMap[activeSem] = semList;

      setLoading(true);
      try {
        await saveAppConfigFields({ semester_documents: docsMap });
        document.getElementById(formId)?.reset();
        document.getElementById(formId)?.classList.add('hidden');
        renderProfileDrawerContent();
        showToast(`${category === 'exam' ? 'Exam' : 'Timeline'} Drive link added!`, 'success');
      } catch (err) {
        showToast(err.message || 'Could not save document link.', 'error');
      } finally {
        setLoading(false);
      }
    });
  };

  wireDrawerDocForm('timeline', 'btn-toggle-add-timeline-doc', 'btn-cancel-timeline-doc', 'form-add-timeline-doc', 'timeline-doc-title', 'timeline-doc-url');
  wireDrawerDocForm('exam', 'btn-toggle-add-exam-doc', 'btn-cancel-exam-doc', 'form-add-exam-doc', 'exam-doc-title', 'exam-doc-url');

  document.getElementById('btn-toggle-add-result-link')?.addEventListener('click', () => {
    document.getElementById('form-add-result-link')?.classList.remove('hidden');
  });
  document.getElementById('btn-cancel-result-link')?.addEventListener('click', () => {
    document.getElementById('form-add-result-link')?.classList.add('hidden');
  });
  document.getElementById('form-add-result-link')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) {
      showToast('Unlock Kakṣānāyakaḥ first to add test result links.', 'error');
      return;
    }
    const title = document.getElementById('result-link-title')?.value.trim() || '';
    const rawUrl = document.getElementById('result-link-url')?.value.trim() || '';
    const safeUrl = sanitizeExternalUrl(rawUrl);
    if (!title || !safeUrl) {
      showToast('Enter a valid title and Google Drive URL.', 'error');
      return;
    }

    const currentLinks = Array.isArray(appState.appConfig?.test_result_links)
      ? appState.appConfig.test_result_links
      : [];
    const nextLinks = [...currentLinks, { title, url: safeUrl, added_at: new Date().toISOString() }];
    setLoading(true);
    try {
      await saveAppConfigFields({ test_result_links: nextLinks });
      document.getElementById('form-add-result-link')?.reset();
      document.getElementById('form-add-result-link')?.classList.add('hidden');
      renderTestResultLinks();
      showToast('Test result link added!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not save test result link.', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Edit 1-line bio modal handlers
  const bioInput = document.getElementById('edit-bio-input');
  bioInput?.addEventListener('input', () => {
    const cnt = document.getElementById('edit-bio-count');
    if (cnt) cnt.textContent = String((bioInput.value || '').length);
  });
  document.getElementById('form-edit-bio')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile) return;
    const nextBio = (document.getElementById('edit-bio-input')?.value || '').trim().slice(0, 100);
    setLoading(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ bio: nextBio || null })
        .eq('id', appState.profile.id);
      if (error) throw error;
      appState.profile.bio = nextBio || null;
      if (appState.profilesById[appState.profile.id]) {
        appState.profilesById[appState.profile.id].bio = nextBio || null;
      }
      closeModal('modal-edit-bio');
      renderProfileCard();
      showToast('Bio updated!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not update bio.', 'error');
    } finally {
      setLoading(false);
    }
  });
}
