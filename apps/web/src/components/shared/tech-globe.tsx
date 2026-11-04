'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

import { DEFAULT_THEME, getThemeFromDom, subscribeToTheme, type Theme } from '@/lib/theme-cookie';

const TAU = Math.PI * 2;
/** Ângulo áureo (rad) — esfera de Fibonacci, pontos bem distribuídos e determinísticos. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

type Rgb = readonly [number, number, number];

/**
 * Paleta do globo — o verde da marca (--primary) + o azul-céu dos brilhos
 * do BackgroundFx. RGB fixo por tema: o canvas não consome vars oklch,
 * e os valores correspondem ao oklch do globals.css (claro: 0.5 0.14 152;
 * escuro: 0.79 0.19 152 + sky-400).
 */
const PALETTES: Record<Theme, { primary: Rgb; accent: Rgb }> = {
  light: { primary: [15, 118, 84], accent: [3, 105, 161] },
  dark: { primary: [37, 211, 102], accent: [56, 189, 248] },
};

function rgba([r, g, b]: Rgb, a: number): string {
  return `rgba(${r},${g},${b},${a})`;
}

// ── geometria 3D (unidades de esfera, raio 1) ─────────────────────

interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Inclinação fixa em torno do eixo X (eixo "terrestre" + órbitas). */
function tiltX(x: number, y: number, z: number, tilt: number): Point3 {
  const cosX = Math.cos(tilt);
  const sinX = Math.sin(tilt);
  return { x, y: y * cosX - z * sinX, z: y * sinX + z * cosX };
}

/** Rotação em Y (o giro contínuo do globo) seguida da inclinação em X. */
function orient(x: number, y: number, z: number, rotY: number, tilt: number): Point3 {
  const cosY = Math.cos(rotY);
  const sinY = Math.sin(rotY);
  return tiltX(x * cosY + z * sinY, y, -x * sinY + z * cosY, tilt);
}

/**
 * Desenha uma polilinha 3D dividida em frente/trás (hemisfério z >= 0 é o
 * lado do observador). O interior da esfera é transparente, então o lado
 * de trás aparece com alpha menor — profundidade sem esconder o fundo.
 */
function drawSegmented(
  ctx: CanvasRenderingContext2D,
  points: Point3[],
  project: (p: Point3) => [number, number],
  front: string,
  back: string,
  lineWidth: number,
) {
  ctx.lineWidth = lineWidth;
  const first = points[0];
  if (!first) return;
  // Laço fechado (primeiro == último) — evita indexing com undefined
  // (noUncheckedIndexedAccess).
  const loop = [...points, first];
  let open = false;
  let prev = first;

  for (let i = 1; i < loop.length; i++) {
    const to = loop[i] ?? first;
    const side = to.z >= 0;
    const prevSide = prev.z >= 0;

    if (side === prevSide) {
      if (!open) {
        ctx.beginPath();
        const [x, y] = project(prev);
        ctx.moveTo(x, y);
        open = true;
      }
      const [x, y] = project(to);
      ctx.lineTo(x, y);
    } else if (open) {
      ctx.strokeStyle = prevSide ? front : back;
      ctx.stroke();
      open = false;
    }
    prev = to;
  }
  if (open) {
    ctx.strokeStyle = prev.z >= 0 ? front : back;
    ctx.stroke();
  }
}

// ── cena ──────────────────────────────────────────────────────────

interface GlobeLayout {
  cx: number;
  cy: number;
  r: number;
}

/** Posição/tamanho responsivos: desktop atrás da coluna do hero (phone
 * mockup); telas estreitas no topo, centralizado e menor (diâmetro ~90%
 * da largura, sem vazar da viewport). */
function layoutFor(w: number, h: number): GlobeLayout {
  if (w < 768) {
    return { cx: w / 2, cy: h * 0.24, r: Math.min(w * 0.45, 220) };
  }
  return { cx: w * 0.78, cy: h * 0.42, r: Math.max(150, Math.min(w, h) * 0.21) };
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: Theme,
  time: number,
  reducedMotion: boolean,
) {
  const { primary, accent } = PALETTES[theme];
  const rotY = reducedMotion ? 0.4 : time * 0.12; // giro lento e contínuo
  const tilt = 0.42; // ~24° — inclinação "terrestre"
  const { cx, cy, r } = layoutFor(w, h);
  const focal = 3.2;
  const project = (p: Point3): [number, number] => {
    const scale = focal / (focal + p.z);
    return [cx + p.x * scale * r, cy - p.y * scale * r];
  };

  ctx.clearRect(0, 0, w, h);

  // Halo suave atrás da esfera (integra com os brilhos do BackgroundFx).
  const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 2.1);
  halo.addColorStop(0, rgba(primary, 0.05));
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 2.1, 0, TAU);
  ctx.fill();

  // Interior BEM transparente (spec): as linhas valem mais que o preenchimento.
  const fill = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r);
  fill.addColorStop(0, rgba(primary, 0.07));
  fill.addColorStop(0.65, rgba(primary, 0.025));
  fill.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fill();

  // Linhas de latitude (-60°..60°, passo 15°).
  for (let k = -4; k <= 4; k++) {
    const beta = (k * Math.PI) / 12;
    const cosB = Math.cos(beta);
    const sinB = Math.sin(beta);
    const pts: Point3[] = [];
    for (let i = 0; i <= 64; i++) {
      const lambda = (i / 64) * TAU;
      pts.push(orient(cosB * Math.cos(lambda), sinB, cosB * Math.sin(lambda), rotY, tilt));
    }
    drawSegmented(ctx, pts, project, rgba(primary, 0.3), rgba(primary, 0.12), 1);
  }

  // Meridianos (passo 15°, 12 linhas).
  for (let m = 0; m < 12; m++) {
    const lambda = (m * Math.PI) / 12;
    const cosL = Math.cos(lambda);
    const sinL = Math.sin(lambda);
    const pts: Point3[] = [];
    for (let i = 0; i <= 48; i++) {
      const beta = -Math.PI / 2 + (i / 48) * Math.PI;
      const cosB = Math.cos(beta);
      const sinB = Math.sin(beta);
      pts.push(orient(cosB * cosL, sinB, cosB * sinL, rotY, tilt));
    }
    drawSegmented(ctx, pts, project, rgba(primary, 0.22), rgba(primary, 0.09), 1);
  }

  // Contorno da esfera (a silhueta é um círculo sob qualquer rotação).
  ctx.strokeStyle = rgba(primary, 0.1);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.stroke();

  // Pontos luminosos de conexão (esfera de Fibonacci, determinística).
  const DOTS = 64;
  const dotScale = r / 190;
  for (let i = 0; i < DOTS; i++) {
    const y = 1 - (2 * i + 1) / DOTS;
    const rr = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * GOLDEN_ANGLE;
    const p = orient(rr * Math.cos(phi), y, rr * Math.sin(phi), rotY, tilt);
    if (p.z < 0.12) continue; // só o hemisfério da frente
    const [sx, sy] = project(p);
    const depth = (p.z + 1) / 2; // 0..1 (perto do centro → mais perto do olho)
    const color = i % 5 === 0 ? accent : primary;
    ctx.fillStyle = rgba(color, 0.14);
    ctx.beginPath();
    ctx.arc(sx, sy, (2.6 + depth * 2.2) * dotScale, 0, TAU);
    ctx.fill();
    ctx.fillStyle = rgba(color, 0.55 + depth * 0.25);
    ctx.beginPath();
    ctx.arc(sx, sy, (0.9 + depth * 0.9) * dotScale, 0, TAU);
    ctx.fill();
  }

  // Órbitas ao redor do globo (estáticas; só o globo gira).
  const rings = [
    { k: 1.5, tilt: tilt + 0.55 },
    { k: 1.95, tilt: tilt - 0.5 },
  ] as const;
  for (const ring of rings) {
    const pts: Point3[] = [];
    for (let i = 0; i <= 64; i++) {
      const omega = (i / 64) * TAU;
      pts.push(tiltX(Math.cos(omega) * ring.k, 0, Math.sin(omega) * ring.k, ring.tilt));
    }
    drawSegmented(ctx, pts, project, rgba(accent, 0.3), rgba(accent, 0.1), 1);
  }

  // Satélites percorrendo as órbitas.
  const satellites = [
    { k: 1.5, tilt: tilt + 0.55, speed: 0.22, offset: 0 },
    { k: 1.5, tilt: tilt + 0.55, speed: 0.22, offset: TAU / 3 },
    { k: 1.95, tilt: tilt - 0.5, speed: -0.16, offset: TAU / 2 },
  ] as const;
  for (const sat of satellites) {
    const omega = reducedMotion ? sat.offset : time * sat.speed + sat.offset;
    const p = tiltX(Math.cos(omega) * sat.k, 0, Math.sin(omega) * sat.k, sat.tilt);
    if (p.z < 0.1) continue; // escondido atrás do globo
    const [sx, sy] = project(p);
    ctx.fillStyle = rgba(accent, 0.18);
    ctx.beginPath();
    ctx.arc(sx, sy, 3.6 * dotScale + 1, 0, TAU);
    ctx.fill();
    ctx.fillStyle = rgba(accent, 0.9);
    ctx.beginPath();
    ctx.arc(sx, sy, 1.6 * dotScale + 0.5, 0, TAU);
    ctx.fill();
  }
}

/**
 * Globo tecnológico giratório — fundo decorativo do BackgroundFx.
 * Canvas 2D puro (sem dependências): wireframe de latitude/longitude,
 * órbitas e pontos de conexão nas cores da marca. Sempre atrás do conteúdo
 * (pointer-events: none) e com `prefers-reduced-motion` respeitado
 * (frame estático, sem loop de animação).
 */
export function TechGlobe() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Tema do <html> (claro/escuro) — o mesmo store do ThemeToggle; o globo
  // repinta com a paleta certa quando o usuário alterna o tema.
  const theme = useSyncExternalStore<Theme>(subscribeToTheme, getThemeFromDom, () => DEFAULT_THEME);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId: number | null = null;
    let width = 0;
    let height = 0;
    const reduceQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const start = performance.now();

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas!.width = Math.round(width * dpr);
      canvas!.height = Math.round(height * dpr);
      canvas!.style.width = `${width}px`;
      canvas!.style.height = `${height}px`;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function render(now: number) {
      const time = (now - start) / 1000;
      drawFrame(ctx!, width, height, theme, time, false);
      rafId = requestAnimationFrame(render);
    }

    /** (Re)começa o loop — ou desenha um único frame estático se reduzido. */
    function kick() {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (reduceQuery.matches) {
        drawFrame(ctx!, width, height, theme, 0, true);
      } else {
        rafId = requestAnimationFrame(render);
      }
    }

    resize();
    kick();
    window.addEventListener('resize', resize);
    reduceQuery.addEventListener('change', kick);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      reduceQuery.removeEventListener('change', kick);
    };
  }, [theme]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 block h-full w-full"
    />
  );
}
