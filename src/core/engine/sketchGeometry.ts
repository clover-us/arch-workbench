// ============================================================================
// Arch Workbench Deterministic Pure-Vector Sketch Geometry Engine
// Pure TypeScript — ZERO React, Zustand, DOM, or external dependencies.
// Generates authentic Rough.js / Excalidraw style hand-drawn SVG <path> strings
// without relying on brittle SVG <filter> / feDisplacementMap rasterization,
// guaranteeing 100% identical rendering across PNG and ALL SVG viewers.
// ============================================================================

import type { Point } from '../schema/types';

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function r1(n: number): number {
  return Math.round(n * 10) / 10;
}

function jitter(rng: () => number, amp: number): number {
  return (rng() * 2 - 1) * amp;
}

/**
 * 将两点直线转换为带自然手绘弧度与轻微笔触抖动的 SVG 二次贝塞尔路径（纯矢量）
 */
function buildSketchSegmentCmds(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rng: () => number,
  roughness: number,
  moveStart: boolean,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.2) return '';

  const nx = -dy / len;
  const ny = dx / len;
  const spans = Math.max(1, Math.min(5, Math.round(len / 85)));
  const cmds: string[] = [];

  if (moveStart) {
    cmds.push(`M ${r1(x1)} ${r1(y1)}`);
  }

  for (let i = 0; i < spans; i += 1) {
    const t0 = i / spans;
    const t1 = (i + 1) / spans;
    const sx = x1 + dx * t0;
    const sy = y1 + dy * t0;
    const ex = x1 + dx * t1 + (i < spans - 1 ? jitter(rng, 0.55 * roughness) : 0);
    const ey = y1 + dy * t1 + (i < spans - 1 ? jitter(rng, 0.55 * roughness) : 0);
    const spanLen = Math.hypot(ex - sx, ey - sy);
    const bowAmp = Math.min(2.2, Math.max(0.6, spanLen * 0.016)) * roughness;
    const bow = jitter(rng, bowAmp);
    const midX = (sx + ex) / 2 + nx * bow;
    const midY = (sy + ey) / 2 + ny * bow;
    cmds.push(`Q ${r1(midX)} ${r1(midY)} ${r1(ex)} ${r1(ey)}`);
  }

  return cmds.join(' ');
}

/**
 * 为圆角矩形生成确定性双笔触手绘矢量路径（主笔触 + 错位复描笔触），零滤镜、全端一致
 */
export function buildSketchRoundedRectPaths(
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  seedKey: string,
  roughness = 1.0,
): { primary: string; secondary: string } {
  const r = Math.min(radius, w / 2, h / 2);

  const trace = (seedOffset: number, strokeRoughness: number): string => {
    const rng = createRng(hashString(seedKey) + seedOffset * 9973);
    const j = (amp: number): number => jitter(rng, amp * strokeRoughness);

    const tlx = x + r + j(0.7);
    const tly = y + j(0.7);
    const trx = x + w - r + j(0.7);
    const try_ = y + j(0.7);
    const rtx = x + w + j(0.7);
    const rty = y + r + j(0.7);
    const rbx = x + w + j(0.7);
    const rby = y + h - r + j(0.7);
    const brx = x + w - r + j(0.7);
    const bry = y + h + j(0.7);
    const blx = x + r + j(0.7);
    const bly = y + h + j(0.7);
    const lbx = x + j(0.7);
    const lby = y + h - r + j(0.7);
    const ltx = x + j(0.7);
    const lty = y + r + j(0.7);

    const parts: string[] = [
      buildSketchSegmentCmds(tlx, tly, trx, try_, rng, strokeRoughness, true),
      `Q ${r1(x + w + j(0.6))} ${r1(y + j(0.6))} ${r1(rtx)} ${r1(rty)}`,
      buildSketchSegmentCmds(rtx, rty, rbx, rby, rng, strokeRoughness, false),
      `Q ${r1(x + w + j(0.6))} ${r1(y + h + j(0.6))} ${r1(brx)} ${r1(bry)}`,
      buildSketchSegmentCmds(brx, bry, blx, bly, rng, strokeRoughness, false),
      `Q ${r1(x + j(0.6))} ${r1(y + h + j(0.6))} ${r1(lbx)} ${r1(lby)}`,
      buildSketchSegmentCmds(lbx, lby, ltx, lty, rng, strokeRoughness, false),
      `Q ${r1(x + j(0.6))} ${r1(y + j(0.6))} ${r1(tlx)} ${r1(tly)}`,
    ];
    return parts.filter(Boolean).join(' ');
  };

  return {
    primary: trace(1, roughness),
    secondary: trace(2, roughness * 1.15),
  };
}

/**
 * 为手绘投影生成数学裁剪的 45° 斜线排线路径（精确贴合圆角边界，不依赖 <pattern> / <filter> / <clipPath>）
 */
export function buildSketchHatchPath(
  x: number,
  y: number,
  w: number,
  h: number,
  spacing = 7,
  seedKey = 'hatch',
  radius = 12,
): string {
  const rng = createRng(hashString(seedKey));
  const pad = 2;
  const minX = x + pad;
  const maxX = x + w - pad;
  const minY = y + pad;
  const maxY = y + h - pad;
  if (maxX <= minX || maxY <= minY) return '';

  const cr = Math.max(0, Math.min(radius - pad, (maxX - minX) / 2, (maxY - minY) / 2));
  const corners: readonly { cx: number; cy: number; inQuad: (px: number, py: number) => boolean }[] = [
    { cx: minX + cr, cy: minY + cr, inQuad: (px, py) => px < minX + cr && py < minY + cr },
    { cx: maxX - cr, cy: minY + cr, inQuad: (px, py) => px > maxX - cr && py < minY + cr },
    { cx: minX + cr, cy: maxY - cr, inQuad: (px, py) => px < minX + cr && py > maxY - cr },
    { cx: maxX - cr, cy: maxY - cr, inQuad: (px, py) => px > maxX - cr && py > maxY - cr },
  ];

  const cmds: string[] = [];
  // 斜率 -1（45° 右上到左下：x + y = u）
  const uStart = minX + minY + cr * (2 - Math.SQRT2) + spacing * 0.4;
  const uEnd = maxX + maxY - cr * (2 - Math.SQRT2) - spacing * 0.4;
  for (let u = uStart; u <= uEnd; u += spacing) {
    // 先与外接矩形求交，再对四个圆角做解析裁剪，确保斜线绝不溢出圆角外框
    let xA = Math.max(minX, u - maxY);
    let xB = Math.min(maxX, u - minY);
    if (cr > 0) {
      let clippedOut = false;
      for (const c of corners) {
        const yA = u - xA;
        const yB = u - xB;
        const hitA = c.inQuad(xA, yA) && (xA - c.cx) ** 2 + (yA - c.cy) ** 2 > cr * cr;
        const hitB = c.inQuad(xB, yB) && (xB - c.cx) ** 2 + (yB - c.cy) ** 2 > cr * cr;
        if (!hitA && !hitB) continue;
        const disc = 2 * cr * cr - (u - c.cx - c.cy) ** 2;
        if (disc <= 0) {
          clippedOut = true;
          break;
        }
        const half = Math.sqrt(disc) / 2;
        const mid = (u + c.cx - c.cy) / 2;
        if (hitA) xA = Math.max(xA, mid - half);
        if (hitB) xB = Math.min(xB, mid + half);
      }
      if (clippedOut) continue;
    }
    if (xB - xA < 2) continue;
    const yA = u - xA;
    const yB = u - xB;
    const mx = (xA + xB) / 2 + jitter(rng, 0.4);
    const my = (yA + yB) / 2 + jitter(rng, 0.4);
    cmds.push(`M ${r1(xA)} ${r1(yA)} Q ${r1(mx)} ${r1(my)} ${r1(xB)} ${r1(yB)}`);
  }
  return cmds.join(' ');
}

/**
 * 为单条直线段生成自然手绘路径（用于生命线、分隔线、时序消息箭杆）
 */
export function buildSketchLinePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seedKey: string,
  roughness = 0.9,
): string {
  const rng = createRng(hashString(seedKey));
  return buildSketchSegmentCmds(x1, y1, x2, y2, rng, roughness, true);
}

/**
 * 为正交路由折线生成双笔触手绘矢量路径（起终点严格锚定端口，拐角自然圆润，零水平/垂直裁剪问题）
 */
export function buildSketchPolylinePaths(
  points: readonly Point[],
  seedKey: string,
  roughness = 0.95,
): { primary: string; secondary: string } {
  if (points.length < 2) return { primary: '', secondary: '' };

  const trace = (seedOffset: number, strokeRoughness: number, offsetX: number, offsetY: number): string => {
    const rng = createRng(hashString(seedKey) + seedOffset * 7919);
    const R = 7;
    const cmds: string[] = [];
    const p0 = points[0]!;
    cmds.push(`M ${r1(p0.x + offsetX)} ${r1(p0.y + offsetY)}`);

    for (let i = 0; i < points.length - 1; i += 1) {
      const start = points[i]!;
      const end = points[i + 1]!;
      const prev = i > 0 ? points[i - 1] : undefined;
      const next = i + 2 < points.length ? points[i + 2] : undefined;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.1) continue;

      const ux = dx / len;
      const uy = dy / len;
      const tStart = prev !== undefined ? Math.min(R, len / 2) : 0;
      const tEnd = next !== undefined ? Math.min(R, len / 2) : 0;
      const sx = start.x + ux * tStart + offsetX;
      const sy = start.y + uy * tStart + offsetY;
      const ex = end.x - ux * tEnd + offsetX;
      const ey = end.y - uy * tEnd + offsetY;

      const segCmd = buildSketchSegmentCmds(sx, sy, ex, ey, rng, strokeRoughness, false);
      if (segCmd !== '') cmds.push(segCmd);

      if (next !== undefined) {
        const ndx = next.x - end.x;
        const ndy = next.y - end.y;
        const nLen = Math.hypot(ndx, ndy);
        if (nLen > 0.1) {
          const nt = Math.min(R, nLen / 2);
          const cx = end.x + offsetX + jitter(rng, 0.5 * strokeRoughness);
          const cy = end.y + offsetY + jitter(rng, 0.5 * strokeRoughness);
          const nx = end.x + (ndx / nLen) * nt + offsetX;
          const ny = end.y + (ndy / nLen) * nt + offsetY;
          cmds.push(`Q ${r1(cx)} ${r1(cy)} ${r1(nx)} ${r1(ny)}`);
        }
      }
    }

    return cmds.join(' ');
  };

  return {
    primary: trace(1, roughness, 0, 0),
    secondary: trace(2, roughness * 1.15, 0.9, 0.7),
  };
}
