// The 3D view: camera, picking, gizmos and direct manipulation.
import { subtree } from "./hierarchy.js";
import init, { Viewport } from "./pkg/velune_render.js";
import { $, $$, h, S, get, request, toast, attempt, refresh, onSync, primary, object, isMesh, select, setPart, describeFaces, gesture, act, lastNode, freeNodeId, same } from "./state.js";

const canvas = $("#view"), svg = $("#gizmo");
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], COLORS = ["#e5534b", "#6fb04a", "#4a90d9"], HOT = "#ff7a1a";
let vp, dirty = true, scene = { objects: [] };
const pictures = new Set();
/** auto starts high and steps down until moving the camera feels smooth on this computer. */
const LEVELS = ["low", "medium", "high"];
export const quality = { choice: localStorage.quality ?? "auto", level: localStorage.level ?? "high" };
const cam = { target: [0, 0, 0.5], yaw: -53, pitch: 28, dist: 7, ortho: false, edges: false };
/** Size is a share of the object, so that it suits a ring and a mountain. */
export const brush = { brush: "pull", size: 0.15, strength: 0.4 };
export const BRUSHES = [["pull", "Pull towards you"], ["push", "Push away"], ["grab", "Drag"], ["inflate", "Inflate"], ["smooth", "Smooth"], ["flatten", "Flatten"], ["pinch", "Pinch"]];

// ---- vectors -----------------------------------------------------------------------------------
const add = (a, b, k = 1) => a.map((x, i) => x + b[i] * k);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const mul = (a, k) => a.map((x) => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(...a);
const norm = (a) => mul(a, 1 / (len(a) || 1));
const rad = Math.PI / 180;
const clean = (x) => +x.toFixed(5);
// 4x4 column-major helpers
const point = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
const column = (m, c) => [m[4 * c], m[4 * c + 1], m[4 * c + 2]];
const product = (a, b) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0));
function inversePoint(m, p) {
  const [a, b, c] = [0, 1, 2].map((i) => column(m, i)), d = sub(p, column(m, 3)), det = dot(a, cross(b, c));
  return [dot(d, cross(b, c)), dot(d, cross(c, a)), dot(d, cross(a, b))].map((x) => x / det);
}
function turn(axis, deg) {
  const [x, y, z] = norm(axis), c = Math.cos(deg * rad), s = Math.sin(deg * rad), t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}
const shift = (v) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...v, 1];
const about = (p, m) => product(product(shift(p), m), shift(mul(p, -1)));

// ---- camera ------------------------------------------------------------------------------------
const back = () => {
  const [y, p] = [cam.yaw * rad, cam.pitch * rad];
  return [Math.cos(y) * Math.cos(p), Math.sin(y) * Math.cos(p), Math.sin(p)];
};
const sideways = () => [-Math.sin(cam.yaw * rad), Math.cos(cam.yaw * rad), 0];
const upwards = () => cross(back(), sideways());
const FOV = 38;
/** What a camera object of the scene sees. */
function through(c) {
  const m = c.matrix, eye = column(m, 3), dir = mul(norm(column(m, 2)), -1), b = vp.bounds();
  const middle = b.length === 6 ? mul(add([...b.slice(0, 3)], [...b.slice(3)]), 0.5) : add(eye, dir, 5);
  return { eye, target: add(eye, dir, 5), up: norm(column(m, 1)), fov: c.camera.fov, ortho: null, aperture: c.camera.aperture, focus: c.camera.focus ?? Math.max(0.1, dot(sub(middle, eye), dir)) };
}
function camera() {
  const own = S.eye && (scene.cameras ?? []).find((c) => c.id === S.eye);
  if (own) { vp.setCamera(JSON.stringify(through(own))); dirty = true; return drawGizmo(); }
  const height = 2 * cam.dist * Math.tan((FOV / 2) * rad);
  vp.setCamera(JSON.stringify({ eye: add(cam.target, back(), cam.dist), target: cam.target, up: upwards(), fov: FOV, ortho: cam.ortho ? height : null }));
  dirty = true;
  drawGizmo();
}
/** Metres per CSS pixel at the target. */
const pixel = () => (2 * cam.dist * Math.tan((FOV / 2) * rad)) / canvas.clientHeight;

export function frame() {
  const boxes = (S.objects.length ? S.objects : [undefined]).map((id) => vp.bounds(id)).filter((b) => b.length === 6);
  if (!boxes.length) return;
  const lo = [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b[i]))), hi = [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b[i + 3])));
  cam.target = mul(add(lo, hi), 0.5);
  cam.dist = Math.max(len(sub(hi, lo)), 0.02) / 2 / Math.sin((FOV / 2) * rad) * 1.15;
  camera();
}
export function look(name) {
  if (name === "edges") cam.edges = !cam.edges;
  else {
    const v = { front: [-90, 0], back: [90, 0], right: [0, 0], left: [180, 0], top: [-90, 90], bottom: [-90, -90] }[name];
    cam.ortho = !!v;
    [cam.yaw, cam.pitch] = v ?? [-53, 28];
  }
  $$("#views button").forEach((b) => b.classList.toggle("on", b.dataset.view === "edges" ? cam.edges : !cam.ortho && b.dataset.view === "iso"));
  draw();
  camera();
}

// ---- scene -------------------------------------------------------------------------------------
/** Loads missing meshes, then shows the scene. False if a mesh vanished because the document moved on. */
export async function load(view) {
  const keys = [...new Set(view.objects.map((o) => o.mesh))];
  if (!(await loadMeshes(keys))) return false;
  await loadPictures(view.materials);
  scene = view;
  draw();
  if (S.eye) camera();
  vp.retainMeshes([...keys, ...(clip?.head.meshes ?? [])]);
  return true;
}
async function loadMeshes(keys) {
  const missing = keys.filter((k) => !vp.hasMesh(k));
  while (missing.length) {
    const some = missing.splice(0, 200), r = await request("/meshes", some);
    if (!r.ok) return false;
    const all = new Uint8Array(await r.arrayBuffer()), size = new DataView(all.buffer);
    let at = 0;
    for (const k of some) {
      const n = size.getUint32(at, true);
      vp.setMesh(k, all.subarray(at + 4, at + 4 + n));
      at += 4 + n;
    }
  }
  return true;
}
async function loadPictures(materials) {
  const patterns = new Set(Object.values(materials).map((m) => m.texture).filter((t) => t && !t.startsWith("image:") && !pictures.has(t)));
  await Promise.all([...patterns].map(async (t) => {
    const r = await get(`/texture/${t}`);
    if (r.ok && vp.setPattern(t, new Uint8Array(await r.arrayBuffer()))) pictures.add(t);
  }));
  for (const m of Object.values(materials)) {
    const id = m.texture?.startsWith("image:") && m.texture.slice(6);
    if (!id || pictures.has(id)) continue;
    const r = await get(`/image/${id}`);
    if (r.ok) { vp.setImage(id, 512, 512, new Uint8Array(await r.arrayBuffer())); pictures.add(id); }
  }
}
/** What the renderer has. Selecting something needs no new scene. */
let drawn = {};
function draw() {
  if (player.on) return; // the clip is on screen
  const options = { grid: true, wireframe: false, edges: cam.edges || S.mode !== "object", quality: level() };
  const now = `${options.edges} ${options.quality}`;
  if (drawn.scene !== scene || drawn.options !== now) vp.setScene(JSON.stringify({ ...scene, options }));
  drawn = { scene, options: now };
  vp.setSelected(S.mode === "object" && S.tool !== "sculpt" ? S.objects : []);
  highlight();
}
let hover = null;
function highlight() {
  const id = primary(), p = S.part ?? {}, m = matrix(id);
  vp.setHighlight(JSON.stringify({
    faces: id && p.faces ? [{ object: id, faces: p.faces }] : [],
    edges: id && p.edges ? [{ object: id, edges: p.edges }] : [],
    verts: id && p.verts && m ? [{ object: id, points: p.points }] : [],
    ...(hover ? { hover } : {}),
  }));
  dirty = true;
}

// ---- playback ----------------------------------------------------------------------------------
let clip = null;
/** The renderer plays a baked clip by itself: no requests and no geometry while it runs. */
export const player = { on: false, playing: false, t: 0, duration: 0, tick() {} };
async function loadClip() {
  if (clip?.rev === S.rev) return;
  const rev = S.rev, r = await get("/clip");
  if (!r.ok) throw new Error((await r.json()).error);
  const bytes = new Uint8Array(await r.arrayBuffer()), n = new DataView(bytes.buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
  if (!(await loadMeshes(head.meshes))) throw new Error("The scene changed; press play again.");
  await loadPictures(head.materials);
  clip = { rev, bytes, head };
}
/** Puts the clip on screen, playing or held for scrubbing. */
export async function showClip(playing) {
  await loadClip();
  player.duration = clip.head.duration;
  player.on = true;
  hover = null;
  vp.setHighlight("{}");
  drawn = {};
  vp.setClip(clip.bytes);
  player.playing = playing;
  scrub(player.t);
}
export function scrub(t) {
  player.t = Math.max(0, Math.min(player.duration, t));
  vp.seek(player.t, S.eye || undefined);
  svg.replaceChildren();
  dirty = true;
  player.tick();
}
/** Back to the editable scene, at the time where the clip stood. */
export function hideClip() {
  player.on = player.playing = false;
}
export const stale = () => clip?.rev !== S.rev;
export function setEye(id) {
  S.eye = id;
  if (player.on) scrub(player.t);
  if (!id || !player.on) camera();
}

const matrix = (id) => scene.objects.find((o) => o.id === id)?.matrix ?? null;

const level = () => (quality.choice === "auto" ? quality.level : quality.choice);
/** Physical pixels per CSS pixel. Weak GPUs get fewer: the cheapest speed-up there is. */
const density = () => Math.min(devicePixelRatio || 1, { low: 1, medium: 1.5, high: 2 }[level()]);
export function setQuality(q) {
  localStorage.quality = quality.choice = q;
  if (q === "auto") localStorage.level = quality.level = "high";
  frames.length = 0;
  draw();
}
const frames = [];
let before = 0;
/** Judges only consecutive frames, i.e. while something moves; the median ignores hiccups. */
function judge(now) {
  const dt = now - before;
  before = now;
  if (quality.choice !== "auto" || dt > 250) return;
  if (frames.push(dt) < 24) return;
  const typical = frames.sort((a, b) => a - b)[12], i = LEVELS.indexOf(quality.level);
  frames.length = 0;
  if (typical > 30 && i > 0) { localStorage.level = quality.level = LEVELS[i - 1]; draw(); }
}
let idle = true, last = 0;
function loop(now) {
  if (player.playing) {
    const t = player.t + Math.min(now - last, 100) / 1000, end = t >= player.duration;
    if (end && !clip.head.loop) { scrub(player.duration); player.stop(); } else scrub(end ? t % player.duration : t);
  }
  last = now;
  const dpr = density(), w = Math.round(canvas.clientWidth * dpr), ht = Math.round(canvas.clientHeight * dpr);
  if (w && ht && (canvas.width !== w || canvas.height !== ht)) {
    vp.resize(w, ht);
    camera();
  }
  if (dirty) {
    dirty = false;
    vp.render();
    if (!idle) judge(now); else before = now;
    idle = false;
  } else idle = true;
  requestAnimationFrame(loop);
}

// ---- pointer basics ----------------------------------------------------------------------------
const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const device = (p) => p.map((x) => x * density());
const pick = (e, px = 9) => { const r = vp.pick(...device(local(e)), px * density()); return r ? JSON.parse(r) : null; };
const ray = (e) => { const r = [...vp.ray(...device(local(e)))]; return [r.slice(0, 3), r.slice(3)]; };
function screen(p) {
  const r = vp.project(...p), d = density();
  return r[3] ? [r[0] / d, r[1] / d] : null;
}
/** Position along the line o + t*a nearest to the pointer. */
function along(e, o, a) {
  const [r, d] = ray(e), w = sub(o, r), b = dot(a, d), c = dot(d, d), k = dot(a, a) * c - b * b;
  return k < 1e-9 ? 0 : (b * dot(d, w) - c * dot(a, w)) / k;
}
function onPlane(e, o, n) {
  const [r, d] = ray(e), k = dot(d, n);
  return Math.abs(k) < 1e-6 ? null : add(r, d, dot(sub(o, r), n) / k);
}
/** Follows the pointer until release. */
function drag(e, move, end = () => {}) {
  e.preventDefault();
  const el = e.currentTarget, id = e.pointerId;
  el.setPointerCapture(id);
  el.onpointermove = (e) => e.pointerId === id && move(e);
  el.onpointerup = el.onpointercancel = (e) => {
    el.onpointermove = el === canvas ? hovering : null;
    el.onpointerup = el.onpointercancel = null;
    end(e);
  };
}

canvas.onpointerdown = (e) => {
  canvas.focus();
  if (player.on && !(e.button === 1 || e.button === 2 || e.altKey)) return player.stop();
  if (e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)) return navigate(e);
  if (e.button !== 0) return;
  if (S.tool === "sculpt" && isMesh()) return sculpt(e);
  const start = local(e);
  let box = null;
  drag(e, (e) => {
    const p = local(e);
    if (S.mode !== "object" || (!box && Math.hypot(p[0] - start[0], p[1] - start[1]) < 5)) return;
    box = [Math.min(p[0], start[0]), Math.min(p[1], start[1]), Math.max(p[0], start[0]), Math.max(p[1], start[1])];
    const m = $("#marquee");
    m.hidden = false;
    m.style.cssText = `left:${box[0]}px;top:${box[1]}px;width:${box[2] - box[0]}px;height:${box[3] - box[1]}px`;
  }, (e) => {
    $("#marquee").hidden = true;
    if (box) select(JSON.parse(vp.boxPick(...device(box))), e.shiftKey);
    else attempt(() => click(e));
  });
};
canvas.oncontextmenu = (e) => e.preventDefault();
/** Moving the view leaves the camera that was looked through. */
function free() {
  if (!S.eye) return;
  lookThrough(S.eye);
  S.eye = "";
  player.tick();
}
function navigate(e) {
  free();
  let last = local(e);
  drag(e, (e) => {
    const p = local(e), d = [p[0] - last[0], p[1] - last[1]];
    last = p;
    if (e.shiftKey) cam.target = add(add(cam.target, sideways(), -d[0] * pixel()), upwards(), d[1] * pixel());
    else {
      cam.yaw -= d[0] * 0.4;
      cam.pitch = Math.max(-90, Math.min(90, cam.pitch + d[1] * 0.4));
    }
    camera();
  });
}
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  free();
  const p = local(e), k = Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.0022);
  // Zoom towards the pointer.
  const off = add(mul(sideways(), (p[0] - canvas.clientWidth / 2) * pixel()), upwards(), (canvas.clientHeight / 2 - p[1]) * pixel());
  cam.target = add(cam.target, off, 1 - k);
  cam.dist = Math.max(0.005, Math.min(5000, cam.dist * k));
  camera();
}, { passive: false });

let pending = null;
/** At most one pick per frame: dense meshes make picking the slowest part of moving the mouse. */
function hovering(e) {
  if (!pending) requestAnimationFrame(() => { const e = pending; pending = null; hoverAt(e); });
  pending = e;
}
function hoverAt(e) {
  ring(e);
  let next = null;
  if (S.mode !== "object" && S.tool !== "sculpt" && !e.buttons && !player.on) {
    const p = pick(e);
    if (p && S.mode === "face") next = { object: p.object, faces: [p.face], edges: [] };
    if (p?.edge && S.mode === "edge") next = { object: p.object, faces: [], edges: [p.edge] };
  }
  if (!same(next, hover)) { hover = next; highlight(); }
}
canvas.onpointermove = hovering;
canvas.onpointerleave = () => { ring(null); if (hover) { hover = null; highlight(); } };

async function click(e) {
  const p = pick(e);
  if (S.mode === "object" || !p) return select(p?.object, e.shiftKey);
  if (!isMesh(p.object)) return;
  const old = primary() === p.object ? S.part : null;
  if (primary() !== p.object) { S.objects = [p.object]; S.step = null; }
  const toggle = (list, x) => (!e.shiftKey ? [x] : list.some((y) => same(x, y)) ? list.filter((y) => !same(x, y)) : [...list, x]);
  if (S.mode === "face") {
    const faces = toggle(old?.faces ?? [], p.face);
    return setPart(faces.length ? { select: await describeFaces(p.object, faces), faces } : null);
  }
  if (S.mode === "edge") {
    if (!p.edge) return setPart(null);
    const edges = toggle(old?.edges ?? [], p.edge);
    return setPart(edges.length ? { select: { edges }, edges } : null);
  }
  if (p.vertex === null || p.vertex === undefined) return setPart(null);
  const verts = toggle(old?.verts ?? [], p.vertex);
  return setPart(verts.length ? { select: { verts }, verts, points: points(p.object, verts) } : null);
}

/** Corner positions of vertices, from the renderer. */
function points(id, verts) {
  const p = vp.corners(scene.objects.find((o) => o.id === id).mesh, new Uint32Array(verts));
  return Array.from({ length: p.length / 3 }, (_, i) => [...p.subarray(3 * i, 3 * i + 3)]);
}

// ---- gizmo -------------------------------------------------------------------------------------
/** Where the handles sit and what they act on; null if there is nothing to handle. */
function subject() {
  const id = primary();
  if (S.preview || !id || S.tool === "select" || S.tool === "sculpt") return null;
  const m = matrix(id);
  if (S.mode === "object") {
    if (S.tool === "push") return null;
    const own = m ?? [...(S.view.lights ?? []), ...(S.view.cameras ?? []), ...(S.view.joints ?? [])].find((l) => l.id === id)?.matrix;
    // Groups, cameras and hidden objects are not in the scene; groups sit in the middle of their parts.
    const kids = [];
    if (!own) {
      for (const k of subtree(S.doc.objects, [id])) {
        if (k === id) continue;
        const bounds = vp.bounds(k);
        if (bounds.length === 6) kids.push(bounds);
      }
    }
    const at = own ? column(own, 3) : kids.length ? mul(kids.reduce((s, b) => add(s, mul(add([...b.slice(0, 3)], [...b.slice(3)]), 0.5)), [0, 0, 0]), 1 / kids.length) : null;
    return at && { at, axes: S.tool === "scale" && own ? [0, 1, 2].map((i) => norm(column(own, i))) : AXES };
  }
  if (!m || !S.part) return null;
  let pts = S.part.points, normal = null;
  if (S.part.info) {
    pts = S.part.info.map((f) => f.center);
    const n = S.part.info.reduce((s, f) => add(s, f.normal, f.area), [0, 0, 0]);
    normal = len(n) > 1e-6 ? norm(n) : null;
  } else if (S.part.edges) pts = points(id, S.part.edges.flat());
  if (!pts?.length) return null;
  const center = mul(pts.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / pts.length);
  return { at: point(m, center), center, m, normal, axes: [0, 1, 2].map((i) => norm(column(m, i))) };
}

const path = (pts, close) => { const p = pts.map(screen); return p.includes(null) ? "" : "M" + p.map((q) => q.map((x) => x.toFixed(1)).join()).join("L") + (close ? "Z" : ""); };
function el(tag, attrs, ...kids) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}
let dragging = false;
export function drawGizmo(text, at) {
  if (player.on) return svg.replaceChildren();
  const g = subject();
  if (dragging) {
    // The handle under the pointer must stay in the DOM, so only the read-out moves.
    $$("text", svg).forEach((t) => t.remove());
    if (text) svg.append(el("text", { x: at[0] + 16, y: at[1] - 12 }, text));
    return;
  }
  svg.replaceChildren(...markers());
  ring();
  if (!g) return;
  const size = pixel() * 85, handle = (color, d, start, extra = []) => {
    const group = el("g", {}, ...extra, el("path", { class: "line", d, stroke: color }));
    const hit = el("path", { class: "hit", d });
    hit.addEventListener("pointerdown", (e) => { if (e.button === 0) { group.classList.add("drag"); start(e, g); } });
    group.append(hit);
    svg.append(group);
  };
  const tip = (o, a, color) => {
    const p = screen(add(o, a, size)), q = screen(add(o, a, size * 0.8));
    if (!p || !q) return [];
    const d = norm([p[0] - q[0], p[1] - q[1], 0]), n = [-d[1], d[0]];
    return S.tool === "scale" ? [el("rect", { x: p[0] - 5, y: p[1] - 5, width: 10, height: 10, fill: color })]
      : [el("path", { fill: color, d: `M${p[0] + d[0] * 11},${p[1] + d[1] * 11}L${p[0] + n[0] * 5.5},${p[1] + n[1] * 5.5}L${p[0] - n[0] * 5.5},${p[1] - n[1] * 5.5}Z` })];
  };
  if (S.tool === "push") {
    if (S.part?.verts) return;
    const dir = g.normal ? norm(sub(point(g.m, add(g.center, g.normal)), g.at)) : upwards();
    return handle(HOT, path([g.at, add(g.at, dir, size)]), S.part.edges ? bevel : push, tip(g.at, dir, HOT));
  }
  g.axes.forEach((a, i) => {
    if (S.tool === "rotate") {
      const u = norm(cross(a, Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(a, u);
      const ring = Array.from({ length: 72 }, (_, k) => add(add(g.at, u, size * Math.cos(k * 5 * rad)), v, size * Math.sin(k * 5 * rad)));
      // Edge-on rings cannot be dragged sensibly.
      if (Math.abs(dot(a, back())) > 0.05) handle(COLORS[i], path(ring, true), (e) => spin(e, g, i, a));
    } else if (Math.abs(dot(a, back())) < 0.985) {
      handle(COLORS[i], path([g.at, add(g.at, a, size)]), (e) => slide(e, g, i, a), tip(g.at, a, COLORS[i]));
    }
  });
  const c = screen(g.at);
  if (c && S.tool !== "rotate") {
    const dotted = el("circle", { cx: c[0], cy: c[1], r: 9, class: "hit dot" });
    dotted.addEventListener("pointerdown", (e) => e.button === 0 && (S.tool === "scale" ? grow(e, g) : float(e, g)));
    svg.append(el("g", {}, el("circle", { cx: c[0], cy: c[1], r: 4, fill: "#fff" }), dotted));
  }
}

/** Joints show while their mesh, one of them, or the timeline is being worked on. */
function joints() {
  const all = scene.joints ?? [], at = new Map(all.map((j) => [j.id, j]));
  if (S.time === null && !S.objects.some((id) => at.has(id) || S.doc.objects[id]?.rig)) return [];
  const r = Math.max(1.5, Math.min(4.5, 0.018 / pixel()));
  const spot = (j) => screen(column(j.matrix, 3)), line = (a, b) => el("line", { class: "joint", x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
  return [...all.flatMap((j) => { const a = spot(j), b = at.has(j.parent) && spot(at.get(j.parent)); return a && b ? [line(a, b)] : []; }),
    ...all.flatMap((j) => {
      const p = spot(j);
      if (!p) return [];
      const g = el("g", { class: "marker" }, el("circle", { cx: p[0], cy: p[1], r, fill: S.objects.includes(j.id) ? HOT : "#fff", stroke: "#0009" }), el("circle", { cx: p[0], cy: p[1], r: r * 2, class: "hit dot" }, el("title", {}, j.id)));
      g.addEventListener("pointerdown", (e) => { if (e.button === 0) { S.mode = "object"; if (["select", "push", "sculpt"].includes(S.tool)) S.tool = "rotate"; select(j.id, e.shiftKey); } });
      return [g];
    })];
}
/** Lights and cameras have no surface to click, so they get a small sign. */
function markers() {
  if (S.preview) return [];
  const all = [...(scene.lights ?? []).filter((l) => l.id).map((l) => [l, "M0-8V8M-8 0H8M-6-6 6 6M-6 6 6-6"]), ...(scene.cameras ?? []).map((c) => [c, "M-8-5H4V5H-8ZM4 0 9-4V4Z"])];
  return [...joints(), ...all.flatMap(([o, d]) => {
    if (o.id === S.eye) return [];
    const p = screen(column(o.matrix, 3));
    if (!p) return [];
    const on = S.objects.includes(o.id), g = el("g", { transform: `translate(${p[0]},${p[1]})`, class: "marker" },
      el("path", { d, fill: "none", stroke: "#0008", "stroke-width": 4 }), el("path", { d, fill: "none", stroke: on ? HOT : "#eee", "stroke-width": 1.5 }), el("circle", { r: 13, class: "hit dot" }));
    g.addEventListener("pointerdown", (e) => { if (e.button === 0) { S.mode = "object"; select(o.id, e.shiftKey); } });
    return [g];
  })];
}
/** Shows what a camera object sees. */
export function lookThrough(id) {
  const m = scene.cameras.find((c) => c.id === id)?.matrix;
  if (!m) return;
  const b = norm(column(m, 2)), dist = Math.max(0.5, len(sub(column(m, 3), cam.target)));
  cam.ortho = false;
  cam.yaw = Math.atan2(b[1], b[0]) / rad;
  cam.pitch = Math.asin(Math.max(-1, Math.min(1, b[2]))) / rad;
  cam.dist = dist;
  cam.target = add(column(m, 3), b, -dist);
  camera();
}
export const viewpoint = () => ({ position: add(cam.target, back(), cam.dist).map(clean), look_at: cam.target.map(clean), camera: { fov: FOV } });
export const stats = () => JSON.parse(vp.stats());

/** Shared by all handles: live preview, read-out, and one undo step at the end. */
function manipulate(e, g, label, compute) {
  dragging = true;
  const live = gesture(label), ids = S.mode === "object" ? S.objects : [];
  // Moving whole objects needs no new geometry, so the preview is local and only the result is sent. Joints bend their mesh.
  const affected = subtree(S.doc.objects, ids);
  const joint = affected.size > 0 && scene.joints?.some((j) => affected.has(j.id));
  const moved = new Map();
  if (!joint && affected.size) {
    for (const o of scene.objects) if (o.matrix && affected.has(o.id)) moved.set(o.id, o.matrix);
  }
  let last = null;
  drag(e, (e) => {
    const r = compute(e);
    if (!r) return;
    last = r;
    drawGizmo(r.text, local(e));
    if (S.mode === "object" && !joint) {
      moved.forEach((m, id) => vp.setMatrix(id, new Float32Array(r.preview(m))));
      dirty = true;
    } else live.send([r.command]);
  }, async () => {
    if (last && S.mode === "object") live.send([last.command]);
    await live.end();
    dragging = false;
    if (last?.then) await last.then();
    drawn = {};
    draw(); // also undoes the preview if the change was refused
    drawGizmo();
  });
}
const snap = (x, step, e) => (e.ctrlKey ? Math.round(x / step) * step : x);
const nice = () => 10 ** Math.floor(Math.log10(pixel() * 60)); // a round step that suits the zoom level

/** Commands that move part of a mesh. Repeated moves of the same selection adjust one step. */
function partMove(g, change) {
  const id = primary(), last = lastNode(), sel = S.part.select;
  const reuse = last?.op === "transform" && last.enabled !== false && same(last.select, sel) && [...(last.translate ?? []), ...(last.rotate ?? []), ...(last.scale ?? [])].every((x) => typeof x === "number") ? last : null;
  // Mixing turns and scales in one step would change their order, so only like joins like.
  const kind = Object.keys(change)[0], others = ["translate", "rotate", "scale"].filter((k) => k !== kind);
  if (reuse && others.every((k) => !reuse[k] || (k === "scale" ? same(reuse[k], [1, 1, 1]) : same(reuse[k], [0, 0, 0]))) && (kind !== "rotate" || reuse.rotate.filter((x, i) => x || change.rotate[i]).length <= 1)) {
    const old = reuse[kind] ?? (kind === "scale" ? [1, 1, 1] : [0, 0, 0]);
    return { cmd: "update_node", object: id, node: last.id, set: { [kind]: old.map((x, i) => clean(kind === "scale" ? x * change[kind][i] : x + change[kind][i])) } };
  }
  return { cmd: "add_node", object: id, node: { op: "transform", id: freeNodeId("transform"), select: sel, [kind]: change[kind].map(clean) } };
}
// A gesture is replayed on the state it began with, so "what is the last step" must be decided once.
const fixed = (f) => { let base; return (...a) => { const now = [S.doc, S.part]; base ??= now; [S.doc, S.part] = base; try { return f(...a); } finally { [S.doc, S.part] = now; } }; };

function moveBy(g, d, text, one = partMove) {
  if (S.mode === "object") return { text, preview: (m) => product(shift(d), m), command: { cmd: "transform_objects", ids: S.objects, translate: d.map(clean) } };
  return { text, command: one(g, { translate: sub(inversePoint(g.m, add(g.at, d)), inversePoint(g.m, g.at)) }) };
}
const metres = (x) => `${+x.toFixed(x > -1 && x < 1 ? 4 : 3)} m`;
function slide(e, g, i, a) {
  const t0 = along(e, g.at, a), one = fixed(partMove), size = pixel() * 85;
  manipulate(e, g, S.tool === "scale" ? "Scale" : "Move", (e) => {
    const t = along(e, g.at, a);
    if (S.tool !== "scale") { const d = snap(t - t0, nice(), e); return moveBy(g, mul(a, d), `${"XYZ"[i]} ${metres(d)}`, one); }
    const k = Math.max(0.01, snap(1 + (t - t0) / size, 0.1, e)), s = [1, 1, 1];
    s[i] = k;
    return scaleBy(g, s, `${"XYZ"[i]} ×${k.toFixed(2)}`, one);
  });
}
function scaleBy(g, s, text, one) {
  if (S.mode !== "object") return { text, command: one(g, { scale: s }) };
  return { text, preview: (m) => product(m, [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1]), command: { cmd: "transform_objects", ids: S.objects, scale: s.map(clean) } };
}
function grow(e, g) {
  const x0 = e.clientX, one = fixed(partMove);
  manipulate(e, g, "Scale", (e) => { const k = Math.max(0.01, snap(Math.exp((e.clientX - x0) * 0.008), 0.1, e)); return scaleBy(g, [k, k, k], `×${k.toFixed(2)}`, one); });
}
function float(e, g) {
  const n = back(), p0 = onPlane(e, g.at, n), one = fixed(partMove);
  manipulate(e, g, "Move", (e) => { const d = sub(onPlane(e, g.at, n), p0).map((x) => snap(x, nice(), e)); return moveBy(g, d, d.map((x) => x.toFixed(3)).join("  "), one); });
}
function spin(e, g, i, a) {
  const u = norm(cross(a, Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(a, u), one = fixed(partMove);
  const angle = (e) => { const p = onPlane(e, g.at, a); return p ? Math.atan2(dot(sub(p, g.at), v), dot(sub(p, g.at), u)) / rad : null; };
  let last = angle(e), sum = 0;
  manipulate(e, g, "Rotate", (e) => {
    const now = angle(e);
    if (now === null || last === null) { last = now; return null; }
    sum += ((now - last + 540) % 360) - 180;
    last = now;
    const deg = snap(sum, 15, e), text = `${"XYZ"[i]} ${deg.toFixed(1)}°`;
    if (S.mode !== "object") return { text, command: one(g, { rotate: [0, 1, 2].map((k) => (k === i ? deg : 0)) }) };
    return { text, preview: (m) => product(about(S.objects.length > 1 ? column(m, 3) : g.at, turn(a, deg)), m), command: { cmd: "transform_objects", ids: S.objects, axis: a.map(clean), angle: clean(deg), ...(matrix(primary()) ? {} : { pivot: g.at }) } };
  });
}
/** Push or pull faces: an extrude step. Pulling the same cap again changes that step. */
function push(e, g) {
  const id = primary(), last = lastNode(), sel = S.part.select;
  const dir = norm(sub(point(g.m, add(g.center, g.normal ?? [0, 0, 1])), g.at)), t0 = along(e, g.at, dir);
  const unit = len(sub(point(g.m, add(g.center, g.normal ?? [0, 0, 1])), g.at));
  const again = last?.op === "extrude" && last.enabled !== false && sel.tag === `${last.id}.cap` && typeof last.distance === "number";
  const node = again ? last.id : freeNodeId("extrude"), old = again ? last.distance : 0;
  manipulate(e, g, "Push", (e) => {
    const d = snap((along(e, g.at, dir) - t0) / unit, nice(), e);
    if (Math.abs(d) < 1e-6) return null;
    const command = again ? { cmd: "update_node", object: id, node, set: { distance: clean(old + d) } }
      : { cmd: "add_node", object: id, node: { op: "extrude", id: node, select: sel, distance: clean(d) } };
    return { text: metres(old + d), command, then: () => setPart({ select: { tag: `${node}.cap` } }) };
  });
}
function bevel(e, g) {
  const id = primary(), node = freeNodeId("bevel"), sel = S.part.select, y0 = e.clientY, x0 = e.clientX;
  manipulate(e, g, "Bevel", (e) => {
    const w = snap(Math.hypot(e.clientX - x0, e.clientY - y0) * pixel() * 0.6, nice() / 2, e);
    if (w < 1e-5) return null;
    return { text: `width ${metres(w)}`, command: { cmd: "add_node", object: id, node: { op: "bevel", id: node, select: sel, width: clean(w), segments: 3 } },
      then: () => { S.mode = "object"; return setPart(null); } };
  });
}

// ---- sculpting ---------------------------------------------------------------------------------
function radius(id) {
  const b = vp.bounds(id);
  return b.length === 6 ? Math.max(...sub([...b.slice(3)], [...b.slice(0, 3)])) * brush.size : 0;
}
/** Shows how much the brush will take, where the pointer was last. */
let pointer = null;
function ring(e = pointer) {
  pointer = e;
  $(".brush", svg)?.remove();
  if (!e || S.tool !== "sculpt" || !isMesh() || player.on) return;
  const [cx, cy] = local(e);
  svg.append(el("circle", { class: "brush", cx, cy, r: radius(primary()) / pixel() }));
}
function sculpt(e) {
  const id = primary(), hit = pick(e);
  if (hit?.object !== id) return hit ? select(hit.object) : undefined;
  const m = matrix(id), unit = len(column(m, 0)), last = lastNode(), again = last?.op === "sculpt" && last.enabled !== false && last.strokes.length < 400;
  const node = again ? last.id : freeNodeId("sculpt"), old = again ? last.strokes : [], live = gesture("Sculpt"), dabs = [];
  const n = back(), start = hit.point, r = radius(id), turned = e.ctrlKey ? -1 : 1;
  let at = null, where = e;
  // Shift smooths whatever brush is chosen; Ctrl turns pull into push and back.
  const kind = e.shiftKey ? "smooth" : brush.brush, clay = { pull: 1, push: -1 }[kind], keep = kind === "smooth" || kind === "flatten";
  const inside = (p, d) => sub(inversePoint(m, add(p, d)), inversePoint(m, p)).map(clean);
  const stroke = (p, offset) => ({ brush: clay ? "grab" : kind, center: inversePoint(m, p).map(clean), radius: +(r / unit).toPrecision(5), ...(keep ? {} : { detail: +(r / unit / 6).toPrecision(3) }),
    ...(clay ? { offset: inside(p, mul(n, clay * turned * r * brush.strength * 0.3)) } : offset ? { offset } : { strength: kind === "inflate" ? clean((r * brush.strength * 0.25 * turned) / unit) : brush.strength }) });
  const send = () => live.send([again ? { cmd: "update_node", object: id, node, set: { strokes: [...old, ...dabs] } } : { cmd: "add_node", object: id, node: { op: "sculpt", id: node, strokes: [...dabs] } }]);
  const dab = (e, still) => {
    ring((where = e));
    if (kind === "grab") {
      const p = onPlane(e, start, n);
      if (!p) return;
      dabs[0] = stroke(start, inside(start, sub(p, start)));
      return send();
    }
    const h = pick(e);
    if (h?.object !== id || (at && !still && len(sub(h.point, at)) < r * 0.25)) return;
    at = h.point;
    dabs.push(stroke(at));
    send();
  };
  // Clay goes on moving under a hand that stays.
  const more = clay && setInterval(() => dab(where, true), 90);
  drag(e, (e) => dab(e), () => { clearInterval(more); live.end(); });
  if (kind !== "grab") dab(e);
}

export async function start() {
  await init();
  vp = await Viewport.create(canvas, new URLSearchParams(location.search).has("webgl"));
  vp.resize(canvas.clientWidth * density(), canvas.clientHeight * density());
  onSync(() => {
    if (S.part?.verts) S.part.points = points(primary(), S.part.verts);
    draw();
    drawGizmo();
  });
  look("iso");
  requestAnimationFrame(loop);
}
export const cursorPoint = () => cam.target;
