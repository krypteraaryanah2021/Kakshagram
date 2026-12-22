/**
 * Kakshagram v2 Shared Features Module
 * - Square Avatar Cropper (Zoom + Drag X/Y) & DP Lightbox
 * - Settings Modal (Edit Profile, Locked My Info, Password Reset, Notif Toggles)
 * - Your Activity (2-pane: Interactions newest-first, Posts, Account History)
 * - Report a Problem (saved to Supabase `problem_reports`)
 * - Switch Accounts (IAST headings, step down/up smoothly without logout)
 * - Compliant Music Embed Parser (YouTube / YT Music >= 200x200, autoplay=0; Spotify embed)
 * - Red Unread Count Badges (`#ff3040` with cutout border)
 */

import {
  appState,
  closeModal,
  escapeHtml,
  formatTimeAgo,
  getIastRoleLabel,
  getInitials,
  isLevel2Eligible,
  isLevel2Unlocked,
  isLevel3Unlocked,
  openModal,
  sanitizeAvatarUrl,
  sanitizeExternalUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';

/* ==================== DP LIGHTBOX ==================== */

export function openDpLightbox(imgUrl, caption = '') {
  const safe = sanitizeAvatarUrl(imgUrl);
  if (!safe) return;
  const img = document.getElementById('kg-lightbox-img');
  const cap = document.getElementById('kg-lightbox-caption');
  if (img) img.src = safe;
  if (cap) cap.textContent = caption || '';
  openModal('modal-dp-lightbox');
}

/* ==================== SQUARE AVATAR CROPPER (ZOOM + DRAG X/Y) ==================== */

let cropState = {
  img: null,
  objectUrl: '',
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
  dragging: false,
  startX: 0,
  startY: 0,
  onSave: null,
  bound: false
};

function updateCropPreviewTransform() {
  const preview = document.getElementById('kg-crop-preview-img');
  if (!preview || !cropState.img) return;
  const stageSize = 260;
  const iw = cropState.img.naturalWidth || 1;
  const ih = cropState.img.naturalHeight || 1;
  const baseScale = Math.max(stageSize / iw, stageSize / ih);
  const scale = baseScale * cropState.zoom;

  const drawW = iw * scale;
  const drawH = ih * scale;
  const maxShiftX = Math.max(0, (drawW - stageSize) / 2);
  const maxShiftY = Math.max(0, (drawH - stageSize) / 2);

  cropState.offsetX = Math.max(-maxShiftX, Math.min(maxShiftX, cropState.offsetX));
  cropState.offsetY = Math.max(-maxShiftY, Math.min(maxShiftY, cropState.offsetY));

  preview.style.width = `${drawW}px`;
  preview.style.height = `${drawH}px`;
  preview.style.transform = `translate(calc(-50% + ${cropState.offsetX}px), calc(-50% + ${cropState.offsetY}px))`;
}

function bindCropperControls() {
  if (cropState.bound) return;
  cropState.bound = true;

  const stage = document.getElementById('kg-crop-stage');
  const zoomInput = document.getElementById('kg-crop-zoom');
  const saveBtn = document.getElementById('btn-crop-save');
  const cancelBtn = document.getElementById('btn-crop-cancel');

  zoomInput?.addEventListener('input', () => {
    cropState.zoom = Number(zoomInput.value) || 1;
    updateCropPreviewTransform();
  });

  stage?.addEventListener('pointerdown', (e) => {
    cropState.dragging = true;
    cropState.startX = e.clientX - cropState.offsetX;
    cropState.startY = e.clientY - cropState.offsetY;
    stage.setPointerCapture?.(e.pointerId);
  });
  stage?.addEventListener('pointermove', (e) => {
    if (!cropState.dragging) return;
    cropState.offsetX = e.clientX - cropState.startX;
    cropState.offsetY = e.clientY - cropState.startY;
    updateCropPreviewTransform();
  });
  const endDrag = () => {
    cropState.dragging = false;
  };
  stage?.addEventListener('pointerup', endDrag);
  stage?.addEventListener('pointercancel', endDrag);

  cancelBtn?.addEventListener('click', () => {
    if (cropState.objectUrl) URL.revokeObjectURL(cropState.objectUrl);
    cropState.objectUrl = '';
    closeModal('modal-avatar-crop');
  });

  saveBtn?.addEventListener('click', async () => {
    if (!cropState.img || !cropState.onSave) return;
    const outSize = 320;
    const stageSize = 260;
    const iw = cropState.img.naturalWidth || 1;
    const ih = cropState.img.naturalHeight || 1;
    const baseScale = Math.max(stageSize / iw, stageSize / ih);
    const scale = baseScale * cropState.zoom;

    const canvas = document.createElement('canvas');
    canvas.width = outSize;
    canvas.height = outSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const ratio = outSize / stageSize;
    const drawW = iw * scale * ratio;
    const drawH = ih * scale * ratio;
    const dx = outSize / 2 - drawW / 2 + cropState.offsetX * ratio;
    const dy = outSize / 2 - drawH / 2 + cropState.offsetY * ratio;

    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, outSize, outSize);
    ctx.drawImage(cropState.img, dx, dy, drawW, drawH);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    const cb = cropState.onSave;
    if (cropState.objectUrl) URL.revokeObjectURL(cropState.objectUrl);
    cropState.objectUrl = '';
    closeModal('modal-avatar-crop');
    await cb(dataUrl);
  });
}

export async function openAvatarCropperModal(file, titleText, onSave) {
  bindCropperControls();
  const objectUrl = URL.createObjectURL(file);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not read the selected image.'));
    el.src = objectUrl;
  });

  cropState.img = img;
  cropState.objectUrl = objectUrl;
  cropState.zoom = 1;
  cropState.offsetX = 0;
  cropState.offsetY = 0;
  cropState.onSave = onSave;

  const titleEl = document.getElementById('avatar-crop-title');
  const preview = document.getElementById('kg-crop-preview-img');
  const zoomInput = document.getElementById('kg-crop-zoom');
  if (titleEl) titleEl.textContent = titleText || 'Crop Photo';
  if (zoomInput) zoomInput.value = '1';
  if (preview) preview.src = objectUrl;

  openModal('modal-avatar-crop');
  updateCropPreviewTransform();
}

/* ==================== SETTINGS MODAL ==================== */

export function openSettingsModal({ onOpenEditBio } = {}) {
  const body = document.getElementById('settings-modal-body');
  const me = appState.profile;
  if (!body || !me) return;

  const batchCode = appState.batchesById[me.batch_id] || me.batches?.batch_code || '—';
  const prefs = me.notif_prefs && typeof me.notif_prefs === 'object'
    ? me.notif_prefs
    : { assignments: true, deadlines: true, dms: true, cr_ai: true };

  body.innerHTML = `
    <div class="card-box stack-form" style="gap:8px;">
      <span class="filter-label" style="margin-bottom:0;">Edit Profile</span>
      <p class="muted-text">Only your 1-line bio (max 100 chars) and display photo are editable.</p>
      <button type="button" id="btn-settings-edit-bio" class="btn btn-secondary btn-sm">Edit Bio</button>
    </div>

    <div class="card-box stack-form" style="gap:6px;">
      <span class="filter-label" style="margin-bottom:0;">My Info (Locked)</span>
      <div class="summary-row"><span class="muted-text">Name</span><strong>${escapeHtml(me.full_name)}</strong></div>
      <div class="summary-row"><span class="muted-text">Roll · Batch · PRN</span><span>${escapeHtml(me.roll_no || '—')} · ${escapeHtml(batchCode)} · ${escapeHtml(me.prn || '—')}</span></div>
      <div class="summary-row"><span class="muted-text">Email</span><span style="word-break:break-all;">${escapeHtml(me.email || '—')}</span></div>
      <div class="summary-row"><span class="muted-text">Mobile</span><span>${escapeHtml(me.mobile_no || me.mobile || '—')}</span></div>
    </div>

    <div class="card-box stack-form" style="gap:8px;">
      <span class="filter-label" style="margin-bottom:0;">Password Reset</span>
      <p class="muted-text">Send a password reset link to your registered @vit.edu email.</p>
      <button type="button" id="btn-settings-reset-pw" class="btn btn-secondary btn-sm">Send Password Reset Email</button>
    </div>

    <div class="card-box stack-form" style="gap:8px;">
      <span class="filter-label" style="margin-bottom:0;">Notifications</span>
      <label class="toggle-row"><input type="checkbox" id="pref-assignments" ${prefs.assignments !== false ? 'checked' : ''} /> <span>Assignments</span></label>
      <label class="toggle-row"><input type="checkbox" id="pref-deadlines" ${prefs.deadlines !== false ? 'checked' : ''} /> <span>Upcoming Deadlines</span></label>
      <label class="toggle-row"><input type="checkbox" id="pref-dms" ${prefs.dms !== false ? 'checked' : ''} /> <span>Direct Messages</span></label>
      <label class="toggle-row"><input type="checkbox" id="pref-crai" ${prefs.cr_ai !== false ? 'checked' : ''} /> <span>CR AI Replies</span></label>
      <button type="button" id="btn-settings-save-prefs" class="btn btn-primary btn-sm">Save Notification Settings</button>
    </div>
  `;

  document.getElementById('btn-settings-edit-bio')?.addEventListener('click', () => {
    closeModal('modal-settings');
    if (typeof onOpenEditBio === 'function') onOpenEditBio();
  });

  document.getElementById('btn-settings-reset-pw')?.addEventListener('click', async () => {
    if (!supabase || !me.email) return;
    setLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(me.email);
      if (error) throw error;
      showToast('Password reset email sent!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not send reset email.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-settings-save-prefs')?.addEventListener('click', async () => {
    if (!supabase) return;
    const notif_prefs = {
      assignments: Boolean(document.getElementById('pref-assignments')?.checked),
      deadlines: Boolean(document.getElementById('pref-deadlines')?.checked),
      dms: Boolean(document.getElementById('pref-dms')?.checked),
      cr_ai: Boolean(document.getElementById('pref-crai')?.checked)
    };
    setLoading(true);
    try {
      const { error } = await supabase.from('profiles').update({ notif_prefs }).eq('id', me.id);
      if (error) throw error;
      me.notif_prefs = notif_prefs;
      showToast('Notification settings saved.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not save preferences.', 'error');
    } finally {
      setLoading(false);
    }
  });

  openModal('modal-settings');
}

/* ==================== YOUR ACTIVITY (2-PANE) ==================== */

let currentActivityTab = 'interactions';

async function loadActivityPane(tabKey) {
  currentActivityTab = tabKey;
  const contentEl = document.getElementById('activity-pane-content');
  if (!contentEl || !supabase || !appState.profile) return;

  document.querySelectorAll('#activity-nav-tabs [data-act-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.actTab === tabKey);
  });

  contentEl.innerHTML = `<div class="muted-text" style="padding:16px;">Loading...</div>`;
  const uid = appState.profile.id;

  try {
    if (tabKey === 'interactions') {
      const [likesRes, commentsRes] = await Promise.all([
        supabase.from('post_reactions').select('id, post_id, reaction_type, created_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(50),
        supabase.from('post_comments').select('id, post_id, body, created_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(50)
      ]);
      const items = [
        ...(likesRes.data || []).map((r) => ({ kind: r.reaction_type === 'ack' ? 'Seen' : 'Like', text: `Post #${r.post_id}`, created_at: r.created_at })),
        ...(commentsRes.data || []).map((c) => ({ kind: 'Comment', text: c.body, created_at: c.created_at }))
      ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

      if (!items.length) {
        contentEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">No interactions yet</div><p>Likes and comments will appear newest-first.</p></div>`;
        return;
      }
      contentEl.innerHTML = items
        .map(
          (it) => `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="result-link-title">${escapeHtml(it.kind)}</div>
              <div class="post-subline">${escapeHtml(it.text)}</div>
            </div>
            <span class="muted-text" style="font-size:11px;">${escapeHtml(formatTimeAgo(it.created_at))}</span>
          </div>`
        )
        .join('');
    } else if (tabKey === 'posts') {
      const { data } = await supabase
        .from('posts')
        .select('id, title, subject_tag, is_archived, created_at')
        .eq('author_id', uid)
        .eq('is_story', false)
        .order('created_at', { ascending: false })
        .limit(40);
      const rows = data || [];
      if (!rows.length) {
        contentEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">No posts published</div></div>`;
        return;
      }
      contentEl.innerHTML = rows
        .map(
          (p) => `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="result-link-title">${escapeHtml(p.title)}</div>
              <div class="post-subline">#${escapeHtml(p.subject_tag || 'Notice')} ${p.is_archived ? '· Archived' : '· Active'}</div>
            </div>
            <span class="muted-text" style="font-size:11px;">${escapeHtml(formatTimeAgo(p.created_at))}</span>
          </div>`
        )
        .join('');
    } else {
      const me = appState.profile;
      const batchCode = appState.batchesById[me.batch_id] || '—';
      contentEl.innerHTML = `
        <div class="card-box stack-form" style="gap:6px;">
          <div class="summary-row"><span class="muted-text">Account Joined</span><span>${escapeHtml(me.created_at ? new Date(me.created_at).toLocaleDateString() : '—')}</span></div>
          <div class="summary-row"><span class="muted-text">Current Role</span><strong>${escapeHtml(getIastRoleLabel(me.role))} (${escapeHtml(me.role)})</strong></div>
          <div class="summary-row"><span class="muted-text">Batch</span><span>${escapeHtml(batchCode)}</span></div>
          <div class="summary-row"><span class="muted-text">Approved</span><span>${me.is_approved ? 'Yes' : 'Pending'}</span></div>
        </div>
      `;
    }
  } catch (err) {
    contentEl.innerHTML = `<div class="empty-state"><p>${escapeHtml(err.message || 'Could not load activity.')}</p></div>`;
  }
}

export function openYourActivityModal() {
  document.querySelectorAll('#activity-nav-tabs [data-act-tab]').forEach((btn) => {
    btn.onclick = () => loadActivityPane(btn.dataset.actTab);
  });
  openModal('modal-activity');
  loadActivityPane('interactions');
}

/* ==================== SWITCH ACCOUNTS (IAST, NO LOGOUT) ==================== */

export function openSwitchAccountsModal({ onLockToTier1, onOpenGate }) {
  const body = document.getElementById('switch-accounts-body');
  const me = appState.profile;
  if (!body || !me) return;

  const eligible2 = isLevel2Eligible(me, appState.appConfig);
  const isCr = me.role === 'CR';
  const curTier = appState.accessTier || 1;
  const avatar = sanitizeAvatarUrl(curTier >= 2 ? (me.authority_avatar_url || me.avatar_url) : me.avatar_url);

  const items = [
    {
      tier: 1,
      title: 'Student View',
      sub: 'Level 1 · Neutral Instagram view',
      active: curTier === 1,
      enabled: true
    }
  ];

  if (eligible2) {
    items.push({
      tier: 2,
      title: me.role === 'ACR' ? 'Upakakṣānāyakaḥ' : me.role === 'BR' ? 'Gaṇanāyakaḥ' : 'Nāyakaḥ',
      sub: `Level 2 · ${me.role} active view`,
      active: curTier === 2,
      enabled: true
    });
  }

  if (isCr) {
    items.push({
      tier: 3,
      title: 'Kakṣānāyakaḥ',
      sub: 'Level 3 · Full governance view',
      active: curTier === 3,
      enabled: true
    });
  }

  body.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;padding-bottom:10px;border-bottom:1px solid var(--kg-border);">
      <div class="avatar-circle" style="width:44px;height:44px;">
        ${avatar ? `<img src="${escapeHtml(avatar)}" alt="" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(me.full_name))}
      </div>
      <div>
        <strong style="display:block;">${escapeHtml(me.full_name)}</strong>
        <span class="muted-text" style="font-size:12px;">${escapeHtml(getIastRoleLabel(me.role))}</span>
      </div>
    </div>
    ${items
      .map(
        (it) => `
        <button type="button" class="dm-row-v2" data-switch-tier="${it.tier}">
          <div style="flex:1;">
            <strong style="display:block;font-size:14px;color:var(--kg-text);">${escapeHtml(it.title)}</strong>
            <span class="muted-text" style="font-size:12px;">${escapeHtml(it.sub)}</span>
          </div>
          ${it.active ? `<span class="profile-clean-role-badge">Active</span>` : `<span class="muted-text">&rsaquo;</span>`}
        </button>`
      )
      .join('')}
  `;

  body.querySelectorAll('[data-switch-tier]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = Number(btn.dataset.switchTier);
      closeModal('modal-switch-accounts');
      if (target === curTier) return;
      if (target === 1) {
        if (typeof onLockToTier1 === 'function') await onLockToTier1();
        return;
      }
      // Step down (3 -> 2) smoothly without password
      if (curTier === 3 && target === 2) {
        const { setStoredAccessTier } = await import('./config.js');
        const { refreshAccessLevelUI } = await import('./auth.js');
        setStoredAccessTier(2);
        await refreshAccessLevelUI();
        showToast('Switched to Level 2 (Nāyakaḥ) view.', 'info');
        return;
      }
      // Step up requires Sanskrit gate
      if (typeof onOpenGate === 'function') onOpenGate(target);
    });
  });

  openModal('modal-switch-accounts');
}

/* ==================== REPORT A PROBLEM ==================== */

export function initReportProblemModal() {
  const form = document.getElementById('form-report-problem');
  if (!form || form.dataset.bound === '1') return;
  form.dataset.bound = '1';

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile) return;
    const text = (document.getElementById('report-problem-text')?.value || '').trim();
    if (text.length < 5) {
      showToast('Please describe the issue briefly.', 'error');
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.from('problem_reports').insert({
        reporter_id: appState.profile.id,
        body: text,
        status: 'open'
      });
      if (error) throw error;
      form.reset();
      closeModal('modal-report-problem');
      showToast('Report submitted to CR.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not submit report.', 'error');
    } finally {
      setLoading(false);
    }
  });
}

/* ==================== COMPLIANT MUSIC LINK EMBEDS ==================== */

export function parseMusicMeta(rawUrl, title = '', artist = '', startSec = 0) {
  const safe = sanitizeExternalUrl(rawUrl);
  if (!safe) return null;
  const start = Math.max(0, Number(startSec) || 0);

  try {
    const u = new URL(safe);
    const host = u.hostname.toLowerCase();

    // Spotify track/episode/album/playlist
    if (host.includes('spotify.com')) {
      const m = u.pathname.match(/\/(track|album|playlist|episode)\/([A-Za-z0-9]+)/);
      if (m) {
        return {
          provider: 'spotify',
          id: m[2],
          kind: m[1],
          url: safe,
          title: String(title || '').trim(),
          artist: String(artist || '').trim(),
          start_sec: start
        };
      }
    }

    // YouTube / YT Music
    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      let vid = '';
      if (host.includes('youtu.be')) vid = u.pathname.replace('/', '').split('/')[0];
      else if (u.searchParams.get('v')) vid = u.searchParams.get('v');
      else {
        const em = u.pathname.match(/\/(embed|shorts)\/([A-Za-z0-9_-]{6,20})/);
        if (em) vid = em[2];
      }
      if (vid && /^[A-Za-z0-9_-]{6,20}$/.test(vid)) {
        return {
          provider: 'youtube',
          id: vid,
          url: safe,
          title: String(title || '').trim(),
          artist: String(artist || '').trim(),
          start_sec: start
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function renderMusicEmbedCardHtml(musicMeta) {
  if (!musicMeta || !musicMeta.id) return '';
  const safeUrl = sanitizeExternalUrl(musicMeta.url);
  const label = [musicMeta.title, musicMeta.artist].filter(Boolean).join(' · ') || 'Attached Track';

  if (musicMeta.provider === 'spotify') {
    const embedSrc = `https://open.spotify.com/embed/${encodeURIComponent(musicMeta.kind || 'track')}/${encodeURIComponent(musicMeta.id)}?utm_source=generator`;
    return `
      <div class="kg-music-card">
        <div class="kg-music-head">
          <strong>${escapeHtml(label)}</strong>
          ${safeUrl ? `<a class="kg-music-fallback-chip" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Open in Spotify</a>` : ''}
        </div>
        <iframe class="kg-music-embed-spotify" src="${escapeHtml(embedSrc)}" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="${escapeHtml(label)}"></iframe>
      </div>
    `;
  }

  // YouTube / YT Music: >= 200x200px visible, autoplay=0 (tap-to-play)
  const startParam = musicMeta.start_sec > 0 ? `&start=${Number(musicMeta.start_sec)}` : '';
  const ytEmbed = `https://www.youtube.com/embed/${encodeURIComponent(musicMeta.id)}?autoplay=0&rel=0${startParam}`;
  return `
    <div class="kg-music-card">
      <div class="kg-music-head">
        <strong>${escapeHtml(label)}</strong>
        ${safeUrl ? `<a class="kg-music-fallback-chip" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Open in YT Music</a>` : ''}
      </div>
      <iframe class="kg-music-embed-yt" src="${escapeHtml(ytEmbed)}" allow="clipboard-write; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="${escapeHtml(label)}"></iframe>
    </div>
  `;
}

/* ==================== RED UNREAD BADGES ==================== */

function setBadgeCount(elId, count) {
  const el = document.getElementById(elId);
  if (!el) return;
  const n = Math.max(0, Number(count) || 0);
  if (n === 0) {
    el.classList.add('hidden');
    el.textContent = '0';
  } else {
    el.classList.remove('hidden');
    el.textContent = n > 99 ? '99+' : String(n);
  }
}

export async function refreshUnreadBadges({ upcomingDeadlineCount = null } = {}) {
  if (!supabase || !appState.profile?.is_approved) return;
  const uid = appState.profile.id;

  try {
    const [dmRes, aiRes] = await Promise.all([
      supabase.from('dm_messages').select('id', { count: 'exact', head: true }).eq('recipient_id', uid).eq('is_read', false),
      supabase.from('cr_ai_questions').select('id', { count: 'exact', head: true }).eq('user_id', uid).eq('status', 'replied').eq('reply_is_read', false)
    ]);

    const dmUnread = dmRes.error ? 0 : (dmRes.count || 0);
    const aiUnread = aiRes.error ? 0 : (aiRes.count || 0);

    setBadgeCount('badge-side-messages', dmUnread);
    setBadgeCount('badge-mobile-messages', dmUnread);
    setBadgeCount('badge-floating-messages', dmUnread);
    setBadgeCount('badge-more-crai', aiUnread);
    setBadgeCount('badge-side-more', aiUnread);
    setBadgeCount('badge-mobile-more', aiUnread);

    if (upcomingDeadlineCount !== null) {
      setBadgeCount('badge-side-notifs', upcomingDeadlineCount);
      setBadgeCount('badge-mobile-notifs', upcomingDeadlineCount);
    }
  } catch {
    // Non-fatal if v2 migration hasn't been executed yet
  }
}
