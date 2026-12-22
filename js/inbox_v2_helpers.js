/**
 * Kakshagram v2 Inbox Helpers
 * - 24h Nāyakāḥ Notes Strip (hides entire row if none active; hides Your note for Level 1)
 * - Instagram-style Note Popup (104px DP, English role label, music embed, Send message w/ quote)
 * - 2-Way Semester-Scoped DMs (flat borderless rows, rounded pill composer, Open/Resolved toggle)
 */

import {
  appState,
  closeModal,
  escapeHtml,
  formatTimeAgo,
  getAuthorAvatarUrl,
  getEnglishRoleLabel,
  getInitials,
  getViewingSemesterLabel,
  isAuthorityRole,
  isLevel2Unlocked,
  openModal,
  sanitizeAvatarUrl,
  setLoading,
  showToast,
  supabase
} from './config.js';
import {
  parseMusicMeta,
  refreshUnreadBadges,
  renderMusicEmbedCardHtml
} from './v2_features.js';

let activeDmPeer = null;
let activeDmThread = null;
let pendingQuotedNoteText = '';
let cachedNotes = [];
let notesBound = false;

function getEnglishRoleSingle(profile) {
  if (!profile) return '';
  const batchCode = appState.batchesById[profile.batch_id] || profile.batch_code || '';
  if (profile.role === 'CR') return 'CR • Class Representative';
  if (profile.role === 'ACR') return 'ACR • Assistant Class Representative';
  if (profile.role === 'BR') return `BR • Batch Representative${batchCode ? ` (${batchCode})` : ''}`;
  return batchCode ? `Student · ${batchCode}` : 'Student';
}

function getPeerAvatar(profile) {
  if (!profile) return '';
  if (isAuthorityRole(profile.role)) {
    return sanitizeAvatarUrl(profile.authority_avatar_url) || sanitizeAvatarUrl(profile.avatar_url);
  }
  return sanitizeAvatarUrl(profile.avatar_url);
}

/* ==================== 24H NĀYAKĀḤ NOTES ==================== */

function bindNoteCreateForm() {
  if (notesBound) return;
  notesBound = true;

  document.getElementById('form-note-create')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile || !isLevel2Unlocked()) return;
    const body = (document.getElementById('note-body-input')?.value || '').trim().slice(0, 60);
    if (!body) return;
    const editId = document.getElementById('note-edit-id')?.value || '';
    const musicUrl = (document.getElementById('note-music-url')?.value || '').trim();
    const musicMeta = musicUrl
      ? parseMusicMeta(
          musicUrl,
          document.getElementById('note-music-title')?.value || '',
          document.getElementById('note-music-artist')?.value || '',
          0
        )
      : null;

    setLoading(true);
    try {
      const payload = {
        author_id: appState.profile.id,
        body,
        music_meta: musicMeta,
        semester: getViewingSemesterLabel(),
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      };
      const res = editId
        ? await supabase.from('user_notes').update(payload).eq('id', Number(editId))
        : await supabase.from('user_notes').insert(payload);
      if (res.error) throw res.error;
      closeModal('modal-note-create');
      showToast(editId ? 'Note updated!' : 'Note shared for 24h!', 'success');
      const bar = document.getElementById('inbox-instants-bar');
      const sec = document.getElementById('inbox-notes-section');
      await openInboxNotesV2(bar, sec, true);
    } catch (err) {
      showToast(err.message || 'Could not save note.', 'error');
    } finally {
      setLoading(false);
    }
  });

  document.getElementById('btn-note-delete')?.addEventListener('click', async () => {
    const editId = document.getElementById('note-edit-id')?.value || '';
    if (!editId || !supabase) return;
    setLoading(true);
    try {
      const { error } = await supabase.from('user_notes').delete().eq('id', Number(editId));
      if (error) throw error;
      closeModal('modal-note-create');
      showToast('Note deleted.', 'info');
      const bar = document.getElementById('inbox-instants-bar');
      const sec = document.getElementById('inbox-notes-section');
      await openInboxNotesV2(bar, sec, true);
    } catch (err) {
      showToast(err.message || 'Could not delete note.', 'error');
    } finally {
      setLoading(false);
    }
  });
}

function openNoteCreateModal(existing = null) {
  bindNoteCreateForm();
  document.getElementById('form-note-create')?.reset();
  const editEl = document.getElementById('note-edit-id');
  const delBtn = document.getElementById('btn-note-delete');
  const titleEl = document.getElementById('note-create-title');

  if (existing) {
    if (editEl) editEl.value = String(existing.id);
    if (titleEl) titleEl.textContent = 'Edit Note';
    if (delBtn) delBtn.classList.remove('hidden');
    document.getElementById('note-body-input').value = existing.body || '';
    document.getElementById('note-music-url').value = existing.music_meta?.url || '';
    document.getElementById('note-music-title').value = existing.music_meta?.title || '';
    document.getElementById('note-music-artist').value = existing.music_meta?.artist || '';
  } else {
    if (editEl) editEl.value = '';
    if (titleEl) titleEl.textContent = 'Share a Note';
    if (delBtn) delBtn.classList.add('hidden');
  }
  openModal('modal-note-create');
}

function openNotePopup(note) {
  const bodyEl = document.getElementById('note-popup-body');
  if (!bodyEl || !note) return;
  const author = appState.profilesById[note.author_id] || note.author || null;
  const name = author?.full_name || 'Representative';
  const roleLabel = getEnglishRoleSingle(author);
  const avatar = getPeerAvatar(author);
  const isOwn = note.author_id === appState.profile?.id;
  const musicHtml = note.music_meta ? renderMusicEmbedCardHtml(note.music_meta) : '';

  bodyEl.innerHTML = `
    <div class="ig-note-popup-avatar">
      ${avatar ? `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(name)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(name))}
    </div>
    <strong style="font-size:16px;display:block;">${escapeHtml(name)}</strong>
    <span class="muted-text" style="font-size:12px;display:block;margin-bottom:12px;">${escapeHtml(roleLabel)}</span>
    <div class="card-box" style="margin-bottom:12px;font-size:14.5px;font-weight:500;">${escapeHtml(note.body)}</div>
    ${musicHtml}
    <div class="stack-actions" style="margin-top:12px;">
      ${
        isOwn
          ? `<button type="button" id="btn-note-pop-edit" class="btn btn-primary btn-sm btn-full">Edit / Delete Note</button>`
          : `<button type="button" id="btn-note-pop-dm" class="btn btn-primary btn-sm btn-full">Send message</button>`
      }
      <button type="button" class="btn btn-ghost btn-xs" data-close-modal="modal-note-popup">Close</button>
    </div>
  `;

  bodyEl.querySelector('[data-close-modal="modal-note-popup"]')?.addEventListener('click', () => closeModal('modal-note-popup'));
  document.getElementById('btn-note-pop-edit')?.addEventListener('click', () => {
    closeModal('modal-note-popup');
    openNoteCreateModal(note);
  });
  document.getElementById('btn-note-pop-dm')?.addEventListener('click', async () => {
    closeModal('modal-note-popup');
    if (author) {
      pendingQuotedNoteText = note.body || '';
      await openDmThreadWithPeer(author);
    }
  });

  openModal('modal-note-popup');
}

export async function openInboxNotesV2(barEl, sectionEl, canPostNote) {
  if (!barEl || !sectionEl) return;
  bindNoteCreateForm();

  try {
    const { data, error } = await supabase
      .from('user_notes')
      .select('*')
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(20);
    cachedNotes = error ? [] : (data || []);
  } catch {
    cachedNotes = [];
  }

  // Hide entire row cleanly when NO notes are active AND user cannot post a note
  if (!cachedNotes.length && !canPostNote) {
    sectionEl.classList.add('hidden');
    barEl.innerHTML = '';
    return;
  }

  sectionEl.classList.remove('hidden');
  const myNote = cachedNotes.find((n) => n.author_id === appState.profile?.id);
  const myAvatar = getAuthorAvatarUrl(appState.profile);

  const ownTileHtml = canPostNote
    ? `<button type="button" id="btn-your-note-v2" class="ig-note-v2" role="listitem">
        <div class="ig-note-v2-bubble">${escapeHtml(myNote ? myNote.body : 'Share a note...')}</div>
        <div class="ig-note-v2-avatar">
          ${myAvatar ? `<img src="${escapeHtml(myAvatar)}" alt="Your note" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(appState.profile?.full_name || 'You'))}
        </div>
        <span class="ig-note-v2-name">Your note</span>
      </button>`
    : '';

  const othersHtml = cachedNotes
    .filter((n) => !canPostNote || n.author_id !== appState.profile?.id)
    .map((n) => {
      const p = appState.profilesById[n.author_id] || null;
      const name = p?.full_name || 'Nāyakaḥ';
      const av = getPeerAvatar(p);
      return `
        <button type="button" class="ig-note-v2" data-open-note-id="${n.id}" role="listitem">
          <div class="ig-note-v2-bubble">${escapeHtml(n.body)}</div>
          <div class="ig-note-v2-avatar">
            ${av ? `<img src="${escapeHtml(av)}" alt="${escapeHtml(name)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(name))}
          </div>
          <span class="ig-note-v2-name">${escapeHtml(name.split(' ')[0] || name)}</span>
        </button>
      `;
    })
    .join('');

  barEl.innerHTML = ownTileHtml + othersHtml;

  document.getElementById('btn-your-note-v2')?.addEventListener('click', () => {
    if (myNote) openNotePopup(myNote);
    else openNoteCreateModal(null);
  });
  barEl.querySelectorAll('[data-open-note-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const note = cachedNotes.find((n) => String(n.id) === String(btn.dataset.openNoteId));
      if (note) openNotePopup(note);
    });
  });
}

/* ==================== 2-WAY SEMESTER-SCOPED DMS ==================== */

function sortPair(a, b) {
  return String(a) < String(b) ? [a, b] : [b, a];
}

export async function renderDmListV2(listEl) {
  if (!listEl || !supabase || !appState.profile) return;
  const me = appState.profile;
  const sem = getViewingSemesterLabel();
  const isNayakaView = isLevel2Unlocked();
  const profiles = Object.values(appState.profilesById || {});

  // Fetch existing threads & unread counts for current semester
  let myThreads = [];
  let unreadByThread = new Map();
  try {
    const [tRes, uRes] = await Promise.all([
      supabase
        .from('dm_threads')
        .select('*')
        .eq('semester', sem)
        .or(`participant_a.eq.${me.id},participant_b.eq.${me.id}`)
        .order('last_message_at', { ascending: false }),
      supabase
        .from('dm_messages')
        .select('thread_id')
        .eq('recipient_id', me.id)
        .eq('is_read', false)
    ]);
    if (!tRes.error && Array.isArray(tRes.data)) myThreads = tRes.data;
    if (!uRes.error && Array.isArray(uRes.data)) {
      uRes.data.forEach((m) => unreadByThread.set(m.thread_id, (unreadByThread.get(m.thread_id) || 0) + 1));
    }
  } catch {
    // Graceful fallback if migration pending
  }

  // Build peer candidates
  const peerMap = new Map();

  if (!isNayakaView) {
    // Level 1: sees CR, ACR, and own batch BR
    const cr = profiles.find((p) => p.role === 'CR' && p.id !== me.id);
    const acr = profiles.find((p) => p.role === 'ACR' && p.id !== me.id);
    const br = profiles.find((p) => p.role === 'BR' && p.batch_id === me.batch_id && p.id !== me.id);
    [cr, acr, br].filter(Boolean).forEach((p) => peerMap.set(p.id, p));
  } else {
    // Nāyakāḥ: see all active threads (individual student threads) + other Nāyakāḥ
    myThreads.forEach((t) => {
      const peerId = t.participant_a === me.id ? t.participant_b : t.participant_a;
      const p = appState.profilesById[peerId];
      if (p) peerMap.set(peerId, p);
    });
    profiles
      .filter((p) => p.id !== me.id && isAuthorityRole(p.role))
      .forEach((p) => peerMap.set(p.id, p));
  }

  const peers = Array.from(peerMap.values());
  if (!peers.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-title">No conversations yet</div>
        <p>Messages for ${escapeHtml(sem)} will appear here.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = peers
    .map((peer) => {
      const [pa, pb] = sortPair(me.id, peer.id);
      const thread = myThreads.find((t) => t.participant_a === pa && t.participant_b === pb) || null;
      const unread = thread ? (unreadByThread.get(thread.id) || 0) : 0;
      const av = getPeerAvatar(peer);
      const roleLine = getEnglishRoleSingle(peer);
      const statusDot = thread?.status === 'resolved' ? ' · Resolved' : '';

      return `
        <button type="button" class="dm-row-v2 ${activeDmPeer?.id === peer.id ? 'is-active' : ''}" data-dm-peer-id="${escapeHtml(peer.id)}">
          <div class="dm-avatar-v2">
            ${av ? `<img src="${escapeHtml(av)}" alt="${escapeHtml(peer.full_name)}" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(peer.full_name))}
          </div>
          <div style="flex:1;min-width:0;">
            <strong style="display:block;font-size:14px;color:var(--kg-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(peer.full_name || 'Student')}</strong>
            <span class="muted-text" style="display:block;font-size:12px;">${escapeHtml(roleLine + statusDot)}</span>
          </div>
          ${unread > 0 ? `<span class="kg-unread-badge">${unread > 99 ? '99+' : unread}</span>` : `<span class="muted-text" style="font-size:16px;">&rsaquo;</span>`}
        </button>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-dm-peer-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const peer = peers.find((p) => String(p.id) === String(btn.dataset.dmPeerId));
      if (peer) openDmThreadWithPeer(peer);
    });
  });
}

async function ensureThreadForPeer(peer) {
  const me = appState.profile;
  const sem = getViewingSemesterLabel();
  const [pa, pb] = sortPair(me.id, peer.id);
  const { data: existing } = await supabase
    .from('dm_threads')
    .select('*')
    .eq('semester', sem)
    .eq('participant_a', pa)
    .eq('participant_b', pb)
    .maybeSingle();
  if (existing) return existing;

  const threadType = isAuthorityRole(me.role) && isAuthorityRole(peer.role) ? 'nayaka_nayaka' : 'student_nayaka';
  const { data: created, error } = await supabase
    .from('dm_threads')
    .insert({ semester: sem, participant_a: pa, participant_b: pb, thread_type: threadType, status: 'open' })
    .select('*')
    .single();
  if (error) throw error;
  return created;
}

export async function openDmThreadWithPeer(peer) {
  if (!peer || !supabase || !appState.profile) return;
  activeDmPeer = peer;

  try {
    activeDmThread = await ensureThreadForPeer(peer);
    // Mark incoming messages read immediately
    await supabase
      .from('dm_messages')
      .update({ is_read: true, read_at: new Date().toISOString() })
      .eq('thread_id', activeDmThread.id)
      .eq('recipient_id', appState.profile.id)
      .eq('is_read', false);
    refreshUnreadBadges();
  } catch (err) {
    showToast(err.message || 'DM tables unavailable. Run kakshagram_v2.sql migration.', 'error');
    return;
  }

  const av = getPeerAvatar(peer);
  const roleLine = getEnglishRoleSingle(peer);
  const isNayaka = isLevel2Unlocked();

  const renderInto = (boxEl, formEl, inputEl, headerStatusSlot) => {
    if (!boxEl) return;
    supabase
      .from('dm_messages')
      .select('*')
      .eq('thread_id', activeDmThread.id)
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        const msgs = data || [];
        if (!msgs.length) {
          boxEl.innerHTML = `<div class="empty-state"><div class="empty-state-title">Start chatting with ${escapeHtml(peer.full_name)}</div><p>Send a message below.</p></div>`;
        } else {
          boxEl.innerHTML = `<div style="display:flex;flex-direction:column;gap:8px;">${msgs
            .map((m) => {
              const mine = m.sender_id === appState.profile.id;
              return `
                <div class="dm-bubble-v2 ${mine ? 'is-mine' : 'is-theirs'}">
                  ${m.quoted_note_text ? `<div class="dm-quoted-note">Replied to note: "${escapeHtml(m.quoted_note_text)}"</div>` : ''}
                  <div>${escapeHtml(m.body)}</div>
                  <div style="font-size:10px;opacity:0.65;margin-top:3px;text-align:right;">${escapeHtml(formatTimeAgo(m.created_at))}</div>
                </div>`;
            })
            .join('')}</div>`;
          boxEl.scrollTop = boxEl.scrollHeight;
        }
      });

    if (headerStatusSlot && isNayaka) {
      const nextStatus = activeDmThread.status === 'resolved' ? 'open' : 'resolved';
      headerStatusSlot.innerHTML = `<button type="button" id="btn-dm-toggle-status" class="btn btn-secondary btn-xs">${activeDmThread.status === 'resolved' ? 'Mark Open' : 'Mark Resolved'}</button>`;
      document.getElementById('btn-dm-toggle-status')?.addEventListener('click', async () => {
        await supabase.from('dm_threads').update({ status: nextStatus }).eq('id', activeDmThread.id);
        activeDmThread.status = nextStatus;
        await openDmThreadWithPeer(peer);
      });
    }

    if (inputEl && pendingQuotedNoteText) {
      inputEl.placeholder = `Reply to note: "${pendingQuotedNoteText.slice(0, 28)}..."`;
    } else if (inputEl) {
      inputEl.placeholder = 'Message...';
    }

    if (formEl) {
      formEl.onsubmit = async (e) => {
        e.preventDefault();
        const text = (inputEl?.value || '').trim();
        if (!text) return;
        const quote = pendingQuotedNoteText || null;
        pendingQuotedNoteText = '';
        const { error } = await supabase.from('dm_messages').insert({
          thread_id: activeDmThread.id,
          sender_id: appState.profile.id,
          recipient_id: peer.id,
          body: text,
          quoted_note_text: quote,
          is_read: false
        });
        if (error) {
          showToast(error.message || 'Could not send message.', 'error');
          return;
        }
        await supabase.from('dm_threads').update({ last_message_at: new Date().toISOString() }).eq('id', activeDmThread.id);
        if (inputEl) inputEl.value = '';
        await openDmThreadWithPeer(peer);
        await renderDmListV2(document.getElementById('inbox-dm-list'));
      };
    }
  };

  if (window.innerWidth >= 1024 && document.getElementById('kg-inbox-thread-pane')) {
    const pane = document.getElementById('kg-inbox-thread-pane');
    pane.innerHTML = `
      <div style="display:flex;flex-direction:column;height:100%;">
        <div class="dm-chat-header" style="padding:14px 18px;border-bottom:1px solid var(--kg-border);display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div style="display:flex;align-items:center;gap:12px;">
            <div class="dm-avatar-v2" style="width:42px;height:42px;">
              ${av ? `<img src="${escapeHtml(av)}" alt="" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(peer.full_name))}
            </div>
            <div>
              <strong style="display:block;font-size:15px;">${escapeHtml(peer.full_name)}</strong>
              <span class="muted-text" style="font-size:12px;">${escapeHtml(roleLine)}</span>
            </div>
          </div>
          <div id="kg-dm-header-status"></div>
        </div>
        <div id="kg-dm-chat-messages" class="dm-chat-messages" style="flex:1;padding:16px 20px;overflow-y:auto;"></div>
        <form id="form-kg-dm-chat" class="dm-pill-composer">
          <input id="kg-dm-chat-input" type="text" required minlength="1" maxlength="1000" placeholder="Message..." autocomplete="off" />
          <button type="submit" class="dm-pill-send">Send</button>
        </form>
      </div>
    `;
    renderInto(
      document.getElementById('kg-dm-chat-messages'),
      document.getElementById('form-kg-dm-chat'),
      document.getElementById('kg-dm-chat-input'),
      document.getElementById('kg-dm-header-status')
    );
    return;
  }

  document.getElementById('dm-chat-avatar').innerHTML = av ? `<img src="${escapeHtml(av)}" alt="" referrerpolicy="no-referrer" />` : escapeHtml(getInitials(peer.full_name));
  document.getElementById('dm-chat-name').textContent = peer.full_name;
  document.getElementById('dm-chat-sub').textContent = roleLine;
  openModal('modal-dm-chat');
  renderInto(
    document.getElementById('dm-chat-messages'),
    document.getElementById('form-dm-chat'),
    document.getElementById('dm-chat-input'),
    document.getElementById('dm-chat-header-status')
  );
}
