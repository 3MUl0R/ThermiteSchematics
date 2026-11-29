// Native Chromium painted-connectivity & distinct-origin separation oracle (#667, #672).
// Selects actual device owner appearance groups (never junction circles or layout ports),
// enforces 100% visible lead coverage honoring visibility/display/opacity/stroke-opacity/stroke,
// distinguishes physical origins even on shared nets, verifies actual painted pixels per color
// and along every measured lead, and enforces >= 0.30 mm crossing white gaps.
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

const VISIBILITY_FN = `function parseColorAlpha(colorStr) {
  if (!colorStr || colorStr === "none" || colorStr === "transparent") return 0;
  const m = colorStr.match(/^rgba\\([^,]+,[^,]+,[^,]+,\\s*([0-9.eE+-]+)\\s*\\)$/);
  return m ? parseFloat(m[1]) : 1;
}
function effectiveOpacity(el, root) {
  let op = 1;
  for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
    const cs = getComputedStyle(cur);
    if (cs.display === "none") return 0;
    const v = parseFloat(cs.opacity);
    if (!Number.isFinite(v) || v <= 0) return 0;
    op *= v;
    if (cur === root) break;
  }
  return op;
}
function elementPaintState(el, root) {
  const css = getComputedStyle(el);
  const effOp = css.visibility === "visible" ? effectiveOpacity(el, root) : 0;
  const sOp = parseFloat(css.strokeOpacity);
  const fOp = parseFloat(css.fillOpacity);
  const strokeAlpha = effOp * (Number.isFinite(sOp) ? sOp : 1) * parseColorAlpha(css.stroke);
  const fillAlpha = effOp * (Number.isFinite(fOp) ? fOp : 1) * parseColorAlpha(css.fill);
  const hasStroke = strokeAlpha > 0 && css.stroke !== "none" && parseFloat(css.strokeWidth) > 0;
  const hasFill = fillAlpha > 0 && css.fill !== "none";
  return { css, hasStroke, hasFill };
}`;

const SELECT_OWNERS_FN = `function selectDeviceOwners(root, uid) {
  if (!uid) return [root];
  return Array.from(root.querySelectorAll('g[data-device-uid="' + uid + '"]')).filter(
    (el) => el.hasAttribute("data-circuit-functions") || Boolean(el.querySelector("[data-terminal-attachment]"))
  );
}
function originKeyFor(lead, ownerIdx) {
  const g = lead.closest("[data-terminal-attachment]");
  const att = g ? g.getAttribute("data-terminal-attachment") : "";
  const from = g ? (g.getAttribute("data-attachment-from") ?? "") : "";
  return ownerIdx + "|" + att + "|" + from;
}
function sourceStubOrigin(el, owner, ownerIdx) {
  if (!owner || el.getAttribute("data-source-stub") !== "true") return null;
  if (el.getAttribute("data-electrical-role") !== "terminal-lead") return null;
  if (el.tagName.toLowerCase() !== "line") return null;
  const x1 = parseFloat(el.getAttribute("x1")), y1 = parseFloat(el.getAttribute("y1"));
  if (!Number.isFinite(x1) || !Number.isFinite(y1)) return null;
  for (const g of owner.querySelectorAll("[data-terminal-attachment][data-attachment-from]")) {
    if (g.closest("[data-layout-port]")) continue;
    try {
      const from = JSON.parse(g.getAttribute("data-attachment-from"));
      if (Math.hypot(from.x - x1, from.y - y1) <= 0.01) {
        const att = g.getAttribute("data-terminal-attachment");
        return { att, originKey: ownerIdx + "|" + att + "|" + g.getAttribute("data-attachment-from") };
      }
    } catch { /* ignore malformed attribute */ }
  }
  return null;
}`;

const COLLECT_LAYERS_FN = `function collectLayers(root, owners) {
  const shapes = Array.from(root.querySelectorAll("path,line,polyline,rect,circle,polygon,ellipse"));
  const layers = [];
  for (let order = 0; order < shapes.length; order++) {
    const e = shapes[order];
    const { css, hasStroke, hasFill } = elementPaintState(e, root);
    if (!hasStroke && !hasFill) continue;
    const m = e.getScreenCTM();
    let inv = null;
    try { inv = m ? m.inverse() : null; } catch { inv = null; }
    const rect = e.getBoundingClientRect();
    const scale = m ? Math.hypot(m.a, m.b) || 1 : 1;
    const pad = Math.max(4, (parseFloat(css.strokeWidth) || 0) * scale * 2 + 2);
    const attGroup = e.closest("[data-terminal-attachment]");
    const ownerIdx = owners.findIndex((o) => o.contains(e));
    const stubMatch = !attGroup && ownerIdx >= 0 ? sourceStubOrigin(e, owners[ownerIdx], ownerIdx) : null;
    const att = attGroup ? attGroup.getAttribute("data-terminal-attachment") : (stubMatch ? stubMatch.att : null);
    const originKey = attGroup ? originKeyFor(e, ownerIdx) : (stubMatch ? stubMatch.originKey : null);
    layers.push({
      e, order, inv, hasStroke, hasFill, att, originKey,
      left: rect.left - pad, right: rect.right + pad, top: rect.top - pad, bottom: rect.bottom + pad,
      isLead: e.getAttribute("data-electrical-role") === "terminal-lead" && Boolean(attGroup || stubMatch),
      isWhiteStroke: css.stroke === "rgb(255, 255, 255)" || css.stroke === "white",
      isWhiteFill: css.fill === "rgb(255, 255, 255)" || css.fill === "white",
    });
  }
  return layers;
}`;

const TOP_PAINT_FN = `function topPaintAt(layers, netMap, sx, sy) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (!l.inv || sx < l.left || sx > l.right || sy < l.top || sy > l.bottom) continue;
    const pt = new DOMPoint(sx, sy).matrixTransform(l.inv);
    if (l.hasStroke && l.e.isPointInStroke(pt)) {
      if (l.isWhiteStroke) return { kind: "white", order: l.order };
      return { kind: l.isLead ? "lead" : "other-dark", att: l.att, originKey: l.originKey, net: l.att ? (netMap[l.att] ?? "unattached:" + l.att) : null, order: l.order };
    }
    if (l.hasFill && l.e.isPointInFill(pt)) {
      if (l.isWhiteFill) return { kind: "white", order: l.order };
      return { kind: "other-dark", att: l.att, originKey: l.originKey, net: null, order: l.order };
    }
  }
  return { kind: "bg", order: -1 };
}`;

const AUDIT_LEAD_FN = `function refineEdge(hitAt, lo, hi, isOwn) {
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (isOwn(hitAt(mid))) lo = mid; else hi = mid;
  }
  return hi;
}
function auditLead(lead, ownerIdx, root, layers, netMap) {
  const att = lead.closest("[data-terminal-attachment]").getAttribute("data-terminal-attachment");
  const originKey = originKeyFor(lead, ownerIdx);
  const net = netMap[att] ?? "unattached:" + att;
  const { hasStroke: visible } = elementPaintState(lead, root);
  const m = lead.getScreenCTM();
  const len = typeof lead.getTotalLength === "function" ? lead.getTotalLength() : 0;
  if (!visible || !m || len <= 0) {
    return { att, originKey, net, visible, visibleSamples: 0, totalSamples: 0, lengthMm: Math.round(len * 1000) / 1000, foreignContacts: 0, foreignOriginContacts: 0, unauthorizedGaps: 1, maxUnauthorizedGapMm: Math.round(Math.max(len, 1) * 1000) / 1000, minWhiteMarginMm: null };
  }
  const hitAt = (d) => { const lp = lead.getPointAtLength(d); const sp = new DOMPoint(lp.x, lp.y).matrixTransform(m); return topPaintAt(layers, netMap, sp.x, sp.y); };
  const isOwn = (h) => h.kind === "lead" && h.originKey === originKey;
  const startD = len > 0.85 ? 0.805 : 0.01;
  const endD = Math.max(startD, len - 0.005);
  const step = Math.min(0.02, Math.max(0.005, len / 400));
  const rawGaps = [];
  let gapStart = null, foreignContacts = 0, foreignOriginContacts = 0, visibleSamples = 0, totalSamples = 0;
  for (let d = startD; d <= endD + 1e-6; d += step) {
    const cd = Math.min(d, endD);
    totalSamples++;
    const hit = hitAt(cd);
    if (isOwn(hit)) {
      visibleSamples++;
      if (gapStart !== null) { rawGaps.push({ start: gapStart, end: cd }); gapStart = null; }
      continue;
    }
    if (gapStart === null) gapStart = cd;
    if (hit.kind === "lead" && hit.originKey !== originKey) {
      const hp = hitAt(Math.max(startD, cd - 0.03)), hn = hitAt(Math.min(endD, cd + 0.03));
      if (isOwn(hp) || isOwn(hn)) { foreignOriginContacts++; if (hit.net !== net) foreignContacts++; }
    }
  }
  if (gapStart !== null) rawGaps.push({ start: gapStart, end: endD });
  let unauthorizedGaps = 0, maxUnauthorizedGapMm = 0, minWhiteMarginMm = Infinity;
  for (const rg of rawGaps) {
    const gs = rg.start > startD ? refineEdge(hitAt, Math.max(startD, rg.start - step), rg.start, isOwn) : rg.start;
    const ge = rg.end < endD ? refineEdge(hitAt, Math.min(endD, rg.end + step), rg.end, isOwn) : rg.end;
    const gLen = ge - gs;
    if (gLen < 0.04) continue;
    let firstF = null, lastF = null;
    for (let s = gs; s <= ge + 1e-6; s += 0.002) {
      const h = hitAt(Math.min(s, ge));
      if (h.kind === "lead" && h.originKey !== originKey) { if (firstF === null) firstF = s; lastF = s; }
    }
    if (firstF === null) { unauthorizedGaps++; maxUnauthorizedGapMm = Math.max(maxUnauthorizedGapMm, gLen); }
    else {
      const leftF = refineEdge(hitAt, Math.max(gs, firstF - 0.004), firstF, (h) => !(h.kind === "lead" && h.originKey !== originKey));
      const rightF = refineEdge(hitAt, Math.min(ge, lastF + 0.004), lastF, (h) => !(h.kind === "lead" && h.originKey !== originKey));
      minWhiteMarginMm = Math.min(minWhiteMarginMm, leftF - gs, ge - rightF);
    }
  }
  return { att, originKey, net, visible, visibleSamples, totalSamples, lengthMm: Math.round(len * 1000) / 1000, foreignContacts, foreignOriginContacts, unauthorizedGaps, maxUnauthorizedGapMm: Math.round(maxUnauthorizedGapMm * 1000) / 1000, minWhiteMarginMm: Number.isFinite(minWhiteMarginMm) ? Math.round(minWhiteMarginMm * 1000) / 1000 : null };
}`;

const AUDIT_MARKS_FN = `function auditCircuitMarks(owners, layers, netMap) {
  const roles = new Set(["contact-blade", "contact-path", "terminal-lead", "coil-body", "element-body", "element-path"]);
  let marksSampled = 0, markViolations = 0;
  for (const owner of owners) {
    for (const mark of owner.querySelectorAll("[data-circuit-mark]")) {
      const fnGroup = mark.closest("[data-function-key]") ?? owner;
      const landingPts = [];
      for (const ag of fnGroup.querySelectorAll("[data-terminal-attachment][data-attachment-to]")) {
        const to = JSON.parse(ag.getAttribute("data-attachment-to"));
        const gm = ag.getScreenCTM();
        if (gm) landingPts.push(new DOMPoint(to.x, to.y).matrixTransform(gm));
      }
      const nearLanding = (sp, pxPerMm) => landingPts.some((lp) => Math.hypot(sp.x - lp.x, sp.y - lp.y) <= 0.12 * pxPerMm);
      for (const el of mark.querySelectorAll("line,polyline,path,rect")) {
        if (!roles.has(el.getAttribute("data-electrical-role"))) continue;
        if (typeof el.getTotalLength !== "function") continue;
        const m = el.getScreenCTM(), len = el.getTotalLength();
        if (!m || len <= 0) continue;
        const pxPerMm = Math.hypot(m.a, m.b) || 1;
        marksSampled++;
        const steps = Math.max(4, Math.ceil(len / 0.02));
        for (let i = 0; i <= steps; i++) {
          const lp = el.getPointAtLength((len * i) / steps);
          const sp = new DOMPoint(lp.x, lp.y).matrixTransform(m);
          if (nearLanding(sp, pxPerMm)) continue;
          const hit = topPaintAt(layers, netMap, sp.x, sp.y);
          if (hit.kind === "white" || hit.kind === "lead") { markViolations++; break; }
        }
      }
    }
  }
  return { marksSampled, markViolations };
}`;

/** Sample every attachment path and mark primitive in native Chromium DOM paint order. */
export async function measurePaintedAttachments(page, svg, ir, deviceUid) {
  const embedded = embedPrintableFont(svg);
  const geom = await openSheet(page, embedded);
  const crossings = terminalLabelConductorFindings(geom);
  const dq13Attach = attachmentAudit(geom, ir);
  const dq13Strokes = strokesIncludingAttachments(geom);
  const nets = Object.fromEntries(netLookup(ir));
  const script = `(() => { ${VISIBILITY_FN} ${SELECT_OWNERS_FN} ${COLLECT_LAYERS_FN} ${TOP_PAINT_FN} ${AUDIT_LEAD_FN} ${AUDIT_MARKS_FN}
    const root = document.querySelector("svg");
    const uid = ${JSON.stringify(deviceUid ?? null)};
    const netMap = ${JSON.stringify(nets)};
    const owners = selectDeviceOwners(root, uid);
    if (!owners.length) return { error: "Missing device owner appearance group" };
    const layers = collectLayers(root, owners);
    const svgDeviceAttachments = Array.from(root.querySelectorAll("[data-terminal-attachment]")).filter((g) => {
      if (!uid) return true;
      try { return JSON.parse(g.getAttribute("data-terminal-attachment"))[0] === uid; } catch { return false; }
    }).length;
    let emittedAttachments = 0;
    const rayReports = [];
    for (let oi = 0; oi < owners.length; oi++) {
      const owner = owners[oi];
      const groups = Array.from(owner.querySelectorAll("[data-terminal-attachment]")).filter((e) => !e.closest("[data-layout-port]"));
      emittedAttachments += groups.length;
      const leads = Array.from(owner.querySelectorAll('[data-terminal-attachment] path[data-electrical-role="terminal-lead"]')).filter((e) => !e.closest("[data-layout-port]"));
      for (const lead of leads) rayReports.push(auditLead(lead, oi, root, layers, netMap));
    }
    const invisibleLeads = rayReports.filter((r) => !r.visible || r.visibleSamples === 0).length;
    const markAudit = auditCircuitMarks(owners, layers, netMap);
    return { ownerCount: owners.length, emittedAttachments, svgDeviceAttachments, measuredLeads: rayReports.length, invisibleLeads, rayReports, ...markAudit };
  })()`;
  const native = await page.evaluate(script);
  return { crossings, dq13Attach, dq13Strokes, native };
}

function buildOriginIndexRaster(width, height, rgba, entries) {
  const rgbToEntry = new Map(
    entries.map((entry, idx) => [
      (entry.rgb[0] << 16) | (entry.rgb[1] << 8) | entry.rgb[2],
      idx,
    ]),
  );
  const originIdx = new Int32Array(width * height).fill(-1);
  const colorPixelCounts = new Int32Array(entries.length);
  for (let i = 0; i < width * height; i++) {
    const key = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    const idx = rgbToEntry.get(key);
    if (idx !== undefined) {
      originIdx[i] = idx;
      colorPixelCounts[idx]++;
    }
  }
  return { originIdx, colorPixelCounts };
}

function countAdjacentOrigins(width, height, originIdx, entries) {
  let adjacentDistinctOriginPixels = 0;
  let adjacentDistinctNetPixels = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const a = originIdx[y * width + x];
      if (a < 0) continue;
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1],
      ]) {
        const b = originIdx[(y + dy) * width + (x + dx)];
        if (b < 0 || b === a) continue;
        adjacentDistinctOriginPixels++;
        if (entries[a].net !== entries[b].net) adjacentDistinctNetPixels++;
      }
    }
  }
  return { adjacentDistinctOriginPixels, adjacentDistinctNetPixels };
}

function hasPixelInWindow(originIdx, width, height, px, py, radius, matchFn) {
  const x0 = Math.max(0, px - radius);
  const x1 = Math.min(width - 1, px + radius);
  const y0 = Math.max(0, py - radius);
  const y1 = Math.min(height - 1, py + radius);
  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) if (matchFn(originIdx[row + x])) return true;
  }
  return false;
}

function auditSingleLeadRaster(ls, originIdx, width, height, clip) {
  if (!ls.visible || !ls.samples.length)
    return {
      att: ls.att,
      originKey: ls.originKey,
      visible: ls.visible,
      totalSamples: ls.samples.length,
      paintedSamples: 0,
      missingInkGaps: 1,
    };
  const scaleX = width / clip.width;
  const scaleY = height / clip.height;
  let paintedSamples = 0;
  let missingInkGaps = 0;
  let runLen = 0;
  let runHasForeign = false;
  const finishRun = () => {
    if (runLen >= 2 && !runHasForeign) missingInkGaps++;
    runLen = 0;
    runHasForeign = false;
  };
  for (const [sx, sy] of ls.samples) {
    const px = Math.round((sx - clip.x) * scaleX);
    const py = Math.round((sy - clip.y) * scaleY);
    const own = hasPixelInWindow(
      originIdx,
      width,
      height,
      px,
      py,
      1,
      (v) => v === ls.entryIdx,
    );
    if (own) {
      paintedSamples++;
      finishRun();
      continue;
    }
    runLen++;
    if (
      !runHasForeign &&
      hasPixelInWindow(
        originIdx,
        width,
        height,
        px,
        py,
        2,
        (v) => v >= 0 && v !== ls.entryIdx,
      )
    )
      runHasForeign = true;
  }
  finishRun();
  if (paintedSamples === 0 && missingInkGaps === 0) missingInkGaps = 1;
  return {
    att: ls.att,
    originKey: ls.originKey,
    visible: ls.visible,
    totalSamples: ls.samples.length,
    paintedSamples,
    missingInkGaps,
  };
}

function unionOwnerBoxes(boxes) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const b of boxes) {
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  return {
    x: Math.max(0, Math.floor(left) - 2),
    y: Math.max(0, Math.floor(top) - 2),
    width: Math.ceil(right - left) + 4,
    height: Math.ceil(bottom - top) + 4,
  };
}

const PROVENANCE_PREP_FN = `function sampleLeadViewportPoints(lead) {
  const m = lead.getScreenCTM();
  const len = typeof lead.getTotalLength === "function" ? lead.getTotalLength() : 0;
  if (!m || len <= 0) return { len, samples: [] };
  const startD = len > 0.85 ? 0.805 : Math.min(len * 0.1, 0.05);
  const endD = Math.max(startD, len - 0.05);
  const span = Math.max(0, endD - startD);
  const count = Math.max(5, Math.min(600, Math.ceil(span / 0.15) + 1));
  const samples = [];
  for (let k = 0; k < count; k++) {
    const d = count === 1 ? startD : startD + (span * k) / (count - 1);
    const lp = lead.getPointAtLength(d);
    const sp = new DOMPoint(lp.x, lp.y).matrixTransform(m);
    samples.push([sp.x, sp.y]);
  }
  return { len, samples };
}
function prepareProvenance(uid, netMap) {
  const root = document.querySelector("svg");
  const owners = selectDeviceOwners(root, uid);
  if (!owners.length) return null;
  root.setAttribute("shape-rendering", "crispEdges");
  for (const el of root.querySelectorAll(
    "text,[data-terminal-marker],[data-circuit-mark],[data-circuit-tag-lane] > g[data-device-tag]",
  ))
    el.setAttribute("visibility", "hidden");
  const originColor = new Map(), originEntryIdx = new Map(), visibleOrigins = new Set();
  const entries = [], leadSamples = [], distinctNets = new Set(), boxes = [];
  let emittedAttachments = 0, measuredLeads = 0;
  for (let oi = 0; oi < owners.length; oi++) {
    const owner = owners[oi];
    boxes.push(owner.getBoundingClientRect());
    emittedAttachments += Array.from(owner.querySelectorAll("[data-terminal-attachment]")).filter((e) => !e.closest("[data-layout-port]")).length;
    const leads = Array.from(owner.querySelectorAll('[data-terminal-attachment] path[data-electrical-role="terminal-lead"]')).filter((e) => !e.closest("[data-layout-port]"));
    for (const lead of leads) {
      measuredLeads++;
      const g = lead.closest("[data-terminal-attachment]");
      const att = g.getAttribute("data-terminal-attachment");
      const originKey = originKeyFor(lead, oi);
      const net = netMap[att] ?? ("unattached:" + att);
      distinctNets.add(net);
      if (!originColor.has(originKey)) {
        const id = originColor.size + 1;
        const rgb = [id & 255, (id >> 8) & 255, 128];
        originColor.set(originKey, rgb);
        originEntryIdx.set(originKey, entries.length);
        entries.push({ originKey, net, rgb });
      }
      const { hasStroke: visible } = elementPaintState(lead, root);
      const { len, samples } = visible ? sampleLeadViewportPoints(lead) : { len: 0, samples: [] };
      if (visible) {
        visibleOrigins.add(originKey);
        const [r, g2, b] = originColor.get(originKey);
        lead.setAttribute("stroke", "rgb(" + r + "," + g2 + "," + b + ")");
      }
      leadSamples.push({ att, originKey, entryIdx: originEntryIdx.get(originKey), visible, lengthMm: Math.round(len * 1000) / 1000, samples });
    }
    for (const stub of owner.querySelectorAll('line[data-source-stub="true"][data-electrical-role="terminal-lead"]')) {
      const match = sourceStubOrigin(stub, owner, oi);
      if (!match || !visibleOrigins.has(match.originKey)) continue;
      if (!elementPaintState(stub, root).hasStroke) continue;
      const [r, g2, b] = originColor.get(match.originKey);
      stub.setAttribute("stroke", "rgb(" + r + "," + g2 + "," + b + ")");
    }
  }
  return { boxes, entries, leadSamples, emittedAttachments, measuredLeads, distinctOrigins: entries.length, distinctNets: distinctNets.size };
}`;

/** Colour-coded per-physical-origin provenance raster check (distinguishes origins even on shared nets). */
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
    `(() => { ${VISIBILITY_FN} ${SELECT_OWNERS_FN} ${PROVENANCE_PREP_FN} return prepareProvenance(${JSON.stringify(deviceUid ?? null)}, ${JSON.stringify(nets)}); })()`,
  );
  if (!prep)
    return {
      adjacentDistinctOriginPixels: -1,
      adjacentDistinctNetPixels: -1,
      emittedAttachments: 0,
      measuredLeads: 0,
      distinctOrigins: 0,
      distinctNets: 0,
      paintedOriginColors: 0,
      missingOriginColors: 0,
      paintedLeads: 0,
      unpaintedLeads: 0,
      leadRasterReports: [],
      error: "Device owner appearance group not found",
    };
  const clip = unionOwnerBoxes(prep.boxes);
  const png = await page.screenshot({ clip });
  const { width, height, rgba } = decodePng(png);
  const { originIdx, colorPixelCounts } = buildOriginIndexRaster(
    width,
    height,
    rgba,
    prep.entries,
  );
  const counts = countAdjacentOrigins(width, height, originIdx, prep.entries);
  let missingOriginColors = 0;
  for (let i = 0; i < colorPixelCounts.length; i++)
    if (colorPixelCounts[i] === 0) missingOriginColors++;
  const leadRasterReports = prep.leadSamples.map((ls) =>
    auditSingleLeadRaster(ls, originIdx, width, height, clip),
  );
  const unpaintedLeads = leadRasterReports.filter(
    (r) => !r.visible || r.paintedSamples === 0 || r.missingInkGaps > 0,
  ).length;
  return {
    ...counts,
    emittedAttachments: prep.emittedAttachments,
    measuredLeads: prep.measuredLeads,
    distinctOrigins: prep.distinctOrigins,
    distinctNets: prep.distinctNets,
    paintedOriginColors: prep.entries.length - missingOriginColors,
    missingOriginColors,
    paintedLeads: leadRasterReports.length - unpaintedLeads,
    unpaintedLeads,
    leadRasterReports,
  };
}
