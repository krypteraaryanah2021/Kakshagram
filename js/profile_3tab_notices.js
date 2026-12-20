import {
  appState,
  escapeHtml,
  formatTimeAgo,
  getViewingSemesterLabel,
  sanitizeExternalUrl,
  supabase
} from './config.js';

const RESULT_NOTICE_KEYWORDS = /(election|result|selected|elected|cr\b|acr\b|br\b|offline|announcement|notice|merit|shortlist)/i;

/**
 * Renders the logged-in user's Posts grid in Profile Tab 1 ("Posts").
 */
export async function renderProfileUserPostsGrid(containerEl, { renderPostCardHtml, bindPostCardActions, loadPostInteractions, attachProfiles }) {
  if (!containerEl || !supabase || !appState.profile?.is_approved) return;

  try {
    const viewingSem = getViewingSemesterLabel();
    const { data, error } = await supabase
      .from('posts')
      .select('*')
      .eq('author_id', appState.profile.id)
      .eq('is_story', false)
      .eq('is_archived', false)
      .order('created_at', { ascending: false })
      .limit(36);

    if (error) throw error;
    const rows = (data || []).filter((p) => !p.semester || p.semester === viewingSem);

    if (!rows.length) {
      containerEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No posts yet</div>
          <p>Notices and multi-slide posts you publish will appear here.</p>
        </div>
      `;
      return;
    }

    await attachProfiles(rows);
    await loadPostInteractions(rows.map((p) => p.id));
    containerEl.innerHTML = rows.map(renderPostCardHtml).join('');
    bindPostCardActions(containerEl, rows);
  } catch (err) {
    containerEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">Could not load posts</div><p>${escapeHtml(err.message || '')}</p></div>`;
  }
}

/**
 * Renders Profile Tab 2 ("Notices & Results") as compact 3-line cards:
 * Line 1: title | Line 2: summary | Line 3: meta (with text-overflow ellipsis).
 */
export async function renderNoticesAndResultsTab(containerEl) {
  if (!containerEl || !supabase || !appState.profile?.is_approved) return;

  try {
    const viewingSem = getViewingSemesterLabel();
    const myBatchId = appState.profile.batch_id;
    const { data: postsData, error } = await supabase
      .from('posts')
      .select('*')
      .eq('is_story', false)
      .order('created_at', { ascending: false })
      .limit(80);

    if (error) throw error;

    const matchingPosts = (postsData || []).filter((p) => {
      if (p.semester && p.semester !== viewingSem) return false;
      if (p.batch_id !== null && p.batch_id !== myBatchId && p.author_id !== appState.profile.id) return false;
      const textBlob = `${p.title || ''} ${p.subject_tag || ''} ${p.instructions || ''} ${p.body || ''} ${p.description || ''}`;
      return Boolean(p.is_important) || RESULT_NOTICE_KEYWORDS.test(textBlob);
    });

    const cards = [];

    // Include official Test / Exam Result Drive links from app_config
    const resultLinks = Array.isArray(appState.appConfig?.test_result_links)
      ? appState.appConfig.test_result_links
      : [];
    resultLinks.forEach((item) => {
      const safeUrl = sanitizeExternalUrl(item?.url);
      const title = item?.title || 'Official Result';
      const summary = safeUrl ? `Official Drive Link: ${safeUrl}` : 'Published in Class Results';
      const meta = `${viewingSem} · Official Result · ${item?.added_at ? formatTimeAgo(item.added_at) : 'Pinned'}`;
      cards.push({
        title,
        summary,
        meta,
        url: safeUrl
      });
    });

    // Include important announcements & offline class election results from posts
    matchingPosts.forEach((p) => {
      const batchCode = p.batch_id ? (appState.batchesById[p.batch_id] || 'Batch') : 'All Batches';
      const rawSummary = String(p.instructions || p.body || p.description || '').replace(/\s+/g, ' ').trim();
      const url = sanitizeExternalUrl(p.link_url || p.cta_url || p.drive_url);
      cards.push({
        title: p.title || p.subject_tag || 'Class Notice',
        summary: rawSummary || 'Tap link or open notice for full details.',
        meta: `#${p.subject_tag || 'Notice'} · ${batchCode} · ${formatTimeAgo(p.created_at)}`,
        url
      });
    });

    if (!cards.length) {
      containerEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">No notices or results yet</div>
          <p>Important announcements, offline class election results, and official result links will appear here.</p>
        </div>
      `;
      return;
    }

    containerEl.innerHTML = `
      <div class="notices-3line-list">
        ${cards
          .map((card) => {
            const innerHtml = `
              <div class="notice-3line-title">${escapeHtml(card.title)}</div>
              <div class="notice-3line-summary">${escapeHtml(card.summary)}</div>
              <div class="notice-3line-meta">${escapeHtml(card.meta)}</div>
            `;
            if (card.url) {
              return `<a class="notice-3line-card" href="${escapeHtml(card.url)}" target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
            }
            return `<div class="notice-3line-card">${innerHtml}</div>`;
          })
          .join('')}
      </div>
    `;
  } catch (err) {
    containerEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">Could not load notices &amp; results</div><p>${escapeHtml(err.message || '')}</p></div>`;
  }
}
