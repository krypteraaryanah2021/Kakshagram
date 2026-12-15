/**
 * Kakshagram Configuration & Shared Utilities
 * ---------------------------------------------------------------------------
 * IMPORTANT: Replace the placeholder strings below with your real project keys.
 * NEVER place a Supabase `service_role` key in client-side JavaScript.
 */

export const SUPABASE_URL = 'https://yrknovmasbfnvbtklvlq.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_G9eyZj-gRmstX4vrH2vtNA_6T-BaRPo';
export const SHEET_WEBHOOK_URL = 'https://script.google.com/macros/s/YOUR_APPS_SCRIPT_DEPLOYMENT_ID/exec';

export const ALLOWED_EMAIL_DOMAIN = '@vit.edu';

export const appState = {
  session: null,
  user: null,
  profile: null,
  batchesByCode: {},
  batchesById: {},
  profilesById: {},
  activeTab: 'home',
  loadedTabs: new Set()
};

export function isSupabaseConfigured() {
  return (
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('YOUR_PROJECT_ID') &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY')
  );
}

export function isSheetWebhookConfigured() {
  return (
    SHEET_WEBHOOK_URL.startsWith('https://') &&
    !SHEET_WEBHOOK_URL.includes('YOUR_APPS_SCRIPT_DEPLOYMENT_ID')
  );
}

export const supabase = isSupabaseConfigured() && window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    })
  : null;

/* ==================== UI & SAFETY HELPERS ==================== */

let loadingCounter = 0;

export function setLoading(active) {
  const loader = document.getElementById('global-loader');
  if (!loader) return;
  loadingCounter = active ? loadingCounter + 1 : Math.max(0, loadingCounter - 1);
  loader.classList.toggle('hidden', loadingCounter === 0);
}

export function showToast(message, type = 'info', durationMs = 3600) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, durationMs);
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeExternalUrl(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export function sanitizeAvatarUrl(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export function extractGoogleDriveFileId(rawUrl) {
  if (!rawUrl) return '';
  const trimmed = String(rawUrl).trim();
  if (!/^https?:\/\//i.test(trimmed)) return '';

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.includes('drive.google.com')) {
      const pathMatch = parsed.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
      if (pathMatch && pathMatch[1]) return pathMatch[1];

      const idParam = parsed.searchParams.get('id');
      if (idParam && /^[A-Za-z0-9_-]+$/.test(idParam)) return idParam;
    }

    if (parsed.hostname.includes('lh3.googleusercontent.com')) {
      const lh3Match = parsed.pathname.match(/\/d\/([A-Za-z0-9_-]+)/);
      if (lh3Match && lh3Match[1]) return lh3Match[1];
    }
  } catch {
    return '';
  }
  return '';
}

export function resolvePosterImageUrl(rawUrl) {
  if (!rawUrl) return '';
  const trimmed = String(rawUrl).trim();
  if (!/^https?:\/\//i.test(trimmed)) return '';

  const driveId = extractGoogleDriveFileId(trimmed);
  if (driveId) {
    return `https://lh3.googleusercontent.com/d/${driveId}`;
  }

  return trimmed;
}

export function resolvePosterFallbackUrl(rawUrl) {
  const driveId = extractGoogleDriveFileId(rawUrl);
  if (driveId) {
    return `https://drive.google.com/thumbnail?id=${driveId}&sz=w1200`;
  }
  return '';
}

export function formatCompactTimeAgo(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

export function formatCountdown(isoString) {
  if (!isoString) return '';
  const diffMs = new Date(isoString).getTime() - Date.now();
  if (diffMs <= 0) return 'Due now';
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hrs = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `Due in ${days}d ${hrs}h`;
  if (hrs > 0) return `Due in ${hrs}h ${mins}m`;
  return `Due in ${Math.max(1, mins)}m`;
}

export function getInitials(name) {
  if (!name) return 'K';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatTimeAgo(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatLongTimeAgo(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function extractYouTubeId(input) {
  if (!input) return '';
  const raw = String(input).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;

  try {
    const parsed = new URL(raw);
    if (parsed.hostname.includes('youtu.be')) {
      return parsed.pathname.replace('/', '').split('/')[0];
    }
    const shortsMatch = parsed.pathname.match(/\/shorts\/([A-Za-z0-9_-]{6,20})/);
    if (shortsMatch) return shortsMatch[1];

    const embedMatch = parsed.pathname.match(/\/embed\/([A-Za-z0-9_-]{6,20})/);
    if (embedMatch) return embedMatch[1];

    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[A-Za-z0-9_-]{6,20}$/.test(vParam)) return vParam;
  } catch {
    return '';
  }
  return '';
}

export function isAuthorityRole(role) {
  return role === 'CR' || role === 'ACR' || role === 'BR';
}

export async function loadBatchesCache() {
  if (!supabase) return;
  const { data, error } = await supabase
    .from('batches')
    .select('*')
    .order('id', { ascending: true });

  if (error) {
    throw error;
  }

  appState.batchesByCode = {};
  appState.batchesById = {};
  (data || []).forEach((b) => {
    appState.batchesByCode[b.batch_code] = b.id;
    appState.batchesById[b.id] = b.batch_code;
  });
}

export async function loadProfilesCache(forceRefresh = false) {
  if (!supabase) return appState.profilesById;
  if (!forceRefresh && Object.keys(appState.profilesById).length > 0) {
    return appState.profilesById;
  }

  const { data, error } = await supabase
    .from('profiles')
    .select('*');

  if (error) throw error;

  appState.profilesById = {};
  (data || []).forEach((p) => {
    appState.profilesById[p.id] = {
      ...p,
      batch: appState.batchesById[p.batch_id] || ''
    };
  });
  return appState.profilesById;
}

export function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.remove('hidden');
}

export function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add('hidden');
  window.dispatchEvent(new CustomEvent('kakshagram:modal-closed', { detail: { modalId } }));
}
