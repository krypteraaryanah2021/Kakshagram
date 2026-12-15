import {
  ALLOWED_EMAIL_DOMAIN,
  SHEET_WEBHOOK_URL,
  appState,
  closeModal,
  escapeHtml,
  getInitials,
  isAuthorityRole,
  isSheetWebhookConfigured,
  isSupabaseConfigured,
  loadBatchesCache,
  sanitizeAvatarUrl,
  setLoading,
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
    await loadBatchesCache();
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
      renderPendingSummary(profile);
      showView('view-pending');
      return;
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

function renderHeaderActions() {
  const leftContainer = document.getElementById('header-left');
  const rightContainer = document.getElementById('header-actions');
  if (!leftContainer || !rightContainer || !appState.profile) return;

  if (isAuthorityRole(appState.profile.role)) {
    leftContainer.innerHTML = `
      <button id="btn-header-create" class="header-icon-btn" type="button" title="Create Post, Story, or Reel" aria-label="Create Content">
        <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>
      </button>
    `;
    rightContainer.innerHTML = `
      <button id="btn-header-admin" class="header-icon-btn" type="button" title="Approvals & Directory" aria-label="Approvals and Directory">
        <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
        <span id="admin-pending-dot" class="badge-dot hidden"></span>
      </button>
    `;

    document.getElementById('btn-header-create').addEventListener('click', () => openCreateModal('post'));
    document.getElementById('btn-header-admin').addEventListener('click', () => openAdminModal());
  } else {
    leftContainer.innerHTML = `<div class="header-spacer" aria-hidden="true"></div>`;
    rightContainer.innerHTML = `
      <div class="k-logo-badge" title="Kakshagram Verified Student">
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
