import {
  appState,
  closeModal,
  escapeHtml,
  formatTimeAgo,
  getInitials,
  isAuthorityRole,
  openModal,
  sanitizeAvatarUrl,
  sanitizeExternalUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { openCreateModal } from './admin.js';

let cachedStories = [];
let cachedPosts = [];
let cachedReels = [];
let currentStoryIndex = 0;

let searchBatchFilter = 'ALL_FILTER';
let searchSubjectFilter = 'ALL';

/* ==================== PERMISSION HELPERS ==================== */

function canManageItem(authorId) {
  const role = appState.profile?.role;
  if (!role) return false;
  if (role === 'CR') return true;
  return isAuthorityRole(role) && authorId === appState.profile.id;
}

/* ==================== STORIES BAR & VIEWER ==================== */

function renderStoriesBar() {
  const bar = document.getElementById('stories-bar');
  if (!bar) return;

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

  if (!cachedStories.length && !canPostStory) {
    bar.innerHTML = `<div class="stories-empty">No active 24h stories right now.</div>`;
    return;
  }

  const storiesHtml = cachedStories
    .map((story, idx) => {
      const authorName = story.profiles?.full_name || 'Authority';
      const batchCode = story.batches?.batch_code || 'ALL';
      const initials = getInitials(authorName);
      const avatarUrl = sanitizeAvatarUrl(story.profiles?.avatar_url);

      return `
        <button class="story-item" type="button" data-story-index="${idx}" role="listitem" aria-label="View story by ${escapeHtml(authorName)}">
          <div class="story-ring">
            <div class="story-avatar">
              ${avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(authorName)}" />` : escapeHtml(initials)}
            </div>
          </div>
          <span class="story-label">${escapeHtml(batchCode)} · ${escapeHtml(authorName.split(' ')[0])}</span>
        </button>
      `;
    })
    .join('');

  bar.innerHTML = addStoryHtml + storiesHtml;

  document.getElementById('btn-add-story-ring')?.addEventListener('click', () => {
    openCreateModal('story');
  });

  bar.querySelectorAll('[data-story-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.storyIndex);
      openStoryViewer(idx);
    });
  });
}

function openStoryViewer(index) {
  if (!cachedStories.length) return;
  currentStoryIndex = Math.max(0, Math.min(index, cachedStories.length - 1));
  renderActiveStorySlide();
  openModal('modal-story');
}

function renderActiveStorySlide() {
  const story = cachedStories[currentStoryIndex];
  if (!story) return;

  const authorName = story.profiles?.full_name || 'Authority';
  const authorRole = story.profiles?.role || 'CR';
  const batchCode = story.batches?.batch_code || 'ALL';
  const driveUrl = sanitizeExternalUrl(story.drive_url);

  const progressFill = document.getElementById('story-progress-fill');
  if (progressFill) {
    const pct = ((currentStoryIndex + 1) / cachedStories.length) * 100;
    progressFill.style.width = `${pct}%`;
  }

  const metaEl = document.getElementById('story-author-meta');
  if (metaEl) {
    metaEl.innerHTML = `
      <div class="post-author-line">
        <strong>${escapeHtml(authorName)}</strong>
        <span class="pill-badge pill-role-${escapeHtml(authorRole)}">${escapeHtml(authorRole)}</span>
        <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
      </div>
      <div class="post-subline">${escapeHtml(formatTimeAgo(story.created_at))} · ${escapeHtml(story.subject_tag)}</div>
    `;
  }

  const bodyEl = document.getElementById('story-viewer-body');
  if (bodyEl) {
    bodyEl.innerHTML = `
      <div class="story-viewer-title">${escapeHtml(story.title)}</div>
      <div class="story-viewer-text">${escapeHtml(story.body)}</div>
      ${
        driveUrl
          ? `<a class="drive-btn" href="${escapeHtml(driveUrl)}" target="_blank" rel="noopener noreferrer">Open in Drive</a>`
          : ''
      }
    `;
  }

  const deleteBtn = document.getElementById('btn-story-delete');
  if (deleteBtn) {
    deleteBtn.classList.toggle('hidden', !canManageItem(story.author_id));
  }

  const prevBtn = document.getElementById('btn-story-prev');
  const nextBtn = document.getElementById('btn-story-next');
  if (prevBtn) prevBtn.disabled = currentStoryIndex === 0;
  if (nextBtn) nextBtn.disabled = currentStoryIndex >= cachedStories.length - 1;
}

/* ==================== NOTICE POST CARD RENDERER ==================== */

function renderPostCardHtml(post) {
  const authorName = post.profiles?.full_name || 'Class Authority';
  const authorRole = post.profiles?.role || 'CR';
  const authorAvatar = sanitizeAvatarUrl(post.profiles?.avatar_url);
  const batchCode = post.batches?.batch_code || 'ALL';
  const driveUrl = sanitizeExternalUrl(post.drive_url);
  const editable = canManageItem(post.author_id);

  return `
    <article class="post-card" data-post-id="${post.id}">
      <div class="post-header">
        <div class="post-author-wrap">
          <div class="avatar-circle">
            ${authorAvatar ? `<img src="${escapeHtml(authorAvatar)}" alt="${escapeHtml(authorName)}" />` : escapeHtml(getInitials(authorName))}
          </div>
          <div class="post-author-meta">
            <div class="post-author-line">
              <span class="author-name">${escapeHtml(authorName)}</span>
              <span class="pill-badge pill-role-${escapeHtml(authorRole)}">${escapeHtml(authorRole)}</span>
            </div>
            <div class="post-subline">${escapeHtml(formatTimeAgo(post.created_at))}</div>
          </div>
        </div>
        <div class="post-badges-right">
          <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
        </div>
      </div>

      <h3 class="post-title">${escapeHtml(post.title)}</h3>
      <p class="post-body">${escapeHtml(post.body)}</p>

      <div class="post-footer">
        <div class="post-tags">
          <span class="pill-badge pill-subject">#${escapeHtml(post.subject_tag)}</span>
        </div>
        ${
          driveUrl
            ? `<a class="drive-btn" href="${escapeHtml(driveUrl)}" target="_blank" rel="noopener noreferrer">
                <svg viewBox="0 0 24 24" class="icon-svg"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14 2v6h6M16 13H8M16 17H8"/></svg>
                <span>Open in Drive</span>
              </a>`
            : ''
        }
      </div>

      ${
        editable
          ? `<div class="post-actions-row">
              <button type="button" class="btn btn-secondary btn-xs" data-edit-post="${post.id}">Edit</button>
              <button type="button" class="btn btn-danger btn-xs" data-delete-post="${post.id}">Delete</button>
            </div>`
          : ''
      }
    </article>
  `;
}

function bindPostCardActions(containerEl, postsSource) {
  containerEl.querySelectorAll('[data-edit-post]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.editPost);
      const target = postsSource.find((p) => p.id === id);
      if (target) openCreateModal('post', target);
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

    const [storiesRes, postsRes] = await Promise.all([
      supabase
        .from('posts')
        .select('*, profiles(full_name, role, avatar_url), batches(batch_code)')
        .eq('is_story', true)
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false }),
      supabase
        .from('posts')
        .select('*, profiles(full_name, role, avatar_url), batches(batch_code)')
        .eq('is_story', false)
        .order('created_at', { ascending: false })
        .limit(60)
    ]);

    if (storiesRes.error) throw storiesRes.error;
    if (postsRes.error) throw postsRes.error;

    cachedStories = storiesRes.data || [];
    cachedPosts = postsRes.data || [];

    renderStoriesBar();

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
      .select('*, profiles(full_name, role)')
      .order('created_at', { ascending: false })
      .limit(40);

    if (error) throw error;
    cachedReels = data || [];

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

/* ==================== SEARCH TAB ==================== */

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

  const filtered = cachedPosts.filter((post) => {
    const batchCode = post.batches?.batch_code || 'ALL';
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
  document.getElementById('btn-story-prev')?.addEventListener('click', () => {
    if (currentStoryIndex > 0) {
      currentStoryIndex -= 1;
      renderActiveStorySlide();
    }
  });

  document.getElementById('btn-story-next')?.addEventListener('click', () => {
    if (currentStoryIndex < cachedStories.length - 1) {
      currentStoryIndex += 1;
      renderActiveStorySlide();
    }
  });

  document.getElementById('btn-story-delete')?.addEventListener('click', async () => {
    const story = cachedStories[currentStoryIndex];
    if (!story || !supabase) return;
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
