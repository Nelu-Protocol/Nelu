const COLORS = {
  core: '#00A3FF',
  blue: '#0050F0',
  deep: '#001A80',
};

const DESKTOP_BLOBS = [
  { color: 'deep', alpha: 0.10, cx: 0.44, cy: 0.54, r: 0.25, ax: 0.05, ay: 0.04, px: 52, py: 64, phiX: 0.2, phiY: 1.1 },
  { color: 'blue', alpha: 0.08, cx: 0.55, cy: 0.52, r: 0.23, ax: 0.05, ay: 0.04, px: 44, py: 58, phiX: 1.7, phiY: 0.4 },
  { color: 'core', alpha: 0.06, cx: 0.50, cy: 0.50, r: 0.19, ax: 0.04, ay: 0.03, px: 48, py: 42, phiX: 2.8, phiY: 2.0 },
  { color: 'deep', alpha: 0.09, cx: 0.52, cy: 0.60, r: 0.24, ax: 0.05, ay: 0.04, px: 66, py: 50, phiX: 4.1, phiY: 0.9 },
  { color: 'blue', alpha: 0.07, cx: 0.46, cy: 0.58, r: 0.21, ax: 0.04, ay: 0.04, px: 56, py: 68, phiX: 3.3, phiY: 2.7 },
];

const MOBILE_BLOBS = [
  DESKTOP_BLOBS[0],
  DESKTOP_BLOBS[1],
  DESKTOP_BLOBS[2],
];

function createBlobSprite(hexColor) {
  const size = 256;
  const half = size / 2;
  const offscreen = document.createElement('canvas');
  offscreen.width = size;
  offscreen.height = size;
  const octx = offscreen.getContext('2d');
  if (!octx) return offscreen;

  const grad = octx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, hexColor);
  grad.addColorStop(0.28, hexColor);
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

  octx.fillStyle = grad;
  octx.fillRect(0, 0, size, size);
  return offscreen;
}

function initBackgroundCanvas(reducedMotion) {
  const canvas = document.getElementById('bgCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const droplet = document.querySelector('.hero-droplet');

  const sprites = {
    core: createBlobSprite(COLORS.core),
    blue: createBlobSprite(COLORS.blue),
    deep: createBlobSprite(COLORS.deep),
  };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let isMobile = false;
  let isCanvasVisible = true;
  let rafId = null;
  let lastDrawTime = 0;

  const sizeCanvas = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    isMobile = width < 760;

    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const renderFrame = (timeSec) => {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - height);
    const scrollProgress = Math.min(1, Math.max(0, scrollY / maxScroll));

    const spreadScale = 1 - scrollProgress * 0.16;
    const radiusScale = 1 - scrollProgress * 0.12;
    const driftY = scrollY * 0.15;

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 80, width, Math.max(0, height - 80));
    ctx.clip();

    ctx.globalCompositeOperation = 'lighter';

    const blobs = isMobile ? MOBILE_BLOBS : DESKTOP_BLOBS;
    const twoPi = Math.PI * 2;

    for (let i = 0; i < blobs.length; i++) {
      const b = blobs[i];
      const sprite = sprites[b.color];
      const radius = Math.min(b.r * height * radiusScale, height * 0.275);
      const diameter = radius * 2;

      const ox = Math.sin((timeSec * twoPi) / b.px + b.phiX) * b.ax * width;
      const oy = Math.cos((timeSec * twoPi) / b.py + b.phiY) * b.ay * height;

      const rawX = (0.5 + (b.cx - 0.5) * spreadScale) * width + ox;
      const rawY = (0.5 + (b.cy - 0.5) * spreadScale) * height + oy - driftY;

      ctx.globalAlpha = Math.min(0.10, b.alpha);
      ctx.drawImage(sprite, rawX - radius, rawY - radius, diameter, diameter);
    }

    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (droplet && !reducedMotion) {
      if (isMobile) {
        droplet.style.transform = '';
      } else {
        const floatY = Math.sin((timeSec * twoPi) / 9) * 12;
        const parallaxY = scrollY * 0.2;
        droplet.style.transform = `translate3d(0, ${(floatY + parallaxY).toFixed(2)}px, 0)`;
      }
    }
  };

  sizeCanvas();
  renderFrame(0);

  if (reducedMotion) {
    if (droplet) droplet.style.transform = '';
    window.addEventListener('resize', () => {
      sizeCanvas();
      renderFrame(0);
    });
    return;
  }

  const canvasObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        isCanvasVisible = entry.isIntersecting;
      }
      if (isCanvasVisible && !document.hidden && rafId === null) {
        lastDrawTime = 0;
        rafId = requestAnimationFrame(tick);
      }
    },
    { threshold: 0 }
  );
  canvasObserver.observe(canvas);

  const tick = (now) => {
    rafId = null;
    if (document.hidden || !isCanvasVisible) return;

    const targetFps = isMobile ? 24 : 30;
    const minInterval = 1000 / targetFps;

    if (!lastDrawTime || now - lastDrawTime >= minInterval) {
      lastDrawTime = now;
      renderFrame(now * 0.001);
    }

    rafId = requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (rafId === null && !document.hidden && isCanvasVisible) {
      lastDrawTime = 0;
      rafId = requestAnimationFrame(tick);
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else {
      startLoop();
    }
  });

  window.addEventListener('resize', () => {
    sizeCanvas();
    renderFrame(performance.now() * 0.001);
  });

  startLoop();
}

function collectWordGroups(root) {
  const words = [];
  let current = [];

  const flush = () => {
    if (current.length > 0) {
      words.push(current);
      current = [];
    }
  };

  const appendPiece = (text, em) => {
    if (!text) return;
    const prev = current[current.length - 1];
    if (prev && prev.em === em) {
      prev.text += text;
    } else {
      current.push({ text, em });
    }
  };

  const walk = (node, inEm) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const raw = child.textContent.replace(/\s+/g, ' ');
        if (!raw) continue;
        const parts = raw.split(' ');
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) flush();
          if (parts[i]) appendPiece(parts[i], inEm);
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child, inEm || child.tagName === 'EM');
      }
    }
  };

  walk(root, false);
  flush();
  return words;
}

function appendWordPieces(parent, pieces) {
  for (const p of pieces) {
    if (p.em) {
      const emEl = document.createElement('em');
      emEl.textContent = p.text;
      parent.appendChild(emEl);
    } else {
      parent.appendChild(document.createTextNode(p.text));
    }
  }
}

function splitHeadingLines(heading) {
  const words = collectWordGroups(heading);
  if (words.length === 0) return;

  const measureNodes = [];
  const frag = document.createDocumentFragment();

  for (let i = 0; i < words.length; i++) {
    const span = document.createElement('span');
    appendWordPieces(span, words[i]);
    measureNodes.push({ node: span, word: words[i] });
    frag.appendChild(span);
    if (i < words.length - 1) {
      frag.appendChild(document.createTextNode(' '));
    }
  }

  heading.replaceChildren(frag);

  const lines = [];
  let currentLine = [];
  let lastTop = null;

  for (let i = 0; i < measureNodes.length; i++) {
    const item = measureNodes[i];
    const rect = item.node.getBoundingClientRect();
    const top = Math.round(rect.top);
    if (lastTop === null || Math.abs(top - lastTop) <= 6) {
      currentLine.push(item.word);
      if (lastTop === null) lastTop = top;
    } else {
      lines.push(currentLine);
      currentLine = [item.word];
      lastTop = top;
    }
  }
  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  const out = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i++) {
    const wrap = document.createElement('span');
    wrap.className = 'line-wrap';
    const inner = document.createElement('span');
    inner.className = 'line-inner';
    inner.style.setProperty('--line-idx', String(i));

    const lineWords = lines[i];
    for (let j = 0; j < lineWords.length; j++) {
      appendWordPieces(inner, lineWords[j]);
      if (j < lineWords.length - 1 || i < lines.length - 1) {
        inner.appendChild(document.createTextNode(' '));
      }
    }

    wrap.appendChild(inner);
    out.appendChild(wrap);
  }

  heading.replaceChildren(out);
  heading.classList.add('is-ready');
}

function assignStaggerIndices() {
  const groups = document.querySelectorAll('.reveal-stagger');
  for (const group of groups) {
    const items = group.children;
    for (let i = 0; i < items.length; i++) {
      items[i].style.setProperty('--stagger-idx', String(i));
    }
  }
}

function initScrollReveals(reducedMotion) {
  const revealEls = Array.from(document.querySelectorAll('.reveal'));
  const lineHeadings = Array.from(document.querySelectorAll('.line-mask'));

  assignStaggerIndices();

  if (reducedMotion) {
    for (const el of revealEls) el.classList.add('is-revealed');
    for (const h of lineHeadings) h.classList.add('is-revealed');
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      }
    },
    {
      root: null,
      rootMargin: '0px 0px -8% 0px',
      threshold: 0.05,
    }
  );

  for (const el of revealEls) {
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) {
      el.classList.add('is-revealed');
    } else {
      observer.observe(el);
    }
  }

  const splitAndObserveHeading = (heading) => {
    splitHeadingLines(heading);
    const rect = heading.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) {
      requestAnimationFrame(() => {
        heading.classList.add('is-revealed');
      });
    } else {
      observer.observe(heading);
    }
  };

  const aboveFold = [];
  const belowFold = [];
  for (const heading of lineHeadings) {
    if (heading.getBoundingClientRect().top < window.innerHeight * 0.92) {
      aboveFold.push(heading);
    } else {
      belowFold.push(heading);
    }
  }

  for (const heading of aboveFold) {
    splitAndObserveHeading(heading);
  }

  const prepareBelowFold = () => {
    for (const heading of belowFold) {
      splitAndObserveHeading(heading);
    }
  };

  if (document.fonts && document.fonts.ready) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      prepareBelowFold();
    };
    document.fonts.ready.then(finish);
    setTimeout(finish, 250);
  } else {
    prepareBelowFold();
  }
}

if (typeof document !== 'undefined') {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('js-scroll');

  const boot = () => {
    initBackgroundCanvas(reducedMotion);
    initScrollReveals(reducedMotion);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
}
