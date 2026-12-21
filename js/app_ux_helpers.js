/**
 * Kakshagram SPA UX Helpers
 * - IST 6:00 PM Rollover Timetable Date Calculator (getActiveTimetableDateIST)
 * - URL Hash Tab Router (#home, #timetable, #notes, #inbox, #profile, #reels, #search)
 * - Custom Touch Pull-to-Refresh across all tabs
 * - Throttled visibilitychange sync (30s cooldown)
 */

const LAST_ROUTE_STORAGE_KEY = 'kakshagram_last_route_v1';
const VALID_HASH_ROUTES = new Set(['home', 'reels', 'inbox', 'search', 'profile', 'timetable', 'notes']);
const IST_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const IST_SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Returns the active timetable target date/day in IST (UTC+5:30).
 * Switches to tomorrow at 19:00 IST (7:00 PM IST); if target day lands on Sunday, shifts to Monday.
 */
export function getActiveTimetableDateIST(referenceDate = new Date()) {
  const utcMs = referenceDate.getTime() + referenceDate.getTimezoneOffset() * 60000;
  const istNow = new Date(utcMs + 330 * 60000);

  const hourIST = istNow.getHours();
  const isAfter7PmIST = hourIST >= 19;
  const dayIndexIST = istNow.getDay(); // 0=Sun..6=Sat
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  let targetDayIndex = dayIndexIST;
  let relLabel = 'Today';

  if (!isAfter7PmIST) {
    if (dayIndexIST === 0) {
      targetDayIndex = 1;
      relLabel = 'Next';
    } else {
      targetDayIndex = dayIndexIST;
      relLabel = 'Today';
    }
  } else {
    const tomorrowIdx = (dayIndexIST + 1) % 7;
    if (tomorrowIdx === 0) {
      targetDayIndex = 1;
      relLabel = 'Next';
    } else {
      targetDayIndex = tomorrowIdx;
      relLabel = 'Tomorrow';
    }
  }

  const deltaDays =
    targetDayIndex === dayIndexIST && !isAfter7PmIST
      ? 0
      : ((targetDayIndex - dayIndexIST + 7) % 7 || 7);

  const targetIstDate = new Date(istNow.getFullYear(), istNow.getMonth(), istNow.getDate() + deltaDays);
  const pad = (n) => String(n).padStart(2, '0');
  const targetDateKey = `${targetIstDate.getFullYear()}-${pad(targetIstDate.getMonth() + 1)}-${pad(targetIstDate.getDate())}`;
  const shortDateLabel = `${targetIstDate.getDate()} ${monthNames[targetIstDate.getMonth()]}`;
  const noteTagLabel = `${relLabel} · ${shortDateLabel}`;

  return {
    targetDateKey,
    targetDayIndex,
    targetDayName: IST_DAYS[targetDayIndex],
    targetShortDay: IST_SHORT_DAYS[targetDayIndex],
    shortDateLabel,
    relLabel,
    noteTagLabel,
    isAfter7PmIST,
    isAfter6PmIST: isAfter7PmIST
  };
}

function parseCurrentHashRoute() {
  const raw = String(window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
  return VALID_HASH_ROUTES.has(raw) ? raw : null;
}

export function getSavedInitialRoute() {
  const fromHash = parseCurrentHashRoute();
  if (fromHash) return fromHash;
  try {
    const saved = sessionStorage.getItem(LAST_ROUTE_STORAGE_KEY) || localStorage.getItem(LAST_ROUTE_STORAGE_KEY);
    if (saved && VALID_HASH_ROUTES.has(saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  return 'home';
}

export function syncUrlHashRoute(routeName) {
  const safe = VALID_HASH_ROUTES.has(routeName) ? routeName : 'home';
  try {
    sessionStorage.setItem(LAST_ROUTE_STORAGE_KEY, safe);
    localStorage.setItem(LAST_ROUTE_STORAGE_KEY, safe);
  } catch {
    // Ignore
  }
  const targetHash = `#${safe}`;
  if (window.location.hash !== targetHash) {
    try {
      window.history.pushState({ kgRoute: safe }, '', targetHash);
    } catch {
      window.location.hash = targetHash;
    }
  }
}

export function initHashRouter({ onNavigateRoute }) {
  if (typeof onNavigateRoute !== 'function') return;

  let isHandlingPop = false;
  const dispatchFromLocation = async () => {
    const route = parseCurrentHashRoute() || 'home';
    isHandlingPop = true;
    try {
      await onNavigateRoute(route);
    } finally {
      isHandlingPop = false;
    }
  };

  window.addEventListener('hashchange', () => {
    if (!isHandlingPop) dispatchFromLocation();
  });
  window.addEventListener('popstate', () => {
    if (!isHandlingPop) dispatchFromLocation();
  });
}

export function initPullToRefresh({ containerSelector = '#main-content', onRefresh }) {
  const el = document.querySelector(containerSelector);
  if (!el || typeof onRefresh !== 'function') return;

  let indicator = document.getElementById('kg-ptr-indicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.id = 'kg-ptr-indicator';
    indicator.className = 'kg-ptr-indicator hidden';
    indicator.textContent = 'Pull to refresh';
    el.prepend(indicator);
  }

  let startY = 0;
  let pulling = false;
  let triggered = false;
  let refreshing = false;
  const THRESHOLD_PX = 68;

  el.addEventListener(
    'touchstart',
    (e) => {
      if (refreshing || e.touches.length !== 1) return;
      if (el.scrollTop > 2) return;
      startY = e.touches[0].clientY;
      pulling = true;
      triggered = false;
    },
    { passive: true }
  );

  el.addEventListener(
    'touchmove',
    (e) => {
      if (!pulling || refreshing) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 10 || el.scrollTop > 2) {
        indicator.classList.add('hidden');
        return;
      }
      indicator.classList.remove('hidden');
      if (dy >= THRESHOLD_PX) {
        triggered = true;
        indicator.textContent = 'Release to refresh';
      } else {
        triggered = false;
        indicator.textContent = 'Pull to refresh';
      }
    },
    { passive: true }
  );

  el.addEventListener(
    'touchend',
    async () => {
      if (!pulling) return;
      pulling = false;
      if (!triggered || refreshing) {
        indicator.classList.add('hidden');
        return;
      }
      refreshing = true;
      indicator.textContent = 'Refreshing...';
      try {
        await onRefresh();
      } finally {
        refreshing = false;
        triggered = false;
        indicator.classList.add('hidden');
      }
    },
    { passive: true }
  );
}

export function initVisibilitySync({ onSync, cooldownMs = 30000 }) {
  if (typeof onSync !== 'function') return;
  let lastSyncMs = Date.now();
  let syncing = false;

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || syncing) return;
    const now = Date.now();
    if (now - lastSyncMs < cooldownMs) return;

    syncing = true;
    lastSyncMs = now;
    try {
      await onSync();
    } finally {
      syncing = false;
    }
  });
}
