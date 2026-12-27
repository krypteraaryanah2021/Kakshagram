import {
  appState,
  canWriteToBatch,
  clearLocalSemesterOverlay,
  closeModal,
  DEFAULT_SEARCH_FILTER_LEVELS,
  escapeHtml,
  extractYouTubeId,
  formatCountdown,
  formatTimeAgo,
  getActiveSemesterLabel,
  getAllowedBatchesForWrite,
  getAvailableSemesters,
  hasAuthorityFlag,
  isAuthorityRole,
  isLevel2Unlocked,
  isLevel3Unlocked,
  loadAppConfigCache,
  loadProfilesCache,
  openModal,
  parseAllowedBatches,
  resolvePosterImageUrl,
  sanitizeExternalUrl,
  saveAppConfigFields,
  setActiveSemesterLabel,
  setLoading,
  showToast,
  supabase
} from './config.js';
import { loadHomeFeed, loadReelsFeed, loadSearchCatalog } from './feed.js';
import { loadInboxTab, loadTimetable } from './inbox.js';
import { refreshAttendanceData } from './attendance.js';
import {
  cleanFilenameToTitle,
  extractShareableFile,
  uploadSharedFileToClassDocs
} from './share.js';
import { parseMusicMeta } from './v2_features.js';

let lastUploadedExtractedText = '';

let adminTabMode = 'pending'; // 'pending' | 'directory' | 'trackers'
let adminBatchFilter = 'ALL';
let cachedProfiles = [];
let cachedCrTasks = [];
let cachedTaskCompletions = [];

let activeDashboardTask = null;
let dashboardTabMode = 'pending'; // 'pending' | 'completed'

/* ==================== CREATE / EDIT CONTENT MODAL ==================== */

function toLocalDatetimeInputValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function populateBatchSelectForWrite(selectEl, preferredBatch = 'ALL') {
  if (!selectEl) return;
  const allowed = getAllowedBatchesForWrite();
  const options = allowed.length ? allowed : ['ALL'];
  selectEl.innerHTML = options
    .map((code) => `<option value="${escapeHtml(code)}">${escapeHtml(code)}</option>`)
    .join('');
  if (options.includes(preferredBatch)) {
    selectEl.value = preferredBatch;
  } else {
    selectEl.value = options[0];
  }
}

function setCreateTypeUI(type) {
  document.getElementById('create-content-type').value = type;

  document.querySelectorAll('#create-type-tabs [data-create-type]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.createType === type);
  });

  const isReel = type === 'reel';
  const isAssignment = type === 'assignment';
  const isPostOrAssign = type === 'post' || isAssignment;
  document.getElementById('create-batch-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-body-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-carousel-slides-wrap')?.classList.toggle('hidden', !isPostOrAssign);
  document.getElementById('create-description-group')?.classList.toggle('hidden', !isPostOrAssign);
  document.getElementById('create-share-attach-box')?.classList.toggle('hidden', !isPostOrAssign);
  document.getElementById('create-drive-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-image-group')?.classList.toggle('hidden', isReel);
  document.getElementById('create-cta-row')?.classList.toggle('hidden', isReel || isAssignment);
  document.getElementById('create-assignment-meta-row')?.classList.toggle('hidden', !isAssignment);
  document.getElementById('create-assignment-ctas-wrap')?.classList.toggle('hidden', !isAssignment);
  document.getElementById('create-music-wrap')?.classList.toggle('hidden', !type || type !== 'post');
  document.getElementById('create-deadline-group')?.classList.toggle('hidden', !isPostOrAssign);
  document.getElementById('create-youtube-group')?.classList.toggle('hidden', !isReel);

  const bodyInput = document.getElementById('create-body');
  const ytInput = document.getElementById('create-youtube-input');
  if (bodyInput) bodyInput.required = !isReel;
  if (ytInput) ytInput.required = isReel;
}

function renderExtraSlidesInputs(extraSlides = []) {
  const listEl = document.getElementById('create-extra-slides-list');
  if (!listEl) return;
  const rows = Array.isArray(extraSlides) ? extraSlides : [];

  listEl.innerHTML = rows
    .map(
      (slide, idx) => `
      <div class="composer-slide-card" data-extra-slide-idx="${idx}">
        <div class="panel-title-row" style="margin-bottom: 0;">
          <span class="filter-label" style="margin-bottom: 0;">Slide ${idx + 2}</span>
          <button type="button" class="btn btn-danger btn-xs" data-remove-extra-slide="${idx}">&times;</button>
        </div>
        <input
          type="text"
          class="create-extra-slide-title"
          maxlength="160"
          placeholder="Slide ${idx + 2} Title"
          value="${escapeHtml(slide.title || '')}"
        />
        <textarea
          rows="3"
          class="create-extra-slide-instructions"
          maxlength="2500"
          placeholder="Slide ${idx + 2} Poster Instructions (- item or paragraph)..."
        >${escapeHtml(slide.instructions || '')}</textarea>
      </div>
    `
    )
    .join('');

  listEl.querySelectorAll('[data-remove-extra-slide]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removeExtraSlide);
      const current = collectExtraSlidesInputs();
      current.splice(idx, 1);
      renderExtraSlidesInputs(current);
    });
  });
}

function collectExtraSlidesInputs() {
  return Array.from(document.querySelectorAll('#create-extra-slides-list .composer-slide-card')).map((card) => ({
    title: (card.querySelector('.create-extra-slide-title')?.value || '').trim(),
    instructions: (card.querySelector('.create-extra-slide-instructions')?.value || '').trim()
  }));
}

export function openCreateModal(defaultType = 'post', existingItem = null) {
  if (!isLevel2Unlocked()) {
    showToast('Unlock Nāyakaḥ access first.', 'error');
    return;
  }

  const canPost = hasAuthorityFlag('can_post');
  const canReel = hasAuthorityFlag('can_reel');
  if (!canPost && !canReel) {
    showToast('You do not have publishing permissions.', 'error');
    return;
  }

  const form = document.getElementById('form-create-content');
  form?.reset();
  renderExtraSlidesInputs([]);
  setShareStatusBadge('', '');
  document.getElementById('btn-create-attach-file')?.classList.remove('is-highlighted');
  const shareFileInput = document.getElementById('create-share-file-input');
  if (shareFileInput) shareFileInput.value = '';

  const editIdInput = document.getElementById('create-edit-id');
  const titleHeading = document.getElementById('modal-create-title');
  const submitBtn = document.getElementById('btn-create-submit');
  const typeTabs = document.getElementById('create-type-tabs');
  const batchSelect = document.getElementById('create-batch');

  typeTabs?.querySelector('[data-create-type="post"]')?.classList.toggle('hidden', !canPost);
  typeTabs?.querySelector('[data-create-type="reel"]')?.classList.toggle('hidden', !canReel);

  if (existingItem) {
    const resolvedType = type === 'reel' ? 'reel' : 'post';
    editIdInput.value = String(existingItem.id);
    if (titleHeading) titleHeading.textContent = `Edit ${resolvedType === 'reel' ? 'Reel' : 'Notice'}`;
    if (submitBtn) submitBtn.textContent = 'Save Changes';
    typeTabs?.classList.add('hidden');

    setCreateTypeUI(resolvedType);
    document.getElementById('create-title').value = existingItem.title || '';
    document.getElementById('create-subject').value = existingItem.subject_tag || '';

    if (resolvedType === 'reel') {
      document.getElementById('create-youtube-input').value = existingItem.youtube_id || '';
    } else {
      const batchCode = existingItem.batches?.batch_code || appState.batchesById[existingItem.batch_id] || 'ALL';
      populateBatchSelectForWrite(batchSelect, batchCode);
      const hasExplicitInstructions = Boolean(String(existingItem.instructions || '').trim());
      const posterInstructionsVal = hasExplicitInstructions
        ? existingItem.instructions
        : (existingItem.body || existingItem.description || '');
      const extraCaptionVal =
        hasExplicitInstructions || (existingItem.body && existingItem.body !== existingItem.description)
          ? (existingItem.description || '')
          : '';
      document.getElementById('create-body').value = posterInstructionsVal;
      const descInput = document.getElementById('create-description');
      if (descInput) descInput.value = extraCaptionVal;
      document.getElementById('create-drive-url').value = existingItem.drive_url || '';
      document.getElementById('create-image-url').value = existingItem.image_url || '';
      document.getElementById('create-cta-label').value = existingItem.cta_label || '';
      document.getElementById('create-cta-url').value = existingItem.link_url || existingItem.cta_url || '';
      document.getElementById('create-deadline-at').value = toLocalDatetimeInputValue(existingItem.deadline_at);

      if (Array.isArray(existingItem.slides) && existingItem.slides.length > 1) {
        const s0 = existingItem.slides[0] || {};
        if (s0.title) document.getElementById('create-title').value = s0.title;
        if (s0.instructions) document.getElementById('create-body').value = s0.instructions;
        renderExtraSlidesInputs(existingItem.slides.slice(1));
      } else {
        renderExtraSlidesInputs([]);
      }
    }
  } else {
    editIdInput.value = '';
    if (titleHeading) titleHeading.textContent = 'Create Content';
    if (submitBtn) submitBtn.textContent = 'Publish';
    typeTabs?.classList.toggle('hidden', !canPost || !canReel);

    setCreateTypeUI('post');
    const allowedBatches = getAllowedBatchesForWrite();
    const defaultBatch = allowedBatches.includes('ALL') ? 'ALL' : allowedBatches[0] || 'ALL';
    populateBatchSelectForWrite(batchSelect, defaultBatch);
  }

  openModal('modal-create');
}

function setShareStatusBadge(message, variant = '') {
  const el = document.getElementById('create-share-status');
  if (!el) return;
  el.classList.remove('hidden', 'is-success', 'is-warn', 'is-error');
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
  if (variant === 'success') el.classList.add('is-success');
  else if (variant === 'warn') el.classList.add('is-warn');
  else if (variant === 'error') el.classList.add('is-error');
}

async function handleShareFileUploadToForm(file, { fillTitleIfEmpty = true } = {}) {
  if (!file) return;
  const submitBtn = document.getElementById('btn-create-submit');
  const attachBtn = document.getElementById('btn-create-attach-file');
  if (submitBtn) submitBtn.disabled = true;
  setShareStatusBadge('Uploading shared document...', 'uploading');

  try {
    const result = await uploadSharedFileToClassDocs(file);
    const ctaUrlInput = document.getElementById('create-cta-url');
    const ctaLabelInput = document.getElementById('create-cta-label');
    const imageInput = document.getElementById('create-image-url');
    const titleInput = document.getElementById('create-title');

    if (ctaUrlInput) ctaUrlInput.value = result.publicUrl;
    if (ctaLabelInput) ctaLabelInput.value = result.suggestedCtaLabel;
    if (result.isImage && imageInput && !imageInput.value.trim()) {
      imageInput.value = result.publicUrl;
    }
    if (fillTitleIfEmpty && titleInput && !titleInput.value.trim()) {
      titleInput.value = cleanFilenameToTitle(result.fileName);
    }

    attachBtn?.classList.remove('is-highlighted');
    setShareStatusBadge(`Uploaded: ${result.fileName}`, 'success');
    showToast('Document uploaded to class-docs!', 'success');
  } catch (err) {
    attachBtn?.classList.add('is-highlighted');
    setShareStatusBadge(`Upload failed: ${err.message || 'Check storage permissions'}`, 'error');
    showToast(err.message || 'Could not upload shared file.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

export async function openCreateModalWithShare(sharePayload) {
  openCreateModal('post');
  if (!sharePayload) return;

  const rawFiles = Array.isArray(sharePayload.files) ? sharePayload.files : [];
  const firstFile = rawFiles.length ? extractShareableFile(rawFiles[0]) : null;
  const rawTitle = String(sharePayload.title || '').trim();
  const rawText = String(sharePayload.text || '').trim();
  const rawUrl = sanitizeExternalUrl(String(sharePayload.url || '').trim());

  let suggestedTitle = '';
  if (firstFile?.name) {
    suggestedTitle = cleanFilenameToTitle(firstFile.name);
  }
  if (!suggestedTitle && rawTitle) {
    suggestedTitle = /\.[a-z0-9]{2,6}$/i.test(rawTitle) ? cleanFilenameToTitle(rawTitle) : rawTitle;
  }
  if (!suggestedTitle && rawText) {
    const firstLine = rawText.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    if (firstLine && firstLine.length <= 100) {
      suggestedTitle = /\.[a-z0-9]{2,6}$/i.test(firstLine) ? cleanFilenameToTitle(firstLine) : firstLine;
    }
  }

  const titleInput = document.getElementById('create-title');
  const bodyInput = document.getElementById('create-body');
  const ctaUrlInput = document.getElementById('create-cta-url');
  const ctaLabelInput = document.getElementById('create-cta-label');
  const attachBtn = document.getElementById('btn-create-attach-file');

  if (titleInput && suggestedTitle) titleInput.value = suggestedTitle;
  if (bodyInput && rawText) bodyInput.value = rawText;

  if (firstFile) {
    await handleShareFileUploadToForm(firstFile, { fillTitleIfEmpty: true });
  } else {
    if (rawUrl && ctaUrlInput) {
      ctaUrlInput.value = rawUrl;
      if (ctaLabelInput && !ctaLabelInput.value.trim()) {
        ctaLabelInput.value = 'Open Link';
      }
    }
    attachBtn?.classList.add('is-highlighted');
    setShareStatusBadge(
      'Shared without binary file — tap "Attach PDF / File" below if attaching a document.',
      'warn'
    );
  }
}

/* ==================== DEDICATED REELS & CLUB ADS MODAL ==================== */

const REEL_EXTRAS_STORAGE_KEY = 'kakshagram_reel_extras_v1';

function writeReelExtrasFallback(reelId, extras) {
  try {
    const raw = localStorage.getItem(REEL_EXTRAS_STORAGE_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[String(reelId)] = extras;
    localStorage.setItem(REEL_EXTRAS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

function setReelModalTypeUI(itemType) {
  const safeType = itemType === 'ad' ? 'ad' : 'video';
  const hiddenInput = document.getElementById('reel-item-type');
  if (hiddenInput) hiddenInput.value = safeType;

  document.querySelectorAll('#reel-create-type-tabs [data-reel-kind]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.reelKind === safeType);
  });

  const isAd = safeType === 'ad';
  document.getElementById('reel-yt-group')?.classList.remove('hidden');
  document.getElementById('reel-yt-optional-hint')?.classList.toggle('hidden', !isAd);
  document.getElementById('reel-ad-image-group')?.classList.toggle('hidden', !isAd);
  document.getElementById('reel-cta-list-wrap')?.classList.toggle('hidden', !isAd);

  const ytInput = document.getElementById('reel-yt-input');
  const imgInput = document.getElementById('reel-ad-image-input');
  if (ytInput) ytInput.required = !isAd;
  if (imgInput) imgInput.required = false;
}

function setReelPosterUploadBadge(msg, variant = '') {
  const el = document.getElementById('reel-poster-upload-status');
  if (!el) return;
  el.classList.remove('hidden', 'is-success', 'is-error');
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  if (variant === 'success') el.classList.add('is-success');
  else if (variant === 'error') el.classList.add('is-error');
}

async function handleReelPosterFileUpload(file) {
  if (!file || !supabase) return;
  const submitBtn = document.getElementById('btn-reel-submit');
  if (submitBtn) submitBtn.disabled = true;
  setReelPosterUploadBadge('Uploading poster image to posters bucket...', '');

  try {
    const safeName = String(file.name || 'club-poster.png').replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${Date.now()}_${safeName}`;
    const { error } = await supabase.storage.from('posters').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
      contentType: file.type || undefined
    });
    if (error) throw error;

    const { data: pub } = supabase.storage.from('posters').getPublicUrl(path);
    const publicUrl = sanitizeExternalUrl(pub?.publicUrl || '');
    if (!publicUrl) throw new Error('Could not resolve public URL for poster.');

    const imgInput = document.getElementById('reel-ad-image-input');
    if (imgInput) imgInput.value = publicUrl;
    setReelPosterUploadBadge(`Uploaded: ${file.name}`, 'success');
    showToast('Club poster uploaded!', 'success');
  } catch (err) {
    setReelPosterUploadBadge(`Upload failed: ${err.message || 'Check storage permissions'}`, 'error');
    showToast(err.message || 'Could not upload club poster.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function renderReelCtaInputs(ctaLinks = [{ label: '', url: '', color: 'auto' }]) {
  const listEl = document.getElementById('reel-cta-inputs-list');
  if (!listEl) return;
  const rows = Array.isArray(ctaLinks) && ctaLinks.length ? ctaLinks : [{ label: '', url: '', color: 'auto' }];

  listEl.innerHTML = rows
    .map(
      (item, idx) => `
      <div class="stack-form reel-cta-row-item" style="gap: 6px; padding: 8px; border: 1px solid var(--border-subtle); border-radius: 10px;">
        <div class="form-row" style="align-items: center;">
          <input type="text" class="reel-cta-label-inp" maxlength="40" placeholder="CTA (Register Now / Join Club / Learn More)" value="${escapeHtml(item.label || '')}" />
          <select class="reel-cta-color-inp" style="max-width: 130px;">
            <option value="auto" ${(!item.color || item.color === 'auto') ? 'selected' : ''}>Auto Color</option>
            <option value="saffron" ${item.color === 'saffron' ? 'selected' : ''}>Saffron Gold</option>
            <option value="kakshagram" ${item.color === 'kakshagram' ? 'selected' : ''}>Blue</option>
            <option value="whatsapp" ${item.color === 'whatsapp' ? 'selected' : ''}>WhatsApp Green</option>
            <option value="instagram" ${item.color === 'instagram' ? 'selected' : ''}>Instagram</option>
            <option value="linkedin" ${item.color === 'linkedin' ? 'selected' : ''}>LinkedIn</option>
          </select>
        </div>
        <div class="form-row" style="align-items: center;">
          <input type="url" class="reel-cta-url-inp" placeholder="https://..." value="${escapeHtml(item.url || '')}" />
          ${
            rows.length > 1
              ? `<button type="button" class="btn btn-danger btn-xs" data-remove-reel-cta="${idx}">&times;</button>`
              : ''
          }
        </div>
      </div>
    `
    )
    .join('');

  listEl.querySelectorAll('[data-remove-reel-cta]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.removeReelCta);
      const next = collectReelCtaInputs();
      next.splice(idx, 1);
      renderReelCtaInputs(next);
    });
  });
}

function collectReelCtaInputs() {
  const rows = Array.from(document.querySelectorAll('#reel-cta-inputs-list .reel-cta-row-item'));
  return rows.map((row) => ({
    label: (row.querySelector('.reel-cta-label-inp')?.value || '').trim(),
    url: (row.querySelector('.reel-cta-url-inp')?.value || '').trim(),
    color: (row.querySelector('.reel-cta-color-inp')?.value || 'auto').trim()
  }));
}

export function openReelCreateModal(existingReel = null) {
  if (!isLevel2Unlocked() || !hasAuthorityFlag('can_reel')) {
    showToast('Unlock Nāyakaḥ with Reel permission to add or edit reels.', 'error');
    return;
  }

  document.getElementById('form-reel-create')?.reset();
  setReelPosterUploadBadge('', '');
  const posterFileInput = document.getElementById('reel-poster-file-input');
  if (posterFileInput) posterFileInput.value = '';
  const editIdEl = document.getElementById('reel-edit-id');
  const headingEl = document.getElementById('modal-reel-create-title');
  const submitBtn = document.getElementById('btn-reel-submit');

  if (existingReel) {
    editIdEl.value = String(existingReel.id);
    if (headingEl) headingEl.textContent = existingReel.item_type === 'ad' ? 'Edit Club Ad' : 'Edit Reel';
    if (submitBtn) submitBtn.textContent = 'Save Changes';

    const kind = existingReel.item_type === 'ad' ? 'ad' : 'video';
    setReelModalTypeUI(kind);
    document.getElementById('reel-title-input').value = existingReel.title || '';
    document.getElementById('reel-subject-input').value = existingReel.subject_tag || '';
    document.getElementById('reel-desc-input').value = existingReel.description || '';
    document.getElementById('reel-yt-input').value =
      existingReel.youtube_url || (existingReel.youtube_id && existingReel.youtube_id !== 'AD' ? existingReel.youtube_id : '');
    document.getElementById('reel-ad-image-input').value = existingReel.image_url || '';
    renderReelCtaInputs(
      Array.isArray(existingReel.cta_links) && existingReel.cta_links.length
        ? existingReel.cta_links
        : [{ label: '', url: '', color: 'auto' }]
    );
  } else {
    editIdEl.value = '';
    if (headingEl) headingEl.textContent = 'Add Reel or Club Ad';
    if (submitBtn) submitBtn.textContent = 'Publish Reel';
    setReelModalTypeUI('video');
    renderReelCtaInputs([{ label: '', url: '', color: 'auto' }]);
  }

  openModal('modal-reel-create');
}

async function saveReelWithFallback(editId, payload) {
  let current = { ...payload };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const res = editId
      ? await supabase.from('reels').update(current).eq('id', Number(editId)).select('id').single()
      : await supabase.from('reels').insert(current).select('id').single();

    if (!res.error) return res;
    const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
    if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(current, missingCol[1])) {
      delete current[missingCol[1]];
      continue;
    }
    return res;
  }
  return { data: null, error: new Error('Failed to save reel.') };
}

async function handleReelCreateSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  if (!isLevel2Unlocked() || !hasAuthorityFlag('can_reel')) {
    showToast('Reel permission required.', 'error');
    return;
  }

  const editId = document.getElementById('reel-edit-id').value;
  const itemType = document.getElementById('reel-item-type').value === 'ad' ? 'ad' : 'video';
  const title = document.getElementById('reel-title-input').value.trim();
  const subjectTag = document.getElementById('reel-subject-input').value.trim() || 'General';
  const description = document.getElementById('reel-desc-input').value.trim();

  let youtubeId = null;
  let youtubeUrl = null;
  let imageUrl = null;
  let ctaLinks = [];

  if (itemType === 'video') {
    const rawYt = document.getElementById('reel-yt-input').value.trim();
    youtubeId = extractYouTubeId(rawYt) || null;
    if (!youtubeId) {
      showToast('Enter a valid YouTube Shorts URL or 11-character Video ID.', 'error');
      return;
    }
    youtubeUrl = `https://www.youtube.com/shorts/${youtubeId}`;
  } else {
    const rawImg = document.getElementById('reel-ad-image-input').value.trim();
    const rawYt = document.getElementById('reel-yt-input').value.trim();
    imageUrl = rawImg ? resolvePosterImageUrl(rawImg) : null;
    if (rawYt) {
      const extracted = extractYouTubeId(rawYt);
      if (!extracted) {
        showToast('Optional YouTube link is invalid.', 'error');
        return;
      }
      youtubeId = extracted;
      youtubeUrl = `https://www.youtube.com/shorts/${extracted}`;
    } else {
      youtubeId = null;
      youtubeUrl = null;
    }
    if (!imageUrl && !youtubeUrl) {
      showToast('Upload a Club Poster Image OR enter an optional YouTube link.', 'error');
      return;
    }
    const rawCtas = collectReelCtaInputs();
    for (const row of rawCtas) {
      if (!row.label && !row.url) continue;
      const safe = sanitizeExternalUrl(row.url);
      if (!safe) {
        showToast('Every CTA URL must start with https:// or http://.', 'error');
        return;
      }
      ctaLinks.push({ label: row.label || 'Learn More', url: safe, color: row.color || 'auto' });
    }
  }

  setLoading(true);
  try {
    const payload = {
      title,
      subject_tag: subjectTag,
      youtube_id: youtubeId || null,
      youtube_url: youtubeUrl,
      item_type: itemType,
      image_url: imageUrl,
      description,
      cta_links: ctaLinks,
      semester: getActiveSemesterLabel(),
      is_archived: false
    };
    if (!editId) {
      payload.author_id = appState.profile.id;
    }

    const { data, error } = await saveReelWithFallback(editId, payload);
    if (error) throw error;

    const savedId = data?.id || Number(editId);
    if (savedId) {
      writeReelExtrasFallback(savedId, {
        item_type: itemType,
        image_url: imageUrl,
        youtube_url: youtubeUrl,
        description,
        cta_links: ctaLinks
      });
    }

    closeModal('modal-reel-create');
    showToast(editId ? 'Reel updated!' : itemType === 'ad' ? 'Club Ad published!' : 'Reel published!', 'success');
    await loadReelsFeed();
  } catch (err) {
    showToast(err.message || 'Could not save reel.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== SAME-DAY LIVE LECTURE UPDATES (LEVEL 2/3) ==================== */

export function openLiveUpdateModal() {
  if (!isLevel2Unlocked()) {
    showToast('Unlock Nāyakaḥ mode first to post a live lecture update.', 'error');
    return;
  }
  const form = document.getElementById('form-live-update');
  form?.reset();
  const batchSelect = document.getElementById('live-update-batch');
  const allowed = getAllowedBatchesForWrite();
  const defaultBatch = allowed.includes('ALL') ? 'ALL' : allowed[0] || 'ALL';
  populateBatchSelectForWrite(batchSelect, defaultBatch);
  openModal('modal-live-update');
}

async function handleLiveUpdateSubmit(event) {
  event.preventDefault();
  if (!isLevel2Unlocked() || !appState.profile) return;

  const batchCode = document.getElementById('live-update-batch').value;
  const subject = document.getElementById('live-update-subject').value.trim();
  const message = document.getElementById('live-update-message').value.trim();
  if (!subject || !message) return;

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  const existing = Array.isArray(appState.appConfig?.live_lecture_updates)
    ? appState.appConfig.live_lecture_updates.filter((u) => u && u.date_key === todayKey)
    : [];

  const nextUpdates = [
    {
      id: String(Date.now()),
      date_key: todayKey,
      batch_code: batchCode,
      subject,
      message,
      updated_by: appState.profile.id,
      created_at: now.toISOString()
    },
    ...existing
  ].slice(0, 15);

  setLoading(true);
  try {
    await saveAppConfigFields({ live_lecture_updates: nextUpdates });
    closeModal('modal-live-update');
    showToast('Live lecture update broadcast!', 'success');
    await loadInboxTab();
  } catch (err) {
    showToast(err.message || 'Could not post live update.', 'error');
  } finally {
    setLoading(false);
  }
}

export function openStoryCreateModal(existingStory = null) {
  if (!isLevel2Unlocked() || !hasAuthorityFlag('can_story')) {
    showToast('Unlock Nāyakaḥ with Story permission to post or edit stories.', 'error');
    return;
  }

  if (existingStory && !canWriteToBatch(existingStory.batch_id)) {
    showToast('You can only edit stories for your allowed batches.', 'error');
    return;
  }

  const form = document.getElementById('form-story-create');
  form?.reset();

  const editIdInput = document.getElementById('story-edit-id');
  const titleHeading = document.getElementById('modal-story-create-title');
  const submitBtn = document.getElementById('btn-story-submit');
  const batchSelect = document.getElementById('story-batch');

  if (existingStory) {
    editIdInput.value = String(existingStory.id);
    if (titleHeading) titleHeading.textContent = 'Edit 24h Story';
    if (submitBtn) submitBtn.textContent = 'Save Story';
    const batchCode = existingStory.batches?.batch_code || appState.batchesById[existingStory.batch_id] || 'ALL';
    populateBatchSelectForWrite(batchSelect, batchCode);
    document.getElementById('story-title').value = existingStory.title || '';
    document.getElementById('story-body').value = existingStory.body || '';
    document.getElementById('story-image-url').value = existingStory.image_url || '';
  } else {
    editIdInput.value = '';
    if (titleHeading) titleHeading.textContent = 'Add 24h Story';
    if (submitBtn) submitBtn.textContent = 'Share Story';
    const allowedBatches = getAllowedBatchesForWrite();
    const defaultBatch = allowedBatches.includes('ALL') ? 'ALL' : allowedBatches[0] || 'ALL';
    populateBatchSelectForWrite(batchSelect, defaultBatch);
  }

  openModal('modal-story-create');
}

async function handleStoryCreateSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  if (!isLevel2Unlocked() || !hasAuthorityFlag('can_story')) {
    showToast('Story permission required.', 'error');
    return;
  }

  const editId = document.getElementById('story-edit-id').value;
  const title = document.getElementById('story-title').value.trim();
  const batchCode = document.getElementById('story-batch').value;
  const batchId = batchCode === 'ALL' ? null : (appState.batchesByCode[batchCode] ?? null);
  const body = document.getElementById('story-body').value.trim();
  const rawImage = document.getElementById('story-image-url').value.trim();
  const imageUrl = rawImage ? resolvePosterImageUrl(rawImage) : null;

  if (!canWriteToBatch(batchId)) {
    showToast('You do not have permission to post a story for this batch.', 'error');
    return;
  }

  if (rawImage && !imageUrl) {
    showToast('Poster Image Link must start with https:// or http://.', 'error');
    return;
  }

  setLoading(true);
  try {
    if (editId) {
      const { error } = await supabase
        .from('posts')
        .update({
          title,
          body,
          batch_id: batchId,
          image_url: imageUrl
        })
        .eq('id', Number(editId));
      if (error) throw error;
      showToast('Story updated!', 'success');
    } else {
      const storyMusicUrl = (document.getElementById('story-music-url')?.value || '').trim();
      const storyMusicMeta = storyMusicUrl
        ? parseMusicMeta(
            storyMusicUrl,
            document.getElementById('story-music-title')?.value || '',
            document.getElementById('story-music-artist')?.value || '',
            0
          )
        : null;
      const payload = {
        author_id: appState.profile.id,
        title,
        body,
        subject_tag: 'Announcement',
        image_url: imageUrl,
        batch_id: batchId,
        is_story: true,
        post_kind: 'story',
        music_meta: storyMusicMeta,
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        semester: getActiveSemesterLabel(),
        is_archived: false
      };
      const { error } = await insertPostWithFallback(payload);
      if (error) throw error;
      showToast('24h Story shared!', 'success');
    }

    closeModal('modal-story-create');
    await loadHomeFeed();
  } catch (err) {
    showToast(err.message || 'Could not save story.', 'error');
  } finally {
    setLoading(false);
  }
}

async function handleCreateSubmit(event) {
  event.preventDefault();
  if (!supabase || !appState.profile) return;

  const editId = document.getElementById('create-edit-id').value;
  const contentType = document.getElementById('create-content-type').value;
  const title = document.getElementById('create-title').value.trim();
  const subjectTag = document.getElementById('create-subject').value.trim() || 'General';

  setLoading(true);
  try {
    if (contentType === 'reel') {
      const rawYt = document.getElementById('create-youtube-input').value.trim();
      const youtubeId = extractYouTubeId(rawYt);
      if (!youtubeId) {
        showToast('Enter a valid YouTube Shorts URL or 11-character Video ID.', 'error');
        setLoading(false);
        return;
      }

      if (editId) {
        const { error } = await supabase
          .from('reels')
          .update({ title, subject_tag: subjectTag, youtube_id: youtubeId })
          .eq('id', Number(editId));
        if (error) throw error;
        showToast('Reel updated!', 'success');
      } else {
        const { error } = await supabase.from('reels').insert({
          author_id: appState.profile.id,
          title,
          subject_tag: subjectTag,
          youtube_id: youtubeId
        });
        if (error) throw error;
        showToast('Reel published!', 'success');
      }

      closeModal('modal-create');
      await loadReelsFeed();
      return;
    }

    // Notice Post or Assignment
    const isAssignment = contentType === 'assignment';
    const batchCode = document.getElementById('create-batch').value;
    const batchId = batchCode === 'ALL' ? null : (appState.batchesByCode[batchCode] ?? null);
    const instructions = document.getElementById('create-body').value.trim();
    const extraDescription = (document.getElementById('create-description')?.value || '').trim() || null;
    const rawDrive = document.getElementById('create-drive-url').value.trim();
    const driveUrl = rawDrive ? sanitizeExternalUrl(rawDrive) : null;
    const rawImage = document.getElementById('create-image-url').value.trim();
    const imageUrl = rawImage ? resolvePosterImageUrl(rawImage) : null;
    const ctaLabel = document.getElementById('create-cta-label').value.trim() || null;
    const rawCtaUrl = document.getElementById('create-cta-url').value.trim();
    const ctaUrl = rawCtaUrl ? sanitizeExternalUrl(rawCtaUrl) : null;

    // IST Deadline: if date is set and time is blank, default strictly to 23:59 IST (never 00:00)
    const rawDate = (document.getElementById('create-deadline-date')?.value || '').trim();
    const rawTime = (document.getElementById('create-deadline-time')?.value || '').trim();
    let deadlineAt = null;
    if (rawDate) {
      const safeTime = rawTime && /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '23:59';
      const parsedIst = new Date(`${rawDate}T${safeTime}:00+05:30`);
      if (!Number.isNaN(parsedIst.getTime())) deadlineAt = parsedIst.toISOString();
    }

    const assignmentType = isAssignment ? (document.getElementById('create-assignment-type')?.value || 'Lab') : null;
    const submissionFormat = isAssignment ? (document.getElementById('create-submission-format')?.value || 'PDF (GCR)') : null;

    const ctaLinksArr = [];
    if (isAssignment) {
      const reelU = sanitizeExternalUrl(document.getElementById('create-cta-reel')?.value || '');
      const refU = sanitizeExternalUrl(document.getElementById('create-cta-ref')?.value || '');
      const pdfU = sanitizeExternalUrl(document.getElementById('create-cta-written-pdf')?.value || '');
      if (reelU) ctaLinksArr.push({ label: 'Reel', url: reelU });
      if (refU) ctaLinksArr.push({ label: 'Reference Material', url: refU });
      if (pdfU) ctaLinksArr.push({ label: 'Written Reference (PDF)', url: pdfU });
    }

    // Music strictly disabled on Assignments
    const rawMusicUrl = !isAssignment ? (document.getElementById('create-music-url')?.value || '').trim() : '';
    const musicMeta = !isAssignment && rawMusicUrl
      ? parseMusicMeta(
          rawMusicUrl,
          document.getElementById('create-music-title')?.value || '',
          document.getElementById('create-music-artist')?.value || '',
          document.getElementById('create-music-start')?.value || 0
        )
      : null;

    if (rawDrive && !driveUrl) {
      showToast('Drive URL must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (rawImage && !imageUrl) {
      showToast('Poster Image Link must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (rawCtaUrl && !ctaUrl) {
      showToast('CTA Link must start with https:// or http://.', 'error');
      setLoading(false);
      return;
    }

    if (ctaLabel && !ctaUrl) {
      showToast('Please provide a CTA Link along with the CTA Label.', 'error');
      setLoading(false);
      return;
    }

    if (!canWriteToBatch(batchId)) {
      showToast('You can only publish or edit posts within your allowed batches.', 'error');
      setLoading(false);
      return;
    }

    const extraSlidesRaw = (contentType === 'post' || contentType === 'assignment') ? collectExtraSlidesInputs() : [];
    const extraSlidesValid = extraSlidesRaw.filter((s) => s.title || s.instructions);
    const slidesJson =
      (contentType === 'post' || contentType === 'assignment') && extraSlidesValid.length > 0
        ? [{ title, instructions }, ...extraSlidesValid]
        : null;

    if (editId) {
      const postId = /^\d+$/.test(String(editId).trim()) ? Number(editId) : String(editId).trim();
      const updatePayload = {
        title,
        instructions,
        body: instructions,
        description: extraDescription,
        slides: slidesJson,
        subject_tag: subjectTag,
        drive_url: driveUrl,
        image_url: imageUrl,
        cta_label: ctaLabel,
        cta_url: ctaUrl,
        link_url: ctaUrl,
        deadline_at: deadlineAt,
        batch_id: batchId,
        post_kind: isAssignment ? 'assignment' : 'notice',
        assignment_type: assignmentType,
        submission_format: submissionFormat,
        cta_links: ctaLinksArr,
        music_meta: isAssignment ? null : musicMeta
      };
      if (lastUploadedExtractedText) updatePayload.extracted_text = lastUploadedExtractedText;
      const { error } = await updatePostWithFallback(postId, updatePayload);
      if (error) {
        console.error('Posts update error:', error.message, error.details);
        throw error;
      }

      lastUploadedExtractedText = '';
      showToast('Updated successfully!', 'success');
    } else {
      const postPayload = {
        author_id: appState.profile.id,
        title,
        instructions,
        body: instructions,
        description: extraDescription,
        slides: slidesJson,
        subject_tag: subjectTag,
        drive_url: driveUrl,
        image_url: imageUrl,
        cta_label: ctaLabel,
        cta_url: ctaUrl,
        link_url: ctaUrl,
        deadline_at: deadlineAt,
        batch_id: batchId,
        is_story: false,
        post_kind: isAssignment ? 'assignment' : 'notice',
        assignment_type: assignmentType,
        submission_format: submissionFormat,
        cta_links: ctaLinksArr,
        extracted_text: lastUploadedExtractedText || null,
        music_meta: isAssignment ? null : musicMeta,
        expires_at: null,
        semester: getActiveSemesterLabel(),
        is_archived: false
      };

      const { error } = await insertPostWithFallback(postPayload);
      if (error) {
        console.error('Posts insert error:', error.message, error.details);
        throw error;
      }

      lastUploadedExtractedText = '';
      showToast(isAssignment ? 'Assignment published!' : 'Notice published!', 'success');
    }

    closeModal('modal-create');
    await Promise.all([loadHomeFeed(), loadSearchCatalog()]);
  } catch (err) {
    console.error('Publish failed:', err.message, err.details);
    showToast(err.message || 'Failed to save content.', 'error');
  } finally {
    setLoading(false);
  }
}

async function insertPostWithFallback(payload) {
  let currentPayload = { ...payload };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const res = await supabase
      .from('posts')
      .insert(currentPayload)
      .select('id')
      .single();

    if (!res.error) return res;

    console.error('Supabase posts insert error:', res.error.message, res.error.details);

    const missingColMatch = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
    if (missingColMatch && missingColMatch[1] && Object.prototype.hasOwnProperty.call(currentPayload, missingColMatch[1])) {
      delete currentPayload[missingColMatch[1]];
      continue;
    }
    return res;
  }
  return { data: null, error: new Error('Failed to insert post.') };
}

async function updatePostWithFallback(postId, payload) {
  let currentPayload = { ...payload };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const res = await supabase
      .from('posts')
      .update(currentPayload)
      .eq('id', postId);

    if (!res.error) return res;

    console.error('Supabase posts update error:', res.error.message, res.error.details);

    const missingColMatch = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
    if (missingColMatch && missingColMatch[1] && Object.prototype.hasOwnProperty.call(currentPayload, missingColMatch[1])) {
      delete currentPayload[missingColMatch[1]];
      continue;
    }
    return res;
  }
  return { error: new Error('Failed to update post.') };
}

/* ==================== ADMIN APPROVALS & DIRECTORY ==================== */

export async function refreshPendingApprovalBadge() {
  if (!supabase || !isLevel3Unlocked()) return;

  try {
    const { count, error } = await supabase
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('is_approved', false);

    if (error) return;
    const dot = document.getElementById('admin-pending-dot');
    if (dot) {
      dot.classList.toggle('hidden', !count || count === 0);
    }
  } catch {
    // Non-fatal UI indicator
  }
}

function renderAdminList() {
  const listEl = document.getElementById('admin-list');
  const subtitleEl = document.getElementById('admin-subtitle');
  const trackerControls = document.getElementById('admin-trackers-controls');
  const batchFilterEl = document.getElementById('admin-batch-filter');
  const customCardEl = document.getElementById('custom-role-card');
  const semesterPanelEl = document.getElementById('admin-semester-panel');
  const resourcesPanelEl = document.getElementById('admin-resources-panel');
  if (!listEl) return;

  const isCR = isLevel3Unlocked();
  if (subtitleEl) {
    if (adminTabMode === 'trackers') {
      subtitleEl.textContent = 'Create & monitor compliance checklists, forms & submissions';
    } else if (adminTabMode === 'semester') {
      subtitleEl.textContent = 'Create/switch semesters, bulk archive, poll visibility & passwords';
    } else if (adminTabMode === 'resources') {
      subtitleEl.textContent = 'Manage Faculty Directory, Sem Plan PDF, Formats & Search Filters';
    } else {
      subtitleEl.textContent = isCR
        ? 'Kakṣānāyakaḥ: Approve students, assign Nāyakāḥ roles, flags & custom post'
        : 'View-only Directory';
    }
  }

  trackerControls?.classList.toggle('hidden', adminTabMode !== 'trackers');
  semesterPanelEl?.classList.toggle('hidden', adminTabMode !== 'semester');
  resourcesPanelEl?.classList.toggle('hidden', adminTabMode !== 'resources');
  customCardEl?.classList.toggle('hidden', adminTabMode !== 'directory' || !isCR);

  const showMemberList = adminTabMode === 'pending' || adminTabMode === 'directory' || adminTabMode === 'trackers';
  listEl.classList.toggle('hidden', !showMemberList);
  batchFilterEl?.classList.toggle('hidden', !showMemberList);

  if (adminTabMode === 'semester') {
    renderAdminSemesterPanel();
    return;
  }

  if (adminTabMode === 'resources') {
    renderAdminResourcesPanel();
    return;
  }

  if (adminTabMode === 'trackers') {
    renderAdminTrackersList(listEl);
    return;
  }

  const targetApproved = adminTabMode === 'directory';
  const filtered = cachedProfiles.filter((user) => {
    if (user.is_approved !== targetApproved) return false;
    const batchCode = user.batches?.batch_code || appState.batchesById[user.batch_id] || '';
    if (adminBatchFilter !== 'ALL' && batchCode !== adminBatchFilter) return false;
    return true;
  });

  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${targetApproved ? 'No approved students found' : 'No pending approvals'}</div>
        <p>${targetApproved ? 'Try switching the batch filter.' : 'All registered @vit.edu students have been verified.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered
    .map((member) => {
      const batchCode = member.batches?.batch_code || appState.batchesById[member.batch_id] || '—';
      const isSelf = member.id === appState.profile.id;
      const isCustomRep = Boolean(appState.appConfig?.custom_role_enabled) && appState.appConfig?.custom_role_user_id === member.id;
      const showAuthControls = isCR && member.is_approved && (isAuthorityRole(member.role) || isCustomRep);
      const allowedBatches = parseAllowedBatches(member.allowed_batches);

      return `
        <div class="admin-user-card" data-member-id="${escapeHtml(member.id)}">
          <div class="admin-user-top">
            <div>
              <div class="post-author-line">
                <strong>${escapeHtml(member.full_name)}</strong>
                <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
                <span class="pill-badge pill-role-${escapeHtml(member.role)}">${escapeHtml(member.role)}</span>
                ${member.ex_role_label ? `<span class="ex-rep-badge">${escapeHtml(member.ex_role_label)}</span>` : ''}
                ${isCustomRep ? `<span class="pill-badge pill-accent">${escapeHtml(appState.appConfig?.custom_role_short_code || 'Custom')}</span>` : ''}
                ${member.is_blocked ? `<span class="pill-badge pill-cat-Defaulter">Blocked</span>` : ''}
              </div>
              <div class="post-subline">${escapeHtml(member.email)}</div>
              <div class="post-subline">PRN: ${escapeHtml(member.prn)} · Roll: ${escapeHtml(member.roll_no)} · ${escapeHtml(member.mobile)}</div>
            </div>
            <span class="post-subline">${escapeHtml(formatTimeAgo(member.created_at))}</span>
          </div>

          ${
            isCR && !member.is_approved
              ? `<div class="admin-user-controls">
                  <button type="button" class="btn btn-success btn-xs" data-approve-user="${escapeHtml(member.id)}">Approve</button>
                  <button type="button" class="btn btn-danger btn-xs" data-reject-user="${escapeHtml(member.id)}">Reject</button>
                </div>`
              : ''
          }

          ${
            isCR && member.is_approved && !isSelf
              ? `<div class="admin-user-controls">
                  <div class="post-tags">
                    <label class="muted-text" for="role-sel-${escapeHtml(member.id)}">Role:</label>
                    <select id="role-sel-${escapeHtml(member.id)}" class="role-select" data-role-select="${escapeHtml(member.id)}" data-prev-role="${escapeHtml(member.role)}">
                      <option value="student" ${member.role === 'student' ? 'selected' : ''}>student</option>
                      <option value="BR" ${member.role === 'BR' ? 'selected' : ''}>BR</option>
                      <option value="ACR" ${member.role === 'ACR' ? 'selected' : ''}>ACR</option>
                      <option value="CR" ${member.role === 'CR' ? 'selected' : ''}>CR</option>
                    </select>
                  </div>
                  <div class="post-tags">
                    <button type="button" class="btn btn-secondary btn-xs" data-blacklist-user="${escapeHtml(member.id)}" data-blocked="${member.is_blocked ? '1' : '0'}">${member.is_blocked ? 'Unblock' : 'Blacklist'}</button>
                    <button type="button" class="btn btn-secondary btn-xs" data-crai-block="${escapeHtml(member.id)}" data-crai-blocked="${member.cr_ai_blocked ? '1' : '0'}">${member.cr_ai_blocked ? 'Unblock CR AI' : 'Block CR AI'}</button>
                    <button type="button" class="btn btn-danger btn-xs" data-revoke-user="${escapeHtml(member.id)}">Revoke</button>
                  </div>
                </div>`
              : ''
          }

          ${
            showAuthControls
              ? `<div class="card-box" style="margin-top: 8px; padding: 10px;" data-perms-box="${escapeHtml(member.id)}">
                  <div class="muted-text" style="font-size: 11px; font-weight: 700; margin-bottom: 4px;">Nāyakāḥ Flags &amp; Allowed Batches</div>
                  <div class="flag-grid">
                    <label class="flag-chip"><input type="checkbox" data-flag="can_post" ${member.can_post !== false ? 'checked' : ''}/> Post</label>
                    <label class="flag-chip"><input type="checkbox" data-flag="can_story" ${member.can_story !== false ? 'checked' : ''}/> Story</label>
                    <label class="flag-chip"><input type="checkbox" data-flag="can_reel" ${member.can_reel !== false ? 'checked' : ''}/> Reel</label>
                    <label class="flag-chip"><input type="checkbox" data-flag="can_moderate" ${member.can_moderate !== false ? 'checked' : ''}/> Mod</label>
                    <label class="flag-chip"><input type="checkbox" data-flag="can_attendance" ${member.can_attendance ? 'checked' : ''}/> Upasthiti</label>
                  </div>
                  <div class="flag-grid" style="margin-top: 6px;">
                    ${['ALL', 'B1', 'B2', 'B3']
                      .map((bCode) => {
                        const checked = allowedBatches.includes(bCode);
                        return `<label class="flag-chip"><input type="checkbox" data-batch-perm="${bCode}" ${checked ? 'checked' : ''}/> ${bCode}</label>`;
                      })
                      .join('')}
                  </div>
                  <button type="button" class="btn btn-primary btn-xs" style="margin-top: 8px;" data-save-perms="${escapeHtml(member.id)}">Save Access</button>
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  if (!isCR) return;

  listEl.querySelectorAll('[data-approve-user]').forEach((btn) => {
    btn.addEventListener('click', () => setApprovalStatus(btn.dataset.approveUser, true));
  });

  listEl.querySelectorAll('[data-revoke-user]').forEach((btn) => {
    btn.addEventListener('click', () => setApprovalStatus(btn.dataset.revokeUser, false));
  });

  listEl.querySelectorAll('[data-reject-user]').forEach((btn) => {
    btn.addEventListener('click', () => rejectPendingUser(btn.dataset.rejectUser));
  });

  listEl.querySelectorAll('[data-role-select]').forEach((select) => {
    select.addEventListener('change', () => updateUserRole(select.dataset.roleSelect, select.value, select.dataset.prevRole));
  });

  listEl.querySelectorAll('[data-blacklist-user]').forEach((btn) => {
    btn.addEventListener('click', () => toggleUserBlacklist(btn.dataset.blacklistUser, btn.dataset.blocked !== '1'));
  });

  listEl.querySelectorAll('[data-crai-block]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.craiBlock;
      const shouldBlock = btn.dataset.craiBlocked !== '1';
      setLoading(true);
      try {
        const { error } = await supabase.from('profiles').update({ cr_ai_blocked: shouldBlock }).eq('id', uid);
        if (error) throw error;
        showToast(shouldBlock ? 'User blocked from CR AI.' : 'User unblocked for CR AI.', 'success');
        await fetchAdminProfiles();
      } catch (err) {
        showToast(err.message || 'Could not update CR AI block status.', 'error');
      } finally {
        setLoading(false);
      }
    });
  });

  // Render CR AI Forwarded Questions & Problem Reports inside Semesters / Pending panel
  if (adminTabMode === 'pending' && isCR) {
    let modBox = document.getElementById('cr-mod-queues-box');
    if (!modBox) {
      modBox = document.createElement('div');
      modBox.id = 'cr-mod-queues-box';
      listEl.parentElement?.appendChild(modBox);
    }
    import('./cr_ai.js').then(({ renderCrModerationQueues }) => renderCrModerationQueues(modBox));
  } else {
    document.getElementById('cr-mod-queues-box')?.remove();
  }

  listEl.querySelectorAll('[data-save-perms]').forEach((btn) => {
    btn.addEventListener('click', () => saveMemberPermissions(btn.dataset.savePerms));
  });
}

async function saveMemberPermissions(userId) {
  if (!supabase || !isLevel3Unlocked()) return;
  const box = document.querySelector(`[data-perms-box="${userId}"]`);
  if (!box) return;

  const can_post = Boolean(box.querySelector('[data-flag="can_post"]')?.checked);
  const can_story = Boolean(box.querySelector('[data-flag="can_story"]')?.checked);
  const can_reel = Boolean(box.querySelector('[data-flag="can_reel"]')?.checked);
  const can_moderate = Boolean(box.querySelector('[data-flag="can_moderate"]')?.checked);
  const can_attendance = Boolean(box.querySelector('[data-flag="can_attendance"]')?.checked);
  const allowed_batches = Array.from(box.querySelectorAll('[data-batch-perm]:checked')).map(
    (el) => el.dataset.batchPerm
  );

  setLoading(true);
  try {
    let permPayload = {
      can_post,
      can_story,
      can_reel,
      can_moderate,
      can_attendance,
      allowed_batches
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await supabase
        .from('profiles')
        .update(permPayload)
        .eq('id', userId);
      if (!res.error) break;
      const missingCol = String(res.error.message || '').match(/Could not find the '([^']+)' column/i);
      if (missingCol && missingCol[1] && Object.prototype.hasOwnProperty.call(permPayload, missingCol[1])) {
        delete permPayload[missingCol[1]];
        continue;
      }
      throw res.error;
    }
    await loadProfilesCache(true);
    showToast('Authority permissions saved!', 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Could not update permissions.', 'error');
  } finally {
    setLoading(false);
  }
}

function renderCustomRoleCard() {
  const card = document.getElementById('custom-role-card');
  const statusEl = document.getElementById('custom-role-status');
  const clearBtn = document.getElementById('btn-clear-custom-role');
  const selectEl = document.getElementById('custom-role-user-select');
  const enabledToggle = document.getElementById('custom-role-enabled-toggle');
  const shortInput = document.getElementById('custom-role-short-code');
  const fullInput = document.getElementById('custom-role-full-title');
  const publicToggle = document.getElementById('custom-role-public-toggle');
  if (!card) return;

  const isCR = isLevel3Unlocked();
  card.classList.toggle('hidden', !isCR || adminTabMode !== 'directory');
  if (!isCR) return;

  const cfg = appState.appConfig || {};
  const enabled = Boolean(cfg.custom_role_enabled);
  const appointedId = cfg.custom_role_user_id || null;
  const appointedProfile = appointedId ? cachedProfiles.find((p) => p.id === appointedId) : null;
  const shortCode = cfg.custom_role_short_code || cfg.custom_role_label || 'REP';
  const fullTitle = cfg.custom_role_full_title || shortCode;

  if (enabledToggle) enabledToggle.checked = enabled;
  if (shortInput) shortInput.value = shortCode;
  if (fullInput) fullInput.value = fullTitle;
  if (publicToggle) publicToggle.checked = cfg.custom_role_public_identity !== false;

  if (statusEl) {
    statusEl.textContent = !enabled
      ? 'Disabled (hidden from UI)'
      : appointedProfile
      ? `${appointedProfile.full_name} · ${fullTitle} (${shortCode})`
      : 'Enabled (no student selected)';
  }
  clearBtn?.classList.toggle('hidden', !appointedId && !enabled);

  if (selectEl) {
    const candidates = cachedProfiles
      .filter((p) => p.is_approved && p.role !== 'CR')
      .sort((a, b) => String(a.full_name || '').localeCompare(String(b.full_name || '')));
    selectEl.innerHTML = candidates
      .map((p) => {
        const b = appState.batchesById[p.batch_id] || '';
        return `<option value="${escapeHtml(p.id)}" ${p.id === appointedId ? 'selected' : ''}>${escapeHtml(p.full_name)} (${escapeHtml(b)} · ${escapeHtml(p.roll_no || '')})</option>`;
      })
      .join('');
  }
}

function renderAdminSemesterPanel() {
  const activeEl = document.getElementById('active-semester-label');
  const listEl = document.getElementById('admin-semesters-list');

  const active = getActiveSemesterLabel();
  const sems = getAvailableSemesters();

  if (activeEl) activeEl.textContent = active;
  if (listEl) {
    const canDelete = sems.length > 1;
    listEl.innerHTML = sems
      .map((sem) => {
        const isCurrent = sem === active;
        return `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="post-author-line">
                <span class="result-link-title">${escapeHtml(sem)}</span>
                ${isCurrent ? `<span class="pill-badge pill-cat-Feedback">Active</span>` : ''}
              </div>
            </div>
            <div class="result-link-actions">
              ${
                !isCurrent
                  ? `<button type="button" class="btn btn-primary btn-xs" data-sem-set-active="${escapeHtml(sem)}">Set Active</button>`
                  : ''
              }
              <button type="button" class="btn btn-secondary btn-xs" data-sem-rename="${escapeHtml(sem)}" title="Rename Semester" aria-label="Rename ${escapeHtml(sem)}">Edit</button>
              <button type="button" class="btn btn-danger btn-xs" data-sem-delete="${escapeHtml(sem)}" ${canDelete ? '' : 'disabled title="Cannot delete the last remaining semester"'} aria-label="Delete ${escapeHtml(sem)}">Trash</button>
            </div>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-sem-set-active]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = btn.dataset.semSetActive;
        if (!target || !isLevel3Unlocked()) return;
        setLoading(true);
        try {
          await switchGlobalActiveSemester(target);
          showToast(`Global active semester switched to ${target}.`, 'success');
        } catch (err) {
          showToast(err.message || 'Could not switch global semester.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });

    listEl.querySelectorAll('[data-sem-rename]').forEach((btn) => {
      btn.addEventListener('click', () => openSemesterRenameModal(btn.dataset.semRename));
    });

    listEl.querySelectorAll('[data-sem-delete]').forEach((btn) => {
      btn.addEventListener('click', () => openSemesterDeleteModal(btn.dataset.semDelete));
    });
  }

  const attLockToggle = document.getElementById('admin-attendance-lock-toggle');
  if (attLockToggle) {
    attLockToggle.checked = Boolean(appState.appConfig?.attendance_locked_by_cr);
  }

  renderAdminSemestersMetaCard();
}

async function renderAdminSemestersMetaCard() {
  const host = document.getElementById('admin-semesters-meta-list');
  if (!host || !supabase || !isLevel3Unlocked()) return;

  host.innerHTML = `<div class="muted-text" style="font-size:12px;">Loading semester visibility...</div>`;
  try {
    const { data, error } = await supabase
      .from('semesters_meta')
      .select('label, state, visibility, launch_date, sort_order')
      .order('sort_order', { ascending: true })
      .order('label', { ascending: true });

    if (error) throw error;

    const existingMap = new Map();
    (data || []).forEach((row) => existingMap.set(row.label, row));

    const allLabels = Array.from(
      new Set([
        ...(data || []).map((r) => r.label),
        ...getAvailableSemesters()
      ].filter(Boolean))
    );

    if (!allLabels.length) {
      host.innerHTML = `<div class="muted-text" style="font-size:12px;">No semesters found.</div>`;
      return;
    }

    const activeSem = getActiveSemesterLabel();
    host.innerHTML = allLabels
      .map((label) => {
        const meta = existingMap.get(label) || {
          label,
          state: label === activeSem ? 'active' : (/semester\s*4/i.test(label) ? 'upcoming' : 'past'),
          visibility: label === activeSem ? 'public' : 'nayakas_only'
        };
        return `
          <div class="result-link-card" style="flex-direction:column;align-items:stretch;gap:8px;" data-sem-meta-row="${escapeHtml(label)}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <strong style="font-size:13px;">${escapeHtml(label)}</strong>
              <span class="pill-badge ${meta.visibility === 'public' ? 'pill-cat-Feedback' : meta.visibility === 'nayakas_only' ? 'pill-saffron' : 'pill-cat-Defaulter'}">
                ${escapeHtml(meta.visibility)}
              </span>
            </div>
            <div class="form-row">
              <select class="role-select" data-sem-meta-state="${escapeHtml(label)}" aria-label="State for ${escapeHtml(label)}">
                <option value="past" ${meta.state === 'past' ? 'selected' : ''}>past (Archive)</option>
                <option value="active" ${meta.state === 'active' ? 'selected' : ''}>active</option>
                <option value="upcoming" ${meta.state === 'upcoming' ? 'selected' : ''}>upcoming</option>
              </select>
              <select class="role-select" data-sem-meta-vis="${escapeHtml(label)}" aria-label="Visibility for ${escapeHtml(label)}">
                <option value="public" ${meta.visibility === 'public' ? 'selected' : ''}>public</option>
                <option value="nayakas_only" ${meta.visibility === 'nayakas_only' ? 'selected' : ''}>nayakas_only</option>
                <option value="hidden" ${meta.visibility === 'hidden' ? 'selected' : ''}>hidden</option>
              </select>
            </div>
            <button type="button" class="btn btn-primary btn-xs" data-sem-meta-save="${escapeHtml(label)}">Save Visibility</button>
          </div>
        `;
      })
      .join('');

    host.querySelectorAll('[data-sem-meta-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!isLevel3Unlocked()) return;
        const label = btn.dataset.semMetaSave;
        const stateEl = host.querySelector(`[data-sem-meta-state="${CSS.escape(label)}"]`);
        const visEl = host.querySelector(`[data-sem-meta-vis="${CSS.escape(label)}"]`);
        const nextState = stateEl?.value || 'active';
        const nextVis = visEl?.value || 'public';

        setLoading(true);
        try {
          const { error: upErr } = await supabase
            .from('semesters_meta')
            .upsert(
              {
                label,
                state: nextState,
                visibility: nextVis,
                updated_at: new Date().toISOString()
              },
              { onConflict: 'label' }
            );
          if (upErr) throw upErr;
          showToast(`Saved ${label}: ${nextState} · ${nextVis}.`, 'success');
          await renderAdminSemestersMetaCard();
        } catch (err) {
          showToast(err.message || 'Could not update semester visibility.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  } catch (err) {
    host.innerHTML = `<div class="muted-text" style="font-size:12px;">${escapeHtml(err.message || 'Run kakshagram_v2.sql to enable semesters_meta.')}</div>`;
  }
}

function openSemesterRenameModal(semName) {
  if (!isLevel3Unlocked() || !semName) return;
  const oldInp = document.getElementById('sem-rename-old');
  const newInp = document.getElementById('sem-rename-new');
  const passInp = document.getElementById('sem-rename-password');
  const errEl = document.getElementById('sem-rename-error');

  if (oldInp) oldInp.value = semName;
  if (newInp) newInp.value = semName;
  if (passInp) passInp.value = '';
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  openModal('modal-semester-rename');
  setTimeout(() => newInp?.focus(), 60);
}

function openSemesterDeleteModal(semName) {
  if (!isLevel3Unlocked() || !semName) return;
  if (getAvailableSemesters().length <= 1) {
    showToast('Cannot delete the last remaining semester.', 'error');
    return;
  }
  const nameInp = document.getElementById('sem-delete-name');
  const labelEl = document.getElementById('sem-delete-target-label');
  const passInp = document.getElementById('sem-delete-password');
  const errEl = document.getElementById('sem-delete-error');

  if (nameInp) nameInp.value = semName;
  if (labelEl) labelEl.textContent = `Target: ${semName}`;
  if (passInp) passInp.value = '';
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  openModal('modal-semester-delete');
  setTimeout(() => passInp?.focus(), 60);
}

async function handleSemesterRenameSubmit(event) {
  event.preventDefault();
  if (!supabase || !isLevel3Unlocked()) return;

  const oldName = document.getElementById('sem-rename-old')?.value.trim() || '';
  const newName = document.getElementById('sem-rename-new')?.value.trim() || '';
  const password = document.getElementById('sem-rename-password')?.value || '';
  const errEl = document.getElementById('sem-rename-error');

  const showRenameError = (msg) => {
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    } else {
      showToast(msg, 'error');
    }
  };

  if (!oldName || !newName) {
    showRenameError('Semester name cannot be empty.');
    return;
  }
  if (oldName === newName) {
    showRenameError('Enter a different new semester name.');
    return;
  }

  errEl?.classList.add('hidden');
  setLoading(true);
  try {
    const { data, error } = await supabase.rpc('rename_semester_secure', {
      p_old_name: oldName,
      p_new_name: newName,
      p_password: password
    });
    if (error) throw error;
    if (data && typeof data === 'object' && data.error) {
      throw new Error(data.error);
    }
    if (data === false) {
      throw new Error('Incorrect Kakṣānāyakaḥ password or rename failed.');
    }

    clearLocalSemesterOverlay();
    if (getActiveSemesterLabel() === oldName) {
      setActiveSemesterLabel(newName);
    }
    if (appState.viewingSemester === oldName) {
      appState.viewingSemester = newName;
    }

    await loadAppConfigCache(true);
    closeModal('modal-semester-rename');
    renderAdminSemesterPanel();
    await Promise.all([
      loadHomeFeed(),
      loadReelsFeed(),
      loadInboxTab(),
      loadSearchCatalog(),
      loadTimetable(),
      refreshAttendanceData()
    ]);
    showToast(`Renamed "${oldName}" to "${newName}".`, 'success');
  } catch (err) {
    showRenameError(err.message || 'Could not rename semester.');
  } finally {
    setLoading(false);
  }
}

async function handleSemesterDeleteSubmit(event) {
  event.preventDefault();
  if (!supabase || !isLevel3Unlocked()) return;

  const semName = document.getElementById('sem-delete-name')?.value.trim() || '';
  const password = document.getElementById('sem-delete-password')?.value || '';
  const errEl = document.getElementById('sem-delete-error');

  const showDeleteError = (msg) => {
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    } else {
      showToast(msg, 'error');
    }
  };

  if (!semName) return;
  if (getAvailableSemesters().length <= 1) {
    showDeleteError('Cannot delete the last remaining semester.');
    return;
  }

  errEl?.classList.add('hidden');
  setLoading(true);
  try {
    const { data, error } = await supabase.rpc('delete_semester_secure', {
      p_semester_name: semName,
      p_password: password
    });
    if (error) throw error;
    if (data && typeof data === 'object' && data.error) {
      throw new Error(data.error);
    }
    if (data === false) {
      throw new Error('Incorrect Kakṣānāyakaḥ password or deletion denied.');
    }

    clearLocalSemesterOverlay();
    appState.viewingSemester = null;
    await loadAppConfigCache(true);

    const returnedActive =
      (data && typeof data === 'object' && (data.active_semester || data.new_active_semester)) ||
      (typeof data === 'string' && data) ||
      appState.appConfig?.active_semester ||
      getAvailableSemesters()[0];
    if (returnedActive) {
      setActiveSemesterLabel(returnedActive);
    }

    closeModal('modal-semester-delete');
    renderAdminSemesterPanel();
    await Promise.all([
      loadHomeFeed(),
      loadReelsFeed(),
      loadInboxTab(),
      loadSearchCatalog(),
      loadTimetable(),
      refreshAttendanceData()
    ]);
    showToast(`Semester "${semName}" permanently deleted.`, 'success');
  } catch (err) {
    showDeleteError(err.message || 'Could not delete semester.');
  } finally {
    setLoading(false);
  }
}

function renderAdminResourcesPanel() {
  const cfg = appState.appConfig || {};
  const activeSem = getActiveSemesterLabel();
  const semDocsLabelEl = document.getElementById('admin-sem-docs-active-label');
  if (semDocsLabelEl) semDocsLabelEl.textContent = activeSem;

  const docsMap = cfg.semester_documents && typeof cfg.semester_documents === 'object' ? cfg.semester_documents : {};
  const semDocs = Array.isArray(docsMap[activeSem]) ? docsMap[activeSem] : [];
  const semDocsListEl = document.getElementById('admin-sem-docs-list');
  if (semDocsListEl) {
    semDocsListEl.innerHTML = semDocs.length
      ? semDocs
          .map((doc, idx) => {
            const safeUrl = sanitizeExternalUrl(doc.url);
            return `
              <div class="result-link-card">
                <div class="result-link-main">
                  <div class="result-link-title">${escapeHtml(doc.title)}</div>
                  <div class="post-subline">${escapeHtml(activeSem)} · Google Drive</div>
                </div>
                <div class="result-link-actions">
                  ${safeUrl ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open</a>` : ''}
                  <button type="button" class="btn btn-danger btn-xs" data-remove-sem-doc="${idx}">Delete</button>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="muted-text" style="font-size:12px;">No Drive files added for ${escapeHtml(activeSem)} yet.</div>`;

    semDocsListEl.querySelectorAll('[data-remove-sem-doc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextDocs = semDocs.filter((_, i) => i !== Number(btn.dataset.removeSemDoc));
        const nextMap = { ...docsMap, [activeSem]: nextDocs };
        setLoading(true);
        try {
          await saveAppConfigFields({ semester_documents: nextMap });
          renderAdminResourcesPanel();
          showToast('Semester file removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Could not remove semester file.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }

  const facListEl = document.getElementById('admin-faculty-list');
  const faculty = Array.isArray(cfg.faculty_directory) ? cfg.faculty_directory : [];
  if (facListEl) {
    facListEl.innerHTML = faculty.length
      ? faculty
          .map(
            (f, idx) => `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="result-link-title">${escapeHtml(f.name)} (${escapeHtml(f.subject)})</div>
              <div class="post-subline">${escapeHtml(f.mobile || '—')} · ${escapeHtml(f.email || '—')}</div>
            </div>
            <button type="button" class="btn btn-danger btn-xs" data-remove-faculty="${idx}">Remove</button>
          </div>
        `
          )
          .join('')
      : `<div class="muted-text" style="font-size:12px;">No faculty entries added yet.</div>`;

    facListEl.querySelectorAll('[data-remove-faculty]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = faculty.filter((_, i) => i !== Number(btn.dataset.removeFaculty));
        setLoading(true);
        try {
          await saveAppConfigFields({ faculty_directory: next });
          renderAdminResourcesPanel();
          showToast('Faculty removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Failed to update faculty.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }

  const fmtListEl = document.getElementById('admin-format-list');
  const formats = Array.isArray(cfg.format_links) ? cfg.format_links : [];
  if (fmtListEl) {
    fmtListEl.innerHTML = formats.length
      ? formats
          .map(
            (f, idx) => `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="result-link-title">${escapeHtml(f.title)}</div>
              <div class="post-subline">${escapeHtml(f.category || 'Format')}</div>
            </div>
            <button type="button" class="btn btn-danger btn-xs" data-remove-format="${idx}">Remove</button>
          </div>
        `
          )
          .join('')
      : `<div class="muted-text" style="font-size:12px;">No format links added yet.</div>`;

    fmtListEl.querySelectorAll('[data-remove-format]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = formats.filter((_, i) => i !== Number(btn.dataset.removeFormat));
        setLoading(true);
        try {
          await saveAppConfigFields({ format_links: next });
          renderAdminResourcesPanel();
          showToast('Format removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Failed to remove format.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }

  const notesListEl = document.getElementById('admin-notes-list');
  const notes = Array.isArray(cfg.study_notes_links) ? cfg.study_notes_links : [];
  if (notesListEl) {
    notesListEl.innerHTML = notes.length
      ? notes
          .map(
            (n, idx) => `
          <div class="result-link-card">
            <div class="result-link-main">
              <div class="result-link-title">${escapeHtml(n.title)}</div>
              <div class="post-subline">${escapeHtml(n.subject || 'Study Material')} · @vit.edu Drive</div>
            </div>
            <button type="button" class="btn btn-danger btn-xs" data-remove-study-note="${idx}">Remove</button>
          </div>
        `
          )
          .join('')
      : `<div class="muted-text" style="font-size:12px;">No study notes added yet.</div>`;

    notesListEl.querySelectorAll('[data-remove-study-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = notes.filter((_, i) => i !== Number(btn.dataset.removeStudyNote));
        setLoading(true);
        try {
          await saveAppConfigFields({ study_notes_links: next });
          renderAdminResourcesPanel();
          showToast('Study note removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Failed to remove note.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }

  const fltListEl = document.getElementById('admin-filter-levels-list');
  const levels = Array.isArray(cfg.search_filter_levels) && cfg.search_filter_levels.length
    ? cfg.search_filter_levels
    : DEFAULT_SEARCH_FILTER_LEVELS;
  if (fltListEl) {
    fltListEl.innerHTML = levels
      .map(
        (lvl, idx) => `
        <div class="result-link-card">
          <div class="result-link-main">
            <div class="result-link-title">${escapeHtml(lvl.name)}</div>
            <div class="post-subline">${lvl.options?.length ? escapeHtml(lvl.options.join(', ')) : 'Auto from posts'}</div>
          </div>
          ${
            lvl.id !== 'subject'
              ? `<button type="button" class="btn btn-danger btn-xs" data-remove-filter-lvl="${idx}">Remove</button>`
              : `<span class="pill-badge pill-batch">Core</span>`
          }
        </div>
      `
      )
      .join('');

    fltListEl.querySelectorAll('[data-remove-filter-lvl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const next = levels.filter((_, i) => i !== Number(btn.dataset.removeFilterLvl));
        setLoading(true);
        try {
          await saveAppConfigFields({ search_filter_levels: next });
          renderAdminResourcesPanel();
          await loadSearchCatalog();
          showToast('Sorting filter level removed.', 'info');
        } catch (err) {
          showToast(err.message || 'Could not remove filter level.', 'error');
        } finally {
          setLoading(false);
        }
      });
    });
  }
}

async function fetchAdminProfiles() {
  if (!supabase) return;
  setLoading(true);
  try {
    const [profilesRes, tasksRes, completionsRes] = await Promise.all([
      supabase
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false }),
      supabase
        .from('cr_tasks')
        .select('*')
        .eq('is_archived', false)
        .order('created_at', { ascending: false }),
      supabase
        .from('task_completions')
        .select('*'),
      loadAppConfigCache(true)
    ]);

    if (profilesRes.error) throw profilesRes.error;
    if (tasksRes.error) throw tasksRes.error;
    if (completionsRes.error) throw completionsRes.error;

    const semEl = document.getElementById('active-semester-label');
    if (semEl) semEl.textContent = getActiveSemesterLabel();

    cachedProfiles = profilesRes.data || [];
    cachedCrTasks = tasksRes.data || [];
    cachedTaskCompletions = completionsRes.data || [];

    renderCustomRoleCard();
    renderAdminList();
    await refreshPendingApprovalBadge();
  } catch (err) {
    showToast(err.message || 'Failed to load admin panel data.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== CR TRACKERS LIST & STATUS DASHBOARD ==================== */

function getTargetStudentsForTask(task) {
  const targetBatchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  return cachedProfiles
    .filter((p) => {
      if (!p.is_approved) return false;
      if (targetBatchCode === 'ALL') return true;
      const studentBatchCode = p.batch || appState.batchesById[p.batch_id] || '';
      return studentBatchCode === targetBatchCode || (task.batch_id && p.batch_id === task.batch_id);
    })
    .sort((a, b) => {
      const rollCmp = String(a.roll_no || '').localeCompare(String(b.roll_no || ''), undefined, {
        numeric: true,
        sensitivity: 'base'
      });
      if (rollCmp !== 0) return rollCmp;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''));
    });
}

function renderAdminTrackersList(listEl) {
  const filteredTasks = cachedCrTasks.filter((task) => {
    const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
    if (adminBatchFilter !== 'ALL' && batchCode !== adminBatchFilter && batchCode !== 'ALL') {
      return false;
    }
    return true;
  });

  if (!filteredTasks.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No Trackers yet</div>
        <p>Click "+ New Tracker" above to track Feedback forms, Defaulter undertakings, or Submissions.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filteredTasks
    .map((task) => {
      const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
      const targetStudents = getTargetStudentsForTask(task);
      const targetIds = new Set(targetStudents.map((s) => s.id));
      const completedCount = cachedTaskCompletions.filter(
        (c) => c.task_id === task.id && targetIds.has(c.user_id)
      ).length;
      const totalCount = targetStudents.length;
      const canDelete = appState.profile?.role === 'CR' || task.created_by === appState.profile?.id;

      return `
        <article class="tracker-admin-card" data-open-tracker="${task.id}">
          <div class="admin-user-top">
            <div>
              <div class="post-author-line">
                <strong>${escapeHtml(task.title)}</strong>
                <span class="pill-badge pill-cat-${escapeHtml(task.category)}">${escapeHtml(task.category)}</span>
                <span class="pill-badge pill-batch">${escapeHtml(batchCode)}</span>
              </div>
              <div class="post-subline" style="margin-top: 4px;">
                ${completedCount} / ${totalCount} Completed
                ${task.deadline_at ? ` · ${escapeHtml(formatCountdown(task.deadline_at))}` : ''}
              </div>
            </div>
            ${
              canDelete
                ? `<button type="button" class="btn btn-danger btn-xs" data-delete-tracker="${task.id}">Delete</button>`
                : ''
            }
          </div>
        </article>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-open-tracker]').forEach((card) => {
    card.addEventListener('click', (event) => {
      if (event.target.closest('[data-delete-tracker]')) return;
      const taskId = String(card.dataset.openTracker || '');
      const task = cachedCrTasks.find((t) => String(t.id) === taskId);
      if (task) openTrackerDashboard(task);
    });
  });

  listEl.querySelectorAll('[data-delete-tracker]').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const taskId = String(btn.dataset.deleteTracker || '');
      if (!window.confirm('Delete this Tracker and all completion logs?')) return;
      setLoading(true);
      try {
        const { error } = await supabase.from('cr_tasks').delete().eq('id', taskId);
        if (error) throw error;
        showToast('Tracker deleted.', 'success');
        await fetchAdminProfiles();
        await loadHomeFeed();
      } catch (err) {
        showToast(err.message || 'Could not delete tracker.', 'error');
      } finally {
        setLoading(false);
      }
    });
  });
}

async function handleCreateTrackerSubmit(event) {
  event.preventDefault();
  if (!supabase || !isAuthorityRole(appState.profile?.role)) return;

  const title = document.getElementById('tracker-title').value.trim();
  const category = document.getElementById('tracker-category').value;
  const batchCode = document.getElementById('tracker-batch').value;
  const batchId = appState.batchesByCode[batchCode];
  const rawFormUrl = document.getElementById('tracker-form-url').value.trim();
  const formUrl = rawFormUrl ? sanitizeExternalUrl(rawFormUrl) : null;
  const rawDeadline = document.getElementById('tracker-deadline-at').value;
  const deadlineAt = rawDeadline ? new Date(rawDeadline).toISOString() : null;

  if (rawFormUrl && !formUrl) {
    showToast('Form Link must start with https:// or http://.', 'error');
    return;
  }

  setLoading(true);
  try {
    const { error } = await supabase.from('cr_tasks').insert({
      created_by: appState.profile.id,
      title,
      category,
      form_url: formUrl,
      target_batch: batchCode || 'ALL',
      deadline_at: deadlineAt,
      semester: getActiveSemesterLabel(),
      is_archived: false
    });
    if (error) {
      console.error('CR task insert error:', error.message, error.details);
      throw error;
    }

    document.getElementById('form-create-tracker')?.reset();
    document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
    showToast('Tracker created!', 'success');
    await fetchAdminProfiles();
    await loadHomeFeed();
  } catch (err) {
    showToast(err.message || 'Could not create tracker.', 'error');
  } finally {
    setLoading(false);
  }
}

function buildTrackerDashboardData(task) {
  const targetStudents = getTargetStudentsForTask(task);
  const completionByUser = new Map();
  cachedTaskCompletions
    .filter((c) => c.task_id === task.id)
    .forEach((c) => {
      completionByUser.set(c.user_id, c.completed_at);
    });

  const pending = [];
  const completed = [];

  targetStudents.forEach((student) => {
    const completedAt = completionByUser.get(student.id) || null;
    const entry = {
      ...student,
      batchCode: student.batches?.batch_code || appState.batchesById[student.batch_id] || '—',
      completedAt
    };
    if (completedAt) {
      completed.push(entry);
    } else {
      pending.push(entry);
    }
  });

  return { targetStudents, pending, completed };
}

function renderTrackerDashboard() {
  if (!activeDashboardTask) return;
  const task = activeDashboardTask;
  const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  const { targetStudents, pending, completed } = buildTrackerDashboardData(task);

  const titleEl = document.getElementById('tracker-dash-title');
  const metaEl = document.getElementById('tracker-dash-meta');
  const progressEl = document.getElementById('tracker-dash-progress');
  const listEl = document.getElementById('tracker-dash-list');

  if (titleEl) titleEl.textContent = task.title;
  if (metaEl) {
    metaEl.textContent = `${task.category} · Batch ${batchCode}${task.deadline_at ? ` · ${formatCountdown(task.deadline_at)}` : ''}`;
  }

  const total = targetStudents.length;
  const doneCount = completed.length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  if (progressEl) {
    progressEl.innerHTML = `
      <div class="tracker-progress-head">
        <span>${doneCount} / ${total} Completed</span>
        <span>${pct}%</span>
      </div>
      <div class="tracker-progress-track">
        <div class="tracker-progress-bar" style="width: ${pct}%;"></div>
      </div>
    `;
  }

  document.querySelectorAll('#tracker-dash-tabs [data-dash-tab]').forEach((btn) => {
    const isPendingBtn = btn.dataset.dashTab === 'pending';
    btn.textContent = isPendingBtn ? `Pending (${pending.length})` : `Completed (${completed.length})`;
    btn.classList.toggle('active', btn.dataset.dashTab === dashboardTabMode);
  });

  const activeRows = dashboardTabMode === 'pending' ? pending : completed;
  if (!listEl) return;

  if (!activeRows.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">${dashboardTabMode === 'pending' ? 'All students completed!' : 'No completions yet'}</div>
        <p>${dashboardTabMode === 'pending' ? 'Zero pending students remaining.' : 'Completions will appear here as students mark Done.'}</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = activeRows
    .map(
      (s) => `
      <div class="admin-user-card">
        <div class="admin-user-top" style="margin-bottom: 0;">
          <div>
            <div class="post-author-line">
              <strong>Roll ${escapeHtml(s.roll_no)} · ${escapeHtml(s.full_name)}</strong>
              <span class="pill-badge pill-batch">${escapeHtml(s.batchCode)}</span>
            </div>
            <div class="post-subline">${escapeHtml(s.email)}</div>
          </div>
          <span class="status-pill ${s.completedAt ? 'status-resolved' : 'status-open'}">
            ${s.completedAt ? escapeHtml(formatTimeAgo(s.completedAt)) : 'Pending'}
          </span>
        </div>
      </div>
    `
    )
    .join('');
}

async function openTrackerDashboard(task) {
  activeDashboardTask = task;
  dashboardTabMode = 'pending';
  openModal('modal-tracker-dashboard');

  setLoading(true);
  try {
    const { data, error } = await supabase
      .from('task_completions')
      .select('*')
      .eq('task_id', task.id);
    if (error) throw error;

    cachedTaskCompletions = [
      ...cachedTaskCompletions.filter((c) => c.task_id !== task.id),
      ...(data || [])
    ];
    renderTrackerDashboard();
  } catch (err) {
    showToast(err.message || 'Could not load tracker status.', 'error');
  } finally {
    setLoading(false);
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

async function handleCopyPendingWhatsApp() {
  if (!activeDashboardTask) return;
  const task = activeDashboardTask;
  const batchCode = task.target_batch || appState.batchesById[task.batch_id] || 'ALL';
  const { targetStudents, pending } = buildTrackerDashboardData(task);

  let text = '';
  if (!pending.length) {
    text = `*${task.title} (${batchCode})*\nAll ${targetStudents.length} students have completed this task!`;
  } else {
    const lines = pending.map((s, idx) => `${idx + 1}. Roll ${s.roll_no} - ${s.full_name} (${s.batchCode})`);
    text = `*${task.title} — Pending List (${batchCode})*\nPending: ${pending.length}/${targetStudents.length}\n\n${lines.join('\n')}`;
  }

  try {
    await copyTextToClipboard(text);
    showToast(`Copied ${pending.length} pending student(s) for WhatsApp!`, 'success');
  } catch {
    showToast('Unable to access clipboard.', 'error');
  }
}

async function setApprovalStatus(userId, approved) {
  setLoading(true);
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ is_approved: approved })
      .eq('id', userId);

    if (error) throw error;
    showToast(approved ? 'Student approved!' : 'Student access revoked.', 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to update approval status.', 'error');
  } finally {
    setLoading(false);
  }
}

async function rejectPendingUser(userId) {
  if (!window.confirm('Reject and remove this pending onboarding request?')) return;
  setLoading(true);
  try {
    const { error } = await supabase.from('profiles').delete().eq('id', userId);
    if (error) throw error;
    showToast('Pending request removed.', 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to reject student.', 'error');
  } finally {
    setLoading(false);
  }
}

async function updateUserRole(userId, newRole, prevRole = '') {
  setLoading(true);
  try {
    let exRoleLabel = null;
    if (newRole === 'student') {
      if (prevRole === 'BR') exRoleLabel = 'Ex-BR';
      else if (prevRole === 'ACR') exRoleLabel = 'Ex-ACR';
    }

    let res = await supabase
      .from('profiles')
      .update({ role: newRole, ex_role_label: exRoleLabel })
      .eq('id', userId);

    if (res.error && String(res.error.message || '').includes('ex_role_label')) {
      res = await supabase.from('profiles').update({ role: newRole }).eq('id', userId);
    }
    if (res.error) throw res.error;
    await loadProfilesCache(true);
    showToast(`Role updated to ${newRole}${exRoleLabel ? ` (${exRoleLabel})` : ''}.`, 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to update role.', 'error');
  } finally {
    setLoading(false);
  }
}

async function toggleUserBlacklist(userId, shouldBlock) {
  setLoading(true);
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ is_blocked: shouldBlock })
      .eq('id', userId);
    if (error) throw error;
    await loadProfilesCache(true);
    showToast(shouldBlock ? 'Student blacklisted from commenting.' : 'Student unblocked.', shouldBlock ? 'info' : 'success');
    await fetchAdminProfiles();
  } catch (err) {
    showToast(err.message || 'Failed to update comment block.', 'error');
  } finally {
    setLoading(false);
  }
}

async function switchGlobalActiveSemester(nextLabel) {
  const clean = String(nextLabel || '').trim();
  if (!clean) return;
  const list = getAvailableSemesters();
  const nextList = Array.from(new Set([clean, ...list]));
  await saveAppConfigFields({ active_semester: clean, semesters: nextList, semesters_list: nextList });
  setActiveSemesterLabel(clean);
  appState.viewingSemester = null;
  renderAdminSemesterPanel();
  await Promise.all([loadHomeFeed(), loadReelsFeed(), loadInboxTab(), loadSearchCatalog(), loadTimetable(), refreshAttendanceData()]);
}

function suggestNextSemesterLabel(current) {
  const match = String(current || 'SY-Sem4').match(/^(.*?)(\d+)$/);
  if (match) {
    return `${match[1]}${Number(match[2]) + 1}`;
  }
  return 'New-Sem';
}

async function handleArchiveCurrentSemester() {
  if (!supabase || appState.profile?.role !== 'CR') return;

  const currentSemester = getActiveSemesterLabel();
  const confirmed = window.confirm(
    `Bulk archive all active posts, reels, and trackers under "${currentSemester}"?\n\nThey will remain in Supabase for Search / archive browsing.`
  );
  if (!confirmed) return;

  setLoading(true);
  try {
    const [postsUpd, tasksUpd, reelsUpd] = await Promise.all([
      supabase.from('posts').update({ is_archived: true }).eq('is_archived', false),
      supabase.from('cr_tasks').update({ is_archived: true }).eq('is_archived', false),
      supabase.from('reels').update({ is_archived: true }).eq('is_archived', false)
    ]);

    if (postsUpd.error) throw postsUpd.error;
    if (tasksUpd.error) throw tasksUpd.error;
    if (reelsUpd.error && !String(reelsUpd.error.message || '').includes('is_archived')) {
      throw reelsUpd.error;
    }

    showToast(`Archived items from ${currentSemester}.`, 'success');
    await Promise.all([fetchAdminProfiles(), loadHomeFeed(), loadReelsFeed(), loadSearchCatalog()]);
  } catch (err) {
    console.error('Archive semester error:', err.message, err.details);
    showToast(err.message || 'Could not archive semester.', 'error');
  } finally {
    setLoading(false);
  }
}

export async function openAdminModal(initialTab = 'pending') {
  if (!isLevel3Unlocked()) {
    showToast('Unlock Kakṣānāyakaḥ first.', 'error');
    return;
  }

  adminTabMode = initialTab || 'pending';
  document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
  document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.adminTab === adminTabMode);
  });

  openModal('modal-admin');
  await fetchAdminProfiles();
}

/* ==================== TIMETABLE MODAL (CR ONLY) ==================== */

export function openTimetableModal(existingSlot = null, defaultBatch = 'B1', defaultDay = 'Monday') {
  if (!isLevel2Unlocked() || appState.profile?.role !== 'CR') {
    showToast('Unlock CR mode to edit the timetable.', 'error');
    return;
  }

  const form = document.getElementById('form-timetable');
  form?.reset();

  const editIdEl = document.getElementById('tt-edit-id');
  const titleEl = document.getElementById('modal-tt-title');

  if (existingSlot) {
    editIdEl.value = String(existingSlot.id);
    if (titleEl) titleEl.textContent = 'Edit Timetable Slot';
    document.getElementById('tt-batch').value = appState.batchesById[existingSlot.batch_id] || defaultBatch;
    document.getElementById('tt-day').value = existingSlot.day_of_week || defaultDay;
    document.getElementById('tt-time').value = existingSlot.time_slot || '';
    document.getElementById('tt-end-time').value = existingSlot.end_time ? String(existingSlot.end_time).slice(0, 5) : '';
    document.getElementById('tt-subject').value = existingSlot.subject || '';
    document.getElementById('tt-room').value = existingSlot.room_no || '';
  } else {
    editIdEl.value = '';
    if (titleEl) titleEl.textContent = 'Add Timetable Slot';
    document.getElementById('tt-batch').value = defaultBatch;
    document.getElementById('tt-day').value = defaultDay;
    document.getElementById('tt-end-time').value = '';
  }

  openModal('modal-timetable');
}

async function handleTimetableSubmit(event) {
  event.preventDefault();
  if (!supabase || appState.profile?.role !== 'CR') return;

  const editId = document.getElementById('tt-edit-id').value;
  const batchCode = document.getElementById('tt-batch').value;
  const batchId = appState.batchesByCode[batchCode];
  const dayOfWeek = document.getElementById('tt-day').value;
  const timeSlot = document.getElementById('tt-time').value.trim();
  const subject = document.getElementById('tt-subject').value.trim();
  const roomNo = document.getElementById('tt-room').value.trim();

  setLoading(true);
  try {
    let payload = {
      batch_id: batchId,
      day_of_week: dayOfWeek,
      time_slot: timeSlot,
      subject,
      room_no: roomNo,
      semester: getActiveSemesterLabel()
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = editId
        ? await supabase.from('timetable').update(payload).eq('id', Number(editId))
        : await supabase.from('timetable').insert(payload);
      if (!res.error) break;
      if (String(res.error.message || '').includes('semester') && Object.prototype.hasOwnProperty.call(payload, 'semester')) {
        delete payload.semester;
        continue;
      }
      throw res.error;
    }

    showToast(editId ? 'Timetable slot updated.' : 'Timetable slot added.', 'success');
    closeModal('modal-timetable');
    await loadTimetable();
  } catch (err) {
    showToast(err.message || 'Could not save timetable slot.', 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== MODULE INIT ==================== */

export function initAdminModule() {
  document.querySelectorAll('#create-type-tabs [data-create-type]').forEach((btn) => {
    btn.addEventListener('click', () => setCreateTypeUI(btn.dataset.createType));
  });

  document.getElementById('form-create-content')?.addEventListener('submit', handleCreateSubmit);
  document.getElementById('form-story-create')?.addEventListener('submit', handleStoryCreateSubmit);
  document.getElementById('form-reel-create')?.addEventListener('submit', handleReelCreateSubmit);
  document.getElementById('form-live-update')?.addEventListener('submit', handleLiveUpdateSubmit);
  document.getElementById('form-timetable')?.addEventListener('submit', handleTimetableSubmit);
  document.getElementById('form-create-tracker')?.addEventListener('submit', handleCreateTrackerSubmit);

  document.getElementById('btn-reels-create')?.addEventListener('click', () => openReelCreateModal());
  document.getElementById('btn-search-edit-filters')?.addEventListener('click', () => openAdminModal('resources'));

  document.querySelectorAll('#reel-create-type-tabs [data-reel-kind]').forEach((btn) => {
    btn.addEventListener('click', () => setReelModalTypeUI(btn.dataset.reelKind));
  });

  document.getElementById('btn-add-reel-cta')?.addEventListener('click', () => {
    const current = collectReelCtaInputs();
    if (current.length >= 4) {
      showToast('Maximum 4 CTA buttons per Club Ad.', 'info');
      return;
    }
    current.push({ label: '', url: '' });
    renderReelCtaInputs(current);
  });

  document.getElementById('btn-assign-custom-role')?.addEventListener('click', async () => {
    if (!isLevel3Unlocked()) return;
    const enabled = Boolean(document.getElementById('custom-role-enabled-toggle')?.checked);
    const shortCode = (document.getElementById('custom-role-short-code')?.value || '').trim() || 'REP';
    const fullTitle = (document.getElementById('custom-role-full-title')?.value || '').trim() || shortCode;
    const selectedId = document.getElementById('custom-role-user-select')?.value || null;
    const publicIdentity = Boolean(document.getElementById('custom-role-public-toggle')?.checked);

    setLoading(true);
    try {
      await saveAppConfigFields({
        custom_role_enabled: enabled,
        custom_role_short_code: shortCode,
        custom_role_full_title: fullTitle,
        custom_role_label: shortCode,
        custom_role_user_id: selectedId,
        custom_role_public_identity: publicIdentity
      });
      showToast('Custom 4th Post settings saved!', 'success');
      await fetchAdminProfiles();
    } catch (err) {
      showToast(err.message || 'Could not save custom authority.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-clear-custom-role')?.addEventListener('click', async () => {
    if (!isLevel3Unlocked()) return;
    setLoading(true);
    try {
      await saveAppConfigFields({
        custom_role_enabled: false,
        custom_role_user_id: null
      });
      showToast('Custom 4th Post cleared and hidden.', 'info');
      await fetchAdminProfiles();
    } catch (err) {
      showToast(err.message || 'Could not clear custom authority.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-semester-rename')?.addEventListener('submit', handleSemesterRenameSubmit);
  document.getElementById('form-semester-delete')?.addEventListener('submit', handleSemesterDeleteSubmit);

  document.getElementById('btn-create-semester')?.addEventListener('click', async () => {
    if (!isLevel3Unlocked()) return;
    const raw = document.getElementById('admin-new-semester-input')?.value.trim();
    const label = raw || suggestNextSemesterLabel(getActiveSemesterLabel());
    setLoading(true);
    try {
      await switchGlobalActiveSemester(label);
      const inp = document.getElementById('admin-new-semester-input');
      if (inp) inp.value = '';
      showToast(`Created & switched active semester to ${label}!`, 'success');
    } catch (err) {
      showToast(err.message || 'Could not create semester.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-update-tier-passwords')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const tier = Number(document.getElementById('admin-pass-tier-select')?.value || 2);
    const newPass = document.getElementById('admin-pass-new-input')?.value || '';
    if (newPass.length < 4) {
      showToast('Password must be at least 4 characters.', 'error');
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.rpc('update_tier_password', {
        p_tier: tier,
        p_new_password: newPass
      });
      if (error) throw error;
      document.getElementById('admin-pass-new-input').value = '';
      showToast(`Level ${tier} password updated!`, 'success');
    } catch (err) {
      showToast(err.message || 'Could not update tier password.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-add-sem-doc')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const title = document.getElementById('sem-doc-title')?.value.trim() || '';
    const url = sanitizeExternalUrl(document.getElementById('sem-doc-url')?.value.trim() || '');
    if (!title || !url) {
      showToast('Enter a valid file title and Google Drive URL.', 'error');
      return;
    }

    const activeSem = getActiveSemesterLabel();
    const docsMap =
      appState.appConfig?.semester_documents && typeof appState.appConfig.semester_documents === 'object'
        ? appState.appConfig.semester_documents
        : {};
    const currentList = Array.isArray(docsMap[activeSem]) ? docsMap[activeSem] : [];
    const nextMap = {
      ...docsMap,
      [activeSem]: [...currentList, { id: String(Date.now()), title, url }]
    };

    setLoading(true);
    try {
      await saveAppConfigFields({ semester_documents: nextMap });
      document.getElementById('form-add-sem-doc')?.reset();
      renderAdminResourcesPanel();
      showToast(`Added Drive file to ${activeSem}!`, 'success');
    } catch (err) {
      showToast(err.message || 'Could not add semester file.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-add-faculty')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const name = document.getElementById('faculty-name')?.value.trim() || '';
    const subject = document.getElementById('faculty-subject')?.value.trim() || '';
    const mobile = document.getElementById('faculty-mobile')?.value.trim() || '';
    const email = document.getElementById('faculty-email')?.value.trim() || '';
    if (!name || !subject) return;

    const current = Array.isArray(appState.appConfig?.faculty_directory) ? appState.appConfig.faculty_directory : [];
    const next = [...current, { id: String(Date.now()), name, subject, mobile, email }];
    setLoading(true);
    try {
      await saveAppConfigFields({ faculty_directory: next });
      document.getElementById('form-add-faculty')?.reset();
      renderAdminResourcesPanel();
      showToast('Faculty added to directory!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not add faculty.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-add-format-link')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const title = document.getElementById('format-title')?.value.trim() || '';
    const category = document.getElementById('format-category')?.value.trim() || 'Format';
    const url = sanitizeExternalUrl(document.getElementById('format-url')?.value.trim() || '');
    if (!title || !url) {
      showToast('Enter a valid format title and Drive URL.', 'error');
      return;
    }

    const current = Array.isArray(appState.appConfig?.format_links) ? appState.appConfig.format_links : [];
    const next = [...current, { id: String(Date.now()), title, category, url }];
    setLoading(true);
    try {
      await saveAppConfigFields({ format_links: next });
      document.getElementById('form-add-format-link')?.reset();
      renderAdminResourcesPanel();
      showToast('Compulsory Format link added!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not add format link.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-add-study-note')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const title = document.getElementById('note-title')?.value.trim() || '';
    const subject = document.getElementById('note-subject')?.value.trim() || 'Study Material';
    const url = sanitizeExternalUrl(document.getElementById('note-url')?.value.trim() || '');
    if (!title || !url) {
      showToast('Enter a valid note title and Drive URL.', 'error');
      return;
    }

    const current = Array.isArray(appState.appConfig?.study_notes_links) ? appState.appConfig.study_notes_links : [];
    const next = [...current, { id: String(Date.now()), title, subject, url }];
    setLoading(true);
    try {
      await saveAppConfigFields({ study_notes_links: next });
      document.getElementById('form-add-study-note')?.reset();
      renderAdminResourcesPanel();
      showToast('Study note added!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not add study note.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('form-add-search-filter')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isLevel3Unlocked()) return;
    const name = document.getElementById('filter-level-name')?.value.trim() || '';
    const rawOpts = document.getElementById('filter-level-options')?.value || '';
    const options = rawOpts
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name || !options.length) return;

    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const current = Array.isArray(appState.appConfig?.search_filter_levels) && appState.appConfig.search_filter_levels.length
      ? [...appState.appConfig.search_filter_levels]
      : [...DEFAULT_SEARCH_FILTER_LEVELS];
    const existingIdx = current.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
    if (existingIdx >= 0) {
      current[existingIdx] = { ...current[existingIdx], options };
    } else {
      current.push({ id: key, name, key, options });
    }

    setLoading(true);
    try {
      await saveAppConfigFields({ search_filter_levels: current });
      document.getElementById('form-add-search-filter')?.reset();
      renderAdminResourcesPanel();
      await loadSearchCatalog();
      showToast('Search filter level saved!', 'success');
    } catch (err) {
      showToast(err.message || 'Could not save search filter level.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-open-create-tracker')?.addEventListener('click', () => {
    document.getElementById('tracker-create-form-wrap')?.classList.toggle('hidden');
  });

  document.getElementById('btn-cancel-create-tracker')?.addEventListener('click', () => {
    document.getElementById('form-create-tracker')?.reset();
    document.getElementById('tracker-create-form-wrap')?.classList.add('hidden');
  });

  document.getElementById('btn-add-post-slide')?.addEventListener('click', () => {
    const current = collectExtraSlidesInputs();
    if (current.length >= 9) {
      showToast('Maximum 10 slides allowed per carousel post.', 'info');
      return;
    }
    current.push({ title: '', instructions: '' });
    renderExtraSlidesInputs(current);
  });

  document.getElementById('btn-copy-pending-wa')?.addEventListener('click', handleCopyPendingWhatsApp);
  document.getElementById('btn-archive-semester')?.addEventListener('click', handleArchiveCurrentSemester);

  const shareFileInput = document.getElementById('create-share-file-input');
  document.getElementById('btn-create-attach-file')?.addEventListener('click', () => {
    shareFileInput?.click();
  });
  document.getElementById('btn-kg-select-computer')?.addEventListener('click', () => {
    shareFileInput?.click();
  });
  shareFileInput?.addEventListener('change', async (event) => {
    const file = event.target?.files?.[0];
    if (file) {
      await handleShareFileUploadToForm(file, { fillTitleIfEmpty: true });
    }
  });

  const dropzone = document.getElementById('kg-create-dropzone');
  if (dropzone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (event) => {
        event.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (event) => {
        event.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', async (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (file) {
        await handleShareFileUploadToForm(file, { fillTitleIfEmpty: true });
      }
    });
  }

  const reelPosterInput = document.getElementById('reel-poster-file-input');
  document.getElementById('btn-reel-upload-poster')?.addEventListener('click', () => {
    reelPosterInput?.click();
  });
  reelPosterInput?.addEventListener('change', async (event) => {
    const file = event.target?.files?.[0];
    if (file) {
      await handleReelPosterFileUpload(file);
    }
  });

  document.getElementById('admin-attendance-lock-toggle')?.addEventListener('change', async (event) => {
    if (!isLevel3Unlocked()) return;
    const locked = Boolean(event.target.checked);
    setLoading(true);
    try {
      await saveAppConfigFields({ attendance_locked_by_cr: locked });
      showToast(
        locked ? 'Nāyakāḥ Upasthitiḥ access locked.' : 'Nāyakāḥ Upasthitiḥ access enabled.',
        locked ? 'info' : 'success'
      );
    } catch (err) {
      showToast(err.message || 'Could not update Upasthiti lock.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.querySelectorAll('#tracker-dash-tabs [data-dash-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dashboardTabMode = btn.dataset.dashTab;
      renderTrackerDashboard();
    });
  });

  document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminTabMode = btn.dataset.adminTab;
      document.querySelectorAll('#admin-view-tabs [data-admin-tab]').forEach((el) => {
        el.classList.toggle('active', el.dataset.adminTab === adminTabMode);
      });
      renderAdminList();
    });
  });

  document.querySelectorAll('#admin-batch-filter [data-admin-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminBatchFilter = btn.dataset.adminBatch;
      document.querySelectorAll('#admin-batch-filter [data-admin-batch]').forEach((el) => {
        el.classList.toggle('active', el.dataset.adminBatch === adminBatchFilter);
      });
      renderAdminList();
    });
  });
}
