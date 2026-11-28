// Native Chromium painted-connectivity & distinct-origin separation oracle (#667).
// Selects actual device owner appearance groups (never junction circles or layout ports),
// enforces 100% lead coverage, distinguishes physical origins even on shared nets,
// samples endpoint regions + contact blade tips, and enforces >= 0.30 mm crossing white gaps.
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
}`;

const COLLECT_LAYERS_FN = `function collectLayers(root, owners) {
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
    const attGroup = e.closest("[data-terminal-attachment]");
    const att = attGroup ? attGroup.getAttribute("data-terminal-attachment") : null;
    const ownerIdx = owners.findIndex((o) => o.contains(e));
    const originKey = attGroup ? originKeyFor(e, ownerIdx) : null;
    layers.push({
      e, order, inv, hasStroke, hasFill, att, originKey,
      isLead: e.getAttribute("data-electrical-role") === "terminal-lead" && Boolean(attGroup),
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
function auditLead(lead, ownerIdx, layers, netMap) {
  const m = lead.getScreenCTM(), len = lead.getTotalLength();
  const att = lead.closest("[data-terminal-attachment]").getAttribute("data-terminal-attachment");
  const originKey = originKeyFor(lead, ownerIdx);
  const net = netMap[att] ?? "unattached:" + att;
  const hitAt = (d) => { const lp = lead.getPointAtLength(d); const sp = new DOMPoint(lp.x, lp.y).matrixTransform(m); return topPaintAt(layers, netMap, sp.x, sp.y); };
  const isOwn = (h) => h.kind === "lead" && h.originKey === originKey;
  const startD = len > 0.85 ? 0.805 : 0.01;
  const endD = Math.max(startD, len - 0.005);
  const step = Math.min(0.02, Math.max(0.005, len / 400));
  const rawGaps = [];
  let gapStart = null, foreignContacts = 0, foreignOriginContacts = 0;
  for (let d = startD; d <= endD + 1e-6; d += step) {
    const cd = Math.min(d, endD);
    const hit = hitAt(cd);
    if (isOwn(hit)) {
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
  return { att, originKey, net, lengthMm: Math.round(len * 1000) / 1000, foreignContacts, foreignOriginContacts, unauthorizedGaps, maxUnauthorizedGapMm: Math.round(maxUnauthorizedGapMm * 1000) / 1000, minWhiteMarginMm: Number.isFinite(minWhiteMarginMm) ? Math.round(minWhiteMarginMm * 1000) / 1000 : null };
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
  const script = `(() => { ${SELECT_OWNERS_FN} ${COLLECT_LAYERS_FN} ${TOP_PAINT_FN} ${AUDIT_LEAD_FN} ${AUDIT_MARKS_FN}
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
      for (const lead of leads) rayReports.push(auditLead(lead, oi, layers, netMap));
    }
    const markAudit = auditCircuitMarks(owners, layers, netMap);
    return { ownerCount: owners.length, emittedAttachments, svgDeviceAttachments, measuredLeads: rayReports.length, rayReports, ...markAudit };
  })()`;
  const native = await page.evaluate(script);
  return { crossings, dq13Attach, dq13Strokes, native };
}

function countAdjacentPixels(width, height, rgba, entries) {
  const rgbToEntry = new Map(
    entries.map((entry, idx) => [
      (entry.rgb[0] << 16) | (entry.rgb[1] << 8) | entry.rgb[2],
      idx,
    ]),
  );
  const originIdx = new Int32Array(width * height).fill(-1);
  for (let i = 0; i < width * height; i++) {
    const key = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    const idx = rgbToEntry.get(key);
    if (idx !== undefined) originIdx[i] = idx;
  }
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

const PROVENANCE_PREP_FN = `function prepareProvenance(uid, netMap) {
  const root = document.querySelector("svg");
  const owners = selectDeviceOwners(root, uid);
  if (!owners.length) return null;
  root.setAttribute("shape-rendering", "crispEdges");
  for (const el of root.querySelectorAll(
    "text,[data-terminal-marker],[data-circuit-mark],[data-circuit-tag-lane] > g[data-device-tag]",
  ))
    el.setAttribute("visibility", "hidden");
  const originColor = new Map(), entries = [], distinctNets = new Set(), boxes = [];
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
        entries.push({ originKey, net, rgb });
      }
      const [r, g2, b] = originColor.get(originKey);
      lead.setAttribute("stroke", "rgb(" + r + "," + g2 + "," + b + ")");
    }
  }
  return { boxes, entries, emittedAttachments, measuredLeads, distinctOrigins: entries.length, distinctNets: distinctNets.size };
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
    `(() => { ${SELECT_OWNERS_FN} ${PROVENANCE_PREP_FN} return prepareProvenance(${JSON.stringify(deviceUid ?? null)}, ${JSON.stringify(nets)}); })()`,
  );
  if (!prep)
    return {
      adjacentDistinctOriginPixels: -1,
      adjacentDistinctNetPixels: -1,
      emittedAttachments: 0,
      measuredLeads: 0,
      distinctOrigins: 0,
      distinctNets: 0,
      error: "Device owner appearance group not found",
    };
  const png = await page.screenshot({ clip: unionOwnerBoxes(prep.boxes) });
  const { width, height, rgba } = decodePng(png);
  const counts = countAdjacentPixels(width, height, rgba, prep.entries);
  return {
    ...counts,
    emittedAttachments: prep.emittedAttachments,
    measuredLeads: prep.measuredLeads,
    distinctOrigins: prep.distinctOrigins,
    distinctNets: prep.distinctNets,
  };
}
