import {
  appState,
  canWriteToBatch,
  closeModal,
  DEFAULT_SEARCH_FILTER_LEVELS,
  escapeHtml,
  extractYouTubeId,
  formatCompactTimeAgo,
  formatCountdown,
  formatLongTimeAgo,
  formatTimeAgo,
  getActiveSemesterLabel,
  getAuthorAvatarUrl,
  getAuthorDisplayIdentity,
  getCtaPlatformInfo,
  getInitials,
  getShortRollNo,
  getViewingSemesterLabel,
  hasAuthorityFlag,
  isActiveAuthorityProfile,
  isAuthorityRole,
  isLevel2Unlocked,
  isLevel3Unlocked,
  isViewingReadOnlySemester,
  loadAppConfigCache,
  loadProfilesCache,
  openModal,
  resolvePosterFallbackUrl,
  resolvePosterImageUrl,
  sanitizeAvatarUrl,
  sanitizeExternalUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { switchTab } from './auth.js';
import { openCreateModal, openLiveUpdateModal, openReelCreateModal, openStoryCreateModal } from './admin.js';
import { openProfileSavedTab } from './inbox.js';
import { getActiveTimetableDateIST } from './app_ux_helpers.js';
import { renderMusicEmbedCardHtml, refreshUnreadBadges } from './v2_features.js';

let cachedStoryReadIds = new Set();
let cachedTimetableReadToken = '';
let cachedArchivedReels = [];

const VIEWED_INSTANTS_STORAGE_KEY = 'kakshagram_viewed_instants_v1';
const REEL_LIKES_STORAGE_KEY = 'kakshagram_reel_likes_v1';
const REEL_COMMENTS_STORAGE_KEY = 'kakshagram_reel_comments_v1';
const REEL_EXTRAS_STORAGE_KEY = 'kakshagram_reel_extras_v1';
const ARCHIVED_GRID_PAGE_SIZE = 12;
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HIGHLIGHTS_FALLBACK_KEY = 'kakshagram_highlights_local_v1';

let cachedStories = [];
let cachedPosts = [];
let cachedArchivedPosts = [];
let lastSavedPosts = [];
let cachedReels = [];
let cachedBatchTimetable = [];
let cachedInstants = [];
let cachedHighlights = [];
let activeViewerHighlight = null;
let hasLoadedInstantsData = false;

let cachedHomeTrackers = [];
let myCompletedTaskIds = new Set();
let showCompletedHomeTrackers = false;

let cachedLikesByPost = new Map();
let cachedCommentsCountByPost = new Map();
let cachedAcksByPost = new Map();
let mySavedPostIds = new Set();
let activeCommentsPostId = null;
let activeReelCommentsId = null;

let searchBatchFilter = 'ALL_FILTER';
let activeSearchFilterSelections = {}; // { [levelId]: 'ALL' | optionValue }
let searchGridPage = 1;

/* ==================== STORY & INSTANT VIEWER STATE ==================== */

let viewerSlides = [];
let viewerIndex = 0;
let viewerIsInstant = false;
let viewerInstantKey = null;
let viewerRafId = null;
let viewerElapsedMs = 0;
let viewerLastTickMs = 0;
let viewerPaused = false;
let pressStartTime = 0;

/* ==================== LOCALSTORAGE VIEWED INSTANTS ==================== */

function readViewedInstants() {
  try {
    const raw = localStorage.getItem(VIEWED_INSTANTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const pruned = {};
    Object.entries(parsed).forEach(([k, ts]) => {
      if (typeof ts === 'number' && ts >= cutoff) pruned[k] = ts;
    });
    return pruned;
  } catch {
    return {};
  }
}

function markInstantViewed(instantKey) {
  if (!instantKey) return;
  try {
    const map = readViewedInstants();
    map[instantKey] = Date.now();
    localStorage.setItem(VIEWED_INSTANTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function isInstantViewed(instantKey) {
  const map = readViewedInstants();
  return Boolean(map[instantKey]);
}

/* ==================== PERMISSION & TIME HELPERS ==================== */

function canManageItem(authorId, batchId = null, flagName = 'can_post') {
  if (!appState.profile || !isLevel2Unlocked()) return false;
  if (!hasAuthorityFlag(flagName)) return false;
  if (flagName !== 'can_reel' && !canWriteToBatch(batchId)) return false;
  if (isLevel3Unlocked()) return true;
  return authorId === appState.profile.id;
}

function getSavedReelIdsKey() {
  return `kakshagram_saved_reels_${appState.profile?.id || 'anon'}`;
}

function getSavedReelIds() {
  try {
    const raw = localStorage.getItem(getSavedReelIdsKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function toggleSavedReelLocal(reelId) {
  const set = getSavedReelIds();
  let savedNow = false;
  if (set.has(reelId)) {
    set.delete(reelId);
    savedNow = false;
  } else {
    set.add(reelId);
    savedNow = true;
  }
  try {
    localStorage.setItem(getSavedReelIdsKey(), JSON.stringify(Array.from(set)));
  } catch {
    // Ignore quota errors
  }
  return savedNow;
}

function formatRelativeAgo(isoString) {
  const compact = formatCompactTimeAgo(isoString);
  if (!compact || compact === 'now') return 'JUST NOW';
  return `${compact} ago`;
}

const SUBJECT_COLOR_MAP = {
  FDS: { bg: '#DBEAFE', text: '#1E40AF' },
  OOP: { bg: '#EDE9FE', text: '#5B21B6' },
  OOPL: { bg: '#EDE9FE', text: '#5B21B6' },
  DCN: { bg: '#D1FAE5', text: '#065F46' },
  DCNL: { bg: '#D1FAE5', text: '#065F46' },
  BIOT: { bg: '#FEF3C7', text: '#92400E' },
  BIOTL: { bg: '#FEF3C7', text: '#92400E' },
  MDM: { bg: '#FFE4E6', text: '#9F1239' },
  PAS: { bg: '#FFE4E6', text: '#9F1239' },
  RAD: { bg: '#CFFAFE', text: '#155E75' },
  FCTC: { bg: '#CFFAFE', text: '#155E75' },
  DT: { bg: '#CFFAFE', text: '#155E75' }
};

const SUBJECT_FALLBACK_PALETTE = [
  { bg: '#E0E7FF', text: '#3730A3' },
  { bg: '#FCE7F3', text: '#9D174D' },
  { bg: '#DCFCE7', text: '#166534' },
  { bg: '#FFEDD5', text: '#9A3412' },
  { bg: '#F3E8FF', text: '#6B21A8' },
  { bg: '#E0F2FE', text: '#075985' }
];

function getSubjectPillColors(subjectTag) {
  const key = String(subjectTag || 'General').trim().toUpperCase();
  if (SUBJECT_COLOR_MAP[key]) return SUBJECT_COLOR_MAP[key];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return SUBJECT_FALLBACK_PALETTE[hash % SUBJECT_FALLBACK_PALETTE.length];
}

function formatBatchLabel(batchCode) {
  const clean = String(batchCode || 'ALL').trim().toUpperCase();
  if (clean === 'B1') return 'Batch 1';
  if (clean === 'B2') return 'Batch 2';
  if (clean === 'B3') return 'Batch 3';
  if (!clean || clean === 'ALL') return 'All';
  return batchCode;
}

function formatPosterInstructionsHtml(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';

  const lines = text.split(/\r?\n/);
  const blocks = [];
  let listType = null;
  let listItems = [];
  let paraLines = [];

  const flushList = () => {
    if (!listType || !listItems.length) return;
    blocks.push(`<${listType}>${listItems.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  };

  const flushPara = () => {
    if (!paraLines.length) return;
    blocks.push(`<p class="white-poster-p">${paraLines.map((l) => escapeHtml(l)).join('<br />')}</p>`);
    paraLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      flushPara();
      continue;
    }

    const bulletMatch = rawLine.match(/^\s*[-*\u2022]\s+(.+)$/);
    if (bulletMatch) {
      flushPara();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(bulletMatch[1].trim());
      continue;
    }

    const numMatch = rawLine.match(/^\s*\d+[.)]\s+(.+)$/);
    if (numMatch) {
      flushPara();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(numMatch[1].trim());
      continue;
    }

    flushList();
    paraLines.push(rawLine.trimEnd());
  }

  flushList();
  flushPara();
  return blocks.join('');
}

function parsePostIdAttr(val) {
  const s = String(val ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) : s;
}

function getLocalDateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseTimeStringToMinutes(timeStr) {
  if (!timeStr) return null;
  const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return null;
  let hrs = Number(match[1]);
  const mins = Number(match[2]);
  const meridiem = match[3] ? match[3].toUpperCase() : null;
  if (meridiem === 'PM' && hrs < 12) hrs += 12;
  if (meridiem === 'AM' && hrs === 12) hrs = 0;
  return hrs * 60 + mins;
}

function getSlotEndMinutes(slot) {
  if (slot.end_time) {
    const explicit = parseTimeStringToMinutes(slot.end_time);
    if (explicit !== null) return explicit;
  }
  if (!slot.time_slot) return null;
  const parts = String(slot.time_slot).split(/\s*(?:-|–|to)\s*/i);
  if (parts.length >= 2) {
    return parseTimeStringToMinutes(parts[parts.length - 1]);
  }
  return null;
}

/* ==================== SMART VIEW-ONCE INSTANTS ==================== */

function buildSmartInstants() {
  const instants = [];
  const now = new Date();
  const nowMs = now.getTime();
  const todayKey = getLocalDateKey(now);

  // 1. 24h Deadlines Instant (posts where deadline_at is within the next 24 hours)
  const next24hMs = nowMs + 24 * 60 * 60 * 1000;
  const urgentDeadlines = cachedPosts
    .filter((post) => {
      if (!post.deadline_at) return false;
      const ms = new Date(post.deadline_at).getTime();
      return ms >= nowMs && ms <= next24hMs;
    })
    .sort((a, b) => new Date(a.deadline_at).getTime() - new Date(b.deadline_at).getTime());

  if (urgentDeadlines.length > 0) {
    const deadlineKey = `deadlines:${todayKey}:${urgentDeadlines.map((p) => p.id).join(',')}`;
    if (!isInstantViewed(deadlineKey)) {
      instants.push({
        key: deadlineKey,
        barLabel: '24h Due',
        badgeText: '⏰',
        headerRole: 'Deadlines',
        slides: [
          {
            isInstant: true,
            instantType: 'deadlines',
            headerRole: '24h Deadlines',
            headerAvatarText: '⏰',
            created_at: now.toISOString(),
            title: `${urgentDeadlines.length} Deadline${urgentDeadlines.length > 1 ? 's' : ''} in 24h`,
            items: urgentDeadlines
          }
        ]
      });
    }
  }

  return instants;
}

function computeTimetableVersionToken(rows, targetDateKey) {
  const maxUpdated = (rows || []).reduce((acc, r) => {
    const t = r?.updated_at ? String(r.updated_at) : '';
    return t > acc ? t : acc;
  }, '');
  return `${targetDateKey}|${(rows || []).length}|${maxUpdated}`;
}

function findNextScheduledClass(myBatchId, targetSem, fromDayName) {
  const order = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const startIdx = Math.max(0, order.indexOf(fromDayName));
  for (let offset = 1; offset <= 6; offset += 1) {
    const day = order[(startIdx + offset) % 6];
    const match = cachedBatchTimetable.find(
      (s) =>
        (s.semester || 'SY-C Semester 3') === targetSem &&
        s.day_of_week === day &&
        (s.batch_id === null || s.batch_id === undefined || s.batch_id === myBatchId)
    );
    if (match) return `${day} · ${match.time_slot} · ${match.subject}`;
  }
  return '';
}

function buildDailyTimetableCircularNote() {
  const { targetDateKey, targetDayName, noteTagLabel } = getActiveTimetableDateIST();

  const batchCode = appState.profile?.batches?.batch_code || appState.batchesById[appState.profile?.batch_id] || 'B1';
  const myBatchId = appState.profile?.batch_id;
  const targetSem = getViewingSemesterLabel();

  const rows = cachedBatchTimetable.filter(
    (s) =>
      (s.semester || 'SY-C Semester 3') === targetSem &&
      s.day_of_week === targetDayName &&
      (s.batch_id === null || s.batch_id === undefined || s.batch_id === myBatchId)
  );

  const versionToken = computeTimetableVersionToken(rows, targetDateKey);
  const viewedKey = `tt_daily:${batchCode}:${targetSem}:${versionToken}`;
  const isViewed = cachedTimetableReadToken === versionToken || isInstantViewed(viewedKey);
  const nextClassText = rows.length ? '' : findNextScheduledClass(myBatchId, targetSem, targetDayName);
  const firstPreview = rows[0] ? `${rows[0].time_slot} ${rows[0].subject}` : 'No classes';

  return {
    key: viewedKey,
    targetDateKey,
    versionToken,
    isViewed,
    noteTagLabel,
    headerLabel: `${noteTagLabel} · ${batchCode}`,
    targetDayName,
    batchCode,
    rows,
    nextClassText,
    bubbleText: `${noteTagLabel}: ${firstPreview}`
  };
}

function renderInstantItemsHtml(instants) {
  return instants
    .map(
      (instant, idx) => `
      <button class="story-item" type="button" data-instant-index="${idx}" role="listitem" aria-label="${escapeHtml(instant.barLabel)}">
        <div class="story-ring story-ring-instant">
          <div class="story-avatar">${escapeHtml(instant.badgeText)}</div>
        </div>
        <span class="story-label">${escapeHtml(instant.barLabel)}</span>
      </button>
    `
    )
    .join('');
}

function bindInstantRingClicks(containerEl) {
  containerEl.querySelectorAll('[data-instant-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openInstantViewer(Number(btn.dataset.instantIndex));
    });
  });
}

/* ==================== PROFILE LOOKUP HELPER (Zero-Join JavaScript Mapping) ==================== */

export async function attachProfiles(rows, fkField = null, forceRefresh = false) {
  if (!rows || !rows.length) return rows || [];
  const profilesMap = await loadProfilesCache(forceRefresh);
  rows.forEach((row) => {
    const authorId = (fkField && row[fkField]) || row.author_id || row.user_id || row.created_by;
    row.profiles = authorId ? profilesMap[authorId] || null : null;
    if (!row.batches) {
      row.batches = {
        batch_code: row.batch_id ? (appState.batchesById[row.batch_id] || 'ALL') : 'ALL'
      };
    }
  });
  return rows;
}

function findRepresentativeForNotes(preferredRole = 'BR', userId = null) {
  const profiles = Object.values(appState.profilesById || {});
  if (userId && appState.profilesById?.[userId]) {
    return appState.profilesById[userId];
  }
  const myBatchId = appState.profile?.batch_id;
  if (preferredRole === 'BR') {
    const batchBr = profiles.find((p) => p.is_approved && p.role === 'BR' && p.batch_id === myBatchId);
    if (batchBr) return batchBr;
  }
  return profiles.find((p) => p.is_approved && p.role === preferredRole) || profiles.find((p) => p.is_approved && p.role === 'CR') || null;
}

function getLiveLectureNotesHtml() {
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const myBatchCode = appState.profile?.batches?.batch_code || appState.batchesById[appState.profile?.batch_id] || 'B1';
  const notes = [];

  // 1. Level 2 "+ Live Shift" Circular Note
  if (isLevel2Unlocked()) {
    const myAuthAvatar = getAuthorAvatarUrl(appState.profile);
    const myRole = appState.profile?.role || 'CR';
    notes.push(`
      <button id="btn-open-live-update" class="ig-note-item" type="button" role="listitem" aria-label="Post Live Lecture Update">
        <div class="ig-note-bubble">Note...</div>
        <div class="ig-note-avatar-wrap" style="border-color: var(--accent-blue);">
          ${myAuthAvatar ? `<img src="${escapeHtml(myAuthAvatar)}" alt="Your note" />` : escapeHtml(getInitials(appState.profile?.full_name || 'Rep'))}
          <span class="ig-note-pos-badge">+ ${escapeHtml(myRole)}</span>
        </div>
        <span class="ig-note-label">Your note</span>
      </button>
    `);
  }

  // 2. Same-day Live Lecture Updates (e.g. "DSA shifted to B301")
  const updates = Array.isArray(appState.appConfig?.live_lecture_updates)
    ? appState.appConfig.live_lecture_updates
    : [];
  updates
    .filter((u) => u && u.date_key === todayKey && (u.batch_code === 'ALL' || u.batch_code === myBatchCode))
    .slice(0, 5)
    .forEach((u) => {
      const rep = findRepresentativeForNotes('BR', u.updated_by);
      const repAvatar = getAuthorAvatarUrl(rep);
      const repRole = rep?.role || 'BR';
      const repName = rep?.full_name?.split(' ')[0] || repRole;
      notes.push(`
        <div class="ig-note-item" role="listitem">
          <div class="ig-note-bubble is-shift">${escapeHtml(u.message)}</div>
          <div class="ig-note-avatar-wrap">
            ${repAvatar ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repRole)}" referrerpolicy="no-referrer" />` : escapeHtml(repRole)}
            <span class="ig-note-pos-badge">${escapeHtml(repRole)}</span>
          </div>
          <span class="ig-note-label">${escapeHtml(repName)}</span>
        </div>
      `);
    });

  // 3. Current or Next Lecture from today's batch timetable (scoped by selectedSemester)
  const targetSem = getViewingSemesterLabel();
  const todayName = DAY_NAMES[now.getDay()];
  const todaySlots = cachedBatchTimetable.filter(
    (s) => s.day_of_week === todayName && (s.semester || 'SY-C Semester 3') === targetSem
  );
  const nowMins = now.getHours() * 60 + now.getMinutes();

  let currentSlot = null;
  let nextSlot = null;
  todaySlots.forEach((slot) => {
    const parts = String(slot.time_slot || '').split(/\s*(?:-|–|to)\s*/i);
    const startMin = parseTimeStringToMinutes(parts[0]);
    const endMin = getSlotEndMinutes(slot);
    if (startMin !== null && endMin !== null && nowMins >= startMin && nowMins < endMin) {
      currentSlot = slot;
    } else if (startMin !== null && startMin > nowMins && !nextSlot) {
      nextSlot = slot;
    }
  });

  const targetSlot = currentSlot || nextSlot;
  if (targetSlot) {
    const rep = findRepresentativeForNotes('BR');
    const repAvatar = getAuthorAvatarUrl(rep);
    const repRole = rep?.role || 'BR';
    const noteText = `${targetSlot.time_slot} ${targetSlot.subject} @ ${targetSlot.room_no}`;
    notes.push(`
      <div class="ig-note-item" role="listitem">
        <div class="ig-note-bubble">${escapeHtml(noteText)}</div>
        <div class="ig-note-avatar-wrap">
          ${repAvatar ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repRole)}" referrerpolicy="no-referrer" />` : escapeHtml(repRole)}
          <span class="ig-note-pos-badge">${escapeHtml(repRole)}</span>
        </div>
        <span class="ig-note-label">${currentSlot ? 'Now' : 'Next Class'}</span>
      </div>
    `);
  }

  // 4. 24h Deadlines as circular speech-bubble notes
  const nowMs = now.getTime();
  const next24hMs = nowMs + 24 * 60 * 60 * 1000;
  cachedPosts
    .filter((p) => {
      if (!p.deadline_at) return false;
      const ms = new Date(p.deadline_at).getTime();
      return ms >= nowMs && ms <= next24hMs;
    })
    .slice(0, 4)
    .forEach((post) => {
      const rep = post.profiles || findRepresentativeForNotes('CR', post.author_id);
      const repAvatar = getAuthorAvatarUrl(rep);
      const repRole = rep?.role || 'CR';
      notes.push(`
        <div class="ig-note-item" role="listitem">
          <div class="ig-note-bubble">⏰ ${escapeHtml(post.subject_tag || post.title)} (${escapeHtml(formatCountdown(post.deadline_at))})</div>
          <div class="ig-note-avatar-wrap">
            ${repAvatar ? `<img src="${escapeHtml(repAvatar)}" alt="${escapeHtml(repRole)}" referrerpolicy="no-referrer" />` : escapeHtml(repRole)}
            <span class="ig-note-pos-badge">${escapeHtml(repRole)}</span>
          </div>
          <span class="ig-note-label">${escapeHtml(post.title?.slice(0, 12) || 'Deadline')}</span>
        </div>
      `);
    });

  return notes.join('');
}

export function getCachedPostsForSearch() {
  return cachedPosts || [];
}

export async function renderInboxInstantsBar(forceRefresh = false) {
  const bar = document.getElementById('inbox-instants-bar');
  if (!bar || !supabase || !appState.profile?.is_approved) return;

  const myBatchId = appState.profile.batch_id;
  if (forceRefresh || !hasLoadedInstantsData) {
    try {
      const ttQuery = myBatchId
        ? supabase.from('timetable').select('*').or(`batch_id.is.null,batch_id.eq.${myBatchId}`).order('time_slot', { ascending: true })
        : supabase.from('timetable').select('*').is('batch_id', null).order('time_slot', { ascending: true });

      const [postsRes, ttRes] = await Promise.all([
        supabase
          .from('posts')
          .select('*')
          .eq('is_story', false)
          .eq('is_archived', false)
          .order('created_at', { ascending: false })
          .limit(60),
        ttQuery,
        loadAppConfigCache(),
        loadProfilesCache()
      ]);

      if (!postsRes.error && postsRes.data) {
        cachedPosts = await attachProfiles(postsRes.data);
      }
      if (!ttRes.error && ttRes.data) cachedBatchTimetable = ttRes.data;
      hasLoadedInstantsData = true;
    } catch {
      // Fallback to cached state if offline
    }
  }

  // Notes row in #inbox is now dedicated ONLY to active 24h Nāyakāḥ notes (Timetable moved to Home Stories bar).
  const notesSection = document.getElementById('inbox-notes-section');
  const meIsNayaka = isLevel2Unlocked() && hasAuthorityFlag('can_story');
  const { openInboxNotesV2 } = await import('./inbox_v2_helpers.js');
  await openInboxNotesV2(bar, notesSection, meIsNayaka);
}

/* ==================== STORIES BAR & 9:16 VIEWER (Fixed Order) ==================== */

async function syncStoryReadFromDb() {
  if (!supabase || !appState.profile) return;
  const { targetDateKey } = getActiveTimetableDateIST();
  try {
    const [srRes, trRes] = await Promise.all([
      supabase.from('story_reads').select('story_id').eq('user_id', appState.profile.id),
      supabase.from('timetable_reads').select('version_token').eq('user_id', appState.profile.id).eq('effective_date', targetDateKey).maybeSingle()
    ]);
    if (!srRes.error && Array.isArray(srRes.data)) {
      cachedStoryReadIds = new Set(srRes.data.map((r) => Number(r.story_id)));
    }
    if (!trRes.error && trRes.data?.version_token) {
      cachedTimetableReadToken = trRes.data.version_token;
    }
  } catch {
    // Non-fatal if migration pending
  }
}

async function markStoryReadInDb(storyId) {
  if (!storyId || !supabase || !appState.profile) return;
  cachedStoryReadIds.add(Number(storyId));
  try {
    await supabase.from('story_reads').upsert({ user_id: appState.profile.id, story_id: Number(storyId) });
  } catch {
    // Non-fatal
  }
}

async function markTimetableReadInDb(targetDateKey, versionToken) {
  cachedTimetableReadToken = versionToken;
  if (!supabase || !appState.profile) return;
  try {
    await supabase.from('timetable_reads').upsert({
      user_id: appState.profile.id,
      effective_date: targetDateKey,
      version_token: versionToken,
      read_at: new Date().toISOString()
    });
  } catch {
    // Non-fatal
  }
}

function renderStoriesBar() {
  const bar = document.getElementById('stories-bar');
  if (!bar) return;

  const canPostStory = isLevel2Unlocked() && hasAuthorityFlag('can_story');
  const myBatchId = appState.profile?.batch_id;
  const dailyTt = buildDailyTimetableCircularNote();

  // Fixed order: 1. Timetable -> 2. CR -> 3. ACR -> 4. BR (do NOT reorder when seen)
  const roleRank = (role) => (role === 'CR' ? 2 : role === 'ACR' ? 3 : role === 'BR' ? 4 : 5);
  const visibleStories = [...cachedStories]
    .filter((s) => isLevel2Unlocked() || s.batch_id === null || s.batch_id === myBatchId)
    .sort((a, b) => {
      const ra = roleRank(a.profiles?.role);
      const rb = roleRank(b.profiles?.role);
      if (ra !== rb) return ra - rb;
      return new Date(b.created_at) - new Date(a.created_at);
    });

  // 1. Timetable Tile (with + corner badge for Nāyakāḥ story upload on own avatar slot)
  const ttTileHtml = `
    <button id="btn-home-timetable-story" class="story-item" type="button" role="listitem" aria-label="Timetable">
      <div class="story-ring ${dailyTt.isViewed ? 'is-seen' : 'is-unseen-nayaka'}">
        <div class="story-avatar" style="font-size:18px;font-weight:800;">TT</div>
      </div>
      <span class="story-label">${escapeHtml(dailyTt.noteTagLabel)}</span>
    </button>
  `;

  const uploadTileHtml = canPostStory
    ? `<button id="btn-add-story-ring" class="story-item" type="button" role="listitem" aria-label="Add story">
        <div class="story-ring story-ring-add">
          <div class="story-avatar">
            ${getAuthorAvatarUrl(appState.profile) ? `<img src="${escapeHtml(getAuthorAvatarUrl(appState.profile))}" alt="Your story" />` : escapeHtml(getInitials(appState.profile?.full_name || 'You'))}
          </div>
          <span class="story-add-badge" aria-hidden="true">+</span>
        </div>
        <span class="story-label">Your story</span>
      </button>`
    : '';

  const storiesHtml = visibleStories
    .map((story) => {
      const rawIdx = cachedStories.findIndex((s) => s.id === story.id);
      const identity = getAuthorDisplayIdentity(story.profiles, appState.appConfig);
      const avatarUrl = identity.avatarUrl;
      const roleShort = story.profiles?.role || identity.roleBadge || 'CR';
      const label =
        roleShort === 'CR'
          ? 'Kakṣānāyakaḥ'
          : roleShort === 'ACR'
          ? 'Upakakṣānāyakaḥ'
          : roleShort === 'BR'
          ? `Gaṇanāyakaḥ`
          : identity.roleBadge;
      const isSeen = cachedStoryReadIds.has(Number(story.id));

      return `
        <button class="story-item" type="button" data-story-index="${rawIdx}" role="listitem" aria-label="View ${escapeHtml(label)} story">
          <div class="story-ring ${isSeen ? 'is-seen' : 'is-unseen-nayaka'}">
            <div class="story-avatar">
              ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(label)}" referrerpolicy="no-referrer" />` : escapeHtml(roleShort)}
            </div>
          </div>
          <span class="story-label">${escapeHtml(label)}</span>
        </button>
      `;
    })
    .join('');

  bar.innerHTML = ttTileHtml + uploadTileHtml + storiesHtml;

  document.getElementById('btn-home-timetable-story')?.addEventListener('click', async () => {
    markInstantViewed(dailyTt.key);
    await markTimetableReadInDb(dailyTt.targetDateKey, dailyTt.versionToken);
    activeViewerHighlight = null;
    viewerIsInstant = true;
    viewerInstantKey = null;
    viewerSlides = [
      {
        isInstant: true,
        instantType: 'timetable',
        headerRole: dailyTt.headerLabel,
        headerAvatarText: 'TT',
        created_at: new Date().toISOString(),
        title: dailyTt.targetDayName,
        batchCode: dailyTt.batchCode,
        rows: dailyTt.rows,
        nextClassText: dailyTt.nextClassText
      }
    ];
    viewerIndex = 0;
    renderViewerSlide();
    openModal('modal-story');
    renderStoriesBar();
  });

  document.getElementById('btn-add-story-ring')?.addEventListener('click', () => {
    openStoryCreateModal();
  });

  bar.querySelectorAll('[data-story-index]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.storyIndex);
      const st = cachedStories[idx];
      if (st?.id) await markStoryReadInDb(st.id);
      openUserStoryViewer(idx);
      renderStoriesBar();
    });
  });
}

function stopViewerTimer() {
  if (viewerRafId !== null) {
    cancelAnimationFrame(viewerRafId);
    viewerRafId = null;
  }
}

function getSlideDurationMs(slide) {
  if (slide?.isHighlight) return 14000;
  return slide?.isInstant ? 8000 : 6000;
}

function updateProgressTracksUI(activeProgressPct) {
  const fills = document.querySelectorAll('#story-progress-tracks .story-progress-fill');
  fills.forEach((fillEl, i) => {
    if (i < viewerIndex) {
      fillEl.style.width = '100%';
    } else if (i === viewerIndex) {
      fillEl.style.width = `${Math.min(100, Math.max(0, activeProgressPct))}%`;
    } else {
      fillEl.style.width = '0%';
    }
  });
}

function startViewerTimer() {
  stopViewerTimer();
  viewerLastTickMs = performance.now();

  const tick = (now) => {
    const slide = viewerSlides[viewerIndex];
    if (!slide) return;
    const duration = getSlideDurationMs(slide);

    if (!viewerPaused) {
      viewerElapsedMs += now - viewerLastTickMs;
    }
    viewerLastTickMs = now;

    const pct = (viewerElapsedMs / duration) * 100;
    updateProgressTracksUI(pct);

    if (viewerElapsedMs >= duration) {
      advanceStorySlide(1);
      return;
    }
    viewerRafId = requestAnimationFrame(tick);
  };

  viewerRafId = requestAnimationFrame(tick);
}

function renderViewerSlide() {
  const slide = viewerSlides[viewerIndex];
  if (!slide) return;

  viewerElapsedMs = 0;
  viewerPaused = false;
  document.getElementById('story-paused-pill')?.classList.add('hidden');

  const tracksEl = document.getElementById('story-progress-tracks');
  if (tracksEl) {
    tracksEl.innerHTML = viewerSlides
      .map(() => `<div class="story-progress-segment"><div class="story-progress-fill"></div></div>`)
      .join('');
    updateProgressTracksUI(0);
  }

  const metaEl = document.getElementById('story-author-meta');
  const editBtn = document.getElementById('btn-story-edit');
  const deleteBtn = document.getElementById('btn-story-delete');
  const hlAddCardBtn = document.getElementById('btn-highlight-add-card');
  const hlDeleteBtn = document.getElementById('btn-highlight-delete');
  const bottomBarEl = document.getElementById('story-bottom-bar');
  const mandalaFrameEl = document.getElementById('story-mandala-frame');

  if (slide.isHighlight) {
    mandalaFrameEl?.classList.remove('hidden');
    editBtn?.classList.add('hidden');
    deleteBtn?.classList.add('hidden');
    bottomBarEl?.classList.add('hidden');
    const canEditHl = isLevel2Unlocked();
    hlAddCardBtn?.classList.toggle('hidden', !canEditHl);
    hlDeleteBtn?.classList.toggle('hidden', !canEditHl);

    if (metaEl) {
      metaEl.innerHTML = `
        <div class="story-header-avatar" style="background: linear-gradient(135deg, #FF9933, #F59E0B); color: #111827; font-size: 11px;">${escapeHtml(slide.highlightBadge || 'HL')}</div>
        <div class="story-header-text">
          <strong>${escapeHtml(slide.highlightTitle || 'Highlight')}</strong>
          <span class="story-header-time">${slide.cardCount ? `${slide.cardIndex + 1} / ${slide.cardCount}` : 'Empty'}</span>
        </div>
      `;
    }

    const bodyEl = document.getElementById('story-viewer-body');
    if (bodyEl) {
      const card = slide.card;
      if (!card) {
        bodyEl.innerHTML = `
          <div class="highlight-card-box" style="text-align: center;">
            <div class="white-poster-title" style="font-size: 18px;">No cards saved yet</div>
            <p class="muted-text" style="color: #475569; font-size: 13px;">${canEditHl ? 'Tap "+ Card" above to add a GCR code or Lab Manual submission date.' : 'Authorities will pin quick-reference cards here.'}</p>
          </div>
        `;
      } else {
        const colors = getSubjectPillColors(card.subject_code || 'General');
        const safeDrive = sanitizeExternalUrl(card.drive_url);
        bodyEl.innerHTML = `
          <div class="highlight-card-box">
            <div class="white-poster-top-row" style="margin-bottom: 4px;">
              <span class="subject-tag-pill" style="background:${colors.bg};color:${colors.text};">#${escapeHtml(card.subject_code || 'INFO')}</span>
              ${canEditHl ? `<button type="button" id="btn-hl-remove-card" class="btn btn-danger btn-xs" style="padding: 3px 8px;">Remove</button>` : ''}
            </div>
            <div class="white-poster-title" style="font-size: 19px; margin-bottom: 2px;">${escapeHtml(card.title || card.subject_code || 'Reference')}</div>
            ${
              card.gcr_code
                ? `<div class="highlight-gcr-box">
                    <div>
                      <div style="font-size: 10.5px; font-weight: 700; color: #475569; text-transform: uppercase;">GCR Class Code</div>
                      <div class="highlight-gcr-code">${escapeHtml(card.gcr_code)}</div>
                    </div>
                    <button type="button" id="btn-copy-hl-gcr" class="btn btn-saffron btn-xs">Copy</button>
                  </div>`
                : ''
            }
            ${
              card.submission_date
                ? `<div style="padding: 8px 10px; border-radius: 8px; background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; font-size: 13px; font-weight: 700;">
                    Lab Submission: ${escapeHtml(card.submission_date)}
                  </div>`
                : ''
            }
            ${card.note ? `<div class="white-poster-instructions" style="font-size: 13.5px;">${escapeHtml(card.note)}</div>` : ''}
            ${
              safeDrive
                ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(safeDrive)}" target="_blank" rel="noopener noreferrer" style="text-decoration: none; text-align: center;">Open in Drive</a>`
                : ''
            }
          </div>
        `;

        document.getElementById('btn-copy-hl-gcr')?.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(String(card.gcr_code));
            showToast(`Copied GCR code: ${card.gcr_code}`, 'success');
          } catch {
            showToast('Could not copy automatically.', 'error');
          }
        });

        document.getElementById('btn-hl-remove-card')?.addEventListener('click', async () => {
          await removeHighlightCardByIndex(slide.highlightId, slide.cardIndex);
        });
      }
    }
  } else if (slide.isInstant) {
    mandalaFrameEl?.classList.add('hidden');
    hlAddCardBtn?.classList.add('hidden');
    hlDeleteBtn?.classList.add('hidden');
    editBtn?.classList.add('hidden');
    deleteBtn?.classList.add('hidden');
    bottomBarEl?.classList.add('hidden');

    if (metaEl) {
      metaEl.innerHTML = `
        <div class="story-header-avatar">${escapeHtml(slide.headerAvatarText || 'TT')}</div>
        <div class="story-header-text">
          <strong>${escapeHtml(slide.headerRole)}</strong>
          ${slide.instantType === 'timetable' ? '' : `<span class="story-header-time">${escapeHtml(formatCompactTimeAgo(slide.created_at))}</span>`}
        </div>
      `;
    }

    const bodyEl = document.getElementById('story-viewer-body');
    if (bodyEl) {
      if (slide.instantType === 'holiday') {
        bodyEl.innerHTML = `
          <div class="story-holiday-card">
            <div class="story-holiday-heading">${escapeHtml(slide.title)}</div>
            <p class="muted-text">${escapeHtml(slide.subtitle || '')}</p>
          </div>
        `;
      } else if (slide.instantType === 'deadlines') {
        bodyEl.innerHTML = `
          <div class="story-viewer-title">${escapeHtml(slide.title)}</div>
          <div class="story-instant-list">
            ${slide.items
              .map((item) => {
                const ctaUrl = sanitizeExternalUrl(item.cta_url) || sanitizeExternalUrl(item.drive_url);
                return `
                  <div class="story-instant-item">
                    <div class="story-instant-item-top">
                      <strong>${escapeHtml(item.title)}</strong>
                      <span class="pill-badge pill-deadline">${escapeHtml(formatCountdown(item.deadline_at))}</span>
                    </div>
                    <div class="post-subline">#${escapeHtml(item.subject_tag)} · Batch ${escapeHtml(item.batches?.batch_code || 'ALL')}</div>
                    ${
                      ctaUrl
                        ? `<a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer" class="drive-btn" style="margin-top: 8px;">Open Link</a>`
                        : ''
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      } else if (slide.instantType === 'timetable') {
        const rows = Array.isArray(slide.rows) ? slide.rows : [];
        bodyEl.innerHTML = `
          <div class="tt-poster-card">
            <div class="tt-poster-header">
              <strong style="font-size:15px;letter-spacing:0.04em;">SY-C · TIMETABLE</strong>
              <span style="font-size:13px;font-weight:700;color:#4b5563;">${escapeHtml(slide.title)}</span>
            </div>
            ${
              rows.length
                ? `<table class="tt-poster-table">
                    <thead>
                      <tr><th>Time</th><th>Subject</th><th>Room</th></tr>
                    </thead>
                    <tbody>
                      ${rows
                        .map((slot) => {
                          const subMeta = [slot.entry_type, slot.faculty_name].filter(Boolean).join(' · ');
                          return `
                            <tr>
                              <td style="white-space:nowrap;font-weight:600;">${escapeHtml(slot.time_slot)}</td>
                              <td>
                                <strong>${escapeHtml(slot.subject)}</strong>
                                ${subMeta ? `<span class="tt-poster-sub">${escapeHtml(subMeta)}</span>` : ''}
                              </td>
                              <td style="white-space:nowrap;font-weight:600;">${escapeHtml(slot.room_no)}</td>
                            </tr>`;
                        })
                        .join('')}
                    </tbody>
                  </table>`
                : `<div class="tt-poster-empty">
                    <strong style="font-size:20px;color:#111827;">No Classes</strong>
                    <p style="font-size:13px;color:#6b7280;">No timetable entries scheduled.</p>
                    ${slide.nextClassText ? `<p style="font-size:12px;color:#374151;margin-top:16px;padding-top:12px;border-top:1px solid #e5e7eb;width:100%;">Next class: ${escapeHtml(slide.nextClassText)}</p>` : ''}
                  </div>`
            }
          </div>
        `;
      }
    }
  } else {
    // User-posted Announcement Story (CR / ACR / BR / Custom Nāyakaḥ)
    mandalaFrameEl?.classList.remove('hidden');
    hlAddCardBtn?.classList.add('hidden');
    hlDeleteBtn?.classList.add('hidden');
    const identity = getAuthorDisplayIdentity(slide.profiles, appState.appConfig);
    const authorName = identity.displayName;
    const isVerified = identity.isVerified;
    const avatarUrl = identity.avatarUrl;
    const posterUrl = resolvePosterImageUrl(slide.image_url);
    const posterFallbackUrl = resolvePosterFallbackUrl(slide.image_url);
    const canEditStory = canManageItem(slide.author_id, slide.batch_id, 'can_story');

    editBtn?.classList.toggle('hidden', !canEditStory);
    deleteBtn?.classList.toggle('hidden', !canEditStory);

    if (metaEl) {
      metaEl.innerHTML = `
        <div class="story-header-avatar">
          ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorName)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(authorName))}
        </div>
        <div class="story-header-text">
          <strong style="display: inline-flex; align-items: center; gap: 4px;">
            ${escapeHtml(authorName)}
            ${isVerified ? VERIFIED_BADGE_SVG : ''}
          </strong>
          <span class="story-header-time">${escapeHtml(formatRelativeAgo(slide.created_at))}</span>
        </div>
      `;
    }

    const bodyEl = document.getElementById('story-viewer-body');
    if (bodyEl) {
      bodyEl.innerHTML = `
        <div class="story-white-card">
          ${
            posterUrl
              ? `<img
                  src="${escapeHtml(posterUrl)}"
                  ${posterFallbackUrl ? `data-fallback="${escapeHtml(posterFallbackUrl)}"` : ''}
                  alt="${escapeHtml(slide.title || 'Story announcement')}"
                  referrerpolicy="no-referrer"
                  onerror="if(!this.dataset.retried&&this.dataset.fallback){this.dataset.retried='1';this.src=this.dataset.fallback;}else{this.style.display='none';}"
                />`
              : `<div class="story-white-text">${escapeHtml(slide.body || slide.title || '')}</div>`
          }
        </div>
        ${slide.title ? `<div class="story-oneliner">${escapeHtml(slide.title)}</div>` : ''}
        ${slide.music_meta ? renderMusicEmbedCardHtml(slide.music_meta) : ''}
      `;
    }

    if (bottomBarEl) {
      const likes = cachedLikesByPost.get(slide.id) || [];
      const isLiked = likes.some((l) => l.user_id === appState.profile?.id);
      const commentsCount = cachedCommentsCountByPost.get(slide.id) || 0;

      bottomBarEl.classList.remove('hidden');
      bottomBarEl.innerHTML = `
        <div class="story-bottom-actions">
          <button type="button" class="story-action-btn ${isLiked ? 'liked' : ''}" id="btn-story-like" aria-label="Like story">
            <svg viewBox="0 0 24 24"><path fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
            <span>${likes.length}</span>
          </button>
          <button type="button" class="story-action-btn" id="btn-story-comment" aria-label="Comment on story">
            <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>
            <span>${commentsCount}</span>
          </button>
          <button type="button" class="story-action-btn" id="btn-story-share" aria-label="Share story to WhatsApp">
            <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" d="M22 3L9.218 10.083M22 3l-6.5 18-3.782-8.083L3 9.218 22 3z"/></svg>
            <span>Share</span>
          </button>
        </div>
        <span class="pill-badge pill-batch">${escapeHtml(slide.batch_id ? (appState.batchesById[slide.batch_id] || 'ALL') : 'ALL')}</span>
      `;

      document.getElementById('btn-story-like')?.addEventListener('click', async () => {
        await togglePostLike(slide.id);
        renderViewerSlide();
      });
      document.getElementById('btn-story-comment')?.addEventListener('click', () => {
        viewerPaused = true;
        openCommentsModal(slide.id, cachedStories);
      });
      document.getElementById('btn-story-share')?.addEventListener('click', () => {
        sharePostToWhatsApp(slide);
      });
    }
  }

  startViewerTimer();
}

function advanceStorySlide(delta) {
  const nextIndex = viewerIndex + delta;
  if (nextIndex < 0) {
    viewerIndex = 0;
    renderViewerSlide();
    return;
  }
  if (nextIndex >= viewerSlides.length) {
    closeModal('modal-story');
    return;
  }
  viewerIndex = nextIndex;
  renderViewerSlide();
}

function openInstantViewer(instantIdx) {
  const instant = cachedInstants[instantIdx];
  if (!instant) return;
  activeViewerHighlight = null;
  viewerIsInstant = true;
  viewerInstantKey = instant.key;
  viewerSlides = instant.slides;
  viewerIndex = 0;
  renderViewerSlide();
  openModal('modal-story');
}

function openUserStoryViewer(storyIdx) {
  if (!cachedStories.length) return;
  activeViewerHighlight = null;
  viewerIsInstant = false;
  viewerInstantKey = null;
  viewerSlides = cachedStories;
  viewerIndex = Math.max(0, Math.min(storyIdx, cachedStories.length - 1));
  renderViewerSlide();
  openModal('modal-story');
}

function handleStoryModalClosed() {
  stopViewerTimer();
  viewerPaused = false;
  activeViewerHighlight = null;
  if (viewerIsInstant && viewerInstantKey) {
    markInstantViewed(viewerInstantKey);
    viewerIsInstant = false;
    viewerInstantKey = null;
    renderStoriesBar();
    renderInboxInstantsBar(false);
  }
}

/* ==================== PROFILE STORY HIGHLIGHTS (GCR CODES / LAB MANUALS) ==================== */

function readLocalHighlightsCache() {
  try {
    const raw = localStorage.getItem(HIGHLIGHTS_FALLBACK_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalHighlightsCache(items) {
  try {
    localStorage.setItem(HIGHLIGHTS_FALLBACK_KEY, JSON.stringify(items || []));
  } catch {
    // Ignore
  }
}

async function saveHighlightCardsUpdate(highlightId, nextCards) {
  if (!supabase) return;
  setLoading(true);
  try {
    const { error } = await supabase
      .from('story_highlights')
      .update({ cards: nextCards })
      .eq('id', highlightId);
    if (error) throw error;
    await loadProfileHighlights();
  } finally {
    setLoading(false);
  }
}

async function removeHighlightCardByIndex(highlightId, cardIndex) {
  const hl = cachedHighlights.find((h) => String(h.id) === String(highlightId));
  if (!hl) return;
  if (!window.confirm('Remove this card from Highlight?')) return;
  const currentCards = Array.isArray(hl.cards) ? hl.cards : [];
  const nextCards = currentCards.filter((_, i) => i !== cardIndex);
  try {
    await saveHighlightCardsUpdate(hl.id, nextCards);
    const updated = cachedHighlights.find((h) => String(h.id) === String(highlightId));
    if (updated) {
      openHighlightViewer(updated, Math.max(0, Math.min(cardIndex, nextCards.length - 1)));
    } else {
      closeModal('modal-story');
    }
    showToast('Card removed.', 'info');
  } catch (err) {
    showToast(err.message || 'Could not remove card.', 'error');
  }
}

function openHighlightViewer(hl, startIndex = 0) {
  if (!hl) return;
  activeViewerHighlight = hl;
  viewerIsInstant = false;
  viewerInstantKey = null;

  const badge = hl.badge_text || hl.icon || String(hl.title || 'HL').slice(0, 3).toUpperCase();
  const cards = Array.isArray(hl.cards) ? hl.cards : [];
  viewerSlides = cards.length
    ? cards.map((card, cardIndex) => ({
        isHighlight: true,
        highlightId: hl.id,
        highlightTitle: hl.title,
        highlightBadge: badge,
        card,
        cardIndex,
        cardCount: cards.length
      }))
    : [
        {
          isHighlight: true,
          highlightId: hl.id,
          highlightTitle: hl.title,
          highlightBadge: badge,
          card: null,
          cardIndex: 0,
          cardCount: 0
        }
      ];
  viewerIndex = Math.max(0, Math.min(startIndex, viewerSlides.length - 1));
  renderViewerSlide();
  openModal('modal-story');
}

function renderProfileHighlightsBar() {
  const host = document.getElementById('profile-highlights-section');
  if (!host) return;

  const canManage = isLevel2Unlocked();
  if (!canManage && !cachedHighlights.length) {
    host.innerHTML = '';
    return;
  }

  const addBtnHtml = canManage
    ? `<button id="btn-add-highlight" class="highlight-item" type="button" aria-label="New Story Highlight">
        <div class="highlight-ring is-add">
          <div class="highlight-circle-inner">+</div>
        </div>
        <span class="highlight-title">+ New</span>
      </button>`
    : '';

  const circlesHtml = cachedHighlights
    .map((hl, idx) => {
      const badge = hl.badge_text || hl.icon || String(hl.title || 'HL').slice(0, 3).toUpperCase();
      return `
        <button class="highlight-item" type="button" data-open-highlight="${idx}" aria-label="Open ${escapeHtml(hl.title)}">
          <div class="highlight-ring">
            <div class="highlight-circle-inner">${escapeHtml(badge)}</div>
          </div>
          <span class="highlight-title">${escapeHtml(hl.title)}</span>
        </button>
      `;
    })
    .join('');

  host.innerHTML = `<div class="highlights-bar">${addBtnHtml}${circlesHtml}</div>`;

  document.getElementById('btn-add-highlight')?.addEventListener('click', () => {
    document.getElementById('form-highlight-create')?.reset();
    openModal('modal-highlight-create');
  });

  host.querySelectorAll('[data-open-highlight]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hl = cachedHighlights[Number(btn.dataset.openHighlight)];
      if (hl) openHighlightViewer(hl, 0);
    });
  });
}

export async function loadProfileHighlights() {
  if (!supabase || !appState.profile?.is_approved) return;

  const selectedSem = getViewingSemesterLabel();
  try {
    const { data, error } = await supabase
      .from('story_highlights')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) {
      cachedHighlights = readLocalHighlightsCache().filter((h) => !h.semester || h.semester === selectedSem);
    } else {
      const rows = (data || []).filter((h) => !h.semester || h.semester === selectedSem);
      cachedHighlights = rows;
      writeLocalHighlightsCache(rows);
    }
  } catch {
    cachedHighlights = readLocalHighlightsCache().filter((h) => !h.semester || h.semester === selectedSem);
  }
  renderProfileHighlightsBar();
}

/* ==================== CR COMPLIANCE TRACKERS (HOME) ==================== */

function renderHomeTrackersSection() {
  const section = document.getElementById('home-trackers-section');
  if (!section || !appState.profile) return;

  const myBatchId = appState.profile.batch_id;
  const myBatchCode = appState.profile.batch || appState.batchesById[myBatchId] || 'ALL';
  const relevant = cachedHomeTrackers.filter((task) => {
    const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
    return batchCode === 'ALL' || batchCode === myBatchCode || (task.batch_id && task.batch_id === myBatchId);
  });

  const pendingTasks = relevant.filter((t) => !myCompletedTaskIds.has(t.id));
  const completedTasks = relevant.filter((t) => myCompletedTaskIds.has(t.id));
  const visibleTasks = showCompletedHomeTrackers ? relevant : pendingTasks;

  if (!relevant.length) {
    section.classList.add('hidden');
    section.innerHTML = '';
    return;
  }

  section.classList.remove('hidden');

  const headerHtml = `
    <div class="home-trackers-header">
      <span class="home-trackers-title">Action Required (${pendingTasks.length} pending)</span>
      ${
        completedTasks.length > 0
          ? `<button type="button" id="btn-toggle-completed-trackers" class="btn-link-subtle">
              ${showCompletedHomeTrackers ? 'Hide completed' : `Show ${completedTasks.length} completed`}
            </button>`
          : ''
      }
    </div>
  `;

  if (!visibleTasks.length) {
    section.innerHTML = `
      ${headerHtml}
      <div class="muted-text" style="font-size: 12.5px;">All ${completedTasks.length} tracker(s) completed!</div>
    `;
  } else {
    section.innerHTML =
      headerHtml +
      visibleTasks
        .map((task) => {
          const isDone = myCompletedTaskIds.has(task.id);
          const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
          const formUrl = sanitizeExternalUrl(task.form_url);
          const dueBadge =
            task.deadline_at && new Date(task.deadline_at).getTime() >= Date.now()
              ? `<span class="pill-badge pill-deadline">${escapeHtml(formatCountdown(task.deadline_at))}</span>`
              : '';

          return `
            <article class="tracker-home-card ${isDone ? 'is-done' : ''}">
              <div class="tracker-home-top">
                <div class="post-tags">
                  <span class="pill-badge pill-cat-${escapeHtml(task.category)}">${escapeHtml(task.category)}</span>
                  <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
                  ${dueBadge}
                </div>
              </div>
              <div class="tracker-home-title">${escapeHtml(task.title)}</div>
              <div class="tracker-home-actions">
                ${
                  formUrl
                    ? `<a class="drive-btn" href="${escapeHtml(formUrl)}" target="_blank" rel="noopener noreferrer">Open Link</a>`
                    : '<span></span>'
                }
                <button
                  type="button"
                  class="btn btn-xs ${isDone ? 'btn-success' : 'btn-primary'}"
                  data-toggle-tracker="${task.id}"
                >
                  ${isDone ? 'Done ✓' : 'Mark as Done'}
                </button>
              </div>
            </article>
          `;
        })
        .join('');
  }

  document.getElementById('btn-toggle-completed-trackers')?.addEventListener('click', () => {
    showCompletedHomeTrackers = !showCompletedHomeTrackers;
    renderHomeTrackersSection();
  });

  section.querySelectorAll('[data-toggle-tracker]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await toggleTrackerCompletion(String(btn.dataset.toggleTracker || ''));
    });
  });
}

async function toggleTrackerCompletion(taskId) {
  if (!supabase || !appState.profile) return;
  const alreadyDone = myCompletedTaskIds.has(taskId);

  setLoading(true);
  try {
    if (alreadyDone) {
      const { error } = await supabase
        .from('task_completions')
        .delete()
        .eq('task_id', taskId)
        .eq('user_id', appState.profile.id);
      if (error) throw error;
      myCompletedTaskIds.delete(taskId);
      showToast('Marked as pending.', 'info');
    } else {
      const { error } = await supabase.from('task_completions').insert({
        task_id: taskId,
        user_id: appState.profile.id
      });
      if (error) throw error;
      myCompletedTaskIds.add(taskId);
      showToast('Marked as Done!', 'success');
    }
    renderHomeTrackersSection();
  } catch (err) {
    showToast(err.message || 'Could not update completion.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== POST INTERACTIONS, COMMENTS & MODERATION ==================== */

const VERIFIED_BADGE_SVG = `
  <svg viewBox="0 0 24 24" class="verified-badge-svg" aria-label="Verified Representative" title="Verified">
    <path fill="currentColor" d="M12 2l2.39 1.98 3.06-.34 1.15 2.86 2.86 1.15-.34 3.06L23 12l-1.98 2.39.34 3.06-2.86 1.15-1.15 2.86-3.06-.34L12 22l-2.39-1.98-3.06.34-1.15-2.86-2.86-1.15.34-3.06L1 12l1.98-2.39-.34-3.06 2.86-1.15 1.15-2.86 3.06.34L12 2zm-1.2 13.4l5.2-5.2-1.4-1.4-3.8 3.8-1.8-1.8-1.4 1.4 3.2 3.2z"/>
  </svg>
`;

export async function loadPostInteractions(postIds) {
  cachedLikesByPost = new Map();
  cachedCommentsCountByPost = new Map();
  cachedAcksByPost = new Map();
  mySavedPostIds = new Set();

  const intPostIds = (postIds || []).map((id) => Number(id)).filter((n) => !Number.isNaN(n));
  if (!intPostIds.length || !appState.profile) return;

  const [reactionsRes, commentsRes, savedRes] = await Promise.all([
    supabase.from('post_reactions').select('*').in('post_id', intPostIds),
    supabase.from('post_comments').select('*').in('post_id', intPostIds),
    supabase.from('saved_posts').select('*').eq('user_id', appState.profile.id)
  ]);

  if (reactionsRes.error) throw reactionsRes.error;
  if (commentsRes.error) throw commentsRes.error;
  if (savedRes.error) throw savedRes.error;

  (reactionsRes.data || []).forEach((row) => {
    if (row.reaction_type === 'ack') {
      if (!cachedAcksByPost.has(row.post_id)) cachedAcksByPost.set(row.post_id, []);
      cachedAcksByPost.get(row.post_id).push(row);
    } else {
      if (!cachedLikesByPost.has(row.post_id)) cachedLikesByPost.set(row.post_id, []);
      cachedLikesByPost.get(row.post_id).push(row);
    }
  });

  (commentsRes.data || []).forEach((row) => {
    cachedCommentsCountByPost.set(row.post_id, (cachedCommentsCountByPost.get(row.post_id) || 0) + 1);
  });

  (savedRes.data || []).forEach((row) => {
    mySavedPostIds.add(row.post_id);
  });
}

function rerenderVisiblePostContainers() {
  const feedList = document.getElementById('feed-list');
  if (feedList && cachedPosts.length) {
    feedList.innerHTML = cachedPosts.map(renderPostCardHtml).join('');
    bindPostCardActions(feedList, cachedPosts);
  }
  if (appState.activeTab === 'search') {
    renderSearchResults();
  }
  if (appState.activeTab === 'profile') {
    const savedList = document.getElementById('saved-posts-list');
    const savedPanel = document.getElementById('profile-saved-panel');
    if (savedList && savedPanel && !savedPanel.classList.contains('hidden')) {
      loadSavedPostsInto(savedList);
    }
  }
}

async function togglePostLike(postId) {
  if (!supabase || !appState.profile) return;
  const intPostId = Number(postId);
  const likes = cachedLikesByPost.get(intPostId) || [];
  const existing = likes.find((l) => l.user_id === appState.profile.id);

  try {
    if (existing) {
      const { error } = await supabase
        .from('post_reactions')
        .delete()
        .eq('post_id', intPostId)
        .eq('user_id', appState.profile.id)
        .eq('reaction_type', 'like');
      if (error) throw error;
      cachedLikesByPost.set(intPostId, likes.filter((l) => l.user_id !== appState.profile.id));
    } else {
      const { data, error } = await supabase
        .from('post_reactions')
        .insert({ post_id: intPostId, user_id: appState.profile.id, reaction_type: 'like' })
        .select('*')
        .single();
      if (error) throw error;
      cachedLikesByPost.set(intPostId, [...likes, data]);
    }
    rerenderVisiblePostContainers();
  } catch (err) {
    showToast(err.message || 'Could not update like.', 'error');
  }
}

async function togglePostAcknowledgement(postId) {
  if (!supabase || !appState.profile) return;
  const intPostId = Number(postId);
  const acks = cachedAcksByPost.get(intPostId) || [];
  const existing = acks.find((a) => a.user_id === appState.profile.id);

  try {
    if (existing) {
      const { error } = await supabase
        .from('post_reactions')
        .delete()
        .eq('post_id', intPostId)
        .eq('user_id', appState.profile.id)
        .eq('reaction_type', 'ack');
      if (error) throw error;
      cachedAcksByPost.set(intPostId, acks.filter((a) => a.user_id !== appState.profile.id));
      showToast('Acknowledgement removed.', 'info');
    } else {
      const { data, error } = await supabase
        .from('post_reactions')
        .insert({ post_id: intPostId, user_id: appState.profile.id, reaction_type: 'ack' })
        .select('*')
        .single();
      if (error) throw error;
      cachedAcksByPost.set(intPostId, [...acks, data]);
      showToast('Marked as Seen / Got It!', 'success');
    }
    rerenderVisiblePostContainers();
  } catch (err) {
    showToast(err.message || 'Could not update acknowledgement.', 'error');
  }
}

async function toggleSavedPost(postId) {
  if (!supabase || !appState.profile) return;
  const alreadySaved = mySavedPostIds.has(postId);

  try {
    if (alreadySaved) {
      const { error } = await supabase
        .from('saved_posts')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', appState.profile.id);
      if (error) throw error;
      mySavedPostIds.delete(postId);
      showToast('Removed from Saved.', 'info');
    } else {
      const { error } = await supabase
        .from('saved_posts')
        .insert({ post_id: postId, user_id: appState.profile.id });
      if (error) throw error;
      mySavedPostIds.add(postId);
      showToast('Saved to Profile!', 'success');
    }
    rerenderVisiblePostContainers();
  } catch (err) {
    showToast(err.message || 'Could not update Saved posts.', 'error');
  }
}

async function sharePostToWhatsApp(post) {
  if (!post) return;
  const authorName = post.profiles?.full_name || 'Class Authority';
  const authorRole = post.profiles?.role || 'CR';
  const link = sanitizeExternalUrl(post.cta_url) || sanitizeExternalUrl(post.drive_url);

  const lines = [
    `*${post.title}*`,
    `By ${authorName} (${authorRole}) · #${post.subject_tag}`,
    '',
    post.body || ''
  ];
  if (link) {
    lines.push('', `Link: ${link}`);
  }
  const shareText = lines.join('\n').trim();
  const waUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(shareText);
    }
  } catch {
    // Clipboard fallback is non-blocking
  }

  const opened = window.open(waUrl, '_blank', 'noopener,noreferrer');
  if (!opened) {
    showToast('Copied WhatsApp text to clipboard!', 'success');
  }
}

async function openLikesModal(postId) {
  if (!supabase) return;
  const allKnown = [...cachedPosts, ...cachedArchivedPosts, ...lastSavedPosts];
  const post = allKnown.find((p) => String(p.id) === String(postId));

  const titleEl = document.getElementById('voters-modal-title');
  const summaryEl = document.getElementById('voters-modal-summary');
  const bodyEl = document.getElementById('voters-modal-body');

  if (titleEl) titleEl.textContent = post?.title ? `Likes · ${post.title}` : 'Likes';
  if (summaryEl) summaryEl.textContent = 'Loading likes...';
  if (bodyEl) bodyEl.innerHTML = '';
  openModal('modal-voters');

  setLoading(true);
  try {
    const intPostId = Number(postId);
    const [likesRes, profilesMap] = await Promise.all([
      supabase
        .from('post_reactions')
        .select('*')
        .eq('post_id', intPostId)
        .eq('reaction_type', 'like')
        .order('created_at', { ascending: false }),
      loadProfilesCache(true)
    ]);
    if (likesRes.error) throw likesRes.error;

    const likes = likesRes.data || [];
    cachedLikesByPost.set(intPostId, likes);
    if (summaryEl) {
      summaryEl.textContent = `${likes.length} ${likes.length === 1 ? 'like' : 'likes'}`;
    }

    if (!bodyEl) return;
    if (!likes.length) {
      bodyEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No likes yet</div>
          <p>Tap the heart icon on the post to be the first.</p>
        </div>
      `;
      return;
    }

    bodyEl.innerHTML = likes
      .map((l) => {
        const u = profilesMap[l.user_id];
        const name = u?.full_name || 'Student';
        const avatar = sanitizeAvatarUrl(u?.avatar_url);
        const shortRoll = getShortRollNo(u?.roll_no);
        const batch = u?.batch || appState.batchesById[u?.batch_id] || '';
        return `
          <div class="likes-row-item">
            <div class="likes-row-left">
              <div class="avatar-circle" style="width:32px;height:32px;font-size:12px;">
                ${avatar ? `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(name)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(name))}
              </div>
              <div style="min-width:0;">
                <div class="author-name" style="font-size:13px;">${escapeHtml(name)}</div>
                <div class="post-subline">Roll ${escapeHtml(shortRoll)}${batch ? ` · ${escapeHtml(batch)}` : ''}</div>
              </div>
            </div>
            <span class="pill-badge pill-batch">${escapeHtml(shortRoll)}</span>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    showToast(err.message || 'Could not load likes.', 'error');
  } finally {
    setLoading(false);
  }
}

async function openAcknowledgementsModal(postId) {
  if (!supabase || !isLevel2Unlocked()) return;
  const allKnown = [...cachedPosts, ...cachedArchivedPosts, ...lastSavedPosts];
  const post = allKnown.find((p) => String(p.id) === String(postId));
  if (!post) return;

  const titleEl = document.getElementById('voters-modal-title');
  const summaryEl = document.getElementById('voters-modal-summary');
  const bodyEl = document.getElementById('voters-modal-body');

  if (titleEl) titleEl.textContent = `${post.title || 'Notice'} — Acknowledge`;
  if (summaryEl) summaryEl.textContent = 'Loading acknowledgement tracker...';
  if (bodyEl) bodyEl.innerHTML = '';
  openModal('modal-voters');

  setLoading(true);
  try {
    const [acksRes, profilesMap] = await Promise.all([
      supabase
        .from('post_reactions')
        .select('*')
        .eq('post_id', Number(postId))
        .eq('reaction_type', 'ack'),
      loadProfilesCache(true)
    ]);

    if (acksRes.error) throw acksRes.error;

    const acks = acksRes.data || [];
    const postBatchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';

    const targetStudents = Object.values(profilesMap)
      .filter((p) => p.is_approved && (postBatchCode === 'ALL' || p.batch_id === post.batch_id))
      .sort((a, b) => {
        const na = Number(getShortRollNo(a.roll_no));
        const nb = Number(getShortRollNo(b.roll_no));
        if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
        return String(a.full_name || '').localeCompare(String(b.full_name || ''));
      });

    const ackUserIds = new Set(acks.map((a) => a.user_id));
    const seenList = targetStudents.filter((s) => ackUserIds.has(s.id));
    const notSeenList = targetStudents.filter((s) => !ackUserIds.has(s.id));

    if (summaryEl) {
      summaryEl.textContent = `${seenList.length} Acknowledged · ${notSeenList.length} Pending (${postBatchCode})`;
    }

    if (!bodyEl) return;

    let activeAckTab = 'ack_yes';
    const renderAckTabs = () => {
      const activeRows = activeAckTab === 'ack_yes' ? seenList : notSeenList;
      bodyEl.innerHTML = `
        <div class="segmented-control" id="ack-modal-tabs" style="margin-bottom: 8px;">
          <button type="button" class="seg-btn ${activeAckTab === 'ack_yes' ? 'active' : ''}" data-ack-tab="ack_yes">Acknowledged (${seenList.length})</button>
          <button type="button" class="seg-btn ${activeAckTab === 'ack_no' ? 'active' : ''}" data-ack-tab="ack_no">Not Acknowledged (${notSeenList.length})</button>
        </div>
        ${
          activeAckTab === 'ack_no' && notSeenList.length
            ? `<button type="button" id="btn-copy-pending-ack-rolls" class="btn btn-secondary btn-xs" style="margin-bottom: 8px; width: 100%;">Copy Pending Roll Nos (${notSeenList.length})</button>`
            : ''
        }
        <div class="voters-group-card">
          ${
            activeRows.length
              ? activeRows
                  .map((s) => {
                    const shortRoll = getShortRollNo(s.roll_no);
                    const batch = s.batch || appState.batchesById[s.batch_id] || '—';
                    return `
                      <div class="voters-row">
                        <span><strong>${escapeHtml(shortRoll)}</strong> · ${escapeHtml(s.full_name)}</span>
                        <span class="pill-badge pill-batch">${escapeHtml(batch)}</span>
                      </div>
                    `;
                  })
                  .join('')
              : `<div class="muted-text" style="font-size:12.5px;">${
                  activeAckTab === 'ack_no'
                    ? `All students in ${escapeHtml(postBatchCode)} have acknowledged!`
                    : 'No acknowledgements yet.'
                }</div>`
          }
        </div>
      `;

      bodyEl.querySelectorAll('#ack-modal-tabs [data-ack-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeAckTab = btn.dataset.ackTab;
          renderAckTabs();
        });
      });

      document.getElementById('btn-copy-pending-ack-rolls')?.addEventListener('click', async () => {
        const text = `Pending Acknowledgements (${post.title || 'Notice'} - ${postBatchCode}):\n` +
          notSeenList.map((s) => `${getShortRollNo(s.roll_no)} - ${s.full_name}`).join('\n');
        try {
          await navigator.clipboard.writeText(text);
          showToast('Copied pending roll numbers!', 'success');
        } catch {
          showToast('Could not copy automatically.', 'error');
        }
      });
    };

    renderAckTabs();
  } catch (err) {
    showToast(err.message || 'Failed to load acknowledgements.', 'error');
  } finally {
    setLoading(false);
  }
}

async function refreshMyBlockedFlag() {
  if (!supabase || !appState.profile) return;
  const { data } = await supabase
    .from('profiles')
    .select('is_blocked')
    .eq('id', appState.profile.id)
    .maybeSingle();
  if (data) {
    appState.profile.is_blocked = Boolean(data.is_blocked);
  }
}

async function openCommentsModal(postId, postsSource = cachedPosts) {
  if (!supabase || !appState.profile) return;
  activeCommentsPostId = postId;

  const post = postsSource.find((p) => p.id === postId) || cachedPosts.find((p) => p.id === postId);
  const titleEl = document.getElementById('comments-modal-title');
  const subtitleEl = document.getElementById('comments-modal-subtitle');
  if (titleEl) titleEl.textContent = post ? post.title : 'Comments';
  if (subtitleEl) subtitleEl.textContent = 'Loading comments...';

  openModal('modal-comments');
  await Promise.all([refreshMyBlockedFlag(), fetchAndRenderComments(postId)]);
}

async function fetchAndRenderComments(postId) {
  const listEl = document.getElementById('comments-list');
  const subtitleEl = document.getElementById('comments-modal-subtitle');
  const blockedBanner = document.getElementById('comment-blocked-banner');
  const composerForm = document.getElementById('form-add-comment');

  const isBlocked = Boolean(appState.profile?.is_blocked);
  blockedBanner?.classList.toggle('hidden', !isBlocked);
  composerForm?.classList.toggle('hidden', isBlocked);

  setLoading(true);
  try {
    const { data, error } = await supabase
      .from('post_comments')
      .select('*')
      .eq('post_id', postId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    const comments = await attachProfiles(data || [], 'user_id', true);
    cachedCommentsCountByPost.set(postId, comments.length);
    rerenderVisiblePostContainers();
    const storyCommentCountEl = document.querySelector('#btn-story-comment span');
    if (storyCommentCountEl && viewerSlides[viewerIndex]?.id === postId) {
      storyCommentCountEl.textContent = String(comments.length);
    }

    if (subtitleEl) {
      subtitleEl.textContent = `${comments.length} comment${comments.length === 1 ? '' : 's'}`;
    }

    if (!listEl) return;
    if (!comments.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No comments yet</div>
          <p>Start the conversation below.</p>
        </div>
      `;
      return;
    }

    const unlocked2 = isLevel2Unlocked();
    const myRole = appState.profile?.role;
    const canDeleteAny = unlocked2 && hasAuthorityFlag('can_moderate');
    const canBlockStudents = unlocked2 && (myRole === 'CR' || myRole === 'ACR') && hasAuthorityFlag('can_moderate');

    listEl.innerHTML = comments
      .map((c) => {
        const authorName = c.profiles?.full_name || 'Student';
        const authorRole = c.profiles?.role || 'student';
        const avatarUrl = sanitizeAvatarUrl(c.profiles?.avatar_url);
        const authorBlocked = Boolean(c.profiles?.is_blocked);
        const showDelete = canDeleteAny || c.user_id === appState.profile?.id;
        const showBlock = canBlockStudents && authorRole === 'student' && c.user_id !== appState.profile?.id;

        return `
          <div class="comment-row" data-comment-id="${c.id}">
            <div class="comment-left">
              <div class="avatar-circle" style="width: 30px; height: 30px; font-size: 11px;">
                ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorName)}" />` : escapeHtml(getInitials(authorName))}
              </div>
              <div class="comment-body-wrap">
                <div class="post-author-line">
                  <span class="author-name" style="font-size: 12.5px;">${escapeHtml(authorName)}</span>
                  ${isAuthorityRole(authorRole) ? VERIFIED_BADGE_SVG : ''}
                  ${authorBlocked ? `<span class="pill-badge pill-cat-Defaulter">Blocked</span>` : ''}
                  <span class="post-subline">${escapeHtml(formatCompactTimeAgo(c.created_at))}</span>
                </div>
                <p class="comment-text">${escapeHtml(c.content || '')}</p>
              </div>
            </div>
            ${
              showDelete || showBlock
                ? `<div class="comment-mod-actions">
                    ${
                      showBlock
                        ? `<button type="button" class="btn btn-secondary btn-xs" data-toggle-block="${escapeHtml(c.user_id)}" data-blocked="${authorBlocked ? '1' : '0'}">${authorBlocked ? 'Unblock' : 'Block'}</button>`
                        : ''
                    }
                    ${
                      showDelete
                        ? `<button type="button" class="btn btn-danger btn-xs" data-delete-comment="${c.id}">Delete</button>`
                        : ''
                    }
                  </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-delete-comment]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const commentId = String(btn.dataset.deleteComment || '');
        if (!window.confirm('Delete this comment?')) return;
        setLoading(true);
        try {
          const { error: delErr } = await supabase.from('post_comments').delete().eq('id', commentId);
          if (delErr) throw delErr;
          showToast('Comment deleted.', 'success');
          await fetchAndRenderComments(postId);
        } catch (err) {
          showToast(err.message || 'Could not delete comment.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });

    listEl.querySelectorAll('[data-toggle-block]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const targetUserId = btn.dataset.toggleBlock;
        const nextBlocked = btn.dataset.blocked !== '1';
        setLoading(true);
        try {
          const { error: blkErr } = await supabase
            .from('profiles')
            .update({ is_blocked: nextBlocked })
            .eq('id', targetUserId);
          if (blkErr) throw blkErr;
          showToast(nextBlocked ? 'Student blocked from commenting.' : 'Student unblocked.', 'success');
          await fetchAndRenderComments(postId);
        } catch (err) {
          showToast(err.message || 'Could not update block status.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  } catch (err) {
    showToast(err.message || 'Failed to load comments.', 'error');
  } finally {
    setLoading(false);
  }
}

async function handleAddCommentSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile || !activeCommentsPostId) return;

  const input = document.getElementById('comment-input');
  const content = (input?.value || '').trim();
  if (!content) return;

  await refreshMyBlockedFlag();
  if (appState.profile.is_blocked) {
    showToast('You are blocked from commenting by a class representative.', 'error');
    await fetchAndRenderComments(activeCommentsPostId);
    return;
  }

  setLoading(true);
  try {
    const { error } = await supabase.from('post_comments').insert({
      post_id: activeCommentsPostId,
      user_id: appState.profile.id,
      content
    });
    if (error) throw error;
    if (input) input.value = '';
    await fetchAndRenderComments(activeCommentsPostId);
  } catch (err) {
    showToast(err.message || 'Could not post comment.', 'error');
  } finally {
    setLoading(false);
  }
}

export async function loadSavedReelsInto(containerEl) {
  if (!containerEl || !supabase || !appState.profile?.is_approved) return;

  const savedIds = Array.from(getSavedReelIds());
  if (!savedIds.length) {
    containerEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No saved reels yet</div>
        <p>Tap Save inside any Reel to keep it here for revision.</p>
      </div>
    `;
    return;
  }

  try {
    const { data, error } = await supabase
      .from('reels')
      .select('*')
      .in('id', savedIds)
      .order('created_at', { ascending: false });

    if (error) throw error;
    const reels = await attachProfiles(data || [], 'author_id');
    if (!reels.length) {
      containerEl.innerHTML = '';
      return;
    }

    containerEl.innerHTML = `
      <div class="filter-label" style="margin-bottom: 8px;">Saved Reels (${reels.length})</div>
      <div class="admin-list">
        ${reels
          .map((reel) => {
            const authorName = reel.profiles?.full_name || 'Authority';
            const hasYt = Boolean(reel.youtube_id && reel.youtube_id !== 'AD');
            const targetUrl = hasYt
              ? `https://www.youtube.com/watch?v=${encodeURIComponent(reel.youtube_id)}`
              : resolvePosterImageUrl(reel.image_url) || sanitizeExternalUrl(reel.cta_links?.[0]?.url) || '#reels';
            const linkLabel = hasYt ? 'Watch' : 'Open';
            return `
              <div class="result-link-card">
                <div class="result-link-main">
                  <div class="result-link-title">${escapeHtml(reel.title)}</div>
                  <div class="post-subline">#${escapeHtml(reel.subject_tag)} · ${escapeHtml(authorName)}</div>
                </div>
                <div class="result-link-actions">
                  <a class="btn btn-primary btn-xs" href="${escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">${linkLabel}</a>
                  <button type="button" class="btn btn-secondary btn-xs" data-unsave-reel="${reel.id}">Remove</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    containerEl.querySelectorAll('[data-unsave-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        toggleSavedReelLocal(Number(btn.dataset.unsaveReel));
        loadSavedReelsInto(containerEl);
      });
    });
  } catch (err) {
    showToast(err.message || 'Could not load saved reels.', 'error');
  }
}

export async function loadSavedPostsInto(containerEl) {
  if (!containerEl || !supabase || !appState.profile?.is_approved) return;

  try {
    const { data: savedRows, error: savedErr } = await supabase
      .from('saved_posts')
      .select('*')
      .eq('user_id', appState.profile.id)
      .order('saved_at', { ascending: false });

    if (savedErr) throw savedErr;

    const orderedPostIds = (savedRows || []).map((r) => r.post_id);
    if (!orderedPostIds.length) {
      containerEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No saved posts yet</div>
          <p>Tap the bookmark icon on any notice to save it here for quick reference.</p>
        </div>
      `;
      return;
    }

    const { data: postsData, error: postsErr } = await supabase
      .from('posts')
      .select('*')
      .in('id', orderedPostIds)
      .eq('is_archived', false);

    if (postsErr) throw postsErr;

    const postsById = new Map((postsData || []).map((p) => [p.id, p]));
    const savedPosts = orderedPostIds.map((id) => postsById.get(id)).filter(Boolean);
    lastSavedPosts = savedPosts;

    if (!savedPosts.length) {
      containerEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No saved posts yet</div>
          <p>Tap the bookmark icon on any notice to save it here for quick reference.</p>
        </div>
      `;
      return;
    }

    await attachProfiles(savedPosts);
    const savedIds = savedPosts.map((p) => p.id);
    await loadPostInteractions(savedIds);

    containerEl.innerHTML = savedPosts.map(renderPostCardHtml).join('');
    bindPostCardActions(containerEl, savedPosts);
  } catch (err) {
    showToast(err.message || 'Could not load saved posts.', 'error');
  }
}

/* ==================== NOTICE POST CARD RENDERER ==================== */

export function renderPostCardHtml(post) {
  const identity = getAuthorDisplayIdentity(post.profiles, appState.appConfig);
  const authorName = identity.displayName;
  const isActiveAuth = identity.isVerified;
  const subRoleLabel = identity.subRoleLabel;
  const exBadgeLabel = post.profiles?.ex_role_label || 'Ex-Rep';
  const authorAvatar = identity.avatarUrl;
  const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
  const driveUrl = sanitizeExternalUrl(post.drive_url);
  const posterUrl = resolvePosterImageUrl(post.image_url);
  const posterFallbackUrl = resolvePosterFallbackUrl(post.image_url);
  const ctaUrl = sanitizeExternalUrl(post.link_url || post.cta_url);
  const ctaLabel = post.cta_label || 'Open Link';
  const editable = canManageItem(post.author_id, post.batch_id, 'can_post');

  const subjectTag = post.subject_tag || 'General';
  const subjectColors = getSubjectPillColors(subjectTag);
  const batchPillLabel = formatBatchLabel(batchCode);
  const rawInstructions = String(post.instructions || '').trim();
  const rawDescription = String(post.description || '').trim();
  const rawBody = String(post.body || '').trim();
  const posterInstructionsText = rawInstructions || rawBody || rawDescription;
  const posterInstructionsHtml = formatPosterInstructionsHtml(posterInstructionsText);
  const showOutsideDescription = Boolean(
    rawDescription && (rawInstructions || (rawBody && rawBody !== rawDescription))
  );

  const likes = cachedLikesByPost.get(post.id) || [];
  const isLiked = likes.some((l) => l.user_id === appState.profile?.id);
  const commentsCount = cachedCommentsCountByPost.get(post.id) || 0;
  const acks = cachedAcksByPost.get(post.id) || [];
  const isAcked = acks.some((a) => a.user_id === appState.profile?.id);
  const isSaved = mySavedPostIds.has(post.id);
  const canViewAcks = isLevel2Unlocked();

  const ctaBarHtml = (attached) =>
    ctaUrl
      ? `<a class="post-cta-bar ${attached ? 'post-cta-bar-attached' : 'post-cta-bar-standalone'}" href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer">
          <span>${escapeHtml(ctaLabel)}</span>
          <svg viewBox="0 0 24 24" class="post-cta-chevron" aria-hidden="true">
            <path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6"/>
          </svg>
        </a>`
      : '';

  const rawSlides = Array.isArray(post.slides)
    ? post.slides.filter((s) => s && (String(s.title || '').trim() || String(s.instructions || '').trim()))
    : [];
  const isCarousel = rawSlides.length >= 2;

  const renderWhitePosterPanel = ({ slideTitle, slideInstructionsHtml, slideCounterText = '' }) => `
    <div class="post-white-panel ${isCarousel ? 'poster-carousel-slide' : ''}">
      ${
        slideCounterText
          ? `<div class="white-poster-top-row" style="justify-content:flex-end;">
              <span class="white-poster-slide-counter">${escapeHtml(slideCounterText)}</span>
            </div>`
          : ''
      }
      ${slideTitle ? `<div class="white-poster-title">${escapeHtml(slideTitle)}</div>` : ''}
      ${slideInstructionsHtml ? `<div class="white-poster-instructions">${slideInstructionsHtml}</div>` : ''}
      ${
        post.deadline_at
          ? `<div class="white-poster-deadline-meta">Due ${escapeHtml(new Date(post.deadline_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</div>`
          : ''
      }
    </div>
  `;

  const posterContentHtml = isCarousel
    ? `<div class="poster-carousel-wrap" data-carousel-post="${post.id}">
        <div class="poster-carousel-track" data-carousel-track>
          ${rawSlides
            .map((sl, idx) =>
              renderWhitePosterPanel({
                slideTitle: sl.title || (idx === 0 ? post.title : ''),
                slideInstructionsHtml: formatPosterInstructionsHtml(sl.instructions || (idx === 0 ? posterInstructionsText : '')),
                slideCounterText: `${idx + 1}/${rawSlides.length}`
              })
            )
            .join('')}
        </div>
        <button type="button" class="carousel-nav-btn carousel-prev" data-carousel-prev aria-label="Previous slide">&lsaquo;</button>
        <button type="button" class="carousel-nav-btn carousel-next" data-carousel-next aria-label="Next slide">&rsaquo;</button>
      </div>
      <div class="poster-carousel-dots" data-carousel-dots-for="${post.id}">
        ${rawSlides
          .map((_, idx) => `<button type="button" class="carousel-dot ${idx === 0 ? 'active' : ''}" data-carousel-dot="${idx}" aria-label="Slide ${idx + 1}"></button>`)
          .join('')}
      </div>`
    : renderWhitePosterPanel({
        slideTitle: post.title,
        slideInstructionsHtml: posterInstructionsHtml
      });

  const isCr3 = isLevel3Unlocked();
  const isArchivedPost = Boolean(post.is_archived || post.is_manually_archived);
  const archivedBannerHtml = isArchivedPost
    ? `<div class="archived-tag-banner">Archived${post.archived_by_name ? ` by ${escapeHtml(post.archived_by_name)}` : ''}${post.archived_at ? ` · ${escapeHtml(new Date(post.archived_at).toLocaleDateString('en-GB'))}` : ''}</div>`
    : '';
  const pinnedCtas = Array.isArray(post.cta_links) ? post.cta_links.slice(0, 3) : [];
  const pinnedCtaStripHtml = pinnedCtas.length
    ? `<div class="post-cta-strip">
        ${pinnedCtas
          .map((c) => {
            const safe = sanitizeExternalUrl(c?.url);
            if (!safe) return '';
            return `<a class="post-cta-chip" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.label || 'Open Link')} &rsaquo;</a>`;
          })
          .join('')}
      </div>`
    : '';
  // Music embed allowed ONLY on normal/event Posts (strictly disabled on Assignments)
  const musicHtml = post.post_kind !== 'assignment' && post.music_meta ? renderMusicEmbedCardHtml(post.music_meta) : '';

  return `
    <article class="post-card" data-post-id="${post.id}">
      ${archivedBannerHtml}
      <div class="post-header">
        <div class="post-author-wrap">
          <div class="avatar-circle">
            ${authorAvatar ? `<img src="${escapeHtml(authorAvatar)}" alt="${escapeHtml(authorName)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(authorName))}
          </div>
          <div class="post-author-meta">
            <div class="post-author-line">
              <span class="author-name">${escapeHtml(authorName)}</span>
              ${isActiveAuth ? VERIFIED_BADGE_SVG : `<span class="ex-rep-badge">${escapeHtml(exBadgeLabel)}</span>`}
            </div>
            <div class="post-subline">${escapeHtml(subRoleLabel)}</div>
          </div>
        </div>
        <div class="post-badges-right">
          <span class="subject-tag-pill" style="background:${subjectColors.bg};color:${subjectColors.text};">#${escapeHtml(subjectTag)}</span>
          <span class="pill-badge pill-batch">${escapeHtml(batchPillLabel)}</span>
          ${
            post.deadline_at && new Date(post.deadline_at).getTime() >= Date.now()
              ? `<span class="pill-badge pill-deadline">${escapeHtml(formatCountdown(post.deadline_at))}</span>`
              : ''
          }
        </div>
      </div>

      ${posterContentHtml}
      ${pinnedCtaStripHtml}
      ${musicHtml}

      ${
        posterUrl
          ? `<div class="post-poster-wrap">
              <img
                class="post-poster-img"
                src="${escapeHtml(posterUrl)}"
                ${posterFallbackUrl ? `data-fallback="${escapeHtml(posterFallbackUrl)}"` : ''}
                alt="${escapeHtml(post.title || subjectTag)}"
                loading="lazy"
                referrerpolicy="no-referrer"
                onerror="if(!this.dataset.retried&&this.dataset.fallback){this.dataset.retried='1';this.src=this.dataset.fallback;}else{this.style.display='none';}"
              />
              ${ctaBarHtml(true)}
            </div>`
          : ctaBarHtml(false)
      }

      <div class="ig-action-bar">
        <div class="ig-actions-left">
          <div class="ig-action-group">
            <button type="button" class="ig-action-btn ${isLiked ? 'liked' : ''}" data-like-post="${post.id}" aria-label="Like">
              ${
                isLiked
                  ? `<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`
                  : `<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>`
              }
            </button>
            <button type="button" class="ig-count-btn btn-link-subtle" data-view-likes="${post.id}" title="View likes">${likes.length}</button>
          </div>

          <div class="ig-action-group">
            <button type="button" class="ig-action-btn" data-comment-post="${post.id}" aria-label="Comments">
              <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>
            </button>
            <button type="button" class="ig-count-btn" data-comment-post="${post.id}">${commentsCount}</button>
          </div>

          <div class="ig-action-group">
            <button type="button" class="ig-action-btn ${isAcked ? 'acked' : ''}" data-ack-post="${post.id}" title="Seen / Got It" aria-label="Seen or Got It">
              ${
                isAcked
                  ? `<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a10 10 0 1010 10A10 10 0 0012 2zm4.71 7.71l-5.5 5.5a1 1 0 01-1.42 0l-2.5-2.5a1 1 0 111.42-1.42l1.79 1.8 4.79-4.8a1 1 0 111.42 1.42z"/></svg>`
                  : `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" d="M8.5 12.2l2.3 2.3 4.8-4.8"/></svg>`
              }
            </button>
            ${
              canViewAcks
                ? `<button type="button" class="ig-count-btn btn-link-subtle" data-view-acks="${post.id}" title="View who saw this">${acks.length}</button>`
                : `<span class="ig-count-btn">${acks.length}</span>`
            }
          </div>

          <button type="button" class="ig-action-btn" data-share-post="${post.id}" title="Share to WhatsApp" aria-label="Share to WhatsApp">
            <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" d="M22 3L9.218 10.083M22 3l-6.5 18-3.782-8.083L3 9.218 22 3z"/></svg>
          </button>
        </div>

        <button type="button" class="ig-action-btn ${isSaved ? 'saved' : ''}" data-save-post="${post.id}" aria-label="Save post">
          ${
            isSaved
              ? `<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>`
              : `<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>`
          }
        </button>
      </div>

      <div class="post-content-pad">
        ${
          showOutsideDescription
            ? `<p class="post-caption"><span class="author-name">${escapeHtml(authorName)}</span> ${escapeHtml(rawDescription)}</p>`
            : ''
        }

        ${
          driveUrl
            ? `<div style="margin-top: 6px; margin-bottom: 4px;">
                <a class="drive-btn" href="${escapeHtml(driveUrl)}" target="_blank" rel="noopener noreferrer">
                  <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14 2v6h6M16 13H8M16 17H8"/></svg>
                  <span>Open in Drive</span>
                </a>
              </div>`
            : ''
        }

        <div class="post-timestamp">${escapeHtml(formatRelativeAgo(post.created_at))}</div>

        ${
          editable || isCr3
            ? `<div class="post-actions-row">
                ${editable ? `<button type="button" class="btn btn-secondary btn-xs" data-edit-post="${post.id}" data-id="${post.id}">Edit</button>` : ''}
                ${isCr3 ? `<button type="button" class="btn btn-secondary btn-xs" data-archive-toggle-post="${post.id}" data-archived="${isArchivedPost ? '1' : '0'}">${isArchivedPost ? '⋮ Restore to Feed' : '⋮ Move to Archive'}</button>` : ''}
                ${editable ? `<button type="button" class="btn btn-danger btn-xs" data-delete-post="${post.id}">Delete</button>` : ''}
              </div>`
            : ''
        }
      </div>
    </article>
  `;
}

export function bindPostCardActions(containerEl, postsSource = cachedPosts) {
  if (!containerEl) return;
  containerEl.querySelectorAll('[data-like-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      togglePostLike(parsePostIdAttr(btn.dataset.likePost));
    });
  });

  containerEl.querySelectorAll('[data-view-likes]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLikesModal(parsePostIdAttr(btn.dataset.viewLikes));
    });
  });

  containerEl.querySelectorAll('[data-comment-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCommentsModal(parsePostIdAttr(btn.dataset.commentPost), postsSource);
    });
  });

  containerEl.querySelectorAll('[data-ack-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      togglePostAcknowledgement(parsePostIdAttr(btn.dataset.ackPost));
    });
  });

  containerEl.querySelectorAll('[data-view-acks]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAcknowledgementsModal(parsePostIdAttr(btn.dataset.viewAcks));
    });
  });

  containerEl.querySelectorAll('[data-share-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = postsSource.find((p) => String(p.id) === String(btn.dataset.sharePost));
      if (target) sharePostToWhatsApp(target);
    });
  });

  containerEl.querySelectorAll('[data-save-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleSavedPost(parsePostIdAttr(btn.dataset.savePost));
    });
  });

  containerEl.querySelectorAll('[data-delete-post]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parsePostIdAttr(btn.dataset.deletePost);
      await deletePostById(id);
    });
  });

  containerEl.querySelectorAll('[data-archive-toggle-post]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!isLevel3Unlocked() || !supabase) return;
      const id = parsePostIdAttr(btn.dataset.archiveTogglePost);
      const isCurArchived = btn.dataset.archived === '1';
      const target = postsSource.find((p) => String(p.id) === String(id));
      if (!isCurArchived) {
        if (!window.confirm('Move this post to Archive? Upcoming assignments will be removed from Notifications.')) return;
        setLoading(true);
        try {
          const { error } = await supabase
            .from('posts')
            .update({
              is_archived: true,
              is_manually_archived: true,
              archived_by: appState.profile.id,
              archived_by_name: appState.profile.full_name || 'CR',
              archived_at: new Date().toISOString()
            })
            .eq('id', id);
          if (error) throw error;
          showToast('Moved to Archive.', 'success');
          await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
        } catch (err) {
          showToast(err.message || 'Could not archive post.', 'error');
        } finally {
          setLoading(false);
        }
      } else {
        const isExpiredAssign =
          target?.deadline_at && new Date(target.deadline_at).getTime() <= Date.now();
        if (isExpiredAssign) {
          openRestoreExpiredModal(target);
          return;
        }
        if (!window.confirm('Restore this post to the active feed?')) return;
        setLoading(true);
        try {
          const { error } = await supabase
            .from('posts')
            .update({
              is_archived: false,
              is_manually_archived: false,
              archived_by: null,
              archived_by_name: null,
              archived_at: null
            })
            .eq('id', id);
          if (error) throw error;
          showToast('Restored to Feed.', 'success');
          await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
        } catch (err) {
          showToast(err.message || 'Could not restore post.', 'error');
        } finally {
          setLoading(false);
        }
      }
    });
  });

  containerEl.querySelectorAll('[data-carousel-post]').forEach((wrap) => {
    const postId = wrap.dataset.carouselPost;
    const track = wrap.querySelector('[data-carousel-track]');
    const dotsWrap = containerEl.querySelector(`[data-carousel-dots-for="${postId}"]`);
    if (!track) return;

    const syncDots = () => {
      const width = track.clientWidth || 1;
      const activeIdx = Math.round(track.scrollLeft / width);
      dotsWrap?.querySelectorAll('[data-carousel-dot]').forEach((dot, idx) => {
        dot.classList.toggle('active', idx === activeIdx);
      });
    };

    let scrollRaf = null;
    track.addEventListener('scroll', () => {
      if (scrollRaf !== null) cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(syncDots);
    });

    wrap.querySelector('[data-carousel-prev]')?.addEventListener('click', () => {
      track.scrollBy({ left: -(track.clientWidth || 320), behavior: 'smooth' });
    });
    wrap.querySelector('[data-carousel-next]')?.addEventListener('click', () => {
      track.scrollBy({ left: track.clientWidth || 320, behavior: 'smooth' });
    });
    dotsWrap?.querySelectorAll('[data-carousel-dot]').forEach((dot) => {
      dot.addEventListener('click', () => {
        const idx = Number(dot.dataset.carouselDot || 0);
        track.scrollTo({ left: idx * (track.clientWidth || 320), behavior: 'smooth' });
      });
    });
  });
}

async function deletePostById(postId) {
  if (!supabase) return;
  if (!window.confirm('Delete this notice permanently?')) return;

  setLoading(true);
  try {
    const { error } = await supabase.from('posts').delete().eq('id', postId);
    if (error) throw error;
    showToast('Deleted successfully.', 'success');
    await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
  } catch (err) {
    showToast(err.message || 'Could not delete post.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== HOME FEED LOADER ==================== */

export async function loadHomeFeed() {
  if (!supabase || !appState.profile?.is_approved) return;

  const feedList = document.getElementById('feed-list');
  await loadAppConfigCache();
  await syncStoryReadFromDb();
  try {
    const nowIso = new Date().toISOString();
    const myBatchId = appState.profile.batch_id;

    const ttQuery = myBatchId
      ? supabase.from('timetable').select('*').or(`batch_id.is.null,batch_id.eq.${myBatchId}`).order('time_slot', { ascending: true })
      : supabase.from('timetable').select('*').is('batch_id', null).order('time_slot', { ascending: true });

    const [storiesRes, postsRes, timetableRes, tasksRes, myCompRes] = await Promise.all([
      supabase
        .from('posts')
        .select('*')
        .eq('is_story', true)
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false }),
      supabase
        .from('posts')
        .select('*')
        .eq('is_story', false)
        .eq('is_archived', false)
        .order('created_at', { ascending: false })
        .limit(60),
      ttQuery,
      supabase
        .from('cr_tasks')
        .select('*')
        .eq('is_archived', false)
        .order('deadline_at', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: false }),
      supabase
        .from('task_completions')
        .select('task_id')
        .eq('user_id', appState.profile.id)
    ]);

    if (storiesRes.error) throw storiesRes.error;
    if (postsRes.error) throw postsRes.error;
    if (timetableRes.error) throw timetableRes.error;
    if (tasksRes.error) throw tasksRes.error;
    if (myCompRes.error) throw myCompRes.error;

    const nowMs = Date.now();
    const targetSem = getViewingSemesterLabel();
    const showAllBatches = isLevel2Unlocked();

    const matchesStoryVisibility = (s) => {
      if (s.is_archived === true) return false;
      if (!s.expires_at || new Date(s.expires_at).getTime() <= nowMs) return false;
      if (s.semester && s.semester !== targetSem && isViewingReadOnlySemester()) return false;
      if (!showAllBatches) {
        return s.batch_id === null || s.batch_id === myBatchId;
      }
      return true;
    };

    const matchesVisibility = (item, filterExpiredDeadline = false) => {
      if (item.is_archived && !isViewingReadOnlySemester()) return false;
      if (item.semester && item.semester !== targetSem) return false;
      if (filterExpiredDeadline && item.deadline_at && new Date(item.deadline_at).getTime() <= nowMs) {
        return false;
      }
      if (!showAllBatches) {
        return item.batch_id === null || item.batch_id === myBatchId;
      }
      return true;
    };

    cachedStories = (storiesRes.data || []).filter(matchesStoryVisibility);
    cachedPosts = (postsRes.data || []).filter((p) => matchesVisibility(p, true));
    await attachProfiles([...cachedStories, ...cachedPosts]);
    cachedBatchTimetable = timetableRes.data || [];
    cachedHomeTrackers = (tasksRes.data || []).filter((t) => !t.semester || t.semester === targetSem);
    myCompletedTaskIds = new Set((myCompRes.data || []).map((c) => c.task_id));
    hasLoadedInstantsData = true;

    const interactionPostIds = Array.from(
      new Set([...cachedStories.map((s) => s.id), ...cachedPosts.map((p) => p.id)])
    );
    await loadPostInteractions(interactionPostIds);

    renderStoriesBar();
    renderHomeTrackersSection();

    if (!feedList) return;
    if (!cachedPosts.length) {
      const canCreateNotice = isLevel2Unlocked() && hasAuthorityFlag('can_post');
      feedList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10l6 6v8a2 2 0 01-2 2z"/><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M15 4v6h6M8 13h8M8 17h5"/></svg>
          </div>
          <div class="empty-state-title">No notices yet</div>
          <p>Class updates, deadlines, and Drive links will appear here.</p>
          ${
            canCreateNotice
              ? `<button id="btn-empty-create-notice" type="button" class="btn btn-primary btn-sm" style="margin-top: 6px;">Create first notice</button>`
              : ''
          }
        </div>
      `;
      document.getElementById('btn-empty-create-notice')?.addEventListener('click', () => {
        openCreateModal('post');
      });
      return;
    }

    feedList.innerHTML = cachedPosts.map(renderPostCardHtml).join('');
    bindPostCardActions(feedList, cachedPosts);
  } catch (err) {
    showToast(err.message || 'Failed to load home feed.', 'error');
  }
}

/* ==================== REELS FEED LOADER (YT REELS + CLUB ADS) ==================== */

function readStorageJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorageJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function getReelLikesMap() {
  return readStorageJson(REEL_LIKES_STORAGE_KEY, {});
}

function getReelCommentsMap() {
  return readStorageJson(REEL_COMMENTS_STORAGE_KEY, {});
}

function getReelExtrasMap() {
  return readStorageJson(REEL_EXTRAS_STORAGE_KEY, {});
}

function shareReelToWhatsApp(reel) {
  if (!reel) return;
  const identity = getAuthorDisplayIdentity(reel.profiles, appState.appConfig);
  const link =
    reel.item_type === 'ad' || !reel.youtube_id || reel.youtube_id === 'AD'
      ? (reel.cta_links?.[0]?.url || sanitizeExternalUrl(reel.image_url) || window.location.href)
      : `https://youtube.com/shorts/${reel.youtube_id}`;
  const text = `*${reel.title}*\nBy ${identity.displayName} (${identity.roleBadge}) · #${reel.subject_tag}\n\n${reel.description || ''}\n\n${link}`.trim();
  const waUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
  if (!window.open(waUrl, '_blank', 'noopener,noreferrer')) {
    navigator.clipboard?.writeText(text).catch(() => {});
    showToast('Reel share link copied!', 'success');
  }
}

function openReelCommentsModal(reelId) {
  const reel = cachedReels.find((r) => r.id === reelId);
  if (!reel) return;
  activeReelCommentsId = reelId;
  const titleEl = document.getElementById('reel-comments-title');
  if (titleEl) titleEl.textContent = reel.title || 'Reel Comments';
  renderReelCommentsList(reelId);
  openModal('modal-reel-comments');
}

function renderReelCommentsList(reelId) {
  const listEl = document.getElementById('reel-comments-list');
  const subEl = document.getElementById('reel-comments-subtitle');
  const map = getReelCommentsMap();
  const comments = Array.isArray(map[String(reelId)]) ? map[String(reelId)] : [];

  if (subEl) subEl.textContent = `${comments.length} comment${comments.length === 1 ? '' : 's'}`;
  if (!listEl) return;

  if (!comments.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No comments yet</div>
        <p>Be the first to comment on this reel.</p>
      </div>
    `;
    return;
  }

  const canMod = isLevel2Unlocked() && hasAuthorityFlag('can_moderate');
  listEl.innerHTML = comments
    .map(
      (c, idx) => `
      <div class="comment-row">
        <div class="comment-left">
          <div class="avatar-circle" style="width:28px;height:28px;font-size:10px;">${escapeHtml(getInitials(c.author_name || 'S'))}</div>
          <div class="comment-body-wrap">
            <div class="post-author-line">
              <span class="author-name" style="font-size:12.5px;">${escapeHtml(c.author_name)}</span>
              <span class="post-subline">${escapeHtml(formatCompactTimeAgo(c.created_at))}</span>
            </div>
            <p class="comment-text">${escapeHtml(c.text)}</p>
          </div>
        </div>
        ${
          canMod || c.user_id === appState.profile?.id
            ? `<button type="button" class="btn btn-danger btn-xs" data-del-reel-comment="${idx}">Delete</button>`
            : ''
        }
      </div>
    `
    )
    .join('');

  listEl.querySelectorAll('[data-del-reel-comment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.delReelComment);
      const nextMap = getReelCommentsMap();
      const arr = Array.isArray(nextMap[String(reelId)]) ? nextMap[String(reelId)] : [];
      arr.splice(idx, 1);
      nextMap[String(reelId)] = arr;
      writeStorageJson(REEL_COMMENTS_STORAGE_KEY, nextMap);
      renderReelCommentsList(reelId);
      const slideCountEl = document.querySelector(`[data-reel-comment-count="${reelId}"]`);
      if (slideCountEl) slideCountEl.textContent = String(arr.length);
    });
  });
}

function addCommentToReel(reelId, text) {
  if (!text || !appState.profile) return;
  if (appState.profile.is_blocked) {
    showToast('You are blocked from commenting by a class representative.', 'error');
    return;
  }
  const map = getReelCommentsMap();
  const key = String(reelId);
  const arr = Array.isArray(map[key]) ? map[key] : [];
  arr.push({
    user_id: appState.profile.id,
    author_name: appState.profile.full_name || 'Student',
    text,
    created_at: new Date().toISOString()
  });
  map[key] = arr;
  writeStorageJson(REEL_COMMENTS_STORAGE_KEY, map);

  const slideCountEl = document.querySelector(`[data-reel-comment-count="${reelId}"]`);
  if (slideCountEl) slideCountEl.textContent = String(arr.length);
  if (activeReelCommentsId === reelId) renderReelCommentsList(reelId);
  showToast('Comment added!', 'success');
}

export async function loadReelsFeed() {
  if (!supabase || !appState.profile?.is_approved) return;

  const container = document.getElementById('reels-container');
  const reelsCreateBtn = document.getElementById('btn-reels-create');
  if (reelsCreateBtn) {
    reelsCreateBtn.classList.toggle('hidden', !(isLevel2Unlocked() && hasAuthorityFlag('can_reel')));
  }
  if (!container) return;

  try {
    const { data, error } = await supabase
      .from('reels')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40);

    if (error) throw error;

    const extrasMap = getReelExtrasMap();
    const targetSem = getViewingSemesterLabel();
    const rawRows = (data || [])
      .map((r) => ({ ...(extrasMap[String(r.id)] || {}), ...r }))
      .filter((r) => (!r.is_archived || isViewingReadOnlySemester()) && (!r.semester || r.semester === targetSem));

    cachedReels = await attachProfiles(rawRows, 'author_id');

    if (!cachedReels.length) {
      container.innerHTML = `
        <div class="empty-state" style="margin: 80px 16px;">
          <div class="empty-state-title">No Reels or Club Ads yet</div>
          <p>Short revision reels and club event ads uploaded by your authorities will appear here.</p>
        </div>
      `;
      return;
    }

    const savedReelSet = getSavedReelIds();
    const likesMap = getReelLikesMap();
    const commentsMap = getReelCommentsMap();

    container.innerHTML = cachedReels
      .map((reel) => {
        const identity = getAuthorDisplayIdentity(reel.profiles, appState.appConfig);
        const editable = canManageItem(reel.author_id, null, 'can_reel');
        const isSavedReel = savedReelSet.has(reel.id);
        const isAd = reel.item_type === 'ad' || reel.youtube_id === 'AD' || !reel.youtube_id;

        const reelLikes = Array.isArray(likesMap[String(reel.id)]) ? likesMap[String(reel.id)] : [];
        const isLiked = reelLikes.includes(appState.profile?.id);
        const reelComments = Array.isArray(commentsMap[String(reel.id)]) ? commentsMap[String(reel.id)] : [];

        const posterUrl = resolvePosterImageUrl(reel.image_url);
        const posterFallback = resolvePosterFallbackUrl(reel.image_url);
        const ctaLinks = Array.isArray(reel.cta_links) ? reel.cta_links : [];
        const resolvedYtId = extractYouTubeId(
          reel.youtube_url || (reel.youtube_id && reel.youtube_id !== 'AD' ? reel.youtube_id : '')
        );
        const renderPosterCard = Boolean(posterUrl && (!resolvedYtId || isAd));

        const mediaHtml = renderPosterCard
          ? `<img
              class="reel-ad-poster"
              src="${escapeHtml(posterUrl)}"
              ${posterFallback ? `data-fallback="${escapeHtml(posterFallback)}"` : ''}
              alt="${escapeHtml(reel.title)}"
              referrerpolicy="no-referrer"
              onerror="if(!this.dataset.retried&&this.dataset.fallback){this.dataset.retried='1';this.src=this.dataset.fallback;}"
            />`
          : resolvedYtId
            ? `<iframe
              class="reel-frame"
              src="https://www.youtube.com/embed/${escapeHtml(resolvedYtId)}?rel=0&playsinline=1"
              title="${escapeHtml(reel.title)}"
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen
            ></iframe>`
            : `<div class="explore-tile-text-card" style="height:100%;width:100%;justify-content:center;padding:24px;text-align:center;">
                <span class="explore-tile-subject">${escapeHtml(reel.subject_tag || 'POSTER')}</span>
                <span class="explore-tile-title" style="font-size:18px;">${escapeHtml(reel.title || 'Reel')}</span>
                <span class="muted-text" style="font-size:12px;margin-top:6px;">Media unavailable</span>
              </div>`;

        const ctasHtml =
          ctaLinks.length
            ? `<div class="reel-cta-stack">
                ${ctaLinks
                  .map((c) => {
                    const safe = sanitizeExternalUrl(c.url);
                    if (!safe) return '';
                    const { cssClass } = getCtaPlatformInfo(safe, c.color);
                    return `<a class="reel-cta-pill ${cssClass}" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.label || 'Open')} &rsaquo;</a>`;
                  })
                  .join('')}
              </div>`
            : '';

        return `
          <article class="reel-slide" data-reel-id="${reel.id}">
            ${mediaHtml}

            <div class="reel-right-actions">
              <button type="button" class="reel-rail-btn ${isLiked ? 'liked' : ''}" data-like-reel="${reel.id}" aria-label="Like reel">
                <svg viewBox="0 0 24 24"><path fill="${isLiked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
                <span data-reel-like-count="${reel.id}">${reelLikes.length}</span>
              </button>

              <button type="button" class="reel-rail-btn" data-comment-reel="${reel.id}" aria-label="Comments">
                <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>
                <span data-reel-comment-count="${reel.id}">${reelComments.length}</span>
              </button>

              <button type="button" class="reel-rail-btn" data-share-reel="${reel.id}" aria-label="Share to WhatsApp">
                <svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" d="M22 3L9.218 10.083M22 3l-6.5 18-3.782-8.083L3 9.218 22 3z"/></svg>
                <span>Share</span>
              </button>

              <button type="button" class="reel-rail-btn ${isSavedReel ? 'saved' : ''}" data-save-reel="${reel.id}" aria-label="Save reel">
                <svg viewBox="0 0 24 24"><path fill="${isSavedReel ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
                <span>${isSavedReel ? 'Saved' : 'Save'}</span>
              </button>
            </div>

            <div class="reel-overlay">
              <div class="reel-overlay-interactive">
                <div class="post-tags">
                  <span class="pill-badge pill-subject">#${escapeHtml(reel.subject_tag)}</span>
                  ${isAd ? `<span class="pill-badge pill-accent">Club Ad</span>` : ''}
                  ${
                    editable
                      ? `<button type="button" class="btn btn-secondary btn-xs" data-edit-reel="${reel.id}">Edit</button>
                         <button type="button" class="btn btn-danger btn-xs" data-delete-reel="${reel.id}">Delete</button>`
                      : ''
                  }
                  ${
                    isLevel3Unlocked()
                      ? `<button type="button" class="btn btn-secondary btn-xs" data-archive-reel="${reel.id}">⋮ Archive</button>`
                      : ''
                  }
                </div>
                <div class="reel-title">${escapeHtml(reel.title)}</div>
                <div class="reel-meta" style="display:flex;align-items:center;gap:4px;">
                  <span>${escapeHtml(identity.displayName)} (${escapeHtml(identity.roleBadge)})</span>
                  ${identity.isVerified ? VERIFIED_BADGE_SVG : ''}
                  <span>· ${escapeHtml(formatTimeAgo(reel.created_at))}</span>
                </div>
                ${reel.description ? `<div class="reel-desc">${escapeHtml(reel.description)}</div>` : ''}
                ${ctasHtml}
              </div>

              <form class="reel-inline-comment-form" data-inline-reel-comment="${reel.id}">
                <input type="text" maxlength="300" placeholder="Add a comment..." autocomplete="off" />
                <button type="submit" class="btn btn-primary btn-xs">Post</button>
              </form>
            </div>
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('[data-archive-reel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!isLevel3Unlocked() || !supabase) return;
        const id = Number(btn.dataset.archiveReel);
        if (!window.confirm('Move this Reel to Archive?')) return;
        setLoading(true);
        try {
          const { error } = await supabase
            .from('reels')
            .update({
              is_archived: true,
              is_manually_archived: true,
              archived_by: appState.profile.id,
              archived_by_name: appState.profile.full_name || 'CR',
              archived_at: new Date().toISOString()
            })
            .eq('id', id);
          if (error) throw error;
          showToast('Reel moved to Archive.', 'success');
          await Promise.all([loadReelsFeed(), loadSearchCatalog()]);
        } catch (err) {
          showToast(err.message || 'Could not archive reel.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });

    container.querySelectorAll('[data-like-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.likeReel);
        const map = getReelLikesMap();
        const key = String(id);
        const list = Array.isArray(map[key]) ? map[key] : [];
        const uid = appState.profile?.id;
        const idx = list.indexOf(uid);
        if (idx >= 0) {
          list.splice(idx, 1);
          btn.classList.remove('liked');
        } else if (uid) {
          list.push(uid);
          btn.classList.add('liked');
        }
        map[key] = list;
        writeStorageJson(REEL_LIKES_STORAGE_KEY, map);
        const countEl = btn.querySelector(`[data-reel-like-count="${id}"]`);
        if (countEl) countEl.textContent = String(list.length);
        const pathEl = btn.querySelector('path');
        if (pathEl) pathEl.setAttribute('fill', idx < 0 ? 'currentColor' : 'none');
      });
    });

    container.querySelectorAll('[data-comment-reel]').forEach((btn) => {
      btn.addEventListener('click', () => openReelCommentsModal(Number(btn.dataset.commentReel)));
    });

    container.querySelectorAll('[data-share-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reel = cachedReels.find((r) => r.id === Number(btn.dataset.shareReel));
        if (reel) shareReelToWhatsApp(reel);
      });
    });

    container.querySelectorAll('[data-inline-reel-comment]').forEach((form) => {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const id = Number(form.dataset.inlineReelComment);
        const inp = form.querySelector('input');
        const txt = (inp?.value || '').trim();
        if (!txt) return;
        addCommentToReel(id, txt);
        if (inp) inp.value = '';
      });
    });

    container.querySelectorAll('[data-save-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.saveReel);
        const nowSaved = toggleSavedReelLocal(id);
        btn.classList.toggle('saved', nowSaved);
        const label = btn.querySelector('span');
        if (label) label.textContent = nowSaved ? 'Saved' : 'Save';
        const pathEl = btn.querySelector('path');
        if (pathEl) pathEl.setAttribute('fill', nowSaved ? 'currentColor' : 'none');
        showToast(nowSaved ? 'Reel saved to Profile!' : 'Reel removed from Saved.', nowSaved ? 'success' : 'info');
      });
    });

    container.querySelectorAll('[data-edit-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.editReel);
        const reel = cachedReels.find((r) => r.id === id);
        if (reel) openReelCreateModal(reel);
      });
    });

    container.querySelectorAll('[data-delete-reel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.deleteReel);
        if (!window.confirm('Delete this Reel?')) return;
        setLoading(true);
        try {
          const { error: delErr } = await supabase.from('reels').delete().eq('id', id);
          if (delErr) throw delErr;
          showToast('Reel deleted.', 'success');
          await loadReelsFeed();
        } catch (err) {
          showToast(err.message || 'Could not delete reel.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  } catch (err) {
    showToast(err.message || 'Failed to load Reels.', 'error');
  }
}

/* ==================== SEARCH TAB (ARCHIVED & EXPIRED 12-TILE EXPLORE GRID) ==================== */

function getConfiguredSearchFilterLevels() {
  const raw = appState.appConfig?.search_filter_levels;
  return Array.isArray(raw) && raw.length ? raw : DEFAULT_SEARCH_FILTER_LEVELS;
}

function renderSearchFilterLevels() {
  const container = document.getElementById('search-filter-levels-container');
  const batchGroup = document.getElementById('search-batch-filter-group');
  const editFiltersBtn = document.getElementById('btn-search-edit-filters');
  if (batchGroup) batchGroup.classList.toggle('hidden', !isLevel2Unlocked());
  if (editFiltersBtn) editFiltersBtn.classList.toggle('hidden', !isLevel3Unlocked());
  if (!container) return;

  const levels = getConfiguredSearchFilterLevels();
  const subjectsFromPosts = Array.from(
    new Set(cachedArchivedPosts.map((p) => p.subject_tag).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  container.innerHTML = levels
    .map((lvl) => {
      const id = lvl.id || lvl.key || lvl.name;
      const selected = activeSearchFilterSelections[id] || 'ALL';
      const opts =
        id === 'subject'
          ? Array.from(new Set([...(lvl.options || []), ...subjectsFromPosts]))
          : lvl.options || [];

      const chips = [...opts];
      return `
        <div class="filter-group">
          <span class="filter-label">${escapeHtml(lvl.name)}</span>
          <div class="chip-row">
            ${chips
              .map(
                (opt) => `
              <button type="button" class="chip ${selected === opt ? 'active' : ''}" data-filter-lvl="${escapeHtml(id)}" data-filter-val="${escapeHtml(opt)}">
                ${id === 'subject' ? `#${escapeHtml(opt)}` : escapeHtml(opt)}
              </button>
            `
              )
              .join('')}
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('[data-filter-lvl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lvl = btn.dataset.filterLvl;
      const val = btn.dataset.filterVal;
      // Clicking an already-active chip clears the filter (no redundant "All" pill)
      activeSearchFilterSelections[lvl] = activeSearchFilterSelections[lvl] === val ? 'ALL' : val;
      searchGridPage = 1;
      renderSearchFilterLevels();
      renderSearchResults();
    });
  });
}

async function openArchivedPostModal(postId) {
  const post = cachedArchivedPosts.find((p) => p.id === postId);
  if (!post) return;
  const bodyEl = document.getElementById('post-detail-body');
  const titleEl = document.getElementById('post-detail-title');
  if (titleEl) titleEl.textContent = post.title || 'Archived Notice';
  openModal('modal-post-detail');
  if (!bodyEl) return;

  await loadPostInteractions([post.id]);
  bodyEl.innerHTML = renderPostCardHtml(post);
  bindPostCardActions(bodyEl, [post]);
}

function openRestoreExpiredModal(post) {
  const body = document.getElementById('archive-action-body');
  if (!body || !post) return;
  body.innerHTML = `
    <p class="muted-text">This assignment's deadline has passed. Pick a new deadline or keep it pinned in feed:</p>
    <div class="form-group">
      <label for="restore-new-date">New Deadline Date (IST, blank time defaults to 23:59)</label>
      <div class="form-row">
        <input id="restore-new-date" type="date" />
        <input id="restore-new-time" type="time" placeholder="23:59" />
      </div>
    </div>
    <div class="form-row">
      <button type="button" id="btn-restore-keep-pinned" class="btn btn-secondary btn-sm">Keep pinned in feed</button>
      <button type="button" id="btn-restore-new-deadline" class="btn btn-primary btn-sm">Restore with Deadline</button>
    </div>
  `;
  openModal('modal-archive-action');

  document.getElementById('btn-restore-keep-pinned')?.addEventListener('click', async () => {
    setLoading(true);
    try {
      const { error } = await supabase
        .from('posts')
        .update({
          is_archived: false,
          is_manually_archived: false,
          keep_pinned_in_feed: true,
          archived_by: null,
          archived_by_name: null,
          archived_at: null
        })
        .eq('id', post.id);
      if (error) throw error;
      closeModal('modal-archive-action');
      showToast('Restored & pinned in feed.', 'success');
      await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
    } catch (err) {
      showToast(err.message || 'Could not restore.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-restore-new-deadline')?.addEventListener('click', async () => {
    const d = (document.getElementById('restore-new-date')?.value || '').trim();
    const t = (document.getElementById('restore-new-time')?.value || '').trim() || '23:59';
    if (!d) {
      showToast('Choose a new date or click "Keep pinned in feed".', 'error');
      return;
    }
    const iso = new Date(`${d}T${t}:00+05:30`).toISOString();
    setLoading(true);
    try {
      const { error } = await supabase
        .from('posts')
        .update({
          is_archived: false,
          is_manually_archived: false,
          keep_pinned_in_feed: false,
          deadline_at: iso,
          archived_by: null,
          archived_by_name: null,
          archived_at: null
        })
        .eq('id', post.id);
      if (error) throw error;
      closeModal('modal-archive-action');
      showToast('Restored with new deadline!', 'success');
      await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
    } catch (err) {
      showToast(err.message || 'Could not restore.', 'error');
    } finally {
      setLoading(false);
    }
  });
}

export function renderDesktopNotificationsDrawer(containerEl) {
  if (!containerEl) return;
  const myBatchId = appState.profile?.batch_id;
  const nowMs = Date.now();
  const upcoming = [...cachedPosts]
    .filter((p) => {
      if (p.is_archived || p.is_manually_archived) return false;
      if (p.batch_id !== null && p.batch_id !== myBatchId && !isLevel2Unlocked()) return false;
      if (!p.deadline_at) return false;
      return new Date(p.deadline_at).getTime() > nowMs;
    })
    .sort((a, b) => new Date(a.deadline_at) - new Date(b.deadline_at));

  refreshUnreadBadges({ upcomingDeadlineCount: upcoming.length });

  if (!upcoming.length) {
    containerEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">All caught up</div>
        <p>Upcoming batch-filtered deadlines will appear here.</p>
      </div>
    `;
    return;
  }

  containerEl.innerHTML = upcoming
    .map((post) => {
      const batchLabel = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
      const d = new Date(post.deadline_at);
      const istStr = d.toLocaleString('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).replace(',', ' ·');
      return `
        <button type="button" class="notif-deadline-row" data-notif-post="${post.id}">
          <span class="notif-deadline-title">[${escapeHtml(batchLabel)}] [${escapeHtml(post.subject_tag || 'General')}] ${escapeHtml(post.title || 'Deadline')}</span>
          <span class="notif-deadline-time">[${escapeHtml(istStr)}]</span>
        </button>
      `;
    })
    .join('');

  containerEl.querySelectorAll('[data-notif-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = cachedPosts.find((p) => String(p.id) === String(btn.dataset.notifPost));
      if (!target) return;
      const bodyEl = document.getElementById('post-detail-body');
      const titleEl = document.getElementById('post-detail-title');
      if (titleEl) titleEl.textContent = target.title || 'Notice';
      openModal('modal-post-detail');
      if (bodyEl) {
        bodyEl.innerHTML = renderPostCardHtml(target);
        bindPostCardActions(bodyEl, [target]);
      }
    });
  });
}

function renderSearchResults() {
  const gridEl = document.getElementById('search-archive-grid');
  const pagerEl = document.getElementById('search-grid-pagination');
  const queryInput = document.getElementById('search-query-input');
  if (!gridEl) return;

  const q = (queryInput?.value || '').trim().toLowerCase();
  const levels = getConfiguredSearchFilterLevels();
  const showAllBatches = isLevel2Unlocked();
  const myBatchId = appState.profile?.batch_id;

  const filtered = cachedArchivedPosts.filter((post) => {
    const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
    if (!showAllBatches) {
      if (post.batch_id !== null && post.batch_id !== myBatchId) return false;
    } else if (searchBatchFilter !== 'ALL_FILTER' && batchCode !== searchBatchFilter && batchCode !== 'ALL') {
      return false;
    }

    for (const lvl of levels) {
      const id = lvl.id || lvl.key || lvl.name;
      const val = activeSearchFilterSelections[id];
      if (!val || val === 'ALL') continue;
      if (id === 'subject') {
        if (post.subject_tag !== val) return false;
      } else {
        const blob = `${post.title || ''} ${post.body || ''} ${post.subject_tag || ''} ${post.cta_label || ''}`.toLowerCase();
        if (!blob.includes(val.toLowerCase())) return false;
      }
    }

    if (!q) return true;
    const haystack = [
      post.title,
      post.body,
      post.subject_tag,
      post.drive_url || '',
      post.cta_label || '',
      post.profiles?.full_name || '',
      batchCode
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });

  if (!filtered.length && !cachedArchivedReels.length) {
    gridEl.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1;">
        <div class="empty-state-title">No archived posts, reels, or notices</div>
        <p>Expired assignments and manually archived posts or reels will appear here.</p>
      </div>
    `;
    pagerEl?.classList.add('hidden');
    return;
  }

  const archivedReelTiles = cachedArchivedReels
    .filter((r) => {
      if (!q) return true;
      return `${r.title || ''} ${r.subject_tag || ''} ${r.description || ''}`.toLowerCase().includes(q);
    })
    .map((r) => {
      const thumb = r.youtube_id && r.youtube_id !== 'AD'
        ? `https://img.youtube.com/vi/${encodeURIComponent(r.youtube_id)}/hqdefault.jpg`
        : resolvePosterImageUrl(r.image_url);
      return `
        <button type="button" class="explore-tile" data-explore-reel="${r.id}" aria-label="${escapeHtml(r.title || 'Archived reel')}">
          ${
            thumb
              ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(r.title || 'Reel')}" loading="lazy" referrerpolicy="no-referrer" />`
              : `<div class="explore-tile-text-card"><span class="explore-tile-subject">REEL</span><span class="explore-tile-title">${escapeHtml(r.title || 'Reel')}</span></div>`
          }
          <span class="explore-tile-badge">REEL</span>
        </button>
      `;
    })
    .join('');

  const totalPages = Math.max(1, Math.ceil(filtered.length / ARCHIVED_GRID_PAGE_SIZE));
  if (searchGridPage > totalPages) searchGridPage = totalPages;
  const startIdx = (searchGridPage - 1) * ARCHIVED_GRID_PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + ARCHIVED_GRID_PAGE_SIZE);

  gridEl.innerHTML = pageItems
    .map((post) => {
      const posterUrl = resolvePosterImageUrl(post.image_url);
      const posterFallback = resolvePosterFallbackUrl(post.image_url);
      const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';

      return `
        <button type="button" class="explore-tile" data-explore-post="${post.id}" aria-label="${escapeHtml(post.title || 'Archived notice')}">
          ${
            posterUrl
              ? `<img
                  src="${escapeHtml(posterUrl)}"
                  ${posterFallback ? `data-fallback="${escapeHtml(posterFallback)}"` : ''}
                  alt="${escapeHtml(post.title || 'Notice')}"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  onerror="if(!this.dataset.retried&&this.dataset.fallback){this.dataset.retried='1';this.src=this.dataset.fallback;}else{this.style.display='none';}"
                />`
              : `<div class="explore-tile-text-card">
                  <span class="explore-tile-subject">#${escapeHtml(post.subject_tag || 'Notice')}</span>
                  <span class="explore-tile-title">${escapeHtml(post.title || post.body || 'Notice')}</span>
                </div>`
          }
          <span class="explore-tile-badge">${escapeHtml(batchCode)}</span>
        </button>
      `;
    })
    .join('') + (typeof archivedReelTiles === 'string' ? archivedReelTiles : '');

  gridEl.querySelectorAll('[data-explore-reel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const reelId = Number(btn.dataset.exploreReel);
      const reel = cachedArchivedReels.find((r) => r.id === reelId);
      if (!reel) return;
      const bodyEl = document.getElementById('post-detail-body');
      const titleEl = document.getElementById('post-detail-title');
      if (titleEl) titleEl.textContent = reel.title || 'Archived Reel';
      openModal('modal-post-detail');
      if (bodyEl) {
        const archivedLine = `<div class="archived-tag-banner">Archived${reel.archived_by_name ? ` by ${escapeHtml(reel.archived_by_name)}` : ''}${reel.archived_at ? ` · ${escapeHtml(new Date(reel.archived_at).toLocaleDateString('en-GB'))}` : ''}</div>`;
        const restoreBtn = isLevel3Unlocked()
          ? `<button type="button" id="btn-restore-archived-reel" class="btn btn-primary btn-sm" style="margin-top:10px;">Restore to Feed</button>`
          : '';
        bodyEl.innerHTML = `${archivedLine}<div style="padding:12px;"><p class="muted-text">#${escapeHtml(reel.subject_tag || 'Reel')}</p><p style="margin-top:6px;">${escapeHtml(reel.description || '')}</p>${restoreBtn}</div>`;
        document.getElementById('btn-restore-archived-reel')?.addEventListener('click', async () => {
          setLoading(true);
          try {
            const { error } = await supabase
              .from('reels')
              .update({
                is_archived: false,
                is_manually_archived: false,
                archived_by: null,
                archived_by_name: null,
                archived_at: null
              })
              .eq('id', reel.id);
            if (error) throw error;
            closeModal('modal-post-detail');
            showToast('Reel restored to Feed!', 'success');
            await Promise.all([loadReelsFeed(), loadSearchCatalog()]);
          } catch (err) {
            showToast(err.message || 'Could not restore reel.', 'error');
          } finally {
            setLoading(false);
          }
        });
      }
    });
  });

  gridEl.querySelectorAll('[data-explore-post]').forEach((btn) => {
    btn.addEventListener('click', () => openArchivedPostModal(Number(btn.dataset.explorePost)));
  });

  if (pagerEl) {
    if (totalPages <= 1) {
      pagerEl.classList.add('hidden');
    } else {
      pagerEl.classList.remove('hidden');
      pagerEl.innerHTML = `
        <button type="button" class="btn btn-secondary btn-xs" id="btn-grid-prev" ${searchGridPage <= 1 ? 'disabled' : ''}>&lsaquo; Prev</button>
        <span class="muted-text" style="font-size: 12px;">Page ${searchGridPage} of ${totalPages} (${filtered.length})</span>
        <button type="button" class="btn btn-secondary btn-xs" id="btn-grid-next" ${searchGridPage >= totalPages ? 'disabled' : ''}>Next &rsaquo;</button>
      `;
      document.getElementById('btn-grid-prev')?.addEventListener('click', () => {
        if (searchGridPage > 1) {
          searchGridPage -= 1;
          renderSearchResults();
        }
      });
      document.getElementById('btn-grid-next')?.addEventListener('click', () => {
        if (searchGridPage < totalPages) {
          searchGridPage += 1;
          renderSearchResults();
        }
      });
    }
  }
}

export async function loadSearchCatalog() {
  if (!supabase || !appState.profile?.is_approved) return;

  try {
    await loadAppConfigCache();
    const [postsRes, reelsRes] = await Promise.all([
      supabase.from('posts').select('*').eq('is_story', false).order('created_at', { ascending: false }).limit(240),
      supabase.from('reels').select('*').eq('is_archived', true).order('created_at', { ascending: false }).limit(80)
    ]);

    if (postsRes.error) throw postsRes.error;
    const nowMs = Date.now();
    const archivedOrExpired = (postsRes.data || []).filter((p) => {
      if (p.is_archived || p.is_manually_archived) return true;
      if (p.keep_pinned_in_feed) return false;
      return Boolean(p.deadline_at) && new Date(p.deadline_at).getTime() <= nowMs;
    });
    cachedArchivedPosts = await attachProfiles(archivedOrExpired);
    cachedArchivedReels = reelsRes.error ? [] : (reelsRes.data || []);
    renderSearchFilterLevels();
    renderSearchResults();
  } catch (err) {
    showToast(err.message || 'Failed to load archived items.', 'error');
  }
}

/* ==================== MODULE INIT ==================== */

export function initFeedModule() {
  const stage = document.getElementById('story-stage');
  if (stage) {
    const isInteractiveTarget = (target) =>
      Boolean(target.closest('button, a, .story-top-chrome, .story-bottom-bar, .highlight-gcr-box'));

    stage.addEventListener('pointerdown', (event) => {
      if (isInteractiveTarget(event.target)) return;
      pressStartTime = performance.now();
      viewerPaused = true;
      document.getElementById('story-paused-pill')?.classList.remove('hidden');
    });

    const handleRelease = (event, allowNav) => {
      if (!pressStartTime) return;
      const heldMs = performance.now() - pressStartTime;
      pressStartTime = 0;
      viewerPaused = false;
      document.getElementById('story-paused-pill')?.classList.add('hidden');

      if (allowNav && heldMs < 220 && !isInteractiveTarget(event.target)) {
        const rect = stage.getBoundingClientRect();
        const relX = event.clientX - rect.left;
        if (relX < rect.width * 0.34) {
          advanceStorySlide(-1);
        } else {
          advanceStorySlide(1);
        }
      }
    };

    stage.addEventListener('pointerup', (e) => handleRelease(e, true));
    stage.addEventListener('pointercancel', (e) => handleRelease(e, false));
    stage.addEventListener('pointerleave', (e) => handleRelease(e, false));
  }

  window.addEventListener('kakshagram:modal-closed', (event) => {
    if (event.detail?.modalId === 'modal-story') {
      handleStoryModalClosed();
    } else if (event.detail?.modalId === 'modal-highlight-card' && activeViewerHighlight) {
      viewerPaused = false;
    }
  });

  document.getElementById('btn-story-edit')?.addEventListener('click', () => {
    const story = viewerSlides[viewerIndex];
    if (!story || story.isInstant) return;
    closeModal('modal-story');
    openStoryCreateModal(story);
  });

  document.getElementById('btn-story-delete')?.addEventListener('click', async () => {
    const story = viewerSlides[viewerIndex];
    if (!story || story.isInstant || !supabase) return;
    if (!window.confirm('Delete this active story?')) return;

    setLoading(true);
    try {
      const { error } = await supabase.from('posts').delete().eq('id', story.id);
      if (error) throw error;
      closeModal('modal-story');
      showToast('Story deleted.', 'success');
      await loadHomeFeed();
    } catch (err) {
      showToast(err.message || 'Could not delete story.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-highlight-add-card')?.addEventListener('click', () => {
    if (!activeViewerHighlight || !isLevel2Unlocked()) return;
    viewerPaused = true;
    const form = document.getElementById('form-highlight-card');
    form?.reset();
    const idInp = document.getElementById('hl-card-highlight-id');
    const lbl = document.getElementById('hl-card-parent-label');
    if (idInp) idInp.value = String(activeViewerHighlight.id);
    if (lbl) lbl.textContent = `Adding card to ${activeViewerHighlight.title}`;
    openModal('modal-highlight-card');
  });

  document.getElementById('btn-highlight-delete')?.addEventListener('click', async () => {
    if (!activeViewerHighlight || !isLevel2Unlocked() || !supabase) return;
    if (!window.confirm(`Delete Highlight "${activeViewerHighlight.title}" and all its cards?`)) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('story_highlights').delete().eq('id', activeViewerHighlight.id);
      if (error) throw error;
      closeModal('modal-story');
      showToast('Highlight deleted.', 'info');
      await loadProfileHighlights();
    } catch (err) {
      showToast(err.message || 'Could not delete highlight.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-highlight-create')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel2Unlocked() || !supabase || !appState.profile) return;
    const title = document.getElementById('hl-title-input')?.value.trim() || '';
    const badge = (document.getElementById('hl-badge-input')?.value.trim() || title.slice(0, 3)).toUpperCase();
    if (!title) return;

    setLoading(true);
    try {
      const payload = {
        semester: getViewingSemesterLabel(),
        title,
        badge_text: badge,
        icon: badge,
        cards: [],
        created_by: appState.profile.id
      };
      let res = await supabase.from('story_highlights').insert(payload).select('*').single();
      for (let attempt = 0; attempt < 4 && res.error; attempt += 1) {
        const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
        if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(payload, missingCol[1])) {
          delete payload[missingCol[1]];
          res = await supabase.from('story_highlights').insert(payload).select('*').single();
          continue;
        }
        break;
      }
      if (res.error) throw res.error;

      closeModal('modal-highlight-create');
      showToast('Highlight created!', 'success');
      await loadProfileHighlights();
      if (res.data) openHighlightViewer(res.data, 0);
    } catch (err) {
      showToast(err.message || 'Could not create highlight.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-highlight-card')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel2Unlocked() || !supabase) return;
    const hlId = document.getElementById('hl-card-highlight-id')?.value || '';
    const hl = cachedHighlights.find((h) => String(h.id) === String(hlId));
    if (!hl) return;

    const subject_code = document.getElementById('hl-card-subject')?.value.trim() || 'INFO';
    const title = document.getElementById('hl-card-title-inp')?.value.trim() || subject_code;
    const gcr_code = document.getElementById('hl-card-gcr')?.value.trim() || '';
    const submission_date = document.getElementById('hl-card-subdate')?.value.trim() || '';
    const rawDrive = document.getElementById('hl-card-drive')?.value.trim() || '';
    const drive_url = rawDrive ? sanitizeExternalUrl(rawDrive) : '';
    const note = document.getElementById('hl-card-note')?.value.trim() || '';

    if (rawDrive && !drive_url) {
      showToast('Drive link must start with https:// or http://.', 'error');
      return;
    }

    const nextCards = [
      ...(Array.isArray(hl.cards) ? hl.cards : []),
      { id: String(Date.now()), subject_code, title, gcr_code, submission_date, drive_url, note }
    ];

    try {
      await saveHighlightCardsUpdate(hl.id, nextCards);
      closeModal('modal-highlight-card');
      showToast('Card added to Highlight!', 'success');
      const updated = cachedHighlights.find((h) => String(h.id) === String(hl.id));
      if (updated) openHighlightViewer(updated, nextCards.length - 1);
    } catch (err) {
      showToast(err.message || 'Could not save highlight card.', 'error');
    }
  });

  document.addEventListener('click', (event) => {
    const editBtn = event.target.closest('[data-edit-post]');
    if (!editBtn) return;
    const targetId = editBtn.dataset.id || editBtn.dataset.editPost;
    const target = [...cachedPosts, ...cachedArchivedPosts, ...lastSavedPosts].find(
      (p) => String(p.id) === String(targetId)
    );
    if (target) {
      openCreateModal('post', target);
    }
  });

  document.getElementById('btn-reels-back')?.addEventListener('click', () => switchTab('home'));
  document.getElementById('btn-search-saved')?.addEventListener('click', openProfileSavedTab);

  document.getElementById('form-add-reel-comment')?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!activeReelCommentsId) return;
    const inp = document.getElementById('reel-comment-input');
    const txt = (inp?.value || '').trim();
    if (!txt) return;
    addCommentToReel(activeReelCommentsId, txt);
    if (inp) inp.value = '';
  });

  document.getElementById('search-query-input')?.addEventListener('input', () => {
    searchGridPage = 1;
    renderSearchResults();
  });
  document.getElementById('form-add-comment')?.addEventListener('submit', handleAddCommentSubmit);

  document.querySelectorAll('#search-batch-chips [data-batch-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.batchFilter;
      searchBatchFilter = searchBatchFilter === val ? 'ALL_FILTER' : val;
      searchGridPage = 1;
      document.querySelectorAll('#search-batch-chips [data-batch-filter]').forEach((el) => {
        el.classList.toggle('active', el.dataset.batchFilter === searchBatchFilter);
      });
      renderSearchResults();
    });
  });
}
