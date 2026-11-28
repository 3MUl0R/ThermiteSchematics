// Native Chromium painted-connectivity & distinct-net separation oracle (#667).
// Uses real DOM transforms, isPointInStroke, document paint order and 4x/8x
// colour-coded provenance rasters without trusting router annotations.
import { embedPrintableFont } from "../../packages/cli/dist/printable-font.js";
import { displaySheet, openSheet } from "./browser.mjs";
import { terminalLabelConductorFindings } from "./caption-mark-clearance.mjs";
import { decodePng } from "./png-ink.mjs";
import {
  attachmentAudit,
  strokesIncludingAttachments,
} from "./routing-hygiene.mjs";

function netLookup(ir) {
  const map = new Map();
  for (const e of ir.indexes?.netIdByTerminal ?? [])
    map.set(JSON.stringify([e.key.deviceUid, e.key.terminalKey]), e.value);
  return map;
}

const COLLECT_LAYERS_FN = `function collectLayers(root) {
  const shapes = Array.from(root.querySelectorAll("path,line,polyline,rect,circle,polygon,ellipse"));
  const layers = [];
  for (let order = 0; order < shapes.length; order++) {
    const e = shapes[order];
    const css = getComputedStyle(e);
    const hasStroke = css.stroke !== "none" && parseFloat(css.strokeWidth) > 0 && css.stroke !== "rgba(0, 0, 0, 0)";
    const hasFill = css.fill !== "none" && css.fill !== "rgba(0, 0, 0, 0)";
    if (!hasStroke && !hasFill) continue;
    const m = e.getScreenCTM();
    let inv = null;
    try { inv = m ? m.inverse() : null; } catch { inv = null; }
    layers.push({
      e, order, inv, hasStroke, hasFill,
      att: e.closest("[data-terminal-attachment]")?.getAttribute("data-terminal-attachment") ?? null,
      isLead: e.getAttribute("data-electrical-role") === "terminal-lead",
      isWhiteStroke: css.stroke === "rgb(255, 255, 255)" || css.stroke === "white",
      isWhiteFill: css.fill === "rgb(255, 255, 255)" || css.fill === "white",
    });
  }
  return layers;
}`;

const TOP_PAINT_FN = `function topPaintAt(layers, netMap, sx, sy) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (!l.inv) continue;
    const pt = new DOMPoint(sx, sy).matrixTransform(l.inv);
    if (l.hasStroke && l.e.isPointInStroke(pt)) {
      if (l.isWhiteStroke) return { kind: "white", order: l.order };
      return { kind: l.isLead ? "lead" : "other-dark", att: l.att, net: l.att ? (netMap[l.att] ?? "unattached:" + l.att) : null, order: l.order };
    }
    if (l.hasFill && l.e.isPointInFill(pt)) {
      if (l.isWhiteFill) return { kind: "white", order: l.order };
      return { kind: "other-dark", att: l.att, net: null, order: l.order };
    }
  }
  return { kind: "bg", order: -1 };
}`;

const AUDIT_LEAD_FN = `function auditLead(lead, layers, netMap) {
  const m = lead.getScreenCTM(), len = lead.getTotalLength();
  const att = lead.closest("[data-terminal-attachment]").getAttribute("data-terminal-attachment");
  const net = netMap[att] ?? "unattached:" + att;
  const hitAt = (d) => { const lp = lead.getPointAtLength(d); const sp = new DOMPoint(lp.x, lp.y).matrixTransform(m); return topPaintAt(layers, netMap, sp.x, sp.y); };
  const step = Math.min(0.02, Math.max(0.005, len / 400));
  const gaps = [];
  let gapStart = null, foreignContacts = 0;
  for (let d = 0.85; d <= len - 0.15; d += step) {
    const hit = hitAt(d);
    if (hit.kind === "lead" && hit.att === att) {
      if (gapStart !== null) { gaps.push({ start: gapStart, end: d, len: d - gapStart }); gapStart = null; }
      continue;
    }
    if (gapStart === null) gapStart = d;
    if (hit.kind === "lead" && hit.net !== net) {
      const hp = hitAt(Math.max(0, d - 0.05)), hn = hitAt(Math.min(len, d + 0.05));
      if ((hp.kind === "lead" && hp.att === att) || (hn.kind === "lead" && hn.att === att)) foreignContacts++;
    }
  }
  if (gapStart !== null) gaps.push({ start: gapStart, end: len - 0.15, len: len - 0.15 - gapStart });
  let unauthorizedGaps = 0, minWhiteMarginMm = Infinity;
  for (const g of gaps) {
    if (g.len < 0.06) continue;
    let firstF = null, lastF = null;
    for (let s = g.start; s <= g.end; s += 0.005) {
      const h = hitAt(s);
      if (h.kind === "lead" && h.att !== att) { if (firstF === null) firstF = s; lastF = s; }
    }
    if (firstF === null) unauthorizedGaps++;
    else minWhiteMarginMm = Math.min(minWhiteMarginMm, firstF - g.start, g.end - lastF);
  }
  return { att, net, lengthMm: len, foreignContacts, unauthorizedGaps, minWhiteMarginMm: Number.isFinite(minWhiteMarginMm) ? Math.round(minWhiteMarginMm * 1000) / 1000 : null, gapCount: gaps.filter((g) => g.len >= 0.06).length };
}`;

/** Sample every attachment path in native Chromium DOM paint order at <=0.02 mm. */
export async function measurePaintedAttachments(page, svg, ir, deviceUid) {
  const embedded = embedPrintableFont(svg);
  const geom = await openSheet(page, embedded);
  const crossings = terminalLabelConductorFindings(geom);
  const dq13Attach = attachmentAudit(geom, ir);
  const dq13Strokes = strokesIncludingAttachments(geom);
  const nets = Object.fromEntries(netLookup(ir));
  const script = `(() => { ${COLLECT_LAYERS_FN} ${TOP_PAINT_FN} ${AUDIT_LEAD_FN}
    const root = document.querySelector("svg");
    const uid = ${JSON.stringify(deviceUid ?? null)};
    const netMap = ${JSON.stringify(nets)};
    const owner = uid ? root.querySelector('[data-device-uid="' + uid + '"]') : root;
    if (!owner) return { error: "Missing owner" };
    const layers = collectLayers(root);
    const leads = Array.from(owner.querySelectorAll('[data-terminal-attachment] path[data-electrical-role="terminal-lead"]')).filter((e) => !e.closest("[data-layout-port]"));
    return { rayReports: leads.map((lead) => auditLead(lead, layers, netMap)) };
  })()`;
  const native = await page.evaluate(script);
  return { crossings, dq13Attach, dq13Strokes, native };
}

function countAdjacentDistinctPixels(width, height, rgba, colorToNet) {
  const rgbToIdx = new Map(
    colorToNet.map((entry, ci) => [
      (entry.rgb[0] << 16) | (entry.rgb[1] << 8) | entry.rgb[2],
      ci,
    ]),
  );
  const netIndex = new Int16Array(width * height).fill(-1);
  for (let i = 0; i < width * height; i++) {
    const key = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    const ci = rgbToIdx.get(key);
    if (ci !== undefined) netIndex[i] = ci;
  }
  let adjacent = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const a = netIndex[y * width + x];
      if (a < 0) continue;
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1],
      ]) {
        const b = netIndex[(y + dy) * width + (x + dx)];
        if (b >= 0 && b !== a) adjacent++;
      }
    }
  }
  return adjacent;
}

/** Colour-coded provenance raster check: proves zero adjacent distinct-net pixels. */
export async function checkProvenanceRasterSeparation(
  page,
  svg,
  ir,
  deviceUid,
) {
  const embedded = embedPrintableFont(svg);
  await displaySheet(page, embedded);
  const nets = Object.fromEntries(netLookup(ir));
  const prep = await page.evaluate(
    ({ uid, netMap }) => {
      const root = document.querySelector("svg");
      const owner = uid
        ? root.querySelector(`[data-device-uid="${uid}"]`)
        : root;
      if (!owner) return null;
      root.setAttribute("shape-rendering", "crispEdges");
      for (const el of root.querySelectorAll(
        "text,[data-terminal-marker],[data-circuit-mark],[data-circuit-tag-lane] > g[data-device-tag]",
      ))
        el.setAttribute("visibility", "hidden");
      const netColor = new Map();
      const leads = Array.from(
        owner.querySelectorAll(
          '[data-terminal-attachment] path[data-electrical-role="terminal-lead"]',
        ),
      ).filter((e) => !e.closest("[data-layout-port]"));
      const colorToNet = [];
      for (const lead of leads) {
        const att = lead
          .closest("[data-terminal-attachment]")
          .getAttribute("data-terminal-attachment");
        const net = netMap[att] ?? `unattached:${att}`;
        if (!netColor.has(net)) {
          const id = netColor.size + 1;
          const rgb = [id & 255, (id >> 8) & 255, 128];
          netColor.set(net, rgb);
          colorToNet.push({ net, rgb });
        }
        const [r, g, b] = netColor.get(net);
        lead.setAttribute("stroke", `rgb(${r},${g},${b})`);
      }
      const box = owner.getBoundingClientRect();
      return {
        clip: {
          x: Math.max(0, Math.floor(box.x) - 2),
          y: Math.max(0, Math.floor(box.y) - 2),
          width: Math.ceil(box.width) + 4,
          height: Math.ceil(box.height) + 4,
        },
        colorToNet,
      };
    },
    { uid: deviceUid ?? null, netMap: nets },
  );
  if (!prep) return { adjacentDistinctNetPixels: -1, error: "Owner not found" };
  const png = await page.screenshot({ clip: prep.clip });
  const { width, height, rgba } = decodePng(png);
  return {
    adjacentDistinctNetPixels: countAdjacentDistinctPixels(
      width,
      height,
      rgba,
      prep.colorToNet,
    ),
    distinctNets: prep.colorToNet.length,
  };
}
