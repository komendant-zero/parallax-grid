import { icon } from "./icons.js";
import { formatNumber } from "./safe.js";

for (const el of document.querySelectorAll("[data-icon]")) {
  el.innerHTML = icon(el.dataset.icon, 17);
}

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ── Live stats ───────────────────────────────────────────────────────────────
const nodes = ["statNodes", "statTokens", "statServed", "statChats"].map((id) => document.getElementById(id));

function animateNumber(el, value) {
  if (!el) return;
  const from = Number(String(el.dataset.value || 0));
  const to = Number(value || 0);
  el.dataset.value = String(to);
  if (reduced || from === to) {
    el.textContent = formatNumber(to);
    return;
  }
  const started = performance.now();
  const duration = 650;
  function frame(now) {
    const t = Math.min(1, (now - started) / duration);
    const eased = 1 - (1 - t) ** 3;
    el.textContent = formatNumber(Math.round(from + (to - from) * eased));
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

let statsLoaded = false;
async function loadStats() {
  try {
    const response = await fetch("/api/network", { headers: { accept: "application/json" } });
    if (!response.ok) return;
    const data = await response.json();
    animateNumber(nodes[0], data.activeNodes);
    animateNumber(nodes[1], data.totalTokens);
    animateNumber(nodes[2], data.totalServedTokens);
    animateNumber(nodes[3], data.totalChats);
    statsLoaded = true;
  } catch {
    /* offline */
  }
}
loadStats();
setInterval(loadStats, 15_000);

async function loadHealth() {
  const el = document.getElementById("footerStatus");
  if (!el) return;
  try {
    const response = await fetch("/api/health");
    const data = await response.json();
    const online = data.provider?.online;
    el.textContent = online
      ? "engine: parallax · online"
      : data.demoMode
        ? "engine: demo · parallax offline"
        : "engine: offline";
    el.style.color = online ? "var(--acid)" : "var(--dim)";
  } catch {
    el.textContent = "engine: unreachable";
  }
}
loadHealth();

// ── Reveal on scroll ─────────────────────────────────────────────────────────
const revealObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("on");
        revealObserver.unobserve(entry.target);
      }
    }
  },
  { threshold: 0.12 },
);
for (const el of document.querySelectorAll(".reveal")) revealObserver.observe(el);

// ── Network canvas ───────────────────────────────────────────────────────────
const canvas = document.getElementById("netCanvas");
if (canvas) {
  const ctx = canvas.getContext("2d");
  const host = canvas.parentElement;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let points = [];
  let frameId = null;

  const COLORS = ["#d8ff4f", "#6ee7d8", "#a78bfa", "#ecece7"];

  function build() {
    const count = window.innerWidth < 620 ? 17 : 26;
    points = Array.from({ length: count }, (_, i) => {
      const angle = Math.random() * Math.PI * 2;
      const orbit = 0.14 + Math.random() * 0.3;
      return {
        baseAngle: angle,
        orbit,
        speed: (Math.random() * 0.6 + 0.35) * (i % 2 ? 1 : -1) * 0.00022,
        size: Math.random() * 1.9 + 1.3,
        color: COLORS[i % COLORS.length],
        pulse: Math.random() * Math.PI * 2,
        big: i % 7 === 0,
      };
    });
  }

  function resize() {
    const rect = host.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    draw(performance.now());
  }

  function draw(t) {
    if (!width) return;
    ctx.clearRect(0, 0, width, height);
    const cx = width / 2;
    const cy = height * 0.47;
    const min = Math.min(width, height);

    // orbit guides
    ctx.save();
    for (let ring = 1; ring <= 3; ring += 1) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, min * 0.14 * ring, min * 0.09 * ring, -0.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.035)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();

    const pos = points.map((p) => {
      const angle = p.baseAngle + t * p.speed;
      const wobble = Math.sin(t * 0.0004 + p.pulse) * min * 0.012;
      return {
        ...p,
        x: cx + Math.cos(angle) * min * p.orbit + Math.cos(angle * 2.3) * wobble,
        y: cy + Math.sin(angle) * min * p.orbit * 0.72 + Math.sin(angle * 1.7) * wobble,
      };
    });

    // links
    for (let a = 0; a < pos.length; a += 1) {
      for (let b = a + 1; b < pos.length; b += 1) {
        const dx = pos[a].x - pos[b].x;
        const dy = pos[a].y - pos[b].y;
        const dist = Math.hypot(dx, dy);
        if (dist < min * 0.15) {
          const alpha = (1 - dist / (min * 0.15)) * 0.16;
          ctx.beginPath();
          ctx.moveTo(pos[a].x, pos[a].y);
          ctx.lineTo(pos[b].x, pos[b].y);
          ctx.strokeStyle = `rgba(216,255,79,${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    }

    // center pulse
    const pulse = 0.5 + Math.sin(t * 0.0012) * 0.5;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, min * 0.24);
    grad.addColorStop(0, `rgba(216,255,79,${0.13 + pulse * 0.05})`);
    grad.addColorStop(0.5, "rgba(110,231,216,0.035)");
    grad.addColorStop(1, "rgba(110,231,216,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(cx - min * 0.24, cy - min * 0.24, min * 0.48, min * 0.48);

    for (const p of pos) {
      const glow = 0.55 + Math.sin(t * 0.001 + p.pulse) * 0.3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size + (p.big ? 1.4 : 0), 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = glow;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (p.big) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size + 6, 0, Math.PI * 2);
        ctx.strokeStyle = p.color;
        ctx.globalAlpha = 0.16 + pulse * 0.1;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  }

  function loop(t) {
    draw(t);
    frameId = requestAnimationFrame(loop);
  }

  if (reduced) {
    resize();
  } else {
    resize();
    frameId = requestAnimationFrame(loop);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        if (frameId) cancelAnimationFrame(frameId);
        frameId = null;
      } else if (!frameId) {
        frameId = requestAnimationFrame(loop);
      }
    });
  }

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resize();
      if (reduced) draw(performance.now());
    }, 120);
  });
}

// Mark stats as ready for CSS if needed
document.documentElement.dataset.stats = statsLoaded ? "ready" : "loading";
