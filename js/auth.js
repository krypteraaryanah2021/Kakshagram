import {
  ALLOWED_EMAIL_DOMAIN,
  SHEET_WEBHOOK_URL,
  appState,
  closeModal,
  escapeHtml,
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
  openModal,
  sanitizeAvatarUrl,
  setLoading,
  setStoredAccessTier,
  showToast,
  supabase
} from './config.js';
import { initFeedModule, loadHomeFeed, loadReelsFeed, loadSearchCatalog } from './feed.js';
import { initInboxAndProfileModule, loadInboxTab, loadProfileTab } from './inbox.js';
import { initAdminModule, openAdminModal, openCreateModal, refreshPendingApprovalBadge } from './admin.js';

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
    tier2Btn.classList.toggle('hidden', !eligible2 || unlocked2);
  }

  if (tierPill) {
    if (unlocked2) {
      tierPill.textContent = unlocked3 ? 'Level 3 · Lock to Level 1' : 'Level 2 · Lock to Level 1';
      tierPill.classList.toggle('tier-3', unlocked3);
      tierPill.classList.remove('hidden');
    } else {
      tierPill.classList.add('hidden');
    }
  }

  if (chatTier3Btn) {
    chatTier3Btn.classList.toggle('hidden', appState.profile?.role !== 'CR');
    chatTier3Btn.title = unlocked3 ? 'Open CR Master Control (Level 3)' : 'Unlock Level 3 (CR Superpowers)';
  }

  const reelsCreateBtn = document.getElementById('btn-reels-create');
  if (reelsCreateBtn) {
    reelsCreateBtn.classList.toggle('hidden', !(unlocked2 && hasAuthorityFlag('can_reel')));
  }

  const searchEditFiltersBtn = document.getElementById('btn-search-edit-filters');
  if (searchEditFiltersBtn) {
    searchEditFiltersBtn.classList.toggle('hidden', !unlocked3);
  }
}

export async function lockToLevel1() {
  setStoredAccessTier(1);
  await refreshAccessLevelUI();
  showToast('Locked to Level 1 (Student View).', 'info');
}

export function openTierUnlockModal(targetTier = 2) {
  if (!appState.profile) return;

  if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Level 2 is restricted to active CR, ACR, BR, or designated custom authorities.', 'error');
    return;
  }

  if (targetTier === 3 && appState.profile.role !== 'CR') {
    showToast('Level 3 Master Control is restricted to CR.', 'error');
    return;
  }

  const targetInput = document.getElementById('tier-auth-target');
  const titleEl = document.getElementById('tier-auth-title');
  const subEl = document.getElementById('tier-auth-subtitle');
  const passInput = document.getElementById('tier-auth-password');

  if (targetInput) targetInput.value = String(targetTier);
  if (titleEl) {
    titleEl.textContent = targetTier === 3 ? 'Unlock Level 3 (CR Superpowers)' : 'Unlock Level 2 (Authority Mode)';
  }
  if (subEl) {
    subEl.textContent =
      targetTier === 3
        ? 'Enter Level 3 CR master password to access all controls.'
        : 'Enter Level 2 authority password to unlock posting & batch tools.';
  }
  if (passInput) passInput.value = '';

  openModal('modal-tier-auth');
  setTimeout(() => passInput?.focus(), 60);
}

async function handleTierAuthSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  const targetTier = Number(document.getElementById('tier-auth-target')?.value || 2);
  const password = document.getElementById('tier-auth-password')?.value || '';

  if (targetTier === 3 && appState.profile.role !== 'CR') {
    showToast('Level 3 is restricted to CR.', 'error');
    return;
  }
  if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Your account is not eligible for Level 2.', 'error');
    return;
  }

  setLoading(true);
  try {
    const { data, error } = await supabase.rpc('verify_tier_password', {
      p_tier: targetTier,
      p_password: password
    });
    if (error) throw error;

    if (!data) {
      showToast('Incorrect tier password.', 'error');
      return;
    }

    setStoredAccessTier(targetTier);
    closeModal('modal-tier-auth');
    await refreshAccessLevelUI();
    showToast(`Level ${targetTier} unlocked for this session.`, 'success');

    if (targetTier === 3) {
      await openAdminModal();
    }
  } catch (err) {
    showToast(err.message || 'Password verification failed.', 'error');
  } finally {
    setLoading(false);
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

  if (isLevel2Unlocked()) {
    const canCreatePostOrReel = hasAuthorityFlag('can_post') || hasAuthorityFlag('can_reel');
    leftContainer.innerHTML = canCreatePostOrReel
      ? `
      <button id="btn-header-create" class="header-icon-btn" type="button" title="Create Post, Poll, or Reel" aria-label="Create Content">
        <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>
      </button>
    `
      : `<div class="header-spacer" aria-hidden="true"></div>`;

    const unlocked3 = isLevel3Unlocked();
    rightContainer.innerHTML = `
      <button id="btn-header-lock-tier" class="tier-lock-pill ${unlocked3 ? 'tier-3' : ''}" type="button" title="Lock back to Level 1 Student View">
        ${unlocked3 ? 'L3' : 'L2'} &middot; Lock
      </button>
      ${
        unlocked3
          ? `<button id="btn-header-admin" class="header-icon-btn" type="button" title="CR Master Control" aria-label="CR Master Control">
              <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
              <span id="admin-pending-dot" class="badge-dot hidden"></span>
            </button>`
          : ''
      }
    `;

    document.getElementById('btn-header-create')?.addEventListener('click', () => {
      openCreateModal(hasAuthorityFlag('can_post') ? 'post' : 'reel');
    });
    document.getElementById('btn-header-lock-tier')?.addEventListener('click', lockToLevel1);
    document.getElementById('btn-header-admin')?.addEventListener('click', () => openAdminModal());
  } else {
    leftContainer.innerHTML = `<div class="header-spacer" aria-hidden="true"></div>`;
    rightContainer.innerHTML = `
      <div class="k-logo-badge" title="Kakshagram Student View (Level 1)">
        <div class="k-logo-badge-inner">K</div>
      </div>
    `;
  }
}

export function renderBottomNavAvatar() {
  const avatarSlot = document.getElementById('nav-profile-avatar');
  if (!avatarSlot) return;

  const avatarUrl = sanitizeAvatarUrl(appState.profile?.avatar_url);
  if (avatarUrl) {
    avatarSlot.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="Profile" />`;
    return;
  }

  const fullName = appState.profile?.full_name;
  if (fullName) {
    avatarSlot.textContent = getInitials(fullName);
    return;
  }

  avatarSlot.innerHTML = `<svg viewBox="0 0 24 24" class="nav-icon"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 20c0-3.5 3.6-6 8-6s8 2.5 8 6"/></svg>`;
}

export async function switchTab(tabName) {
  appState.activeTab = tabName;

  document.querySelector('.top-header')?.classList.toggle('hidden', tabName === 'reels');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  if (tabName === 'home') {
    await loadHomeFeed();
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

async function enterApprovedApp() {
  showView('view-app');
  renderHeaderActions();
  syncTierControlsVisibility();
  renderBottomNavAvatar();
  await switchTab('home');
  await refreshPendingApprovalBadge();
}

/* ==================== BOOTSTRAP ==================== */

function bindGlobalListeners() {
  document.getElementById('btn-google-login')?.addEventListener('click', signInWithGoogle);
  document.getElementById('form-onboarding')?.addEventListener('submit', handleOnboardingSubmit);
  document.getElementById('btn-onboard-logout')?.addEventListener('click', handleLogout);
  document.getElementById('btn-pending-logout')?.addEventListener('click', handleLogout);
  document.getElementById('form-tier-auth')?.addEventListener('submit', handleTierAuthSubmit);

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

  // Bottom Navigation Tabs
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      if (targetTab) switchTab(targetTab);
    });
  });

  // Generic Modal Close Handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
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
