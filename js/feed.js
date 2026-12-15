import {
  appState,
  closeModal,
  escapeHtml,
  formatCompactTimeAgo,
  formatCountdown,
  formatLongTimeAgo,
  formatTimeAgo,
  getInitials,
  isAuthorityRole,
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
import { openCreateModal } from './admin.js';

const VIEWED_INSTANTS_STORAGE_KEY = 'kakshagram_viewed_instants_v1';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

let cachedStories = [];
let cachedPosts = [];
let cachedReels = [];
let cachedBatchTimetable = [];
let cachedInstants = [];
let hasLoadedInstantsData = false;

let cachedPollOptionsByPost = new Map();
let cachedPollVotesByPost = new Map();
let cachedHomeTrackers = [];
let myCompletedTaskIds = new Set();
let showCompletedHomeTrackers = false;

let cachedLikesByPost = new Map();
let cachedCommentsCountByPost = new Map();
let cachedAcksByPost = new Map();
let mySavedPostIds = new Set();
let activeCommentsPostId = null;

let searchBatchFilter = 'ALL_FILTER';
let searchSubjectFilter = 'ALL';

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

function canManageItem(authorId) {
  const role = appState.profile?.role;
  if (!role) return false;
  if (role === 'CR') return true;
  return isAuthorityRole(role) && authorId === appState.profile.id;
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

  // 2. Smart Timetable Instant for logged-in student's batch (B1 / B2 / B3)
  if (cachedBatchTimetable.length > 0) {
    const batchCode = appState.profile?.batches?.batch_code || appState.batchesById[appState.profile?.batch_id] || 'B1';
    const dayIndex = now.getDay(); // 0=Sun .. 6=Sat

    let ttSlide = null;
    let ttInstantKey = null;

    if (dayIndex === 6) {
      // Saturday -> Show "Kal Holiday hai" card
      ttInstantKey = `tt:${batchCode}:${todayKey}:sat-holiday`;
      ttSlide = {
        isInstant: true,
        instantType: 'holiday',
        headerRole: `${batchCode} Timetable`,
        headerAvatarText: '📅',
        created_at: now.toISOString(),
        title: 'Kal Holiday hai',
        subtitle: 'Sunday ahead — recharge and catch up on pending submissions.'
      };
    } else if (dayIndex === 0) {
      // Sunday -> Show Monday's timetable for 24h
      const mondayRows = cachedBatchTimetable.filter((r) => r.day_of_week === 'Monday');
      ttInstantKey = `tt:${batchCode}:${todayKey}:sun-monday`;
      ttSlide = {
        isInstant: true,
        instantType: 'timetable',
        headerRole: `${batchCode} Monday`,
        headerAvatarText: '📅',
        created_at: now.toISOString(),
        title: `Monday's Timetable (${batchCode})`,
        rows: mondayRows
      };
    } else {
      // Monday-Friday
      const todayName = DAY_NAMES[dayIndex];
      const todayRows = cachedBatchTimetable.filter((r) => r.day_of_week === todayName);
      const nowMinutes = now.getHours() * 60 + now.getMinutes();

      let maxEndMinutes = null;
      todayRows.forEach((slot) => {
        const endMin = getSlotEndMinutes(slot);
        if (endMin !== null && (maxEndMinutes === null || endMin > maxEndMinutes)) {
          maxEndMinutes = endMin;
        }
      });

      const todayEnded = todayRows.length > 0 && maxEndMinutes !== null && nowMinutes >= maxEndMinutes;

      if (todayEnded) {
        const tomorrowName = DAY_NAMES[dayIndex + 1];
        const tomorrowRows = cachedBatchTimetable.filter((r) => r.day_of_week === tomorrowName);
        ttInstantKey = `tt:${batchCode}:${todayKey}:tomorrow-${tomorrowName}`;

        if (tomorrowName === 'Saturday' && tomorrowRows.length === 0) {
          ttSlide = {
            isInstant: true,
            instantType: 'holiday',
            headerRole: `${batchCode} Tomorrow`,
            headerAvatarText: '📅',
            created_at: now.toISOString(),
            title: 'Kal Holiday hai',
            subtitle: 'Classes have wrapped up for the week!'
          };
        } else {
          ttSlide = {
            isInstant: true,
            instantType: 'timetable',
            headerRole: `${batchCode} ${tomorrowName}`,
            headerAvatarText: '📅',
            created_at: now.toISOString(),
            title: `Tomorrow's Timetable (${tomorrowName})`,
            rows: tomorrowRows
          };
        }
      } else if (todayRows.length > 0) {
        ttInstantKey = `tt:${batchCode}:${todayKey}:today-${todayName}`;
        ttSlide = {
          isInstant: true,
          instantType: 'timetable',
          headerRole: `${batchCode} Today`,
          headerAvatarText: '📅',
          created_at: now.toISOString(),
          title: `Today's Timetable (${todayName})`,
          rows: todayRows
        };
      }
    }

    if (ttSlide && ttInstantKey && !isInstantViewed(ttInstantKey)) {
      instants.push({
        key: ttInstantKey,
        barLabel: 'Timetable',
        badgeText: '📅',
        headerRole: ttSlide.headerRole,
        slides: [ttSlide]
      });
    }
  }

  return instants;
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

async function attachProfiles(rows, fkField = null, forceRefresh = false) {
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

export async function renderInboxInstantsBar(forceRefresh = false) {
  const bar = document.getElementById('inbox-instants-bar');
  if (!bar || !supabase || !appState.profile?.is_approved) return;

  if (forceRefresh || !hasLoadedInstantsData) {
    try {
      const [postsRes, ttRes] = await Promise.all([
        supabase
          .from('posts')
          .select('*')
          .eq('is_story', false)
          .eq('is_archived', false)
          .order('created_at', { ascending: false })
          .limit(60),
        supabase
          .from('timetable')
          .select('*')
          .eq('batch_id', appState.profile.batch_id)
          .order('time_slot', { ascending: true })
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

  cachedInstants = buildSmartInstants();

  if (!cachedInstants.length) {
    bar.innerHTML = `
      <div class="instant-empty-pill" role="status">
        <span class="instant-empty-dot" aria-hidden="true"></span>
        <span>No active Instants</span>
      </div>
    `;
    return;
  }

  bar.innerHTML = renderInstantItemsHtml(cachedInstants);
  bindInstantRingClicks(bar);
}

/* ==================== STORIES BAR & 9:16 VIEWER ==================== */

function renderStoriesBar() {
  const bar = document.getElementById('stories-bar');
  if (!bar) return;

  cachedInstants = buildSmartInstants();

  const canPostStory = isAuthorityRole(appState.profile?.role);
  const myAvatarUrl = sanitizeAvatarUrl(appState.profile?.avatar_url);
  const myInitials = getInitials(appState.profile?.full_name || 'Add');

  const addStoryHtml = canPostStory
    ? `
      <button id="btn-add-story-ring" class="story-item" type="button" role="listitem" aria-label="Add 24h Story">
        <div class="story-ring story-ring-add">
          <div class="story-avatar">
            ${myAvatarUrl ? `<img src="${escapeHtml(myAvatarUrl)}" alt="Your avatar" />` : escapeHtml(myInitials)}
          </div>
          <span class="story-add-badge" aria-hidden="true">+</span>
        </div>
        <span class="story-label">Add Story</span>
      </button>
    `
    : '';

  const instantsHtml = renderInstantItemsHtml(cachedInstants);

  const storiesHtml = cachedStories
    .map((story, idx) => {
      const authorRole = story.profiles?.role || 'CR';
      const avatarUrl = sanitizeAvatarUrl(story.profiles?.avatar_url);

      return `
        <button class="story-item" type="button" data-story-index="${idx}" role="listitem" aria-label="View ${escapeHtml(authorRole)} story">
          <div class="story-ring">
            <div class="story-avatar">
              ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorRole)}" />` : escapeHtml(authorRole)}
            </div>
          </div>
          <span class="story-label">${escapeHtml(authorRole)}</span>
        </button>
      `;
    })
    .join('');

  if (!canPostStory && !cachedInstants.length && !cachedStories.length) {
    bar.innerHTML = `<div class="stories-empty">No active stories or instants right now.</div>`;
    return;
  }

  bar.innerHTML = addStoryHtml + instantsHtml + storiesHtml;

  document.getElementById('btn-add-story-ring')?.addEventListener('click', () => {
    openCreateModal('story');
  });

  bindInstantRingClicks(bar);

  bar.querySelectorAll('[data-story-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openUserStoryViewer(Number(btn.dataset.storyIndex));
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
  const deleteBtn = document.getElementById('btn-story-delete');

  if (slide.isInstant) {
    if (deleteBtn) deleteBtn.classList.add('hidden');

    if (metaEl) {
      metaEl.innerHTML = `
        <div class="story-header-avatar">${escapeHtml(slide.headerAvatarText || '⚡')}</div>
        <div class="story-header-text">
          <strong>${escapeHtml(slide.headerRole)}</strong>
          <span class="story-header-time">${escapeHtml(formatCompactTimeAgo(slide.created_at))}</span>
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
        bodyEl.innerHTML = `
          <div class="story-viewer-title">${escapeHtml(slide.title)}</div>
          ${
            slide.rows && slide.rows.length
              ? `<div class="story-instant-list">
                  ${slide.rows
                    .map(
                      (slot) => `
                      <div class="story-instant-item">
                        <div class="story-instant-item-top">
                          <strong>${escapeHtml(slot.subject)}</strong>
                          <span class="tt-room">Room ${escapeHtml(slot.room_no)}</span>
                        </div>
                        <div class="post-subline">${escapeHtml(slot.time_slot)}</div>
                      </div>
                    `
                    )
                    .join('')}
                </div>`
              : `<div class="story-holiday-card"><div class="story-holiday-heading">No Classes</div><p class="muted-text">No timetable entries scheduled.</p></div>`
          }
        `;
      }
    }
  } else {
    // User-posted Story (CR / ACR / BR)
    const authorRole = slide.profiles?.role || 'CR';
    const avatarUrl = sanitizeAvatarUrl(slide.profiles?.avatar_url);
    const posterUrl = resolvePosterImageUrl(slide.image_url);
    const posterFallbackUrl = resolvePosterFallbackUrl(slide.image_url);
    const driveUrl = sanitizeExternalUrl(slide.drive_url);
    const ctaUrl = sanitizeExternalUrl(slide.cta_url);
    const ctaLabel = slide.cta_label || 'Open Link';

    if (deleteBtn) {
      deleteBtn.classList.toggle('hidden', !canManageItem(slide.author_id));
    }

    if (metaEl) {
      metaEl.innerHTML = `
        <div class="story-header-avatar">
          ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorRole)}" referrerpolicy="no-referrer" />` : escapeHtml(authorRole)}
        </div>
        <div class="story-header-text">
          <strong>${escapeHtml(authorRole)}</strong>
          <span class="story-header-time">${escapeHtml(formatCompactTimeAgo(slide.created_at))}</span>
        </div>
      `;
    }

    const bodyEl = document.getElementById('story-viewer-body');
    if (bodyEl) {
      bodyEl.innerHTML = `
        ${
          posterUrl
            ? `<img
                src="${escapeHtml(posterUrl)}"
                ${posterFallbackUrl ? `data-fallback="${escapeHtml(posterFallbackUrl)}"` : ''}
                alt="${escapeHtml(slide.title)}"
                class="story-poster-preview"
                referrerpolicy="no-referrer"
                onerror="if(!this.dataset.retried&&this.dataset.fallback){this.dataset.retried='1';this.src=this.dataset.fallback;}else{this.style.display='none';}"
              />`
            : ''
        }
        <div class="story-viewer-title">${escapeHtml(slide.title)}</div>
        <div class="story-viewer-text">${escapeHtml(slide.body)}</div>
        <div class="post-tags">
          ${
            ctaUrl
              ? `<a class="drive-btn" href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ctaLabel)} &rsaquo;</a>`
              : ''
          }
          ${
            driveUrl
              ? `<a class="drive-btn" href="${escapeHtml(driveUrl)}" target="_blank" rel="noopener noreferrer">Open in Drive</a>`
              : ''
          }
        </div>
      `;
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
  viewerIsInstant = true;
  viewerInstantKey = instant.key;
  viewerSlides = instant.slides;
  viewerIndex = 0;
  renderViewerSlide();
  openModal('modal-story');
}

function openUserStoryViewer(storyIdx) {
  if (!cachedStories.length) return;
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
  if (viewerIsInstant && viewerInstantKey) {
    markInstantViewed(viewerInstantKey);
    viewerIsInstant = false;
    viewerInstantKey = null;
    renderStoriesBar();
    renderInboxInstantsBar(false);
  }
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

/* ==================== IN-POST POLLS HELPERS ==================== */

async function loadPollsForPosts(postIds) {
  cachedPollOptionsByPost = new Map();
  cachedPollVotesByPost = new Map();
  if (!postIds.length) return;

  const [optsRes, votesRes] = await Promise.all([
    supabase
      .from('poll_options')
      .select('*')
      .in('post_id', postIds)
      .order('position', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('poll_votes')
      .select('*')
      .in('post_id', postIds)
  ]);

  if (optsRes.error) throw optsRes.error;
  if (votesRes.error) throw votesRes.error;

  (optsRes.data || []).forEach((opt) => {
    if (!cachedPollOptionsByPost.has(opt.post_id)) {
      cachedPollOptionsByPost.set(opt.post_id, []);
    }
    cachedPollOptionsByPost.get(opt.post_id).push(opt);
  });

  (votesRes.data || []).forEach((vote) => {
    if (!cachedPollVotesByPost.has(vote.post_id)) {
      cachedPollVotesByPost.set(vote.post_id, []);
    }
    cachedPollVotesByPost.get(vote.post_id).push(vote);
  });
}

function renderPollHtml(post) {
  const options = cachedPollOptionsByPost.get(post.id) || [];
  if (options.length < 2) return '';

  const votes = cachedPollVotesByPost.get(post.id) || [];
  const totalVotes = votes.length;
  const myVote = votes.find((v) => v.user_id === appState.profile?.id);
  const canViewVoters = isAuthorityRole(appState.profile?.role);

  const countByOption = new Map();
  votes.forEach((v) => {
    countByOption.set(v.option_id, (countByOption.get(v.option_id) || 0) + 1);
  });

  return `
    <div class="poll-card-block" data-poll-block="${post.id}">
      ${options
        .map((opt) => {
          const count = countByOption.get(opt.id) || 0;
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
          const selected = myVote?.option_id === opt.id;
          return `
            <button
              type="button"
              class="poll-option-btn ${selected ? 'selected' : ''}"
              data-poll-post="${post.id}"
              data-poll-option="${opt.id}"
            >
              <span class="poll-option-fill" style="width: ${pct}%;"></span>
              <span class="poll-option-content">
                <span>${selected ? '✓ ' : ''}${escapeHtml(opt.option_text)}</span>
                <span class="poll-option-stats">${pct}% (${count})</span>
              </span>
            </button>
          `;
        })
        .join('')}
      <div class="poll-footer-meta">
        <span>${totalVotes} vote${totalVotes === 1 ? '' : 's'}${myVote ? ' · Tap an option to change vote' : ''}</span>
        ${
          canViewVoters
            ? `<button type="button" class="btn-link-subtle" data-view-voters="${post.id}">View Voters</button>`
            : ''
        }
      </div>
    </div>
  `;
}

async function handleCastPollVote(postId, optionId) {
  if (!supabase || !appState.profile) return;
  const existingVotes = cachedPollVotesByPost.get(postId) || [];
  const myVote = existingVotes.find((v) => v.user_id === appState.profile.id);

  if (myVote && myVote.option_id === optionId) return;

  setLoading(true);
  try {
    if (myVote) {
      const { error } = await supabase
        .from('poll_votes')
        .update({ option_id: optionId })
        .eq('id', myVote.id);
      if (error) throw error;
      showToast('Vote updated!', 'success');
    } else {
      const { error } = await supabase.from('poll_votes').insert({
        post_id: postId,
        option_id: optionId,
        user_id: appState.profile.id
      });
      if (error) throw error;
      showToast('Vote recorded!', 'success');
    }

    await loadPollsForPosts(cachedPosts.map((p) => p.id));

    const feedList = document.getElementById('feed-list');
    if (feedList && cachedPosts.length) {
      feedList.innerHTML = cachedPosts.map(renderPostCardHtml).join('');
      bindPostCardActions(feedList, cachedPosts);
    }
    if (appState.activeTab === 'search') {
      renderSearchResults();
    }
  } catch (err) {
    showToast(err.message || 'Could not submit vote.', 'error');
  } finally {
    setLoading(false);
  }
}

async function openPollVotersModal(postId) {
  if (!supabase || !isAuthorityRole(appState.profile?.role)) return;
  const post = cachedPosts.find((p) => p.id === postId);
  const options = cachedPollOptionsByPost.get(postId) || [];
  if (!post || !options.length) return;

  const titleEl = document.getElementById('voters-modal-title');
  const summaryEl = document.getElementById('voters-modal-summary');
  const bodyEl = document.getElementById('voters-modal-body');

  if (titleEl) titleEl.textContent = post.title;
  if (summaryEl) summaryEl.textContent = 'Loading voter breakdown...';
  if (bodyEl) bodyEl.innerHTML = '';
  openModal('modal-voters');

  setLoading(true);
  try {
    const [votesRes, profilesMap] = await Promise.all([
      supabase.from('poll_votes').select('*').eq('post_id', postId),
      loadProfilesCache(true)
    ]);

    if (votesRes.error) throw votesRes.error;

    const votes = votesRes.data || [];
    const postBatchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';

    const approvedStudents = Object.values(profilesMap)
      .filter((p) => p.is_approved && (postBatchCode === 'ALL' || p.batch_id === post.batch_id))
      .sort((a, b) => {
        const cmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, {
          numeric: true,
          sensitivity: 'base'
        });
        return cmp !== 0 ? cmp : String(a.full_name || '').localeCompare(String(b.full_name || ''));
      });

    const votedUserIds = new Set(votes.map((v) => v.user_id));
    const notVoted = approvedStudents.filter((s) => !votedUserIds.has(s.id));

    if (summaryEl) {
      summaryEl.textContent = `${votes.length} voted · ${notVoted.length} not voted (${postBatchCode})`;
    }

    const optionCards = options
      .map((opt) => {
        const optVotes = votes.filter((v) => v.option_id === opt.id);
        return `
          <div class="voters-group-card">
            <div class="voters-group-title">
              <span>${escapeHtml(opt.option_text)}</span>
              <span class="pill-badge pill-accent">${optVotes.length}</span>
            </div>
            ${
              optVotes.length
                ? optVotes
                    .map((v) => {
                      const u = profilesMap[v.user_id];
                      const batch = u?.batch || appState.batchesById[u?.batch_id] || '—';
                      return `
                        <div class="voters-row">
                          <span>Roll ${escapeHtml(u?.roll_no || '—')} · ${escapeHtml(u?.full_name || 'Unknown')}</span>
                          <span class="pill-badge pill-batch">${escapeHtml(batch)}</span>
                        </div>
                      `;
                    })
                    .join('')
                : `<div class="muted-text">No votes for this option yet.</div>`
            }
          </div>
        `;
      })
      .join('');

    const notVotedCard = `
      <div class="voters-group-card">
        <div class="voters-group-title">
          <span>Not Voted Yet</span>
          <span class="pill-badge pill-deadline">${notVoted.length}</span>
        </div>
        ${
          notVoted.length
            ? notVoted
                .map((s) => {
                  const batch = s.batch || appState.batchesById[s.batch_id] || '—';
                  return `
                    <div class="voters-row">
                      <span>Roll ${escapeHtml(s.roll_no)} · ${escapeHtml(s.full_name)}</span>
                      <span class="pill-badge pill-batch">${escapeHtml(batch)}</span>
                    </div>
                  `;
                })
                .join('')
            : `<div class="muted-text">Everyone in ${escapeHtml(postBatchCode)} has voted!</div>`
        }
      </div>
    `;

    if (bodyEl) bodyEl.innerHTML = optionCards + notVotedCard;
  } catch (err) {
    showToast(err.message || 'Failed to load voters.', 'error');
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

async function loadPostInteractions(postIds) {
  cachedLikesByPost = new Map();
  cachedCommentsCountByPost = new Map();
  cachedAcksByPost = new Map();
  mySavedPostIds = new Set();

  if (!postIds.length || !appState.profile) return;

  const [likesRes, commentsRes, acksRes, savedRes] = await Promise.all([
    supabase.from('post_likes').select('*').in('post_id', postIds),
    supabase.from('post_comments').select('*').in('post_id', postIds),
    supabase.from('post_acknowledgements').select('*').in('post_id', postIds),
    supabase.from('saved_posts').select('*').eq('user_id', appState.profile.id)
  ]);

  if (likesRes.error) throw likesRes.error;
  if (commentsRes.error) throw commentsRes.error;
  if (acksRes.error) throw acksRes.error;
  if (savedRes.error) throw savedRes.error;

  (likesRes.data || []).forEach((row) => {
    if (!cachedLikesByPost.has(row.post_id)) cachedLikesByPost.set(row.post_id, []);
    cachedLikesByPost.get(row.post_id).push(row);
  });

  (commentsRes.data || []).forEach((row) => {
    cachedCommentsCountByPost.set(row.post_id, (cachedCommentsCountByPost.get(row.post_id) || 0) + 1);
  });

  (acksRes.data || []).forEach((row) => {
    if (!cachedAcksByPost.has(row.post_id)) cachedAcksByPost.set(row.post_id, []);
    cachedAcksByPost.get(row.post_id).push(row);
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
  const likes = cachedLikesByPost.get(postId) || [];
  const existing = likes.find((l) => l.user_id === appState.profile.id);

  try {
    if (existing) {
      const { error } = await supabase
        .from('post_likes')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', appState.profile.id);
      if (error) throw error;
      cachedLikesByPost.set(postId, likes.filter((l) => l.user_id !== appState.profile.id));
    } else {
      const { data, error } = await supabase
        .from('post_likes')
        .insert({ post_id: postId, user_id: appState.profile.id })
        .select('*')
        .single();
      if (error) throw error;
      cachedLikesByPost.set(postId, [...likes, data]);
    }
    rerenderVisiblePostContainers();
  } catch (err) {
    showToast(err.message || 'Could not update like.', 'error');
  }
}

async function togglePostAcknowledgement(postId) {
  if (!supabase || !appState.profile) return;
  const acks = cachedAcksByPost.get(postId) || [];
  const existing = acks.find((a) => a.user_id === appState.profile.id);

  try {
    if (existing) {
      const { error } = await supabase
        .from('post_acknowledgements')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', appState.profile.id);
      if (error) throw error;
      cachedAcksByPost.set(postId, acks.filter((a) => a.user_id !== appState.profile.id));
      showToast('Acknowledgement removed.', 'info');
    } else {
      const { data, error } = await supabase
        .from('post_acknowledgements')
        .insert({ post_id: postId, user_id: appState.profile.id })
        .select('*')
        .single();
      if (error) throw error;
      cachedAcksByPost.set(postId, [...acks, data]);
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

async function openAcknowledgementsModal(postId) {
  if (!supabase || !isAuthorityRole(appState.profile?.role)) return;
  const post = cachedPosts.find((p) => p.id === postId);
  if (!post) return;

  const titleEl = document.getElementById('voters-modal-title');
  const summaryEl = document.getElementById('voters-modal-summary');
  const bodyEl = document.getElementById('voters-modal-body');

  if (titleEl) titleEl.textContent = `${post.title} — Seen / Got It`;
  if (summaryEl) summaryEl.textContent = 'Loading acknowledgement status...';
  if (bodyEl) bodyEl.innerHTML = '';
  openModal('modal-voters');

  setLoading(true);
  try {
    const [acksRes, profilesMap] = await Promise.all([
      supabase.from('post_acknowledgements').select('*').eq('post_id', postId),
      loadProfilesCache(true)
    ]);

    if (acksRes.error) throw acksRes.error;

    const acks = acksRes.data || [];
    const postBatchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';

    const targetStudents = Object.values(profilesMap)
      .filter((p) => p.is_approved && (postBatchCode === 'ALL' || p.batch_id === post.batch_id))
      .sort((a, b) => {
        const cmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, {
          numeric: true,
          sensitivity: 'base'
        });
        return cmp !== 0 ? cmp : String(a.full_name || '').localeCompare(String(b.full_name || ''));
      });

    const ackUserIds = new Set(acks.map((a) => a.user_id));
    const seenList = targetStudents.filter((s) => ackUserIds.has(s.id));
    const notSeenList = targetStudents.filter((s) => !ackUserIds.has(s.id));

    if (summaryEl) {
      summaryEl.textContent = `${seenList.length} seen · ${notSeenList.length} pending (${postBatchCode})`;
    }

    const renderGroup = (title, pillClass, rows, emptyMsg) => `
      <div class="voters-group-card">
        <div class="voters-group-title">
          <span>${escapeHtml(title)}</span>
          <span class="pill-badge ${pillClass}">${rows.length}</span>
        </div>
        ${
          rows.length
            ? rows
                .map((s) => {
                  const batch = s.batch || appState.batchesById[s.batch_id] || '—';
                  return `
                    <div class="voters-row">
                      <span>Roll ${escapeHtml(s.roll_no)} · ${escapeHtml(s.full_name)}</span>
                      <span class="pill-badge pill-batch">${escapeHtml(batch)}</span>
                    </div>
                  `;
                })
                .join('')
            : `<div class="muted-text">${escapeHtml(emptyMsg)}</div>`
        }
      </div>
    `;

    if (bodyEl) {
      bodyEl.innerHTML =
        renderGroup('Not Acknowledged Yet', 'pill-deadline', notSeenList, `All students in ${postBatchCode} have acknowledged!`) +
        renderGroup('Seen / Got It', 'pill-subject', seenList, 'No acknowledgements yet.');
    }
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

    const myRole = appState.profile?.role;
    const canDeleteAny = isAuthorityRole(myRole);
    const canBlockStudents = myRole === 'CR' || myRole === 'ACR';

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
    await Promise.all([loadPollsForPosts(savedIds), loadPostInteractions(savedIds)]);

    containerEl.innerHTML = savedPosts.map(renderPostCardHtml).join('');
    bindPostCardActions(containerEl, savedPosts);
  } catch (err) {
    showToast(err.message || 'Could not load saved posts.', 'error');
  }
}

/* ==================== NOTICE POST CARD RENDERER ==================== */

function renderPostCardHtml(post) {
  const authorName = post.profiles?.full_name || 'Class Authority';
  const authorRole = post.profiles?.role || 'CR';
  const isVerified = isAuthorityRole(authorRole);
  const authorAvatar = sanitizeAvatarUrl(post.profiles?.avatar_url);
  const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
  const driveUrl = sanitizeExternalUrl(post.drive_url);
  const posterUrl = resolvePosterImageUrl(post.image_url);
  const posterFallbackUrl = resolvePosterFallbackUrl(post.image_url);
  const ctaUrl = sanitizeExternalUrl(post.cta_url);
  const ctaLabel = post.cta_label || 'Open Link';
  const editable = canManageItem(post.author_id);

  const likes = cachedLikesByPost.get(post.id) || [];
  const isLiked = likes.some((l) => l.user_id === appState.profile?.id);
  const commentsCount = cachedCommentsCountByPost.get(post.id) || 0;
  const acks = cachedAcksByPost.get(post.id) || [];
  const isAcked = acks.some((a) => a.user_id === appState.profile?.id);
  const isSaved = mySavedPostIds.has(post.id);
  const canViewAcks = isAuthorityRole(appState.profile?.role);

  const ctaBarHtml = (attached) =>
    ctaUrl
      ? `<a class="post-cta-bar ${attached ? 'post-cta-bar-attached' : 'post-cta-bar-standalone'}" href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener noreferrer">
          <span>${escapeHtml(ctaLabel)}</span>
          <svg viewBox="0 0 24 24" class="post-cta-chevron" aria-hidden="true">
            <path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6"/>
          </svg>
        </a>`
      : '';

  return `
    <article class="post-card" data-post-id="${post.id}">
      <div class="post-header">
        <div class="post-author-wrap">
          <div class="avatar-circle">
            ${authorAvatar ? `<img src="${escapeHtml(authorAvatar)}" alt="${escapeHtml(authorName)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(authorName))}
          </div>
          <div class="post-author-meta">
            <div class="post-author-line">
              <span class="author-name">${escapeHtml(authorName)}</span>
              ${isVerified ? VERIFIED_BADGE_SVG : ''}
            </div>
            <div class="post-subline">${escapeHtml(authorRole)} • ${escapeHtml(post.subject_tag)}</div>
          </div>
        </div>
        <div class="post-badges-right">
          ${
            post.deadline_at && new Date(post.deadline_at).getTime() >= Date.now()
              ? `<span class="pill-badge pill-deadline">${escapeHtml(formatCountdown(post.deadline_at))}</span>`
              : ''
          }
          <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
        </div>
      </div>

      ${
        posterUrl
          ? `<div class="post-poster-wrap">
              <img
                class="post-poster-img"
                src="${escapeHtml(posterUrl)}"
                ${posterFallbackUrl ? `data-fallback="${escapeHtml(posterFallbackUrl)}"` : ''}
                alt="${escapeHtml(post.title)}"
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
            <span class="ig-count-btn">${likes.length}</span>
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
        <p class="post-caption"><span class="author-name">${escapeHtml(authorName)}</span> <span class="post-caption-title">${escapeHtml(post.title)}</span>${post.body ? ` — ${escapeHtml(post.body)}` : ''}</p>

        ${renderPollHtml(post)}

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

        <div class="post-timestamp">${escapeHtml(formatLongTimeAgo(post.created_at))}</div>

        ${
          editable
            ? `<div class="post-actions-row">
                <button type="button" class="btn btn-secondary btn-xs" data-edit-post="${post.id}">Edit</button>
                <button type="button" class="btn btn-danger btn-xs" data-delete-post="${post.id}">Delete</button>
              </div>`
            : ''
        }
      </div>
    </article>
  `;
}

function bindPostCardActions(containerEl, postsSource) {
  containerEl.querySelectorAll('[data-like-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      togglePostLike(Number(btn.dataset.likePost));
    });
  });

  containerEl.querySelectorAll('[data-comment-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCommentsModal(Number(btn.dataset.commentPost), postsSource);
    });
  });

  containerEl.querySelectorAll('[data-ack-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      togglePostAcknowledgement(Number(btn.dataset.ackPost));
    });
  });

  containerEl.querySelectorAll('[data-view-acks]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAcknowledgementsModal(Number(btn.dataset.viewAcks));
    });
  });

  containerEl.querySelectorAll('[data-share-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = postsSource.find((p) => p.id === Number(btn.dataset.sharePost));
      if (target) sharePostToWhatsApp(target);
    });
  });

  containerEl.querySelectorAll('[data-save-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toggleSavedPost(Number(btn.dataset.savePost));
    });
  });

  containerEl.querySelectorAll('[data-poll-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleCastPollVote(Number(btn.dataset.pollPost), String(btn.dataset.pollOption || ''));
    });
  });

  containerEl.querySelectorAll('[data-view-voters]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPollVotersModal(Number(btn.dataset.viewVoters));
    });
  });

  containerEl.querySelectorAll('[data-edit-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.editPost);
      const target = postsSource.find((p) => p.id === id);
      if (target) {
        target._pollOptions = cachedPollOptionsByPost.get(id) || [];
        openCreateModal('post', target);
      }
    });
  });

  containerEl.querySelectorAll('[data-delete-post]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.deletePost);
      await deletePostById(id);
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
  try {
    const nowIso = new Date().toISOString();
    const myBatchId = appState.profile.batch_id;

    const [storiesRes, postsRes, timetableRes, tasksRes, myCompRes] = await Promise.all([
      supabase
        .from('posts')
        .select('*')
        .eq('is_story', true)
        .eq('is_archived', false)
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false }),
      supabase
        .from('posts')
        .select('*')
        .eq('is_story', false)
        .eq('is_archived', false)
        .order('created_at', { ascending: false })
        .limit(60),
      supabase
        .from('timetable')
        .select('*')
        .eq('batch_id', myBatchId)
        .order('time_slot', { ascending: true }),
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

    cachedStories = storiesRes.data || [];
    cachedPosts = postsRes.data || [];
    await attachProfiles([...cachedStories, ...cachedPosts]);
    cachedBatchTimetable = timetableRes.data || [];
    cachedHomeTrackers = tasksRes.data || [];
    myCompletedTaskIds = new Set((myCompRes.data || []).map((c) => c.task_id));
    hasLoadedInstantsData = true;

    const postIds = cachedPosts.map((p) => p.id);
    await Promise.all([loadPollsForPosts(postIds), loadPostInteractions(postIds)]);

    renderStoriesBar();
    renderHomeTrackersSection();

    if (!feedList) return;
    if (!cachedPosts.length) {
      const canCreateNotice = isAuthorityRole(appState.profile?.role);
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

/* ==================== REELS FEED LOADER ==================== */

export async function loadReelsFeed() {
  if (!supabase || !appState.profile?.is_approved) return;

  const container = document.getElementById('reels-container');
  if (!container) return;

  try {
    const { data, error } = await supabase
      .from('reels')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40);

    if (error) throw error;
    cachedReels = await attachProfiles(data || [], 'author_id');

    if (!cachedReels.length) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No Reels published yet</div>
          <p>Unlisted YouTube Shorts uploaded by your CR, ACR, or BR for quick revision will show up here.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = cachedReels
      .map((reel) => {
        const authorName = reel.profiles?.full_name || 'Authority';
        const authorRole = reel.profiles?.role || 'CR';
        const editable = canManageItem(reel.author_id);

        return `
          <article class="reel-slide" data-reel-id="${reel.id}">
            <iframe
              class="reel-frame"
              src="https://www.youtube.com/embed/${escapeHtml(reel.youtube_id)}?rel=0&playsinline=1"
              title="${escapeHtml(reel.title)}"
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen
            ></iframe>
            <div class="reel-overlay">
              <div class="reel-overlay-interactive">
                <div>
                  <span class="pill-badge pill-subject">#${escapeHtml(reel.subject_tag)}</span>
                  <div class="reel-title">${escapeHtml(reel.title)}</div>
                  <div class="reel-meta">${escapeHtml(authorName)} (${escapeHtml(authorRole)}) · ${escapeHtml(formatTimeAgo(reel.created_at))}</div>
                </div>
                ${
                  editable
                    ? `<div class="post-tags">
                        <button type="button" class="btn btn-secondary btn-xs" data-edit-reel="${reel.id}">Edit</button>
                        <button type="button" class="btn btn-danger btn-xs" data-delete-reel="${reel.id}">Delete</button>
                      </div>`
                    : ''
                }
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    container.querySelectorAll('[data-edit-reel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.editReel);
        const reel = cachedReels.find((r) => r.id === id);
        if (reel) openCreateModal('reel', reel);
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

/* ==================== SEARCH TAB & UPCOMING DEADLINES ==================== */

function renderUpcomingDeadlines(emptyQuery) {
  const section = document.getElementById('search-deadlines-section');
  const listEl = document.getElementById('search-deadlines-list');
  if (!section || !listEl) return;

  if (!emptyQuery) {
    section.classList.add('hidden');
    return;
  }

  const nowMs = Date.now();
  const upcoming = cachedPosts
    .filter((p) => p.deadline_at && new Date(p.deadline_at).getTime() >= nowMs)
    .sort((a, b) => new Date(a.deadline_at).getTime() - new Date(b.deadline_at).getTime());

  section.classList.remove('hidden');

  if (!upcoming.length) {
    listEl.innerHTML = `<div class="muted-text" style="padding: 6px 2px;">No upcoming deadlines right now.</div>`;
    return;
  }

  listEl.innerHTML = upcoming
    .map((post) => {
      const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
      const linkUrl = sanitizeExternalUrl(post.cta_url) || sanitizeExternalUrl(post.drive_url);
      const dueStr = new Date(post.deadline_at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });

      return `
        <article class="deadline-card">
          <div class="deadline-card-top">
            <span class="pill-badge pill-deadline">${escapeHtml(formatCountdown(post.deadline_at))}</span>
            <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
          </div>
          <div class="deadline-card-title">${escapeHtml(post.title)}</div>
          <div class="post-subline">Due: ${escapeHtml(dueStr)} · #${escapeHtml(post.subject_tag)}</div>
          ${
            linkUrl
              ? `<div class="deadline-card-meta">
                  <a class="drive-btn" href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer">
                    <span>${escapeHtml(post.cta_label || 'Open Submission')}</span>
                  </a>
                </div>`
              : ''
          }
        </article>
      `;
    })
    .join('');
}

function renderSubjectChips() {
  const container = document.getElementById('search-subject-chips');
  if (!container) return;

  const subjects = Array.from(
    new Set(cachedPosts.map((p) => p.subject_tag).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const chips = ['ALL', ...subjects];
  container.innerHTML = chips
    .map(
      (subj) => `
      <button type="button" class="chip ${searchSubjectFilter === subj ? 'active' : ''}" data-subject-filter="${escapeHtml(subj)}">
        ${subj === 'ALL' ? 'All Subjects' : '#' + escapeHtml(subj)}
      </button>
    `
    )
    .join('');

  container.querySelectorAll('[data-subject-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      searchSubjectFilter = btn.dataset.subjectFilter;
      renderSubjectChips();
      renderSearchResults();
    });
  });
}

function renderSearchResults() {
  const container = document.getElementById('search-results-list');
  const queryInput = document.getElementById('search-query-input');
  if (!container) return;

  const q = (queryInput?.value || '').trim().toLowerCase();
  renderUpcomingDeadlines(q.length === 0);

  const filtered = cachedPosts.filter((post) => {
    const batchCode = post.batch_id ? (appState.batchesById[post.batch_id] || 'ALL') : 'ALL';
    if (searchBatchFilter !== 'ALL_FILTER' && batchCode !== searchBatchFilter && batchCode !== 'ALL') {
      return false;
    }
    if (searchSubjectFilter !== 'ALL' && post.subject_tag !== searchSubjectFilter) {
      return false;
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

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No matching resources</div>
        <p>Try clearing a batch/subject chip or searching a different keyword.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered.map(renderPostCardHtml).join('');
  bindPostCardActions(container, filtered);
}

export async function loadSearchCatalog() {
  if (!supabase || !appState.profile?.is_approved) return;

  if (!cachedPosts.length) {
    await loadHomeFeed();
  }
  renderSubjectChips();
  renderSearchResults();
}

/* ==================== MODULE INIT ==================== */

export function initFeedModule() {
  const stage = document.getElementById('story-stage');
  if (stage) {
    const isInteractiveTarget = (target) =>
      Boolean(target.closest('button, a, .story-top-chrome'));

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
    }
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

  document.getElementById('search-query-input')?.addEventListener('input', renderSearchResults);
  document.getElementById('form-add-comment')?.addEventListener('submit', handleAddCommentSubmit);

  document.querySelectorAll('#search-batch-chips [data-batch-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      searchBatchFilter = btn.dataset.batchFilter;
      document.querySelectorAll('#search-batch-chips [data-batch-filter]').forEach((el) => {
        el.classList.toggle('active', el.dataset.batchFilter === searchBatchFilter);
      });
      renderSearchResults();
    });
  });
}
