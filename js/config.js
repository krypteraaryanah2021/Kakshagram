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
export const WHATSAPP_COMMUNITY_URL = 'https://chat.whatsapp.com/LrSrUwHhaq67hClJiWFPyn';

export const APPEARANCE_STORAGE_KEY = 'kakshagram_appearance_mode';
export const ACCESS_TIER_STORAGE_KEY = 'kakshagram_access_tier';
export const ACTIVE_SEMESTER_STORAGE_KEY = 'active_semester';
export const APP_CONFIG_FALLBACK_KEY = 'kakshagram_app_config_cache';

export function getAppearanceMode() {
  try {
    const val = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    return val === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function setAppearanceMode(mode) {
  const safe = mode === 'light' ? 'light' : 'dark';
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, safe);
  } catch {
    // Ignore storage errors
  }
  document.documentElement.setAttribute('data-theme', safe);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', safe === 'light' ? '#ffffff' : '#000000');
  return safe;
}

export function syncRoleThemeAttributes() {
  setAppearanceMode(getAppearanceMode());
  const isNayakaActive = appState.accessTier >= 2 && isLevel2Eligible(appState.profile, appState.appConfig);
  if (isNayakaActive) {
    document.documentElement.setAttribute('data-tier', 'nayaka');
  } else {
    document.documentElement.removeAttribute('data-tier');
  }
}

export function getIastRoleLabel(roleCode) {
  if (roleCode === 'CR') return 'Kakṣānāyakaḥ';
  if (roleCode === 'ACR') return 'Upakakṣānāyakaḥ';
  if (roleCode === 'BR') return 'Gaṇanāyakaḥ';
  return 'Student';
}

export function getEnglishRoleLabel(roleCode, batchCode = '') {
  if (roleCode === 'CR') return 'CR • Class Representative';
  if (roleCode === 'ACR') return 'ACR • Assistant Class Representative';
  if (roleCode === 'BR') return `BR • Batch Representative${batchCode ? ` (${batchCode})` : ''}`;
  return 'Student';
}

export const DEFAULT_SEARCH_FILTER_LEVELS = [
  { id: 'subject', name: 'Subject', key: 'subject', options: [] },
  {
    id: 'category',
    name: 'Category',
    key: 'category',
    options: ['Assignment', 'Study Material', 'Project', 'Other']
  }
];

function createDefaultAppConfig() {
  let localSem = 'SY-C Semester 3';
  try {
    localSem = localStorage.getItem(ACTIVE_SEMESTER_STORAGE_KEY) || 'SY-C Semester 3';
  } catch {
    // Ignore
  }
  return {
    id: null,
    active_semester: localSem,
    semesters: [localSem],
    semesters_list: [localSem],
    custom_role_enabled: false,
    custom_role_user_id: null,
    custom_role_short_code: 'REP',
    custom_role_full_title: 'Special Representative',
    custom_role_label: 'Custom Rep',
    custom_role_public_identity: true,
    attendance_locked_by_cr: false,
    faculty_directory: [],
    semester_plan_url: '',
    semester_documents: {},
    format_links: [],
    study_notes_links: [],
    test_result_links: [],
    search_filter_levels: DEFAULT_SEARCH_FILTER_LEVELS.map((l) => ({ ...l, options: [...l.options] })),
    live_lecture_updates: [],
    _mode: 'row'
  };
}

export const appState = {
  session: null,
  user: null,
  profile: null,
  batchesByCode: {},
  batchesById: {},
  profilesById: {},
  nayakaProfiles: [],
  appConfig: createDefaultAppConfig(),
  hasLoadedAppConfig: false,
  accessTier: 1,
  viewingSemester: null,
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
    return `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`;
  }

  return trimmed;
}

export function resolvePosterFallbackUrl(rawUrl) {
  const driveId = extractGoogleDriveFileId(rawUrl);
  if (driveId) {
    return `https://lh3.googleusercontent.com/d/${driveId}`;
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
      const shortId = parsed.pathname.replace(/^\//, '').split('/')[0];
      if (/^[A-Za-z0-9_-]{11}$/.test(shortId)) return shortId;
    }
    const shortsMatch = parsed.pathname.match(/\/shorts\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/);
    if (shortsMatch) return shortsMatch[1];

    const embedMatch = parsed.pathname.match(/\/embed\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/);
    if (embedMatch) return embedMatch[1];

    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[A-Za-z0-9_-]{11}$/.test(vParam)) return vParam;
  } catch {
    return '';
  }
  return '';
}

export function getShortRollNo(rollNo) {
  const digits = String(rollNo || '').replace(/\D/g, '');
  if (!digits) return String(rollNo || '—');
  const tail = digits.length >= 2 ? digits.slice(-2) : digits;
  const num = Number(tail);
  if (num === 0 && digits.length >= 3) {
    return String(Number(digits.slice(-3)));
  }
  return String(num);
}

export function isAuthorityRole(role) {
  return role === 'CR' || role === 'ACR' || role === 'BR';
}

export function getActiveSemesterLabel() {
  if (appState.appConfig?.active_semester) {
    return appState.appConfig.active_semester;
  }
  try {
    return localStorage.getItem(ACTIVE_SEMESTER_STORAGE_KEY) || 'SY-C Semester 3';
  } catch {
    return 'SY-C Semester 3';
  }
}

export function setActiveSemesterLabel(label) {
  if (appState.appConfig) {
    appState.appConfig.active_semester = label;
    const list = Array.isArray(appState.appConfig.semesters)
      ? appState.appConfig.semesters
      : Array.isArray(appState.appConfig.semesters_list)
      ? appState.appConfig.semesters_list
      : [];
    if (label && !list.includes(label)) {
      const next = [label, ...list];
      appState.appConfig.semesters = next;
      appState.appConfig.semesters_list = next;
    }
  }
  try {
    localStorage.setItem(ACTIVE_SEMESTER_STORAGE_KEY, label);
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalSemesterOverlay() {
  try {
    const prev = readLocalAppConfigOverlay();
    delete prev.active_semester;
    delete prev.semesters;
    delete prev.semesters_list;
    localStorage.setItem(APP_CONFIG_FALLBACK_KEY, JSON.stringify(prev));
  } catch {
    // Ignore
  }
}

export function getViewingSemesterLabel() {
  return appState.viewingSemester || getActiveSemesterLabel();
}

export function setViewingSemesterLabel(label) {
  const active = getActiveSemesterLabel();
  appState.viewingSemester = !label || label === active ? null : label;
}

export function isViewingReadOnlySemester() {
  return Boolean(appState.viewingSemester && appState.viewingSemester !== getActiveSemesterLabel());
}

export function getAvailableSemesters() {
  const active = getActiveSemesterLabel();
  const raw = Array.isArray(appState.appConfig?.semesters) && appState.appConfig.semesters.length
    ? appState.appConfig.semesters
    : Array.isArray(appState.appConfig?.semesters_list)
    ? appState.appConfig.semesters_list
    : [];
  const merged = Array.from(new Set([active, ...raw].filter(Boolean)));
  return merged;
}

export function getStoredAccessTier() {
  try {
    const val = Number(sessionStorage.getItem(ACCESS_TIER_STORAGE_KEY) || '1');
    return val === 2 || val === 3 ? val : 1;
  } catch {
    return 1;
  }
}

export function setStoredAccessTier(tier) {
  const safeTier = tier === 2 || tier === 3 ? tier : 1;
  appState.accessTier = safeTier;
  try {
    if (safeTier === 1) {
      sessionStorage.removeItem(ACCESS_TIER_STORAGE_KEY);
    } else {
      sessionStorage.setItem(ACCESS_TIER_STORAGE_KEY, String(safeTier));
    }
  } catch {
    // Ignore sessionStorage errors
  }
  syncRoleThemeAttributes();
}

export function isCustomRoleHolder(profile = appState.profile, appConfig = appState.appConfig) {
  if (!profile || !appConfig?.custom_role_enabled || !appConfig?.custom_role_user_id) {
    return false;
  }
  return appConfig.custom_role_user_id === profile.id;
}

export function isLevel2Eligible(profile = appState.profile, appConfig = appState.appConfig) {
  if (!profile) return false;
  return isAuthorityRole(profile.role) || isCustomRoleHolder(profile, appConfig);
}

export function isLevel2Unlocked() {
  return appState.accessTier >= 2 && isLevel2Eligible(appState.profile, appState.appConfig);
}

export function isLevel3Unlocked() {
  return appState.accessTier === 3 && appState.profile?.role === 'CR';
}

export function hasAuthorityFlag(flagName) {
  if (isLevel3Unlocked()) return true;
  if (!isLevel2Unlocked()) return false;
  return Boolean(appState.profile?.[flagName]);
}

export function parseAllowedBatches(raw) {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim().toUpperCase()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map((v) => v.trim().toUpperCase())
      .filter(Boolean);
  }
  return [];
}

export function getAllowedBatchesForWrite() {
  if (isLevel3Unlocked()) return ['ALL', 'B1', 'B2', 'B3'];
  if (!isLevel2Unlocked()) return [];
  const list = parseAllowedBatches(appState.profile?.allowed_batches);
  if (list.includes('ALL')) return ['ALL', 'B1', 'B2', 'B3'];
  return list;
}

export function canWriteToBatch(batchId) {
  if (isLevel3Unlocked()) return true;
  if (!isLevel2Unlocked()) return false;
  const allowed = getAllowedBatchesForWrite();
  const code = batchId ? (appState.batchesById[batchId] || '') : 'ALL';
  return allowed.includes('ALL') || (code && allowed.includes(code));
}

export function isActiveAuthorityProfile(authorProfile, appConfig = appState.appConfig) {
  if (!authorProfile) return false;
  return isAuthorityRole(authorProfile.role) || isCustomRoleHolder(authorProfile, appConfig);
}

export function getAuthorAvatarUrl(authorProfile) {
  if (!authorProfile) return '';
  if (isAuthorityRole(authorProfile.role)) {
    return sanitizeAvatarUrl(authorProfile.authority_avatar_url) || sanitizeAvatarUrl(authorProfile.avatar_url);
  }
  return sanitizeAvatarUrl(authorProfile.avatar_url);
}

function formatAuthorityTitleText(roleCode) {
  if (roleCode === 'CR') return 'CR • Class Representative';
  if (roleCode === 'ACR') return 'ACR • Assistant Class Representative';
  if (roleCode === 'BR') return 'BR • Batch Representative';
  return `${roleCode} • Nāyakaḥ`;
}

export function getAuthorDisplayIdentity(authorProfile, appConfig = appState.appConfig) {
  const customActive = isCustomRoleHolder(authorProfile, appConfig) && !isAuthorityRole(authorProfile?.role);
  const shortCode = appConfig?.custom_role_short_code || appConfig?.custom_role_label || 'REP';
  const fullTitle = appConfig?.custom_role_full_title || shortCode;
  const publicIdentity = appConfig?.custom_role_public_identity !== false;

  if (customActive && !publicIdentity) {
    return {
      displayName: fullTitle,
      roleBadge: shortCode,
      subRoleLabel: `${shortCode} • ${fullTitle}`,
      isVerified: true,
      hidePersonalIdentity: true,
      avatarUrl: ''
    };
  }

  const activeAuth = isActiveAuthorityProfile(authorProfile, appConfig);
  const exLabel = authorProfile?.ex_role_label || 'Ex-Rep';
  const roleLabel = customActive
    ? shortCode
    : activeAuth
    ? authorProfile?.role || 'CR'
    : exLabel;

  const subRoleLabel = customActive
    ? `${shortCode} • ${fullTitle}`
    : activeAuth
    ? formatAuthorityTitleText(authorProfile?.role || 'CR')
    : `${exLabel} • Former Representative`;

  return {
    displayName: authorProfile?.full_name || 'Class Authority',
    roleBadge: roleLabel,
    subRoleLabel,
    isVerified: activeAuth,
    hidePersonalIdentity: false,
    avatarUrl: getAuthorAvatarUrl(authorProfile)
  };
}

export function getCtaPlatformInfo(rawUrl, preferredColor = '') {
  const explicit = String(preferredColor || '').trim().toLowerCase();
  if (explicit === 'saffron') return { platform: 'Saffron', cssClass: 'cta-btn-saffron' };
  if (explicit === 'whatsapp') return { platform: 'WhatsApp', cssClass: 'cta-btn-whatsapp' };
  if (explicit === 'instagram') return { platform: 'Instagram', cssClass: 'cta-btn-instagram' };
  if (explicit === 'linkedin') return { platform: 'LinkedIn', cssClass: 'cta-btn-linkedin' };
  if (explicit === 'facebook') return { platform: 'Facebook', cssClass: 'cta-btn-facebook' };
  if (explicit === 'kakshagram') return { platform: 'Kakshagram', cssClass: 'cta-btn-kakshagram' };

  const lower = String(rawUrl || '').toLowerCase();
  if (lower.includes('chat.whatsapp.com') || lower.includes('wa.me') || lower.includes('whatsapp.com')) {
    return { platform: 'WhatsApp', cssClass: 'cta-btn-whatsapp' };
  }
  if (lower.includes('instagram.com') || lower.includes('instagr.am')) {
    return { platform: 'Instagram', cssClass: 'cta-btn-instagram' };
  }
  if (lower.includes('linkedin.com') || lower.includes('lnkd.in')) {
    return { platform: 'LinkedIn', cssClass: 'cta-btn-linkedin' };
  }
  if (lower.includes('facebook.com') || lower.includes('fb.com') || lower.includes('fb.me')) {
    return { platform: 'Facebook', cssClass: 'cta-btn-facebook' };
  }
  return { platform: 'Link', cssClass: 'cta-btn-kakshagram' };
}

function parseJsonConfigVal(raw, fallback) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function parseBoolConfigVal(raw, fallback) {
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true' || raw === '1' || raw === 1) return true;
  if (raw === 'false' || raw === '0' || raw === 0) return false;
  return fallback;
}

function readLocalAppConfigOverlay() {
  try {
    const raw = localStorage.getItem(APP_CONFIG_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalAppConfigOverlay(patch) {
  try {
    const prev = readLocalAppConfigOverlay();
    localStorage.setItem(APP_CONFIG_FALLBACK_KEY, JSON.stringify({ ...prev, ...patch }));
  } catch {
    // Ignore storage quota errors
  }
}

export async function loadAppConfigCache(forceRefresh = false) {
  if (!supabase) return appState.appConfig;
  if (!forceRefresh && appState.hasLoadedAppConfig) {
    return appState.appConfig;
  }

  try {
    const { data, error } = await supabase.from('app_config').select('*');
    if (error) {
      console.warn('app_config read warning:', error.message);
      return appState.appConfig;
    }

    const rows = data || [];
    const config = createDefaultAppConfig();
    const overlay = readLocalAppConfigOverlay();
    Object.assign(config, overlay);

    if (rows.length > 0 && Object.prototype.hasOwnProperty.call(rows[0], 'key')) {
      config._mode = 'kv';
      rows.forEach((r) => {
        const k = r.key;
        const v = r.value;
        if (k === 'active_semester' && v) config.active_semester = String(v);
        if (k === 'semesters') {
          config.semesters = parseJsonConfigVal(v, config.semesters);
          config.semesters_list = config.semesters;
        }
        if (k === 'semesters_list') {
          config.semesters_list = parseJsonConfigVal(v, config.semesters_list);
          if (!config.semesters?.length || config.semesters.length === 1) config.semesters = config.semesters_list;
        }
        if (k === 'custom_role_enabled') config.custom_role_enabled = parseBoolConfigVal(v, false);
        if (k === 'custom_role_user_id') config.custom_role_user_id = v || null;
        if (k === 'custom_role_short_code') config.custom_role_short_code = v || 'REP';
        if (k === 'custom_role_full_title') config.custom_role_full_title = v || 'Special Representative';
        if (k === 'custom_role_label') config.custom_role_label = v || config.custom_role_short_code || 'Custom Rep';
        if (k === 'custom_role_public_identity') config.custom_role_public_identity = parseBoolConfigVal(v, true);
        if (k === 'attendance_locked_by_cr') config.attendance_locked_by_cr = parseBoolConfigVal(v, false);
        if (k === 'faculty_directory') config.faculty_directory = parseJsonConfigVal(v, []);
        if (k === 'semester_plan_url') config.semester_plan_url = v || '';
        if (k === 'semester_documents') config.semester_documents = parseJsonConfigVal(v, {});
        if (k === 'format_links') config.format_links = parseJsonConfigVal(v, []);
        if (k === 'study_notes_links') config.study_notes_links = parseJsonConfigVal(v, []);
        if (k === 'test_result_links') config.test_result_links = parseJsonConfigVal(v, []);
        if (k === 'search_filter_levels') config.search_filter_levels = parseJsonConfigVal(v, config.search_filter_levels);
        if (k === 'live_lecture_updates') config.live_lecture_updates = parseJsonConfigVal(v, []);
      });
    } else if (rows.length > 0) {
      const row = rows[0];
      config.id = row.id ?? 1;
      if (row.active_semester) config.active_semester = row.active_semester;
      if (row.semesters !== undefined) {
        config.semesters = parseJsonConfigVal(row.semesters, config.semesters);
        config.semesters_list = config.semesters;
      }
      if (row.semesters_list !== undefined) {
        config.semesters_list = parseJsonConfigVal(row.semesters_list, config.semesters_list);
        if (row.semesters === undefined) config.semesters = config.semesters_list;
      }
      if (row.custom_role_enabled !== undefined) config.custom_role_enabled = parseBoolConfigVal(row.custom_role_enabled, false);
      if (row.custom_role_user_id !== undefined) config.custom_role_user_id = row.custom_role_user_id || null;
      if (row.custom_role_short_code) config.custom_role_short_code = row.custom_role_short_code;
      if (row.custom_role_full_title) config.custom_role_full_title = row.custom_role_full_title;
      if (row.custom_role_label) config.custom_role_label = row.custom_role_label;
      if (row.custom_role_public_identity !== undefined) {
        config.custom_role_public_identity = parseBoolConfigVal(row.custom_role_public_identity, true);
      }
      if (row.attendance_locked_by_cr !== undefined) {
        config.attendance_locked_by_cr = parseBoolConfigVal(row.attendance_locked_by_cr, false);
      }
      if (row.faculty_directory !== undefined) config.faculty_directory = parseJsonConfigVal(row.faculty_directory, []);
      if (row.semester_plan_url !== undefined) config.semester_plan_url = row.semester_plan_url || '';
      if (row.semester_documents !== undefined) config.semester_documents = parseJsonConfigVal(row.semester_documents, {});
      if (row.format_links !== undefined) config.format_links = parseJsonConfigVal(row.format_links, []);
      if (row.study_notes_links !== undefined) config.study_notes_links = parseJsonConfigVal(row.study_notes_links, []);
      if (row.test_result_links !== undefined) config.test_result_links = parseJsonConfigVal(row.test_result_links, []);
      if (row.search_filter_levels !== undefined) {
        config.search_filter_levels = parseJsonConfigVal(row.search_filter_levels, config.search_filter_levels);
      }
      if (row.live_lecture_updates !== undefined) {
        config.live_lecture_updates = parseJsonConfigVal(row.live_lecture_updates, []);
      }
    }

    if (config.active_semester) {
      try {
        localStorage.setItem(ACTIVE_SEMESTER_STORAGE_KEY, config.active_semester);
      } catch {
        // Ignore
      }
    }

    appState.appConfig = config;
    appState.hasLoadedAppConfig = true;
  } catch (err) {
    console.warn('app_config fetch failed:', err);
  }
  return appState.appConfig;
}

export async function saveAppConfigFields(patch) {
  if (!supabase) return;
  const cfg = appState.appConfig;
  writeLocalAppConfigOverlay(patch);

  if (cfg._mode === 'kv') {
    const entries = Object.entries(patch).map(([key, value]) => ({
      key,
      value: typeof value === 'string' || typeof value === 'boolean' || value === null
        ? (typeof value === 'boolean' ? String(value) : value)
        : JSON.stringify(value)
    }));
    const { error } = await supabase.from('app_config').upsert(entries, { onConflict: 'key' });
    if (error) throw error;
  } else {
    let remaining = { ...patch };
    for (let attempt = 0; attempt < 6 && Object.keys(remaining).length > 0; attempt += 1) {
      let res;
      if (cfg.id !== null && cfg.id !== undefined) {
        res = await supabase.from('app_config').update(remaining).eq('id', cfg.id);
      } else {
        res = await supabase.from('app_config').insert(remaining).select('*').single();
        if (!res.error && res.data?.id) cfg.id = res.data.id;
      }

      if (!res.error) break;
      const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
      if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(remaining, missingCol[1])) {
        delete remaining[missingCol[1]];
        continue;
      }
      throw res.error;
    }
  }

  Object.assign(appState.appConfig, patch);
  if (patch.active_semester) {
    setActiveSemesterLabel(patch.active_semester);
  }
  appState.hasLoadedAppConfig = true;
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

export async function loadNayakaPublicProfiles(forceRefresh = false) {
  if (!supabase) return appState.nayakaProfiles;
  if (!forceRefresh && Array.isArray(appState.nayakaProfiles) && appState.nayakaProfiles.length > 0) {
    return appState.nayakaProfiles;
  }

  try {
    const { data, error } = await supabase.rpc('get_nayaka_public_profiles');
    if (error) {
      console.warn('get_nayaka_public_profiles rpc warning:', error.message);
      return appState.nayakaProfiles;
    }

    const list = Array.isArray(data) ? data : [];
    appState.nayakaProfiles = list.map((p) => ({
      ...p,
      batch: appState.batchesById[p.batch_id] || p.batch_code || ''
    }));

    appState.nayakaProfiles.forEach((p) => {
      if (p?.id && !appState.profilesById[p.id]) {
        appState.profilesById[p.id] = p;
      }
    });
  } catch (err) {
    console.warn('loadNayakaPublicProfiles failed:', err);
  }
  return appState.nayakaProfiles;
}

export async function loadProfilesCache(forceRefresh = false) {
  if (!supabase) return appState.profilesById;
  if (!forceRefresh && Object.keys(appState.profilesById).length > 0) {
    return appState.profilesById;
  }

  // Privacy: Level 1 students load ONLY non-PII public profiles + own profile
  if (!isLevel2Unlocked() && !isAuthorityRole(appState.profile?.role)) {
    appState.profilesById = {};
    if (appState.profile?.id) {
      appState.profilesById[appState.profile.id] = {
        ...appState.profile,
        batch: appState.batchesById[appState.profile.batch_id] || ''
      };
    }
    try {
      const { data: pubData, error: pubErr } = await supabase.rpc('get_public_directory_profiles');
      if (!pubErr && Array.isArray(pubData)) {
        pubData.forEach((p) => {
          if (p.id === appState.profile?.id) return;
          appState.profilesById[p.id] = {
            ...p,
            batch: appState.batchesById[p.batch_id] || ''
          };
        });
      } else {
        await loadNayakaPublicProfiles(forceRefresh);
      }
    } catch {
      await loadNayakaPublicProfiles(forceRefresh);
    }
    await loadNayakaPublicProfiles(forceRefresh);
    return appState.profilesById;
  }

  const { data, error } = await supabase
    .from('profiles')
    .select('*');

  if (error) {
    await loadNayakaPublicProfiles(forceRefresh);
    return appState.profilesById;
  }

  appState.profilesById = {};
  (data || []).forEach((p) => {
    appState.profilesById[p.id] = {
      ...p,
      batch: appState.batchesById[p.batch_id] || ''
    };
  });
  await loadNayakaPublicProfiles(false);
  return appState.profilesById;
}

const POPOVER_DRAWER_IDS = ['kg-notif-drawer', 'kg-more-popover', 'kg-create-popover'];

// True child modals permitted to stack strictly over their declared parent(s)
const NESTED_MODAL_PARENTS = {
  'modal-edit-bio': new Set(['modal-settings']),
  'modal-avatar-crop': new Set(['modal-settings']),
  'modal-semester-rename': new Set(['modal-admin']),
  'modal-semester-delete': new Set(['modal-admin']),
  'modal-timetable': new Set(['modal-admin']),
  'modal-tracker-dashboard': new Set(['modal-admin']),
  'modal-comments': new Set(['modal-post-detail']),
  'modal-voters': new Set(['modal-post-detail']),
  'modal-archive-action': new Set(['modal-post-detail']),
  'modal-highlight-card': new Set(['modal-story']),
  'modal-dp-lightbox': new Set(['modal-note-popup', 'modal-dm-chat', 'modal-profile-menu', 'modal-settings'])
};

const OVERLAY_BASE_Z = 60;
let activeModalStack = [];

function isMobileViewport() {
  return typeof window !== 'undefined' && window.innerWidth < 1024;
}

function dispatchOverlayChanged(id, open) {
  window.dispatchEvent(new CustomEvent('kakshagram:overlay-changed', { detail: { id, open } }));
}

export function syncBodyScrollLock() {
  const notifDrawer = document.getElementById('kg-notif-drawer');
  const mobileNotifOpen = Boolean(notifDrawer && !notifDrawer.classList.contains('hidden') && isMobileViewport());
  const shouldLock = activeModalStack.length > 0 || mobileNotifOpen;
  document.documentElement.classList.toggle('kg-scroll-locked', shouldLock);
  document.body.classList.toggle('kg-scroll-locked', shouldLock);
}

function normalizeModalStackZIndex() {
  activeModalStack = activeModalStack.filter((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
  activeModalStack.forEach((id, idx) => {
    const el = document.getElementById(id);
    if (el) el.style.zIndex = String(OVERLAY_BASE_Z + idx * 2);
  });
}

export function closePopoversAndDrawers(exceptId = null) {
  POPOVER_DRAWER_IDS.forEach((id) => {
    if (id === exceptId) return;
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      el.classList.add('hidden');
      el.style.zIndex = '';
      dispatchOverlayChanged(id, false);
    }
  });
  syncBodyScrollLock();
}

export function closeAllOverlays({ exceptIds = [], keepPopovers = false } = {}) {
  const keepSet = new Set(exceptIds);
  if (!keepPopovers) {
    POPOVER_DRAWER_IDS.forEach((id) => {
      if (keepSet.has(id)) return;
      const el = document.getElementById(id);
      if (el && !el.classList.contains('hidden')) {
        el.classList.add('hidden');
        el.style.zIndex = '';
        dispatchOverlayChanged(id, false);
      }
    });
  }

  const closedModalIds = [];
  document.querySelectorAll('.modal-backdrop').forEach((el) => {
    if (!el.id || keepSet.has(el.id)) return;
    if (!el.classList.contains('hidden')) {
      el.classList.add('hidden');
      el.style.zIndex = '';
      closedModalIds.push(el.id);
    }
  });

  activeModalStack = activeModalStack.filter((id) => keepSet.has(id));
  normalizeModalStackZIndex();
  syncBodyScrollLock();

  closedModalIds.forEach((modalId) => {
    window.dispatchEvent(new CustomEvent('kakshagram:modal-closed', { detail: { modalId } }));
    dispatchOverlayChanged(modalId, false);
  });
}

export function openPopoverOrDrawer(id) {
  const el = document.getElementById(id);
  if (!el) return false;
  closeAllOverlays({ exceptIds: [id] });
  el.classList.remove('hidden');
  el.style.zIndex = String(OVERLAY_BASE_Z);
  dispatchOverlayChanged(id, true);
  syncBodyScrollLock();
  return true;
}

export function closePopoverOrDrawer(id) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!el.classList.contains('hidden')) {
    el.classList.add('hidden');
    el.style.zIndex = '';
    dispatchOverlayChanged(id, false);
  }
  syncBodyScrollLock();
}

export function togglePopoverOrDrawer(id) {
  const el = document.getElementById(id);
  if (!el) return false;
  const shouldOpen = el.classList.contains('hidden');
  if (shouldOpen) {
    openPopoverOrDrawer(id);
    return true;
  }
  closePopoverOrDrawer(id);
  return false;
}

export function openModal(modalId, options = {}) {
  const el = document.getElementById(modalId);
  if (!el) return;

  const currentTop = activeModalStack.length ? activeModalStack[activeModalStack.length - 1] : null;
  const allowedParents = NESTED_MODAL_PARENTS[modalId];
  const canNestOverTop =
    Boolean(options.stack) ||
    Boolean(currentTop && allowedParents && allowedParents.has(currentTop) && currentTop !== modalId);

  if (canNestOverTop) {
    closePopoversAndDrawers();
    activeModalStack = activeModalStack.filter((id) => id !== modalId);
    activeModalStack.push(modalId);
  } else {
    closeAllOverlays({ exceptIds: [modalId] });
    activeModalStack = [modalId];
  }

  el.classList.remove('hidden');
  normalizeModalStackZIndex();
  dispatchOverlayChanged(modalId, true);
  syncBodyScrollLock();
}

export function closeModal(modalId) {
  const el = document.getElementById(modalId);
  const wasOpen = Boolean(el && !el.classList.contains('hidden'));
  if (el) {
    el.classList.add('hidden');
    el.style.zIndex = '';
  }
  activeModalStack = activeModalStack.filter((id) => id !== modalId);
  normalizeModalStackZIndex();
  syncBodyScrollLock();
  if (wasOpen) {
    window.dispatchEvent(new CustomEvent('kakshagram:modal-closed', { detail: { modalId } }));
    dispatchOverlayChanged(modalId, false);
  }
}

export function closeTopOverlay() {
  // Check popovers/drawers first since they sit as the active top interaction
  for (const id of ['kg-create-popover', 'kg-more-popover', 'kg-notif-drawer']) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains('hidden')) {
      closePopoverOrDrawer(id);
      return true;
    }
  }
  normalizeModalStackZIndex();
  if (activeModalStack.length > 0) {
    const topId = activeModalStack[activeModalStack.length - 1];
    if (topId === 'modal-onboarding-extra') return false;
    closeModal(topId);
    return true;
  }
  // Fallback in case a modal was unhidden directly
  const visibleBackdrops = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
  if (visibleBackdrops.length > 0) {
    const last = visibleBackdrops[visibleBackdrops.length - 1];
    if (last.id === 'modal-onboarding-extra') return false;
    closeModal(last.id);
    return true;
  }
  syncBodyScrollLock();
  return false;
}
