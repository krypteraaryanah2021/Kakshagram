import {
  appState,
  closeModal,
  isLevel2Eligible,
  openModal,
  setLoading,
  setStoredAccessTier,
  showToast,
  supabase
} from './config.js';

const SCRAMBLE_CHARS = 'āīūṛṝḷṃḥṅñṭḍṇśṣABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

let scrambleTimer = null;
let pendingGateUnlockHandler = null;

export function scrambleDecodeText(el, targetText, durationMs = 600) {
  if (!el) return;
  if (scrambleTimer !== null) {
    cancelAnimationFrame(scrambleTimer);
    scrambleTimer = null;
  }

  const chars = Array.from(String(targetText || ''));
  const start = performance.now();

  const frame = (now) => {
    const progress = Math.min(1, (now - start) / durationMs);
    const revealedCount = Math.floor(progress * chars.length);

    el.textContent = chars
      .map((ch, idx) => {
        if (ch === ' ') return ' ';
        if (idx < revealedCount) return ch;
        const randIdx = Math.floor(Math.random() * SCRAMBLE_CHARS.length);
        return SCRAMBLE_CHARS[randIdx];
      })
      .join('');

    if (progress < 1) {
      scrambleTimer = requestAnimationFrame(frame);
    } else {
      el.textContent = targetText;
      scrambleTimer = null;
    }
  };

  scrambleTimer = requestAnimationFrame(frame);
}

export function openSanskritGate(targetTier = 2) {
  if (!appState.profile) return;

  if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
    showToast('Nāyaka gate is restricted to active CR, ACR, BR, or designated helpers.', 'error');
    return;
  }

  if (targetTier === 3 && appState.profile.role !== 'CR') {
    showToast('Kakṣānāyaka gate is restricted to CR.', 'error');
    return;
  }

  const targetInput = document.getElementById('tier-auth-target');
  const titleEl = document.getElementById('tier-auth-title');
  const eyebrowEl = document.getElementById('tier-auth-eyebrow');
  const statusEl = document.getElementById('tier-auth-status');
  const passInput = document.getElementById('tier-auth-password');
  const sheet = document.querySelector('#modal-tier-auth .kg-terminal-sheet');

  if (targetInput) targetInput.value = String(targetTier);
  if (eyebrowEl) {
    eyebrowEl.textContent = targetTier === 3 ? 'Mūla-Tantra · Gate III' : 'Amātya · Gate II';
  }
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.className = 'kg-gate-status';
  }
  sheet?.classList.remove('is-shaking');
  if (passInput) passInput.value = '';

  openModal('modal-tier-auth');

  const headline = targetTier === 3 ? 'Kakṣānāyakaḥ praviśatu' : 'Nāyakaḥ praviśatu';
  scrambleDecodeText(titleEl, headline, 600);
  setTimeout(() => passInput?.focus(), 40);
}

export function initSanskritGates(onUnlockSuccess) {
  pendingGateUnlockHandler = typeof onUnlockSuccess === 'function' ? onUnlockSuccess : null;

  const form = document.getElementById('form-tier-auth');
  if (!form || form.dataset.gateBound === '1') return;
  form.dataset.gateBound = '1';

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase || !appState.profile) return;

    const targetTier = Number(document.getElementById('tier-auth-target')?.value || 2);
    const passcode = document.getElementById('tier-auth-password')?.value || '';
    const statusEl = document.getElementById('tier-auth-status');
    const sheet = document.querySelector('#modal-tier-auth .kg-terminal-sheet');

    if (targetTier === 3 && appState.profile.role !== 'CR') {
      showToast('Kakṣānāyaka gate is restricted to CR.', 'error');
      return;
    }
    if (targetTier === 2 && !isLevel2Eligible(appState.profile, appState.appConfig)) {
      showToast('Your account is not eligible for Amātya access.', 'error');
      return;
    }

    sheet?.classList.remove('is-shaking');
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.className = 'kg-gate-status';
    }

    setLoading(true);
    try {
      const { data, error } = await supabase.rpc('verify_gate_passcode', {
        p_gate_level: targetTier,
        p_passcode: passcode
      });

      if (error) throw error;

      if (!data) {
        if (statusEl) {
          statusEl.textContent = 'praveśaḥ niṣiddhaḥ';
          statusEl.className = 'kg-gate-status is-error';
        }
        sheet?.classList.remove('is-shaking');
        void sheet?.offsetWidth;
        sheet?.classList.add('is-shaking');
        document.getElementById('tier-auth-password')?.focus();
        return;
      }

      if (statusEl) {
        statusEl.textContent = 'praveśaḥ anumataḥ ✓';
        statusEl.className = 'kg-gate-status is-success';
      }

      setStoredAccessTier(targetTier);

      setTimeout(async () => {
        closeModal('modal-tier-auth');
        if (pendingGateUnlockHandler) {
          await pendingGateUnlockHandler(targetTier);
        }
      }, 320);
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = err.message || 'praveśaḥ niṣiddhaḥ';
        statusEl.className = 'kg-gate-status is-error';
      }
      sheet?.classList.add('is-shaking');
    } finally {
      setLoading(false);
    }
  });
}
