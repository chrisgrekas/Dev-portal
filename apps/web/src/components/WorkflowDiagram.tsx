import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs/lib/elk-api';
import type { WorkflowGraph } from '../api/types';
import { Link } from 'react-router-dom';
import { ErrorState, Icon, IconButton, Loading } from './ui';

export type StepPosition = { stepId: number; x: number; y: number };

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2;

/*
 * Διάγραμμα ροής workflow (Φάση 4).
 * Το σχήμα κάθε κόμβου προκύπτει από τις μεταβάσεις του:
 *   - χωρίς εισόδους (αρχή) ή χωρίς εξόδους (τέλος) → «χάπι»
 *   - 2+ έξοδοι → ρόμβος απόφασης
 *   - αλλιώς → βήμα (ορθογώνιο)
 * Τη διάταξη την κάνει το ELK (layered, ορθογώνια βέλη), φορτωμένο on demand.
 * Οι editors μετακινούν βήματα σέρνοντάς τα· οι θέσεις αποθηκεύονται (posX/posY) και
 * τα βέλη των βημάτων που δεν είναι στη θέση του ELK σχεδιάζονται από εδώ (route()).
 */

type Kind = 'terminal' | 'process' | 'decision';
type Point = { x: number; y: number };

interface LaidNode {
  id: number;
  name: string;
  kind: Kind;
  rulesetCount: number;
  notes: string | null;
  color: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Ετικέτες rulesets δίπλα στο βήμα (θέση από το ELK, σχετική με το canvas) */
  tags?: { items: { id: number; name: string }[]; more: number; x: number; y: number; w: number; h: number };
}
interface LaidEdge {
  id: number;
  source: number;
  target: number;
  points: Point[];
  label?: { text: string; x: number; y: number; w: number; h: number };
}
interface Layout {
  width: number;
  height: number;
  nodes: LaidNode[];
  edges: LaidEdge[];
}

const BASE: Record<Kind, { w: number; h: number }> = {
  terminal: { w: 176, h: 58 },
  process: { w: 176, h: 76 },
  decision: { w: 200, h: 112 },
};
const LINE_H = 18;
const LABEL_FONT = '500 13px "Inter Variable", -apple-system, "Segoe UI", sans-serif';
const NODE_FONT = '500 14.5px "Inter Variable", -apple-system, "Segoe UI", sans-serif';
const PAD = 32;
const DRAG_THRESHOLD = 4; // px πριν θεωρηθεί σύρσιμο (αλλιώς είναι κλικ)
// Ετικέτες rulesets δίπλα στο βήμα
const TAG_FONT = '500 12px "JetBrains Mono", ui-monospace, "SF Mono", Consolas, monospace';
const TAG_H = 22;
const TAG_GAP = 4;
const TAG_PAD_X = 9;
const TAG_MAX = 3; // περισσότερα → «+N ακόμα»
const SHOW_RULESETS_KEY = 'wf.showRulesets';

function tagsOf(rulesets: { id: number; name: string }[]) {
  const shown = rulesets.slice(0, TAG_MAX);
  const more = rulesets.length - shown.length;
  const texts = more > 0 ? [...shown.map((r) => r.name), `+${more} ακόμα`] : shown.map((r) => r.name);
  const w = Math.ceil(Math.max(...texts.map((t) => textWidth(t, TAG_FONT))) + TAG_PAD_X * 2 + 2);
  const h = texts.length * TAG_H + (texts.length - 1) * TAG_GAP;
  return { items: shown.map((r) => ({ id: r.id, name: r.name })), more, w, h };
}

let canvas: HTMLCanvasElement | null = null;
function textWidth(text: string, font: string) {
  canvas ??= document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return text.length * 8;
  ctx.font = font;
  return ctx.measureText(text).width;
}

/** Πόσες γραμμές πιάνει το όνομα σε δοσμένο πλάτος (word wrap). */
function lineCount(text: string, maxW: number) {
  let lines = 1;
  let current = '';
  for (const word of text.split(/\s+/)) {
    const next = current ? `${current} ${word}` : word;
    if (current && textWidth(next, NODE_FONT) > maxW) {
      lines++;
      current = word;
    } else current = next;
  }
  return lines;
}

function classify(graph: WorkflowGraph) {
  const inc = new Map<number, number>();
  const out = new Map<number, number>();
  const labeledOut = new Set<number>();
  for (const e of graph.edges) {
    if (e.source === e.target) continue; // μετάβαση στον εαυτό του: δεν αλλάζει αν είναι αρχή/τέλος/απόφαση
    out.set(e.source, (out.get(e.source) ?? 0) + 1);
    inc.set(e.target, (inc.get(e.target) ?? 0) + 1);
    if (e.label?.trim()) labeledOut.add(e.source);
  }
  const kinds = new Map<number, Kind>();
  for (const n of graph.nodes) {
    const i = inc.get(n.id) ?? 0;
    const o = out.get(n.id) ?? 0;
    // Αν διάλεξε σχήμα ο χρήστης, αυτό. Αλλιώς:
    // απόφαση = 2+ έξοδοι ΜΕ ετικέτες (Yes/No κ.λπ.). Σε ροές καταστάσεων χωρίς ετικέτες μένει ορθογώνιο.
    kinds.set(n.id, n.shape ?? (o >= 2 && labeledOut.has(n.id) ? 'decision' : i === 0 || o === 0 ? 'terminal' : 'process'));
  }
  return kinds;
}

type Direction = 'RIGHT' | 'DOWN';
type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

/** Το μέσο κάθε πλευράς (στον ρόμβο = οι κορυφές του). */
function sidePoint(n: { x: number; y: number; w: number; h: number }, side: Side): Point {
  if (side === 'top') return { x: n.x + n.w / 2, y: n.y };
  if (side === 'bottom') return { x: n.x + n.w / 2, y: n.y + n.h };
  if (side === 'left') return { x: n.x, y: n.y + n.h / 2 };
  return { x: n.x + n.w, y: n.y + n.h / 2 };
}

/** Η τελεία του βήματος που είναι πιο κοντά στο σημείο (για να «κουμπώνει» η γραμμή). */
function nearestSide(n: { x: number; y: number; w: number; h: number }, from: Point) {
  let best = sidePoint(n, 'top');
  for (const s of SIDES) {
    const p = sidePoint(n, s);
    if (Math.hypot(p.x - from.x, p.y - from.y) < Math.hypot(best.x - from.x, best.y - from.y)) best = p;
  }
  return `${best.x},${best.y}`;
}

async function computeLayout(graph: WorkflowGraph, direction: Direction): Promise<Layout> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  await document.fonts?.ready;
  const elk = new ELK();
  const kinds = classify(graph);
  const order = new Map(graph.nodes.map((n) => [n.id, n.order]));
  const sizes = new Map<number, { w: number; h: number }>();

  // Οι ρόμβοι έχουν σταθερά σημεία σύνδεσης στις 4 κορυφές τους.
  const decisionOut = new Map<number, string[]>();
  const children: ElkNode[] = [...graph.nodes].sort((a, b) => a.order - b.order || a.id - b.id).map((n) => {
    const kind = kinds.get(n.id)!;
    const base = BASE[kind];
    // Πλάτος ώστε η μεγαλύτερη λέξη να χωράει χωρίς να κόβεται.
    const longest = Math.max(...n.name.split(/\s+/).map((word) => textWidth(word, NODE_FONT)));
    const w = Math.ceil(kind === 'decision' ? Math.max(base.w, (longest + 10) / 0.58) : Math.max(base.w, longest + 44));
    const textW = kind === 'decision' ? w * 0.58 - 6 : w - 44;
    const extra = (lineCount(n.name, textW) - 1) * LINE_H;
    const h = base.h + extra * (kind === 'decision' ? 1.6 : 1);
    sizes.set(n.id, { w, h });
    const node: ElkNode = { id: `n${n.id}`, width: w, height: h };
    // Τα rulesets ως εξωτερική ετικέτα του κόμβου: το ELK κρατάει χώρο γι' αυτήν ώστε να μην πέφτει πάνω σε βέλη/βήματα.
    if (n.rulesets.length) {
      const t = tagsOf(n.rulesets);
      node.labels = [{ id: `t${n.id}`, text: 'rulesets', width: t.w, height: t.h }];
      node.layoutOptions = {
        // κάθετη ροή → δεξιά του βήματος· οριζόντια ροή → από κάτω (δεξιά θα έπεφτε πάνω στα βέλη)
        'elk.nodeLabels.placement': direction === 'DOWN' ? 'OUTSIDE V_CENTER H_RIGHT' : 'OUTSIDE V_BOTTOM H_CENTER',
        'elk.spacing.labelNode': '10',
      };
    }
    if (kind === 'decision') {
      const port = (side: string, x: number, y: number): ElkPort => ({
        id: `n${n.id}-${side}`,
        x,
        y,
        width: 0,
        height: 0,
        layoutOptions: { 'elk.port.side': side },
      });
      node.ports = [port('WEST', 0, h / 2), port('EAST', w, h / 2), port('SOUTH', w / 2, h), port('NORTH', w / 2, 0)];
      node.layoutOptions = { ...node.layoutOptions, 'elk.portConstraints': 'FIXED_POS' };
      decisionOut.set(n.id, direction === 'RIGHT' ? ['EAST', 'SOUTH', 'NORTH'] : ['SOUTH', 'EAST', 'WEST']);
    }
    return node;
  });

  // Έξοδοι ρόμβου: πρώτα οι «μπροστά» μεταβάσεις → δεξιά, μετά κάτω, μετά πάνω.
  const outPort = new Map<number, string>();
  for (const [nid, sides] of decisionOut) {
    const outs = graph.edges
      .filter((e) => e.source === nid)
      .sort((a, b) => {
        const fa = (order.get(a.target) ?? 0) > (order.get(nid) ?? 0) ? 0 : 1;
        const fb = (order.get(b.target) ?? 0) > (order.get(nid) ?? 0) ? 0 : 1;
        return fa - fb || (order.get(a.target) ?? 0) - (order.get(b.target) ?? 0);
      });
    outs.forEach((e, i) => outPort.set(e.id, `n${nid}-${sides[Math.min(i, sides.length - 1)]}`));
  }

  const edges: ElkExtendedEdge[] = graph.edges.map((e) => ({
    id: `e${e.id}`,
    sources: [outPort.get(e.id) ?? `n${e.source}`],
    targets: [kinds.get(e.target) === 'decision' ? `n${e.target}-${direction === 'RIGHT' ? 'WEST' : 'NORTH'}` : `n${e.target}`],
    labels: e.label ? [{ id: `l${e.id}`, text: e.label, width: textWidth(e.label, LABEL_FONT) + 14, height: 22 }] : [],
  }));

  const result = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': '[top=32,left=32,bottom=32,right=32]',
      'elk.spacing.nodeNode': '56',
      'elk.spacing.edgeNode': '32',
      'elk.spacing.edgeEdge': '20',
      'elk.spacing.edgeLabel': '6',
      'elk.layered.spacing.nodeNodeBetweenLayers': direction === 'RIGHT' ? '80' : '44',
      'elk.layered.spacing.edgeNodeBetweenLayers': '32',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      // Η σειρά των βημάτων ορίζει ποιες μεταβάσεις είναι «προς τα πίσω».
      'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.edgeLabels.placement': 'TAIL',
    },
    children,
    edges,
  });

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const laidNodes: LaidNode[] = (result.children ?? []).map((c) => {
      const id = Number(c.id.slice(1));
      const n = byId.get(id)!;
      const x = c.x ?? 0;
      const y = c.y ?? 0;
      const l = c.labels?.[0];
      const t = n.rulesets.length ? tagsOf(n.rulesets) : null;
      return {
        id,
        name: n.name,
        kind: kinds.get(id)!,
        rulesetCount: n.rulesets.length,
        notes: n.description,
        color: n.color,
        x,
        y,
        w: sizes.get(id)!.w,
        h: sizes.get(id)!.h,
        tags: t && l ? { ...t, x: x + (l.x ?? 0), y: y + (l.y ?? 0) } : undefined,
      };
    });
  const nodeById = new Map(laidNodes.map((n) => [n.id, n]));
  let minX = 0;
  const laidEdges: LaidEdge[] = (result.edges ?? []).map((e) => {
    const id = Number(e.id.slice(1));
    const src = graph.edges.find((x) => x.id === id)!;
    const l = e.labels?.[0];
    let label = l?.text ? { text: l.text, x: l.x ?? 0, y: l.y ?? 0, w: l.width ?? 0, h: l.height ?? 0 } : undefined;
    if (src.source === src.target) {
      const n = nodeById.get(src.source)!;
      if (label) label = { ...label, ...selfLoopLabel(n, label) };
      const points = selfLoop(n);
      minX = Math.min(minX, points[1].x - PAD / 2, label ? label.x - PAD / 2 : 0);
      return { id, source: src.source, target: src.target, points, label };
    }
    const s = e.sections?.[0];
    const points = s ? [s.startPoint, ...(s.bendPoints ?? []), s.endPoint] : [];
    return { id, source: src.source, target: src.target, points, label };
  });
  // αν μια θηλιά βγαίνει αριστερά από τον καμβά, μετακινούμε όλο το διάγραμμα δεξιά
  const shift = -minX;
  if (shift > 0) {
    for (const n of laidNodes) {
      n.x += shift;
      if (n.tags) n.tags.x += shift;
    }
    for (const e of laidEdges) {
      e.points = e.points.map((p) => ({ x: p.x + shift, y: p.y }));
      if (e.label) e.label.x += shift;
    }
  }
  return { width: (result.width ?? 0) + shift, height: result.height ?? 0, nodes: laidNodes, edges: laidEdges };
}

type Rect = { x: number; y: number; w: number; h: number };

/** Ορθογώνιο βέλος από το ένα βήμα στο άλλο (για βήματα που μετακινήθηκαν με το χέρι). */
/**
 * Θηλιά στην αριστερή πλευρά του βήματος (μετάβαση στον εαυτό του).
 * Τη σχεδιάζουμε πάντα εμείς: η θηλιά του ELK βγαίνει μόλις ~10px έξω και δεν διαβάζεται.
 */
const LOOP_OUT = 28;
function selfLoop(a: Rect): Point[] {
  const cy = a.y + a.h / 2;
  const dy = Math.min(14, a.h / 4);
  const X = a.x - LOOP_OUT;
  return [{ x: a.x, y: cy - dy }, { x: X, y: cy - dy }, { x: X, y: cy + dy }, { x: a.x, y: cy + dy }];
}
function selfLoopLabel(a: Rect, l: { w: number; h: number }) {
  return { x: a.x - LOOP_OUT - l.w - 4, y: a.y + a.h / 2 - l.h / 2 };
}

function route(a: Rect, b: Rect, shift: number): Point[] {
  if (a === b) return selfLoop(a);
  const GAP = 16;
  const acx = a.x + a.w / 2, acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
  let pts: Point[];
  if (b.y >= a.y + a.h + GAP || b.y + b.h <= a.y - GAP) {
    // από πάνω προς τα κάτω (ή ανάποδα): έξοδος κάτω/πάνω, «σκαλοπάτι» στη μέση
    const down = b.y > a.y;
    const s = { x: acx + shift, y: down ? a.y + a.h : a.y };
    const e = { x: bcx + shift, y: down ? b.y : b.y + b.h };
    const mid = (s.y + e.y) / 2;
    pts = [s, { x: s.x, y: mid }, { x: e.x, y: mid }, e];
  } else if (b.x >= a.x + a.w + GAP || b.x + b.w <= a.x - GAP) {
    const right = b.x > a.x;
    const s = { x: right ? a.x + a.w : a.x, y: acy + shift };
    const e = { x: right ? b.x : b.x + b.w, y: bcy + shift };
    const mid = (s.x + e.x) / 2;
    pts = [s, { x: mid, y: s.y }, { x: mid, y: e.y }, e];
  } else {
    // επικαλύπτονται: γύρω από τα δεξιά
    const X = Math.max(a.x + a.w, b.x + b.w) + 28 + Math.abs(shift);
    const s = { x: a.x + a.w, y: acy + shift };
    const e = { x: b.x + b.w, y: bcy + shift };
    pts = [s, { x: X, y: s.y }, { x: X, y: e.y }, e];
  }
  // χωρίς μηδενικά τμήματα (αλλιώς το roundedPath διαιρεί με 0)
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.5);
}

/** Εφαρμόζει τις θέσεις (αποθηκευμένες ή του συρσίματος) πάνω στη διάταξη του ELK. */
function applyPositions(base: Layout, pos: Map<number, Point>): Layout {
  if (!pos.size) return base;
  const nodes = base.nodes.map((n) => {
    const p = pos.get(n.id);
    if (!p || (p.x === n.x && p.y === n.y)) return n;
    const dx = p.x - n.x, dy = p.y - n.y;
    return { ...n, x: p.x, y: p.y, tags: n.tags && { ...n.tags, x: n.tags.x + dx, y: n.tags.y + dy } };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const moved = new Set(nodes.filter((n, i) => n !== base.nodes[i]).map((n) => n.id));
  const pairs = new Set(base.edges.map((e) => `${e.source}>${e.target}`));
  const edges = base.edges.map((e) => {
    if (!moved.has(e.source) && !moved.has(e.target)) return e;
    // αν υπάρχει και η αντίθετη μετάβαση, τις ξεχωρίζουμε λίγο για να μη πέφτουν η μία πάνω στην άλλη
    const shift = pairs.has(`${e.target}>${e.source}`) ? (e.source < e.target ? -10 : 10) : 0;
    const points = route(byId.get(e.source)!, byId.get(e.target)!, shift);
    let label = e.label;
    if (label && e.source === e.target) {
      label = { ...label, ...selfLoopLabel(byId.get(e.source)!, label) };
    } else if (label) {
      // στη μέση του μεγαλύτερου τμήματος
      const seg = (i: number) => Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
      let best = 0;
      for (let i = 1; i < points.length - 1; i++) if (seg(i) > seg(best)) best = i;
      const m = { x: (points[best].x + points[best + 1].x) / 2, y: (points[best].y + points[best + 1].y) / 2 };
      label = { ...label, x: m.x - label.w / 2, y: m.y - label.h / 2 };
    }
    return { ...e, points, label };
  });
  let width = base.width, height = base.height;
  for (const n of nodes) {
    width = Math.max(width, n.x + n.w + PAD, n.tags ? n.tags.x + n.tags.w + PAD : 0);
    height = Math.max(height, n.y + n.h + PAD, n.tags ? n.tags.y + n.tags.h + PAD : 0);
  }
  for (const e of edges) for (const p of e.points) {
    width = Math.max(width, p.x + PAD);
    height = Math.max(height, p.y + PAD);
  }
  return { width, height, nodes, edges };
}

/** Polyline με στρογγυλεμένες γωνίες. */
function roundedPath(pts: Point[], r = 12) {
  if (pts.length < 2) return '';
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, c, n] = [pts[i - 1], pts[i], pts[i + 1]];
    const d1 = Math.hypot(c.x - p.x, c.y - p.y);
    const d2 = Math.hypot(n.x - c.x, n.y - c.y);
    const rr = Math.min(r, d1 / 2, d2 / 2);
    const a = { x: c.x + ((p.x - c.x) / d1) * rr, y: c.y + ((p.y - c.y) / d1) * rr };
    const b = { x: c.x + ((n.x - c.x) / d2) * rr, y: c.y + ((n.y - c.y) / d2) * rr };
    d += ` L${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
}

export function WorkflowDiagram({
  graph,
  selectedId,
  onSelect,
  onMove,
  onResetLayout,
  onNodeMenu,
  onConnect,
  rulesetHref,
}: {
  graph: WorkflowGraph;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  /** Αν δοθεί, τα βήματα σέρνονται με το ποντίκι· παίρνει τις θέσεις ΟΛΩΝ των βημάτων. */
  onMove?: (positions: StepPosition[]) => void;
  /** Αν δοθεί (και υπάρχουν αποθηκευμένες θέσεις), εμφανίζεται «Αυτόματη διάταξη». */
  onResetLayout?: () => void;
  /** Δεξί κλικ σε βήμα (θέση του ποντικιού στην οθόνη). */
  onNodeMenu?: (id: number, at: { x: number; y: number }) => void;
  /** Αν δοθεί, κάθε βήμα έχει τελείες στις πλευρές του: σέρνεις από αυτές σε άλλο βήμα για νέα μετάβαση. */
  onConnect?: (fromStepId: number, toStepId: number) => void;
  /** Link για κάθε ruleset ετικέτα (κλικ → σελίδα του ruleset). Χωρίς αυτό, κλικ = επιλογή του βήματος. */
  rulesetHref?: (rulesetId: number) => string;
}) {
  // Rulesets δίπλα στα βήματα: κρυμμένα εξ ορισμού, η επιλογή θυμάται στον browser.
  // Ο χώρος τους κρατιέται πάντα στη διάταξη (ELK), οπότε η εναλλαγή δεν μετακινεί βήματα ή βέλη.
  const [showRulesets, setShowRulesets] = useState(() => localStorage.getItem(SHOW_RULESETS_KEY) === '1');
  const toggleRulesets = () =>
    setShowRulesets((v) => {
      localStorage.setItem(SHOW_RULESETS_KEY, v ? '0' : '1');
      return !v;
    });
  const [layouts, setLayouts] = useState<Record<Direction, Layout> | null>(null);
  // θέσεις που αφήσαμε με το ποντίκι και δεν έχουν έρθει ακόμα πίσω από τον server
  const [local, setLocal] = useState<Map<number, Point>>(new Map());
  const [drag, setDrag] = useState<null | {
    id: number; pointer: Point; origin: Point; at: Point; moved: boolean; scale: number;
  }>(null);
  const justDragged = useRef(false);
  // νέα μετάβαση: από ποιο βήμα/πλευρά, πού είναι το ποντίκι (συντεταγμένες καμβά), πάνω από ποιο βήμα
  const [link, setLink] = useState<null | { from: number; start: Point; at: Point; over: number | null; left: boolean }>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<unknown>(null);
  const [zoom, setZoom] = useState<number | null>(null); // null = προσαρμογή στο πλάτος
  const [available, setAvailable] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Υπολογίζουμε και τις δύο κατευθύνσεις· κρατάμε όποια διαβάζεται καλύτερα στο διαθέσιμο πλάτος.
  useEffect(() => {
    let alive = true;
    setError(null);
    Promise.all([computeLayout(graph, 'RIGHT'), computeLayout(graph, 'DOWN')]).then(
      ([RIGHT, DOWN]) => alive && setLayouts({ RIGHT, DOWN }),
      (e) => alive && setError(e),
    );
    return () => {
      alive = false;
    };
  }, [graph]);

  // νέα δεδομένα από τον server -> οι τοπικές θέσεις δεν χρειάζονται πια
  useEffect(() => setLocal(new Map()), [graph]);

  const fitOf = (l: Layout) => (available ? Math.min(1, available / l.width) : 1);
  const baseLayout = layouts
    ? fitOf(layouts.RIGHT) >= 0.6 || fitOf(layouts.RIGHT) >= fitOf(layouts.DOWN)
      ? layouts.RIGHT
      : layouts.DOWN
    : null;
  const saved = graph.nodes.some((n) => n.x !== null && n.y !== null);
  const layout = useMemo(() => {
    if (!baseLayout) return null;
    const pos = new Map<number, Point>();
    for (const n of graph.nodes) if (n.x !== null && n.y !== null) pos.set(n.id, { x: n.x, y: n.y });
    for (const [id, p] of local) pos.set(id, p);
    if (drag?.moved) pos.set(drag.id, drag.at);
    return applyPositions(baseLayout, pos);
  }, [baseLayout, graph.nodes, local, drag]);

  const connected = useMemo(() => {
    if (selectedId === null || !layout) return null;
    const set = new Set<number>();
    for (const e of layout.edges) if (e.source === selectedId || e.target === selectedId) set.add(e.id);
    return set;
  }, [selectedId, layout]);

  if (error) return <ErrorState error={error} />;
  if (!layout)
    return (
      <div className="wf-diagram" ref={wrapRef}>
        <Loading />
      </div>
    );

  const fit = Math.max(MIN_ZOOM, fitOf(layout));
  // όσο σέρνεται ένα βήμα το zoom μένει σταθερό (αλλιώς το «fit» αλλάζει καθώς μεγαλώνει ο καμβάς)
  const scale = drag?.scale ?? zoom ?? fit;
  const draggable = !!onMove;

  const onPointerDown = (ev: ReactPointerEvent<HTMLButtonElement>, n: LaidNode) => {
    if (!draggable || ev.button !== 0) return;
    justDragged.current = false;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDrag({ id: n.id, pointer: { x: ev.clientX, y: ev.clientY }, origin: { x: n.x, y: n.y }, at: { x: n.x, y: n.y }, moved: false, scale });
  };
  const onPointerMove = (ev: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const dx = ev.clientX - drag.pointer.x;
    const dy = ev.clientY - drag.pointer.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    const at = { x: Math.max(0, Math.round(drag.origin.x + dx / drag.scale)), y: Math.max(0, Math.round(drag.origin.y + dy / drag.scale)) };
    setDrag({ ...drag, at, moved: true });
  };
  const onPointerUp = () => {
    if (!drag) return;
    if (drag.moved) {
      justDragged.current = true; // το click που ακολουθεί δεν είναι επιλογή
      // όλες οι θέσεις, ώστε η διάταξη να μένει ίδια ό,τι κι αν αλλάξει (πλάτος οθόνης, κατεύθυνση)
      const positions = layout.nodes.map((n) => ({ stepId: n.id, x: Math.round(n.x), y: Math.round(n.y) }));
      setLocal(new Map(positions.map((p) => [p.stepId, { x: p.x, y: p.y }])));
      if (zoom === null) setZoom(drag.scale); // να μη «πηδήξει» το zoom μόλις αφήσεις
      onMove!(positions);
    }
    setDrag(null);
  };
  // ---------- νέα μετάβαση με σύρσιμο από τις τελείες ----------
  const toStage = (clientX: number, clientY: number): Point => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
  };
  // ποιο βήμα είναι κάτω από το ποντίκι (με pointer capture δεν έρχονται hover events στα άλλα)
  const stepAt = (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-step-id]');
    return el ? Number(el.dataset.stepId) : null;
  };
  const existing = new Set(graph.edges.map((e) => `${e.source}>${e.target}`));
  // στον εαυτό του μόνο αν το ποντίκι βγήκε από το βήμα και ξαναμπήκε (αλλιώς ένα σκέτο κλικ σε τελεία θα έφτιαχνε θηλιά)
  const canLink = (from: number, to: number | null, left = link?.left ?? false) =>
    to !== null && (to !== from || left) && !existing.has(`${from}>${to}`);

  const onHandleDown = (ev: ReactPointerEvent<HTMLSpanElement>, n: LaidNode, side: Side) => {
    if (ev.button !== 0) return;
    ev.stopPropagation(); // όχι μετακίνηση του βήματος
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setLink({ from: n.id, start: sidePoint(n, side), at: toStage(ev.clientX, ev.clientY), over: n.id, left: false });
  };
  const onHandleMove = (ev: ReactPointerEvent<HTMLSpanElement>) => {
    if (!link) return;
    ev.stopPropagation();
    const over = stepAt(ev.clientX, ev.clientY);
    setLink({ ...link, at: toStage(ev.clientX, ev.clientY), over, left: link.left || over !== link.from });
  };
  const onHandleUp = (ev: ReactPointerEvent<HTMLSpanElement>) => {
    if (!link) return;
    ev.stopPropagation();
    justDragged.current = true; // να μην ανοίξει το panel με το click που ακολουθεί
    const to = stepAt(ev.clientX, ev.clientY);
    if (canLink(link.from, to)) onConnect!(link.from, to!);
    setLink(null);
  };
  const linkTarget = link && canLink(link.from, link.over) ? link.over : null;
  // πάνω σε άλλο βήμα η γραμμή κουμπώνει στην κοντινότερη τελεία· στο ίδιο βήμα ακολουθεί το ποντίκι
  const linkEnd = link && linkTarget !== null && linkTarget !== link.from ? layout.nodes.find((n) => n.id === linkTarget) : null;

  const step = (d: 1 | -1) => setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((scale + d * 0.1) * 10) / 10)));

  return (
    <div className="wf-diagram" ref={wrapRef}>
      <div className="wf-canvas" onClick={() => onSelect(null)}>
      <div className="wf-sizer" style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div ref={stageRef} className={`wf-stage${link ? ' linking' : ''}`} style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }}>
        <svg className="wf-edges" width={layout.width} height={layout.height} aria-hidden="true">
          <defs>
            <marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M2,1.5 L9,5 L2,8.5" className="wf-arrowhead" />
            </marker>
            <marker id="wf-arrow-dim" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M2,1.5 L9,5 L2,8.5" className="wf-arrowhead dim" />
            </marker>
          </defs>
          {layout.edges.map((e) => {
            const dim = connected !== null && !connected.has(e.id);
            return (
              <path
                key={e.id}
                d={roundedPath(e.points)}
                className={`wf-edge${dim ? ' dim' : ''}`}
                markerEnd={`url(#${dim ? 'wf-arrow-dim' : 'wf-arrow'})`}
              />
            );
          })}
          {link && (
            <path
              className="wf-edge wf-edge-draft"
              d={`M${link.start.x},${link.start.y} L${linkEnd ? nearestSide(linkEnd, link.start) : `${link.at.x},${link.at.y}`}`}
              markerEnd="url(#wf-arrow)"
            />
          )}
        </svg>

        {layout.edges.map(
          (e) =>
            e.label && (
              <span
                key={e.id}
                className={`wf-edge-label${connected !== null && !connected.has(e.id) ? ' dim' : ''}`}
                style={{ left: e.label.x, top: e.label.y, width: e.label.w, height: e.label.h }}
              >
                {e.label.text}
              </span>
            ),
        )}

        {layout.nodes.map((n) => {
          const selected = n.id === selectedId;
          return (
            <button
              key={n.id}
              type="button"
              className={`wf-node wf-${n.kind}${n.rulesetCount ? ' has-rules' : ''}${selected ? ' selected' : ''}${
                draggable ? ' draggable' : ''
              }${drag?.moved && drag.id === n.id ? ' dragging' : ''}${n.color ? ` wf-color-${n.color}` : ''}${
                linkTarget === n.id ? ' link-target' : ''
              }${link?.from === n.id ? ' link-source' : ''}`}
              data-step-id={n.id}
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
              title={n.notes ?? undefined}
              aria-pressed={selected}
              onPointerDown={(ev) => onPointerDown(ev, n)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => setDrag(null)}
              onContextMenu={
                onNodeMenu &&
                ((ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  setDrag(null);
                  onNodeMenu(n.id, { x: ev.clientX, y: ev.clientY });
                })
              }
              onClick={(ev) => {
                ev.stopPropagation();
                if (justDragged.current) {
                  justDragged.current = false;
                  return;
                }
                onSelect(selected ? null : n.id);
              }}
            >
              {n.kind === 'decision' && (
                <svg className="wf-diamond" width={n.w} height={n.h} aria-hidden="true">
                  <polygon points={`${n.w / 2},2 ${n.w - 2},${n.h / 2} ${n.w / 2},${n.h - 2} 2,${n.h / 2}`} />
                </svg>
              )}
              {n.notes && <span className="wf-node-note" aria-label="Έχει σημειώσεις" />}
              {!showRulesets && n.rulesetCount > 0 && (
                <span className="wf-node-count" title={`${n.rulesetCount} ruleset${n.rulesetCount > 1 ? 's' : ''}`}>
                  {n.rulesetCount}
                </span>
              )}
              {onConnect &&
                SIDES.map((side) => (
                  <span
                    key={side}
                    className={`wf-handle wf-handle-${side}`}
                    title="Σύρε σε άλλο βήμα για νέα μετάβαση"
                    onPointerDown={(ev) => onHandleDown(ev, n, side)}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={() => setLink(null)}
                  />
                ))}
              <span className="wf-node-text">
                <span className="wf-node-name">{n.name}</span>
              </span>
            </button>
          );
        })}

        {/* Rulesets δίπλα σε κάθε status (overlay — δεν αλλάζει το μέγεθος του βήματος).
            Κλικ σε ruleset → η σελίδα του· «+N ακόμα» ή κενό σημείο → επιλογή του βήματος. */}
        {showRulesets &&
          layout.nodes.map(
            (n) =>
              n.tags && (
                <div
                  key={`t${n.id}`}
                  className={`wf-tags${selectedId !== null && selectedId !== n.id ? ' dim' : ''}`}
                  style={{ left: n.tags.x, top: n.tags.y, width: n.tags.w, height: n.tags.h }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelect(n.id);
                  }}
                >
                  {n.tags.items.map((r) =>
                    rulesetHref ? (
                      <Link
                        key={r.id}
                        to={rulesetHref(r.id)}
                        className="wf-tag"
                        title={`Ruleset: ${r.name}`}
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        {r.name}
                      </Link>
                    ) : (
                      <span key={r.id} className="wf-tag" title={`Ruleset: ${r.name}`}>
                        {r.name}
                      </span>
                    ),
                  )}
                  {n.tags.more > 0 && <span className="wf-tag wf-tag-more">+{n.tags.more} ακόμα</span>}
                </div>
              ),
          )}
      </div>
      </div>
      </div>
      <div className="wf-zoom">
        {layout.nodes.some((n) => n.rulesetCount > 0) && (
          <button
            type="button"
            className={`wf-zoom-value wf-toggle${showRulesets ? ' active' : ''}`}
            aria-pressed={showRulesets}
            onClick={toggleRulesets}
          >
            <Icon name="eye" size={14} />
            {showRulesets ? 'Απόκρυψη Rulesets' : 'Εμφάνιση Rulesets'}
          </button>
        )}
        <IconButton icon="minus" label="Σμίκρυνση" disabled={scale <= MIN_ZOOM} onClick={() => step(-1)} />
        <button type="button" className="wf-zoom-value" title="Προσαρμογή στο πλάτος" onClick={() => setZoom(null)}>
          {Math.round(scale * 100)}%
        </button>
        <IconButton icon="plus" label="Μεγέθυνση" disabled={scale >= MAX_ZOOM} onClick={() => step(1)} />
        {onResetLayout && (saved || local.size > 0) && (
          <button
            type="button"
            className="wf-zoom-value wf-reset-layout"
            title="Τα βήματα επιστρέφουν στην αυτόματη διάταξη"
            onClick={() => {
              setLocal(new Map());
              setZoom(null);
              onResetLayout();
            }}
          >
            Αυτόματη διάταξη
          </button>
        )}
      </div>
    </div>
  );
}
