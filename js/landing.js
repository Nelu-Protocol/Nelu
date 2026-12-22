import { qs, qsa } from './ui.js';

const PENDING_KEY = 'nelu.pending';
const DURATION_MS = 1600;
const SECRET_MESSAGE =
  'This looks like a secret. Never paste seed phrases or private keys anywhere.';

export function looksLikeSecret(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;

  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(trimmed)) {
    return true;
  }

  const words = trimmed.split(/\s+/);
  if (
    (words.length === 12 || words.length === 24) &&
    words.every((word) => /^[a-z]+$/.test(word))
  ) {
    return true;
  }

  return false;
}

function showInputError(input, errorEl, errorId, message) {
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }
  if (input) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errorId);
  }
}

function clearInputError(input, errorEl) {
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }
  if (input) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}

function goToCheck(value, targetInput, targetError, errorId) {
  const inputEl = targetInput || qs('#heroInput');
  const errorEl = targetError || qs('#heroError');
  const errId = errorId || 'heroError';

  if (looksLikeSecret(value)) {
    if (inputEl) inputEl.value = '';
    showInputError(inputEl, errorEl, errId, SECRET_MESSAGE);
    return;
  }

  clearInputError(inputEl, errorEl);
  sessionStorage.setItem(PENDING_KEY, value);
  location.href = 'check.html';
}

function bindCheckForm(formSelector, inputSelector, errorSelector, errorId) {
  const form = qs(formSelector);
  const input = qs(inputSelector);
  const errorEl = qs(errorSelector);
  if (!form || !input) return;

  input.addEventListener('input', () => {
    if (errorEl && !errorEl.hidden) {
      clearInputError(input, errorEl);
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    goToCheck(value, input, errorEl, errorId);
  });
}

function initHeroForm() {
  bindCheckForm('#heroForm', '#heroInput', '#heroError', 'heroError');
  bindCheckForm('#finalForm', '#finalInput', '#finalError', 'finalError');

  for (const btn of qsa('.hero-sample')) {
    btn.addEventListener('click', () => {
      const sample = btn.getAttribute('data-sample');
      if (!sample) return;
      goToCheck(sample, qs('#heroInput'), qs('#heroError'), 'heroError');
    });
  }
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

let activeObserver = null;
let activeRafId = null;

function getThreatCountTargets() {
  const list = qsa('[data-threat-count]');
  const primary = qs('#threatCount');
  if (primary && !list.includes(primary)) {
    list.unshift(primary);
  }
  return list;
}

export function setThreatCount(n) {
  const targets = getThreatCountTargets();
  const panelEl = qs('#threatPanel') || qs('#threatCount');
  if (targets.length === 0) return;

  const target = Number(n);
  if (!Number.isFinite(target) || target < 0) return;
  const roundedTarget = Math.round(target);
  const formattedTarget = roundedTarget.toLocaleString('en-US');

  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
  if (activeRafId !== null) {
    cancelAnimationFrame(activeRafId);
    activeRafId = null;
  }

  const writeAll = (text) => {
    for (const el of targets) {
      el.textContent = text;
    }
  };

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    writeAll(formattedTarget);
    return;
  }

  let hasRun = false;

  const startCount = () => {
    if (hasRun) return;
    hasRun = true;
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }

    let startTime = null;
    const step = (now) => {
      if (startTime === null) startTime = now;
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / DURATION_MS, 1);
      const current = Math.round(roundedTarget * easeInOutCubic(progress));
      writeAll(current.toLocaleString('en-US'));

      if (progress < 1) {
        activeRafId = requestAnimationFrame(step);
      } else {
        writeAll(formattedTarget);
        activeRafId = null;
      }
    };

    activeRafId = requestAnimationFrame(step);
  };

  if (!panelEl || panelEl.getBoundingClientRect().top <= window.innerHeight * 0.85) {
    startCount();
    return;
  }

  activeObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          startCount();
          break;
        }
      }
    },
    {
      root: null,
      rootMargin: '0px 0px -15% 0px',
      threshold: 0,
    }
  );

  activeObserver.observe(panelEl);
}

function initThreatCountListener() {
  const handledEvents = new WeakSet();

  const onThreatCount = (event) => {
    if (handledEvents.has(event)) return;
    handledEvents.add(event);

    const detail = event?.detail;
    const value =
      typeof detail === 'object' && detail !== null
        ? detail.count ?? detail.total ?? detail.n
        : detail;

    if (value !== undefined && value !== null) {
      setThreatCount(value);
    }
  };

  window.addEventListener('nelu:threatcount', onThreatCount);
  document.addEventListener('nelu:threatcount', onThreatCount);
}

async function loadMirroredThreatCount() {
  try {
    const modulePath = ['.', 'threats.js'].join('/');
    const { mirroredCount } = await import(/* @vite-ignore */ modulePath);
    if (typeof mirroredCount !== 'function') return;
    const count = await mirroredCount();
    if (typeof count === 'number' && Number.isFinite(count) && count >= 0) {
      setThreatCount(count);
    }
  } catch {
    // Leave the em dash and show no error
  }
}

if (typeof document !== 'undefined') {
  initThreatCountListener();
  document.addEventListener('DOMContentLoaded', () => {
    initHeroForm();
    loadMirroredThreatCount();
  });
}
