import {
  ALLOWED_EMAIL_DOMAIN,
  SHEET_WEBHOOK_URL,
  appState,
  closeModal,
  escapeHtml,
  getAuthorDisplayIdentity,
  getInitials,
  getStoredAccessTier,
  hasAuthorityFlag,
  isLevel2Eligible,
  isLevel2Unlocked,
  isLevel3Unlocked,
  isSheetWebhookConfigured,
  isSupabaseConfigured,
  loadAppConfigCache,
  loadBatchesCache,
  loadNayakaPublicProfiles,
  openModal,
  sanitizeAvatarUrl,
  setLoading,
  setStoredAccessTier,
  showToast,
  supabase
} from './config.js';
import {
  initFeedModule,
  loadHomeFeed,
  loadReelsFeed,
  loadSearchCatalog,
  renderDesktopNotificationsDrawer
} from './feed.js';
import {
  initInboxAndProfileModule,
  loadInboxTab,
  loadProfileTab,
  openNotesFilterInInbox,
  openProfileSavedTab,
  openProfileTimetableSubView
} from './inbox.js';
import {
  initAdminModule,
  openAdminModal,
  openCreateModal,
  openCreateModalWithShare,
  refreshPendingApprovalBadge
} from './admin.js';
import { initAttendanceModule, openAttendancePortal } from './attendance.js';
import {
  cleanShareUrlQuery,
  clearPendingShareAfterUnlock,
  consumePendingSharePayload,
  getPendingShareAfterUnlock,
  setPendingShareAfterUnlock
} from './share.js';
import { initSanskritGates, openSanskritGate } from './sanskrit_gates.js';
import {
  getSavedInitialRoute,
  initHashRouter,
  initPullToRefresh,
  initVisibilitySync,
  syncUrlHashRoute
} from './app_ux_helpers.js';

const VIEWS = ['view-login', 'view-onboarding', 'view-pending', 'view-app'];

function showView(viewId) {
  VIEWS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', id !== viewId);
  });
}

/* ==================== SERVICE WORKER REGISTRATION ==================== */

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    });
  }
}

/* ==================== AUTH & SESSION HANDLING ==================== */

async function signInWithGoogle() {
  if (!supabase) {
    showToast('Configure Supabase credentials in js/config.js first.', 'error');
    return;
  }

  const redirectUrl = `${window.location.origin}${window.location.pathname}`;
  setLoading(true);
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        queryParams: {
          hd: 'vit.edu',
          prompt: 'select_account'
        }
      }
    });
    if (error) throw error;
  } catch (err) {
    setLoading(false);
    showToast(err.message || 'Google sign-in failed.', 'error');
  }
}

export async function handleLogout() {
  if (!supabase) return;
  setLoading(true);
  try {
    await supabase.auth.signOut();
    setStoredAccessTier(1);
    appState.viewingSemester = null;
    appState.session = null;
    appState.user = null;
    appState.profile = null;
    appState.loadedTabs.clear();
    showView('view-login');
    showToast('Signed out successfully.', 'info');
  } catch (err) {
    showToast(err.message || 'Failed to sign out.', 'error');
  } finally {
    setLoading(false);
  }
}

async function fetchOwnProfile(userId) {
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error) throw error;
  if (data && !data.batches && data.batch_id) {
    data.batches = { id: data.batch_id, batch_code: appState.batchesById[data.batch_id] || '' };
  }
  return data;
}

function renderPendingSummary(profile) {
  const box = document.getElementById('pending-profile-summary');
  if (!box || !profile) return;
  const batchCode = profile.batches?.batch_code || appState.batchesById[profile.batch_id] || '—';

  box.innerHTML = `
    <div class="summary-row"><span class="muted-text">Name</span><strong>${escapeHtml(profile.full_name)}</strong></div>
    <div class="summary-row"><span class="muted-text">Email</span><span>${escapeHtml(profile.email)}</span></div>
    <div class="summary-row"><span class="muted-text">PRN</span><span>${escapeHtml(profile.prn)}</span></div>
    <div class="summary-row"><span class="muted-text">Roll No</span><span>${escapeHtml(profile.roll_no)}</span></div>
    <div class="summary-row"><span class="muted-text">Batch</span><span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span></div>
  `;
}

async function handleSession(session) {
  if (!session || !session.user) {
    appState.session = null;
    appState.user = null;
    appState.profile = null;
    showView('view-login');
    return;
  }

  const email = (session.user.email || '').trim().toLowerCase();
  if (!email.endsWith(ALLOWED_EMAIL_DOMAIN)) {
    await supabase.auth.signOut();
    appState.session = null;
    appState.user = null;
    appState.profile = null;
    showView('view-login');
    showToast('Access restricted: Only @vit.edu Google accounts are allowed.', 'error', 5000);
    return;
  }

  appState.session = session;
  appState.user = session.user;

  setLoading(true);
  try {
    await Promise.all([loadBatchesCache(), loadAppConfigCache()]);
    const profile = await fetchOwnProfile(session.user.id);

    if (!profile) {
      // First-time user -> Onboarding Form
      const emailDisplay = document.getElementById('onboarding-email-display');
      if (emailDisplay) emailDisplay.textContent = `Signed in as ${email}`;

      const nameInput = document.getElementById('onboard-name');
      if (nameInput && !nameInput.value && session.user.user_metadata?.full_name) {
        nameInput.value = session.user.user_metadata.full_name;
      }

      showView('view-onboarding');
      return;
    }

    appState.profile = profile;

    if (!profile.is_approved) {
      setStoredAccessTier(1);
      renderPendingSummary(profile);
      showView('view-pending');
      return;
    }

    // Validate restored tier from sessionStorage (defaults to Level 1 for everyone)
    const storedTier = getStoredAccessTier();
    if (storedTier >= 3 && profile.role === 'CR') {
      setStoredAccessTier(3);
    } else if (storedTier >= 2 && isLevel2Eligible(profile, appState.appConfig)) {
      setStoredAccessTier(2);
    } else {
      setStoredAccessTier(1);
    }

    await enterApprovedApp();
  } catch (err) {
    console.error('Session bootstrap error:', err);
    showToast(err.message || 'Unable to load your profile.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== ONBOARDING & GOOGLE SHEET WEBHOOK ==================== */

async function logOnboardingToGoogleSheet(payload) {
  if (!isSheetWebhookConfigured()) return;

  try {
    await fetch(SHEET_WEBHOOK_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    // Non-blocking: student onboarding succeeds in Supabase even if webhook fails
    console.warn('Google Sheet webhook warning:', err);
  }
}

async function handleOnboardingSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.user) return;

  const fullName = document.getElementById('onboard-name').value.trim();
  const prn = document.getElementById('onboard-prn').value.trim();
  const rollNo = document.getElementById('onboard-roll').value.trim();
  const batchCode = document.getElementById('onboard-batch').value;
  const mobile = document.getElementById('onboard-mobile').value.trim();

  const batchId = appState.batchesByCode[batchCode];
  if (!batchId) {
    showToast('Please select a valid batch (B1, B2, or B3).', 'error');
    return;
  }

  setLoading(true);
  try {
    const email = appState.user.email.trim().toLowerCase();
    const { data, error } = await supabase
      .from('profiles')
      .insert({
        id: appState.user.id,
        email,
        full_name: fullName,
        prn,
        roll_no: rollNo,
        batch_id: batchId,
        mobile,
        role: 'student',
        is_approved: false
      })
      .select('*')
      .single();

    if (error) throw error;
    if (data && !data.batches && data.batch_id) {
      data.batches = { id: data.batch_id, batch_code: appState.batchesById[data.batch_id] || batchCode };
    }

    await logOnboardingToGoogleSheet({
      timestamp: new Date().toISOString(),
      email,
      full_name: fullName,
      prn,
      roll_no: rollNo,
      batch: batchCode,
      mobile,
      role: 'student',
      is_approved: false
    });

    appState.profile = data;
    renderPendingSummary(data);
    showView('view-pending');
    showToast('Profile submitted! Waiting for CR approval.', 'success');
  } catch (err) {
    showToast(err.message || 'Could not save onboarding profile.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== APPROVED APP SHELL & NAVIGATION ==================== */

function syncTierControlsVisibility() {
  const tier2Btn = document.getElementById('btn-profile-level2-unlock');
  const tierPill = document.getElementById('profile-tier-pill');
  const chatTier3Btn = document.getElementById('btn-chat-level3-unlock');

  const eligible2 = isLevel2Eligible(appState.profile, appState.appConfig);
  const unlocked2 = isLevel2Unlocked();
  const unlocked3 = isLevel3Unlocked();

  if (tier2Btn) {
    tier2Btn.classList.toggle('hidden', !eligible2);
    tier2Btn.title = unlocked2 ? 'Return to Sabhya View' : 'Amātya Access';
  }

  if (tierPill) {
    tierPill.classList.add('hidden');
  }

  const reelsCreateBtn = document.getElementById('btn-reels-create');
  if (reelsCreateBtn) {
    reelsCreateBtn.classList.toggle('hidden', !(unlocked2 && hasAuthorityFlag('can_reel')));
  }

  const searchEditFiltersBtn = document.getElementById('btn-search-edit-filters');
  if (searchEditFiltersBtn) {
    searchEditFiltersBtn.classList.toggle('hidden', !unlocked3);
  }

  const moreNayakaBtn = document.getElementById('btn-more-nayaka');
  if (moreNayakaBtn) {
    moreNayakaBtn.classList.toggle('hidden', !eligible2);
    moreNayakaBtn.textContent = unlocked2 ? 'Lock Amātya (Sabhya View)' : 'Nāyaka-Maṇḍala';
  }

  const moreCrBtn = document.getElementById('btn-more-cr-panel');
  if (moreCrBtn) {
    moreCrBtn.classList.toggle('hidden', appState.profile?.role !== 'CR');
  }
}

export async function lockToLevel1() {
  setStoredAccessTier(1);
  await refreshAccessLevelUI();
  showToast('Returned to Sabhya (Student) View.', 'info');
}

export function openTierUnlockModal(targetTier = 2) {
  if (!appState.profile) return;

  if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Amātya access is restricted to active CR, ACR, BR, or designated helpers.', 'error');
    return;
  }

  if (targetTier === 3 && appState.profile.role !== 'CR') {
    showToast('Mūla-Tantra is restricted to CR.', 'error');
    return;
  }

  openSanskritGate(targetTier);
}

async function handleVerifiedSanskritGateUnlock(targetTier) {
  if (!appState.profile) return;
  if (targetTier === 3 && appState.profile.role !== 'CR') {
    showToast('Mūla-Tantra is restricted to CR.', 'error');
    return;
  }
  if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Your account is not eligible for Amātya access.', 'error');
    return;
  }

  setStoredAccessTier(targetTier);
  await refreshAccessLevelUI();
  const tierName = targetTier === 3 ? 'Mūla-Tantra' : 'Amātya';
  showToast(`${tierName} unlocked for this session.`, 'success');

  if (targetTier === 3) {
    await openAdminModal();
  } else {
    const pendingShare = getPendingShareAfterUnlock();
    if (pendingShare) {
      clearPendingShareAfterUnlock();
      if (hasAuthorityFlag('can_post')) {
        await openCreateModalWithShare(pendingShare);
      } else {
        showToast('You do not have permission to publish posts.', 'error');
      }
    }
  }
}

export async function refreshAccessLevelUI() {
  renderHeaderActions();
  syncTierControlsVisibility();
  appState.loadedTabs.clear();
  await switchTab(appState.activeTab || 'home');
  await refreshPendingApprovalBadge();
}

function renderHeaderActions() {
  const leftContainer = document.getElementById('header-left');
  const rightContainer = document.getElementById('header-actions');
  if (!leftContainer || !rightContainer || !appState.profile) return;

  leftContainer.innerHTML = `
    <button id="btn-header-create" class="header-plain-btn" type="button" title="Create Notice or Reel" aria-label="Create Content">
      <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>
    </button>
  `;

  rightContainer.innerHTML = `
    <button id="btn-header-admin" class="header-plain-btn" type="button" title="Upasthiti" aria-label="Upasthiti Attendance">
      <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
      <span id="admin-pending-dot" class="badge-dot hidden"></span>
    </button>
  `;

  document.getElementById('btn-header-create')?.addEventListener('click', handlePrimaryCreateAction);

  document.getElementById('btn-header-admin')?.addEventListener('click', () => {
    openAttendancePortal();
  });
}

export function renderBottomNavAvatar() {
  const avatarSlot = document.getElementById('nav-profile-avatar');
  const sideSlot = document.getElementById('kg-side-avatar');

  const avatarUrl = sanitizeAvatarUrl(appState.profile?.avatar_url);
  const fullName = appState.profile?.full_name;
  const fallbackHtml = fullName
    ? escapeHtml(getInitials(fullName))
    : `<svg viewBox="0 0 24 24" class="nav-icon"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6"/></svg>`;
  const html = avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="Profile" referrerpolicy="no-referrer" />` : fallbackHtml;

  if (avatarSlot) avatarSlot.innerHTML = html;
  if (sideSlot) sideSlot.innerHTML = html;
}

function syncDesktopShellState(tabName) {
  const notifDrawer = document.getElementById('kg-notif-drawer');
  const sidebar = document.getElementById('kg-sidebar');
  const mainShell = document.getElementById('view-app');
  const floatingMsgs = document.getElementById('kg-floating-messages');

  const notifOpen = Boolean(notifDrawer && !notifDrawer.classList.contains('hidden'));
  const slimActive = notifOpen || tabName === 'inbox' || tabName === 'reels' || tabName === 'search';

  sidebar?.classList.toggle('is-slim', slimActive);
  mainShell?.classList.toggle('has-slim-nav', slimActive);

  document.querySelectorAll('#kg-sidebar [data-kg-nav]').forEach((btn) => {
    const key = btn.dataset.kgNav;
    const isActive = notifOpen ? key === 'notifications' : key === tabName;
    btn.classList.toggle('active', isActive);
  });

  floatingMsgs?.classList.toggle('hidden', tabName === 'inbox');
}

async function renderDesktopRightRail() {
  const rail = document.getElementById('kg-right-rail');
  if (!rail || !appState.profile || window.innerWidth < 1024) return;

  const me = appState.profile;
  const myAvatar = sanitizeAvatarUrl(me.avatar_url);
  const myBatch = appState.batchesById[me.batch_id] || 'Class';
  let reps = [];
  try {
    reps = await loadNayakaPublicProfiles(false);
  } catch {
    reps = [];
  }

  rail.innerHTML = `
    <div class="kg-rail-card">
      <div class="kg-rail-user-row">
        <div class="kg-rail-user-meta">
          <div class="avatar-circle" style="width:44px;height:44px;">
            ${myAvatar ? `<img src="${escapeHtml(myAvatar)}" alt="${escapeHtml(me.full_name)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(me.full_name))}
          </div>
          <div style="min-width:0;">
            <strong style="display:block;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(me.full_name)}</strong>
            <span class="muted-text" style="font-size:12px;">${escapeHtml(myBatch)} · Roll ${escapeHtml(me.roll_no || '—')}</span>
          </div>
        </div>
        <button type="button" id="btn-rail-profile" class="btn btn-secondary btn-xs">Profile</button>
      </div>
    </div>

    <div class="kg-rail-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong style="font-size:13px;color:#94a3b8;">Nāyaka-Maṇḍala</strong>
        <button type="button" id="btn-rail-upasthiti" class="btn-link-subtle" style="color:#f59e0b;font-weight:700;font-size:12px;">Upasthiti</button>
      </div>
      ${
        reps.length
          ? reps
              .slice(0, 6)
              .map((rep) => {
                const idt = getAuthorDisplayIdentity(rep, appState.appConfig);
                const batchLabel = rep.batch_code || appState.batchesById[rep.batch_id] || 'ALL';
                return `
                  <div class="kg-rail-user-row">
                    <div class="kg-rail-user-meta">
                      <div class="avatar-circle" style="width:34px;height:34px;font-size:12px;">
                        ${idt.avatarUrl ? `<img src="${escapeHtml(idt.avatarUrl)}" alt="${escapeHtml(idt.displayName)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(idt.displayName))}
                      </div>
                      <div style="min-width:0;">
                        <strong style="display:block;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(idt.displayName)}</strong>
                        <span class="muted-text" style="font-size:11px;">${escapeHtml(idt.roleBadge)} · ${escapeHtml(batchLabel)}</span>
                      </div>
                    </div>
                  </div>
                `;
              })
              .join('')
          : `<div class="muted-text" style="font-size:12px;">Class representatives appear here.</div>`
      }
      <button type="button" id="btn-rail-messages" class="btn btn-secondary btn-sm btn-full">Message Authorities</button>
    </div>

    <p class="kg-rail-footer-note">Kakshagram Desktop Shell · Offline Class Governance</p>
  `;

  document.getElementById('btn-rail-profile')?.addEventListener('click', () => handleAppRoute('profile', true));
  document.getElementById('btn-rail-upasthiti')?.addEventListener('click', () => openAttendancePortal());
  document.getElementById('btn-rail-messages')?.addEventListener('click', () => handleAppRoute('inbox', true));
}

export async function switchTab(tabName, options = { syncHash: true }) {
  appState.activeTab = tabName;

  document.getElementById('kg-notif-drawer')?.classList.add('hidden');
  document.getElementById('kg-more-popover')?.classList.add('hidden');
  document.getElementById('btn-kg-more')?.setAttribute('aria-expanded', 'false');

  document.querySelector('.top-header')?.classList.toggle('hidden', tabName !== 'home');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  syncDesktopShellState(tabName);
  if (options?.syncHash !== false) {
    syncUrlHashRoute(tabName);
  }

  if (tabName === 'home') {
    await Promise.all([loadHomeFeed(), renderDesktopRightRail()]);
  } else if (tabName === 'reels') {
    await loadReelsFeed();
  } else if (tabName === 'inbox') {
    await loadInboxTab();
  } else if (tabName === 'search') {
    await loadSearchCatalog();
  } else if (tabName === 'profile') {
    await loadProfileTab();
  }
}

async function handleAppRoute(routeName, syncHash = true) {
  if (routeName === 'timetable') {
    if (syncHash) syncUrlHashRoute('timetable');
    await openProfileTimetableSubView();
    return;
  }
  if (routeName === 'notes') {
    if (syncHash) syncUrlHashRoute('notes');
    await openNotesFilterInInbox();
    return;
  }
  await switchTab(routeName || 'home', { syncHash });
}

function getLocalOnboardingFallbackKey(profileId) {
  return `kakshagram_onboarding_done_${profileId}`;
}

function needsExtraOnboarding(profile) {
  if (!profile) return false;
  if (Boolean(profile.onboarding_completed)) return false;
  try {
    if (localStorage.getItem(getLocalOnboardingFallbackKey(profile.id)) === '1') {
      return false;
    }
  } catch {
    // Ignore storage error
  }
  return true;
}

function checkAndPromptExtraOnboarding(profile) {
  if (!needsExtraOnboarding(profile)) return;
  const mobileInput = document.getElementById('ob-extra-mobile');
  const emailInput = document.getElementById('ob-extra-personal-email');
  const tempInput = document.getElementById('ob-extra-temp-addr');
  const permInput = document.getElementById('ob-extra-perm-addr');
  const emergInput = document.getElementById('ob-extra-emergency');

  if (mobileInput) mobileInput.value = profile.mobile_no || profile.mobile || '';
  if (emailInput) emailInput.value = profile.personal_email || '';
  if (tempInput) tempInput.value = profile.temp_address || '';
  if (permInput) permInput.value = profile.perm_address || '';
  if (emergInput) emergInput.value = profile.emergency_contact || '';

  openModal('modal-onboarding-extra');
}

async function handleExtraOnboardingSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  const mobile_no = document.getElementById('ob-extra-mobile').value.trim();
  const personal_email = document.getElementById('ob-extra-personal-email').value.trim();
  const temp_address = document.getElementById('ob-extra-temp-addr').value.trim();
  const perm_address = document.getElementById('ob-extra-perm-addr').value.trim();
  const emergency_contact = document.getElementById('ob-extra-emergency').value.trim();

  setLoading(true);
  try {
    const payload = {
      mobile_no,
      mobile: mobile_no,
      personal_email,
      temp_address,
      perm_address,
      emergency_contact,
      onboarding_completed: true
    };

    let updatedRow = null;
    for (let attempt = 0; attempt < 6 && Object.keys(payload).length > 0; attempt += 1) {
      const res = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', appState.profile.id)
        .select('*')
        .single();
      if (!res.error) {
        updatedRow = res.data;
        break;
      }
      const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
      if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(payload, missingCol[1])) {
        delete payload[missingCol[1]];
        continue;
      }
      throw res.error;
    }

    try {
      localStorage.setItem(getLocalOnboardingFallbackKey(appState.profile.id), '1');
    } catch {
      // Ignore storage error
    }

    Object.assign(appState.profile, updatedRow || {}, {
      mobile_no,
      mobile: mobile_no,
      personal_email,
      temp_address,
      perm_address,
      emergency_contact,
      onboarding_completed: true
    });
    if (appState.profilesById[appState.profile.id]) {
      Object.assign(appState.profilesById[appState.profile.id], appState.profile);
    }

    closeModal('modal-onboarding-extra');
    showToast('Student details saved!', 'success');
  } catch (err) {
    showToast(err.message || 'Could not save details.', 'error');
  } finally {
    setLoading(false);
  }
}

async function handleIncomingWebShare() {
  const urlMeta = cleanShareUrlQuery();
  const payload = await consumePendingSharePayload();

  if (!payload) {
    if (urlMeta?.hadError) {
      showToast('Could not read shared file. Open Create (+) to attach it directly.', 'error');
    }
    return;
  }

  if (!isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Only class authorities can publish shared files.', 'error');
    return;
  }

  if (!isLevel2Unlocked()) {
    setPendingShareAfterUnlock(payload);
    openTierUnlockModal(2);
    showToast('Unlock Amātya access to publish your shared document.', 'info');
    return;
  }

  if (!hasAuthorityFlag('can_post')) {
    showToast('You do not have post publishing permission.', 'error');
    return;
  }

  await openCreateModalWithShare(payload);
}

let uxHelpersInitialized = false;

async function enterApprovedApp() {
  showView('view-app');
  renderHeaderActions();
  syncTierControlsVisibility();
  renderBottomNavAvatar();

  const initialRoute = getSavedInitialRoute();
  await handleAppRoute(initialRoute, true);

  if (!uxHelpersInitialized) {
    uxHelpersInitialized = true;
    initHashRouter({
      onNavigateRoute: async (routeName) => {
        if (!appState.profile?.is_approved) return;
        await handleAppRoute(routeName, false);
      }
    });
    initPullToRefresh({
      containerSelector: '#main-content',
      onRefresh: async () => {
        if (!appState.profile?.is_approved) return;
        await switchTab(appState.activeTab || 'home', { syncHash: false });
      }
    });
    initVisibilitySync({
      cooldownMs: 30000,
      onSync: async () => {
        if (!appState.profile?.is_approved) return;
        await loadAppConfigCache(true);
        await switchTab(appState.activeTab || 'home', { syncHash: false });
      }
    });
  }

  await refreshPendingApprovalBadge();
  checkAndPromptExtraOnboarding(appState.profile);
  await handleIncomingWebShare();
}

/* ==================== BOOTSTRAP ==================== */

function handlePrimaryCreateAction() {
  if (isLevel2Unlocked()) {
    if (hasAuthorityFlag('can_post') || hasAuthorityFlag('can_reel')) {
      openCreateModal(hasAuthorityFlag('can_post') ? 'post' : 'reel');
    } else {
      showToast('Posting permission is disabled for your account.', 'info');
    }
  } else if (isLevel2Eligible(appState.profile, appState.appConfig)) {
    openTierUnlockModal(2);
  } else {
    showToast('Only CR, ACR, or BR can create notices.', 'info');
  }
}

function bindGlobalListeners() {
  document.getElementById('btn-google-login')?.addEventListener('click', signInWithGoogle);
  document.getElementById('form-onboarding')?.addEventListener('submit', handleOnboardingSubmit);
  document.getElementById('btn-onboard-logout')?.addEventListener('click', handleLogout);
  document.getElementById('btn-pending-logout')?.addEventListener('click', handleLogout);
  document.getElementById('form-onboarding-extra')?.addEventListener('submit', handleExtraOnboardingSubmit);

  initSanskritGates(handleVerifiedSanskritGateUnlock);

  document.getElementById('btn-refresh-approval')?.addEventListener('click', async () => {
    if (!appState.user) return;
    setLoading(true);
    try {
      const updated = await fetchOwnProfile(appState.user.id);
      if (!updated) {
        showView('view-onboarding');
        return;
      }
      appState.profile = updated;
      if (updated.is_approved) {
        showToast('Approved! Welcome to Kakshagram.', 'success');
        await enterApprovedApp();
      } else {
        renderPendingSummary(updated);
        showToast('Still pending CR approval.', 'info');
      }
    } catch (err) {
      showToast(err.message || 'Status refresh failed.', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Bottom Navigation Tabs (Mobile)
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      if (targetTab) handleAppRoute(targetTab, true);
    });
  });

  // Desktop Sidebar Navigation
  document.querySelectorAll('#kg-sidebar [data-kg-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const navKey = btn.dataset.kgNav;
      if (navKey === 'create') {
        handlePrimaryCreateAction();
        return;
      }
      if (navKey === 'notifications') {
        const drawer = document.getElementById('kg-notif-drawer');
        const opening = drawer?.classList.contains('hidden');
        drawer?.classList.toggle('hidden', !opening);
        if (opening) {
          renderDesktopNotificationsDrawer(document.getElementById('kg-notif-list'));
        }
        syncDesktopShellState(appState.activeTab || 'home');
        return;
      }
      handleAppRoute(navKey, true);
    });
  });

  document.getElementById('btn-kg-close-notif')?.addEventListener('click', () => {
    document.getElementById('kg-notif-drawer')?.classList.add('hidden');
    syncDesktopShellState(appState.activeTab || 'home');
  });

  document.getElementById('btn-kg-notif-upasthiti')?.addEventListener('click', () => {
    document.getElementById('kg-notif-drawer')?.classList.add('hidden');
    syncDesktopShellState(appState.activeTab || 'home');
    openAttendancePortal();
  });

  document.getElementById('kg-floating-messages')?.addEventListener('click', () => {
    handleAppRoute('inbox', true);
  });

  // Desktop More Popover
  const moreBtn = document.getElementById('btn-kg-more');
  const morePopover = document.getElementById('kg-more-popover');
  moreBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const opening = morePopover?.classList.contains('hidden');
    morePopover?.classList.toggle('hidden', !opening);
    moreBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
  });

  document.getElementById('btn-more-settings')?.addEventListener('click', () => {
    morePopover?.classList.add('hidden');
    document.getElementById('btn-profile-menu')?.click();
  });
  document.getElementById('btn-more-saved')?.addEventListener('click', async () => {
    morePopover?.classList.add('hidden');
    await openProfileSavedTab();
  });
  document.getElementById('btn-more-appearance')?.addEventListener('click', () => {
    morePopover?.classList.add('hidden');
    showToast('Saffron-Dark Instagram Web theme is active.', 'info');
  });
  document.getElementById('btn-more-nayaka')?.addEventListener('click', () => {
    morePopover?.classList.add('hidden');
    if (isLevel2Unlocked()) {
      lockToLevel1();
    } else {
      openTierUnlockModal(2);
    }
  });
  document.getElementById('btn-more-cr-panel')?.addEventListener('click', () => {
    morePopover?.classList.add('hidden');
    if (isLevel3Unlocked()) {
      openAdminModal();
    } else {
      openTierUnlockModal(3);
    }
  });
  document.getElementById('btn-more-logout')?.addEventListener('click', () => {
    morePopover?.classList.add('hidden');
    handleLogout();
  });

  document.addEventListener('click', (event) => {
    if (morePopover && !morePopover.classList.contains('hidden')) {
      if (!event.target.closest('#kg-more-popover') && !event.target.closest('#btn-kg-more')) {
        morePopover.classList.add('hidden');
        moreBtn?.setAttribute('aria-expanded', 'false');
      }
    }
  });

  // Generic Modal Close Handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop && backdrop.id !== 'modal-onboarding-extra') {
        closeModal(backdrop.id);
      }
    });
  });
}

async function bootstrap() {
  registerServiceWorker();
  bindGlobalListeners();
  initFeedModule();
  initInboxAndProfileModule();
  initAdminModule();
  initAttendanceModule();

  if (!isSupabaseConfigured() || !supabase) {
    document.getElementById('config-warning')?.classList.remove('hidden');
    showView('view-login');
    return;
  }

  setLoading(true);
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    await handleSession(data.session);
  } catch (err) {
    showView('view-login');
    showToast(err.message || 'Failed to restore session.', 'error');
  } finally {
    setLoading(false);
  }

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      setStoredAccessTier(1);
      appState.session = null;
      appState.user = null;
      appState.profile = null;
      showView('view-login');
    } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
      if (!appState.profile || appState.user?.id !== session?.user?.id) {
        handleSession(session);
      }
    }
  });
}

document.addEventListener('DOMContentLoaded', bootstrap);
