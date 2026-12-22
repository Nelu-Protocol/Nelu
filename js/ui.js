export function qs(sel, root = document) {
  return root.querySelector(sel);
}

export function qsa(sel, root = document) {
  return Array.from(root.querySelectorAll(sel));
}

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);

  if (props && typeof props === 'object') {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null || val === false) continue;

      if (key === 'class' || key === 'className') {
        node.className = String(val);
      } else if (key === 'text' || key === 'textContent') {
        node.textContent = String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dKey, dVal] of Object.entries(val)) {
          if (dVal !== undefined && dVal !== null) {
            node.dataset[dKey] = String(dVal);
          }
        }
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }

  const list = Array.isArray(children) ? children.flat(Infinity) : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }

  return node;
}

export function short(addr) {
  if (typeof addr !== 'string' || !addr) return '';
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

let activeToast = null;
let activeToastTimer = null;

function clearToast() {
  if (activeToastTimer !== null) {
    clearTimeout(activeToastTimer);
    activeToastTimer = null;
  }
  if (activeToast) {
    activeToast.remove();
    activeToast = null;
  }
}

export function toast(message, kind = 'info') {
  clearToast();

  const isError = kind === 'error';
  const box = el(
    'button',
    {
      type: 'button',
      class: isError ? 'panel toast toast-error' : 'panel toast',
      role: isError ? 'alert' : 'status',
      'aria-live': 'polite',
      onClick: () => clearToast(),
    },
    String(message)
  );

  document.body.appendChild(box);
  activeToast = box;
  activeToastTimer = setTimeout(() => {
    if (activeToast === box) {
      clearToast();
    }
  }, 4200);

  return box;
}

export function copyButton(text) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const front = document.createElementNS(svgNS, 'rect');
  front.setAttribute('x', '2.5');
  front.setAttribute('y', '5.5');
  front.setAttribute('width', '8');
  front.setAttribute('height', '8');
  front.setAttribute('rx', '1.4');
  front.setAttribute('stroke', 'currentColor');
  front.setAttribute('stroke-width', '1.5');

  const back = document.createElementNS(svgNS, 'path');
  back.setAttribute('d', 'M5.5 5.5V3.9A1.4 1.4 0 0 1 6.9 2.5h5.2a1.4 1.4 0 0 1 1.4 1.4v5.2a1.4 1.4 0 0 1-1.4 1.4H10.5');
  back.setAttribute('stroke', 'currentColor');
  back.setAttribute('stroke-width', '1.5');
  back.setAttribute('stroke-linecap', 'round');
  back.setAttribute('stroke-linejoin', 'round');

  svg.appendChild(front);
  svg.appendChild(back);

  return el(
    'button',
    {
      type: 'button',
      class: 'copy-btn',
      'aria-label': 'Copy',
      onClick: async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(String(text));
            toast('Copied');
          } else {
            toast('Clipboard unavailable', 'error');
          }
        } catch {
          toast('Could not copy to clipboard', 'error');
        }
      },
    },
    svg
  );
}

export function markActiveNav() {
  const path = location.pathname.split('/').pop()?.toLowerCase() || 'index.html';
  for (const link of qsa('.nav-links a, .nav-drawer a')) {
    const href = link.getAttribute('href');
    if (!href) continue;
    const target = new URL(href, location.href).pathname.split('/').pop()?.toLowerCase() || 'index.html';
    link.classList.toggle('is-active', target === path);
  }
}

function initNavDrawer() {
  const toggle = qs('.nav-toggle');
  const drawer = qs('.nav-drawer');
  if (!toggle || !drawer) return;

  const setOpen = (open) => {
    drawer.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    drawer.hidden = !open;
  };

  setOpen(false);

  toggle.addEventListener('click', () => {
    const isOpen = toggle.getAttribute('aria-expanded') === 'true';
    setOpen(!isOpen);
  });

  for (const link of qsa('a', drawer)) {
    link.addEventListener('click', () => setOpen(false));
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      setOpen(false);
      toggle.focus();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 820 && toggle.getAttribute('aria-expanded') === 'true') {
      setOpen(false);
    }
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    markActiveNav();
    initNavDrawer();
  });
}
