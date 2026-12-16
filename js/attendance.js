import {
  appState,
  canWriteToBatch,
  escapeHtml,
  formatCountdown,
  getActiveSemesterLabel,
  getAllowedBatchesForWrite,
  getShortRollNo,
  hasAuthorityFlag,
  isLevel2Unlocked,
  isLevel3Unlocked,
  loadAppConfigCache,
  loadProfilesCache,
  openModal,
  setLoading,
  showToast,
  supabase
} from './config.js';

let cachedAttSessions = [];
let cachedAttRecords = [];
let activeRollCallSessionId = null;
let rollCallFilterMode = 'all'; // 'all' | 'present' | 'absent'
let attCountdownTimer = null;
let resolvedAttendanceTable = 'attendance_entries';

function isMissingTableError(err) {
  const msg = String(err?.message || '');
  return (
    err?.code === '42P01' ||
    err?.code === 'PGRST205' ||
    /Could not find the table/i.test(msg) ||
    /does not exist/i.test(msg)
  );
}

function stopAttCountdownTimer() {
  if (attCountdownTimer) {
    clearInterval(attCountdownTimer);
    attCountdownTimer = null;
  }
}

function startAttCountdownTimer() {
  stopAttCountdownTimer();
  attCountdownTimer = setInterval(() => {
    const modal = document.getElementById('modal-attendance');
    if (!modal || modal.classList.contains('hidden')) {
      stopAttCountdownTimer();
      return;
    }
    document.querySelectorAll('[data-att-countdown]').forEach((el) => {
      const iso = el.dataset.attCountdown;
      el.textContent = iso ? formatCountdown(iso) : '';
    });
  }, 1000);
}

async function fetchAttendanceData() {
  if (!supabase || !appState.profile?.is_approved) return;

  const [sessionsRes] = await Promise.all([
    supabase
      .from('attendance_sessions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(120),
    loadAppConfigCache(true),
    loadProfilesCache()
  ]);

  let recordsRes = await supabase.from(resolvedAttendanceTable).select('*');
  if (recordsRes.error && isMissingTableError(recordsRes.error)) {
    resolvedAttendanceTable =
      resolvedAttendanceTable === 'attendance_entries' ? 'attendance_records' : 'attendance_entries';
    recordsRes = await supabase.from(resolvedAttendanceTable).select('*');
  }

  if (sessionsRes.error) throw sessionsRes.error;
  if (recordsRes.error) throw recordsRes.error;

  cachedAttSessions = sessionsRes.data || [];
  cachedAttRecords = recordsRes.data || [];
}

function getRecordsMapForSession(sessionId) {
  const map = new Map();
  cachedAttRecords.forEach((r) => {
    if (String(r.session_id) === String(sessionId)) {
      map.set(r.student_id, r);
    }
  });
  return map;
}

function getTargetStudentsForSession(session) {
  const profiles = Object.values(appState.profilesById || {});
  return profiles
    .filter((p) => p.is_approved && (session.batch_id === null || p.batch_id === session.batch_id))
    .sort((a, b) => {
      const na = Number(getShortRollNo(a.roll_no));
      const nb = Number(getShortRollNo(b.roll_no));
      if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''));
    });
}

/* ==================== LEVEL 1 STUDENT ATTENDANCE VIEW ==================== */

function renderStudentAttendanceView() {
  const checkinEl = document.getElementById('attendance-active-checkin');
  const summaryEl = document.getElementById('attendance-personal-summary');
  const logEl = document.getElementById('attendance-student-log');
  if (!checkinEl || !logEl || !appState.profile) return;

  const myId = appState.profile.id;
  const myBatchId = appState.profile.batch_id;
  const nowMs = Date.now();

  const relevantSessions = cachedAttSessions.filter(
    (s) => s.batch_id === null || s.batch_id === myBatchId
  );

  const activeCheckinSessions = relevantSessions.filter(
    (s) => !s.is_finalized && (!s.closes_at || new Date(s.closes_at).getTime() > nowMs)
  );

  if (!activeCheckinSessions.length) {
    checkinEl.innerHTML = `
      <div class="card-box" style="text-align: center;">
        <div class="muted-text" style="font-size: 13px;">No active Upasthiti session right now.</div>
      </div>
    `;
  } else {
    checkinEl.innerHTML = activeCheckinSessions
      .map((s) => {
        const recMap = getRecordsMapForSession(s.id);
        const myRec = recMap.get(myId);
        const isPresent = myRec?.status === 'present';
        const batchLabel = s.batch_id ? (appState.batchesById[s.batch_id] || 'Lab') : 'All Batches';
        const needsCode = Boolean(String(s.passcode || '').trim());

        return `
          <div class="att-checkin-card" style="border-color: rgba(255, 153, 51, 0.35);">
            <div class="task-top" style="margin-bottom: 6px;">
              <div>
                <div class="author-name" style="font-size: 15px;">${escapeHtml(s.subject_name)} (${escapeHtml(s.subject_code)})</div>
                <div class="post-subline">${escapeHtml(s.lecture_time)} · ${escapeHtml(s.session_type)} (${escapeHtml(batchLabel)}) · ${escapeHtml(s.location)}</div>
              </div>
              ${
                s.closes_at
                  ? `<span class="pill-badge pill-saffron" data-att-countdown="${escapeHtml(s.closes_at)}">${escapeHtml(formatCountdown(s.closes_at))}</span>`
                  : `<span class="pill-badge pill-saffron">Open</span>`
              }
            </div>

            ${
              isPresent
                ? `<div class="pill-badge pill-cat-Feedback" style="width: fit-content; margin-top: 6px;">✓ Upasthita</div>`
                : `<form class="form-row att-checkin-form" data-att-checkin="${escapeHtml(s.id)}" style="margin-top: 8px; align-items: center;">
                    ${
                      needsCode
                        ? `<input type="text" class="att-code-input" maxlength="4" required placeholder="4-digit code" autocomplete="off" />`
                        : ''
                    }
                    <button type="submit" class="btn btn-saffron btn-sm" style="flex: 1;">Mark Upasthita</button>
                  </form>`
            }
          </div>
        `;
      })
      .join('');

    checkinEl.querySelectorAll('[data-att-checkin]').forEach((form) => {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const sessionId = form.dataset.attCheckin;
        const enteredCode = (form.querySelector('.att-code-input')?.value || '').trim();
        await handleStudentSelfCheckin(sessionId, enteredCode);
      });
    });
  }

  const recordedSessions = relevantSessions.filter((s) => {
    if (s.is_finalized) return true;
    const recMap = getRecordsMapForSession(s.id);
    if (recMap.has(myId)) return true;
    return Boolean(s.closes_at && new Date(s.closes_at).getTime() <= nowMs);
  });

  let presentCount = 0;
  recordedSessions.forEach((s) => {
    const rec = getRecordsMapForSession(s.id).get(myId);
    if (rec?.status === 'present') presentCount += 1;
  });

  if (summaryEl) {
    summaryEl.textContent = `Upasthita: ${presentCount} / ${recordedSessions.length} Recorded Sessions`;
  }

  if (!recordedSessions.length) {
    logEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No recorded Upasthiti yet</div>
        <p>Your recorded lectures and lab attendance will show here.</p>
      </div>
    `;
    return;
  }

  logEl.innerHTML = recordedSessions
    .map((s) => {
      const rec = getRecordsMapForSession(s.id).get(myId);
      const isPresent = rec?.status === 'present';
      const dateStr = new Date(s.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const batchLabel = s.batch_id ? (appState.batchesById[s.batch_id] || 'Lab') : 'Theory';
      return `
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(s.subject_name)} (${escapeHtml(s.subject_code)})</div>
            <div class="post-subline">${escapeHtml(dateStr)} · ${escapeHtml(s.lecture_time)} · ${escapeHtml(batchLabel)} · ${escapeHtml(s.location)}</div>
          </div>
          <span class="pill-badge ${isPresent ? 'pill-cat-Feedback' : 'pill-cat-Defaulter'}">${isPresent ? 'Upasthita' : 'Anupasthita'}</span>
        </div>
      `;
    })
    .join('');
}

async function handleStudentSelfCheckin(sessionId, enteredCode) {
  const session = cachedAttSessions.find((s) => String(s.id) === String(sessionId));
  if (!session || !appState.profile) return;

  if (session.is_finalized) {
    showToast('This attendance sheet is already finalized.', 'error');
    return;
  }
  if (session.closes_at && new Date(session.closes_at).getTime() <= Date.now()) {
    showToast('Check-in window has closed for this session.', 'error');
    return;
  }
  if (session.passcode && String(session.passcode).trim().toLowerCase() !== enteredCode.toLowerCase()) {
    showToast('Incorrect 4-digit attendance code.', 'error');
    return;
  }

  setLoading(true);
  try {
    await upsertAttendanceRecord(session.id, appState.profile.id, 'present', true);
    showToast('Marked Upasthita!', 'success');
    await fetchAttendanceData();
    renderAttendanceModalBody();
  } catch (err) {
    showToast(err.message || 'Could not mark Upasthita.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== AMĀTYA & MŪLA-TANTRA VIEW ==================== */

async function upsertAttendanceRecord(sessionId, studentId, status, markedBySelf = false) {
  const payload = {
    session_id: sessionId,
    student_id: studentId,
    status,
    marked_by_self: Boolean(markedBySelf),
    marked_by: appState.profile.id
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await supabase
      .from(resolvedAttendanceTable)
      .upsert(payload, { onConflict: 'session_id,student_id' });
    if (!res.error) return;
    if (isMissingTableError(res.error)) {
      resolvedAttendanceTable =
        resolvedAttendanceTable === 'attendance_entries' ? 'attendance_records' : 'attendance_entries';
      continue;
    }
    const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
    if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(payload, missingCol[1])) {
      delete payload[missingCol[1]];
      continue;
    }
    if (res.error.code === '42P10' || /no unique or exclusion constraint/i.test(String(res.error.message || ''))) {
      break;
    }
    throw res.error;
  }

  const recMap = getRecordsMapForSession(sessionId);
  const existing = recMap.get(studentId);
  if (existing) {
    const upd = { ...payload };
    delete upd.session_id;
    delete upd.student_id;
    const { error } = await supabase.from(resolvedAttendanceTable).update(upd).eq('id', existing.id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from(resolvedAttendanceTable).insert(payload);
  if (error) throw error;
}

function renderAuthoritySessionsList() {
  const listEl = document.getElementById('attendance-sessions-list');
  const rollCallEl = document.getElementById('attendance-rollcall-panel');
  const authControlsEl = document.getElementById('attendance-auth-controls');
  const lockedBanner = document.getElementById('attendance-locked-banner');
  if (!listEl) return;

  const lockedByL3 = Boolean(appState.appConfig?.attendance_locked_by_cr) && !isLevel3Unlocked();
  const canAtt = hasAuthorityFlag('can_attendance');

  lockedBanner?.classList.toggle('hidden', !lockedByL3);
  authControlsEl?.classList.toggle('hidden', lockedByL3 || !canAtt);

  if (activeRollCallSessionId) {
    listEl.classList.add('hidden');
    rollCallEl?.classList.remove('hidden');
    renderRollCallSheet(activeRollCallSessionId, lockedByL3 || !canAtt);
    return;
  }

  rollCallEl?.classList.add('hidden');
  listEl.classList.remove('hidden');

  const manageable = cachedAttSessions.filter(
    (s) => isLevel3Unlocked() || canWriteToBatch(s.batch_id)
  );

  if (!manageable.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No attendance sessions yet</div>
        <p>${lockedByL3 || !canAtt ? 'No sessions available for your batch.' : 'Tap + New Session above to start a roll call.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = manageable
    .map((s) => {
      const targetStudents = getTargetStudentsForSession(s);
      const recMap = getRecordsMapForSession(s.id);
      const presentCount = targetStudents.filter((stu) => recMap.get(stu.id)?.status === 'present').length;
      const batchLabel = s.batch_id ? (appState.batchesById[s.batch_id] || 'Lab') : 'All Batches';
      const dateStr = new Date(s.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

      return `
        <div class="tracker-admin-card" data-open-att-session="${escapeHtml(s.id)}">
          <div class="admin-user-top">
            <div>
              <div class="post-author-line">
                <strong>${escapeHtml(s.subject_name)} (${escapeHtml(s.subject_code)})</strong>
                <span class="pill-badge pill-batch">${escapeHtml(s.session_type)} · ${escapeHtml(batchLabel)}</span>
              </div>
              <div class="post-subline">${escapeHtml(dateStr)} · ${escapeHtml(s.lecture_time)} · ${escapeHtml(s.location)}</div>
              <div class="post-subline" style="margin-top: 3px;">${presentCount} / ${targetStudents.length} Upasthita</div>
            </div>
            <span class="pill-badge ${s.is_finalized ? 'pill-cat-Feedback' : 'pill-saffron'}">${s.is_finalized ? 'Finalized' : 'Active'}</span>
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-open-att-session]').forEach((card) => {
    card.addEventListener('click', () => {
      activeRollCallSessionId = card.dataset.openAttSession;
      rollCallFilterMode = 'all';
      renderAuthoritySessionsList();
    });
  });
}

function renderRollCallSheet(sessionId, readOnlyLocked) {
  const session = cachedAttSessions.find((s) => String(s.id) === String(sessionId));
  if (!session) {
    activeRollCallSessionId = null;
    renderAuthoritySessionsList();
    return;
  }

  const headcountEl = document.getElementById('att-headcount-badge');
  const metaEl = document.getElementById('att-sheet-meta');
  const finalizeBtn = document.getElementById('btn-att-finalize');
  const listEl = document.getElementById('att-rollcall-list');

  const targetStudents = getTargetStudentsForSession(session);
  const recMap = getRecordsMapForSession(session.id);
  const presentCount = targetStudents.filter((stu) => recMap.get(stu.id)?.status === 'present').length;
  const batchLabel = session.batch_id ? (appState.batchesById[session.batch_id] || 'Lab') : 'All Batches';

  if (headcountEl) headcountEl.textContent = `${presentCount} / ${targetStudents.length} Upasthita`;
  if (metaEl) {
    metaEl.textContent = `${session.subject_name} (${session.subject_code}) · ${session.lecture_time} · ${session.session_type} (${batchLabel}) · ${session.location}`;
  }

  const sheetLockedForMe = readOnlyLocked || (session.is_finalized && !isLevel3Unlocked());
  if (finalizeBtn) {
    finalizeBtn.classList.toggle('hidden', session.is_finalized || sheetLockedForMe);
  }

  document.querySelectorAll('#att-filter-tabs [data-att-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.attFilter === rollCallFilterMode);
  });

  const filtered = targetStudents.filter((stu) => {
    const isPresent = recMap.get(stu.id)?.status === 'present';
    if (rollCallFilterMode === 'present') return isPresent;
    if (rollCallFilterMode === 'absent') return !isPresent;
    return true;
  });

  if (!listEl) return;
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">No students in this filter</div></div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((stu) => {
      const shortRoll = getShortRollNo(stu.roll_no);
      const isPresent = recMap.get(stu.id)?.status === 'present';
      return `
        <div class="att-roll-row">
          <div class="att-roll-left">
            <span class="att-short-roll">${escapeHtml(shortRoll)}</span>
            <span class="att-student-name">${escapeHtml(stu.full_name)}</span>
          </div>
          <button
            type="button"
            class="att-toggle-btn ${isPresent ? 'is-present' : ''}"
            data-toggle-att-student="${escapeHtml(stu.id)}"
            data-next-status="${isPresent ? 'absent' : 'present'}"
            ${sheetLockedForMe ? 'disabled' : ''}
          >
            ${isPresent ? 'Upasthita' : 'Anupasthita'}
          </button>
        </div>
      `;
    })
    .join('');

  if (!sheetLockedForMe) {
    listEl.querySelectorAll('[data-toggle-att-student]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const stuId = btn.dataset.toggleAttStudent;
        const nextStatus = btn.dataset.nextStatus;
        setLoading(true);
        try {
          await upsertAttendanceRecord(session.id, stuId, nextStatus);
          await fetchAttendanceData();
          renderAuthoritySessionsList();
        } catch (err) {
          showToast(err.message || 'Could not update roll call.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }
}

function handleExportAttendanceCsv() {
  const session = cachedAttSessions.find((s) => String(s.id) === String(activeRollCallSessionId));
  if (!session) return;

  const targetStudents = getTargetStudentsForSession(session);
  const recMap = getRecordsMapForSession(session.id);

  const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const headers = ['Official Roll No', 'Short Roll No', 'Name', 'PRN', 'Batch', 'Status'];
  const rows = targetStudents.map((stu) => {
    const isPresent = recMap.get(stu.id)?.status === 'present';
    const batchCode = appState.batchesById[stu.batch_id] || '';
    return [
      stu.roll_no || '',
      getShortRollNo(stu.roll_no),
      stu.full_name || '',
      stu.prn || '',
      batchCode,
      isPresent ? 'Upasthita' : 'Anupasthita'
    ];
  });

  const csvContent = '\uFEFF' + [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const slug = String(session.subject_code || session.subject_name || 'attendance')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}-attendance.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('Attendance CSV exported!', 'success');
}

function renderAttendanceModalBody() {
  const stuView = document.getElementById('attendance-student-view');
  const authView = document.getElementById('attendance-authority-view');
  const subtitleEl = document.getElementById('attendance-modal-subtitle');

  const isAuthView = isLevel2Unlocked();
  stuView?.classList.toggle('hidden', isAuthView);
  authView?.classList.toggle('hidden', !isAuthView);

  if (isAuthView) {
    if (subtitleEl) {
      subtitleEl.textContent = isLevel3Unlocked()
        ? 'Mūla-Tantra · Manage, verify & export Upasthiti'
        : 'Amātya · Create & verify batch roll-call';
    }
    renderAuthoritySessionsList();
  } else {
    if (subtitleEl) subtitleEl.textContent = 'Check in to live sessions & review your Upasthiti';
    renderStudentAttendanceView();
  }
}

export async function refreshAttendanceData() {
  if (!supabase || !appState.profile?.is_approved) return;
  try {
    await fetchAttendanceData();
    const modal = document.getElementById('modal-attendance');
    if (modal && !modal.classList.contains('hidden')) {
      renderAttendanceModalBody();
    }
  } catch {
    // Non-fatal background refresh
  }
}

export async function openAttendancePortal() {
  if (!supabase || !appState.profile?.is_approved) return;

  activeRollCallSessionId = null;
  document.getElementById('form-create-attendance')?.classList.add('hidden');
  openModal('modal-attendance');
  startAttCountdownTimer();

  setLoading(true);
  try {
    await fetchAttendanceData();
    renderAttendanceModalBody();
  } catch (err) {
    showToast(err.message || 'Attendance portal unavailable yet.', 'error');
  } finally {
    setLoading(false);
  }
}

export function initAttendanceModule() {
  window.addEventListener('kakshagram:modal-closed', (event) => {
    if (event.detail?.modalId === 'modal-attendance') {
      stopAttCountdownTimer();
    }
  });

  document.getElementById('btn-toggle-create-att')?.addEventListener('click', () => {
    const form = document.getElementById('form-create-attendance');
    form?.classList.toggle('hidden');

    const batchSelect = document.getElementById('att-batch');
    if (batchSelect) {
      const allowed = getAllowedBatchesForWrite().filter((b) => b !== 'ALL');
      const opts = allowed.length ? allowed : ['B1', 'B2', 'B3'];
      batchSelect.innerHTML = opts.map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
    }
  });

  document.getElementById('btn-cancel-create-att')?.addEventListener('click', () => {
    document.getElementById('form-create-attendance')?.reset();
    document.getElementById('form-create-attendance')?.classList.add('hidden');
  });

  document.getElementById('att-session-type')?.addEventListener('change', (event) => {
    document.getElementById('att-batch-group')?.classList.toggle('hidden', event.target.value !== 'Lab');
  });

  document.getElementById('form-create-attendance')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile || !isLevel2Unlocked()) return;
    if (Boolean(appState.appConfig?.attendance_locked_by_cr) && !isLevel3Unlocked()) {
      showToast('Upasthiti is currently locked by Mūla-Tantra.', 'error');
      return;
    }
    if (!hasAuthorityFlag('can_attendance')) {
      showToast('Attendance permission is disabled for your account.', 'error');
      return;
    }

    const subjectName = document.getElementById('att-subject-name').value.trim();
    const subjectCode = document.getElementById('att-subject-code').value.trim();
    const lectureTime = document.getElementById('att-lecture-time').value.trim();
    const location = document.getElementById('att-location').value.trim();
    const sessionType = document.getElementById('att-session-type').value;
    const batchCode = sessionType === 'Lab' ? document.getElementById('att-batch').value : 'ALL';
    const batchId = sessionType === 'Lab' ? (appState.batchesByCode[batchCode] ?? null) : null;

    if (!canWriteToBatch(batchId)) {
      showToast('You can only create attendance sessions for your allowed batches.', 'error');
      return;
    }

    const minsRaw = document.getElementById('att-closes-in').value;
    const closesAt = minsRaw ? new Date(Date.now() + Number(minsRaw) * 60000).toISOString() : null;
    const passcode = document.getElementById('att-passcode').value.trim() || null;

    setLoading(true);
    try {
      const payload = {
        created_by: appState.profile.id,
        subject_name: subjectName,
        subject_code: subjectCode,
        lecture_time: lectureTime,
        session_type: sessionType,
        batch_id: batchId,
        location,
        closes_at: closesAt,
        passcode,
        is_finalized: false,
        semester: getActiveSemesterLabel()
      };

      const { data, error } = await supabase
        .from('attendance_sessions')
        .insert(payload)
        .select('id')
        .single();
      if (error) throw error;

      document.getElementById('form-create-attendance')?.reset();
      document.getElementById('form-create-attendance')?.classList.add('hidden');
      document.getElementById('att-batch-group')?.classList.add('hidden');
      showToast('Attendance session created!', 'success');
      await fetchAttendanceData();
      if (data?.id) activeRollCallSessionId = data.id;
      renderAttendanceModalBody();
    } catch (err) {
      showToast(err.message || 'Could not create attendance session.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-att-back-sessions')?.addEventListener('click', () => {
    activeRollCallSessionId = null;
    renderAuthoritySessionsList();
  });

  document.querySelectorAll('#att-filter-tabs [data-att-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rollCallFilterMode = btn.dataset.attFilter;
      renderAuthoritySessionsList();
    });
  });

  document.getElementById('btn-att-finalize')?.addEventListener('click', async () => {
    if (!activeRollCallSessionId || !supabase) return;
    if (!window.confirm('Finalize this Upasthiti sheet? Amātya will no longer be able to edit it.')) return;
    setLoading(true);
    try {
      const { error } = await supabase
        .from('attendance_sessions')
        .update({ is_finalized: true })
        .eq('id', activeRollCallSessionId);
      if (error) throw error;
      showToast('Attendance sheet finalized!', 'success');
      await fetchAttendanceData();
      renderAuthoritySessionsList();
    } catch (err) {
      showToast(err.message || 'Could not finalize session.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-att-export-csv')?.addEventListener('click', handleExportAttendanceCsv);
}
