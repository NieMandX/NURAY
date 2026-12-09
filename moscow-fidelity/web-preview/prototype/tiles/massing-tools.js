import {cross} from '../../src/district/math.js';

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const axes = {x: [1, 0, 0], z: [0, 0, 1]};

// Intersect only the small project mesh. A city depth query then rejects
// proposals hidden behind another building, including in the trace view.
function intersect(model, {eye, direction}) {
  const floats = new Float32Array(model.vertices), indices = new Uint32Array(model.indices);
  const localEye = eye.map((v, i) => v - model.matrix[i*4 + 3]);
  const vertex = i => floats.subarray(indices[i]*8, indices[i]*8 + 3);
  let nearest = Infinity;
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertex(i), ab = sub(vertex(i+1), a), ac = sub(vertex(i+2), a);
    const p = cross(direction, ac), det = dot(ab, p);
    if (Math.abs(det) < 1e-8) continue;
    const t = sub(localEye, a), u = dot(t, p) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(t, ab), v = dot(direction, q) / det;
    if (v < 0 || u + v > 1) continue;
    const d = dot(ac, q) / det;
    if (d > 0 && d < nearest) nearest = d;
  }
  return Number.isFinite(nearest) ? eye.map((x, i) => x + direction[i]*nearest) : null;
}

function createPivot(canvas) {
  const pivot = document.createElement('div');
  pivot.className = 'massing-pivot';
  pivot.hidden = true;
  pivot.innerHTML = `
    <button data-axis="x" aria-label="Сдвинуть по оси X"><i></i></button>
    <button data-axis="z" aria-label="Сдвинуть по оси Z"><i></i></button>
    <button data-axis="plane" aria-label="Переместить комплекс" title="Перетащите по участку"></button>
    <button data-reset aria-label="Вернуть исходное положение" title="Вернуть исходное положение">↺</button>`;
  canvas.after(pivot);
  return pivot;
}

export function installMassingTools(renderer, geometry) {
  const {canvas, massing} = renderer, pivot = createPivot(canvas);
  const abort = new AbortController(), options = {signal: abort.signal};
  const active = () => massing.models.find(m => m.key === renderer.sceneLayers.massing);
  const cursor = event => {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  let selection, drag, down, request = 0;

  function clear() {
    request++;
    selection = drag = down = null;
    pivot.hidden = true;
  }
  function update() {
    if (!selection) return;
    if (selection.model !== active()) return clear();
    const {model, local} = selection;
    const point = local.map((v, i) => v + model.matrix[i*4 + 3]);
    const pos = geometry.project(point);
    pivot.hidden = !pos || geometry.depth(point) < geometry.near;
    if (pivot.hidden) return;
    selection.point = point;
    pivot.style.transform = 'translate(' + pos[0] + 'px,' + pos[1] + 'px)';
    for (const [axis, dir] of Object.entries(axes)) {
      const end = geometry.project(point.map((x, i) => x + dir[i]));
      const button = pivot.querySelector('[data-axis=' + axis + ']');
      button.hidden = !end || Math.hypot(...sub(end, pos)) < .01;
      if (end) button.style.transform = 'rotate(' + Math.atan2(end[1]-pos[1], end[0]-pos[0]) + 'rad)';
    }
    pivot.querySelector('[data-reset]').hidden = !model.offset.some(v => Math.abs(v) > .001);
  }

  document.addEventListener('pointerdown', event => {
    if (pivot.contains(event.target)) return;
    if (event.target !== canvas || canvas.classList.contains('measure-active')) return clear();
    request++;
    down = event.button === 0 && event.isPrimary && active() ? cursor(event) : null;
  }, {...options, capture: true});
  canvas.addEventListener('pointermove', event => {
    if (down && Math.hypot(...sub(cursor(event), down)) > 4) down = null;
  }, options);
  canvas.addEventListener('pointercancel', () => { down = null; }, options);
  canvas.addEventListener('pointerup', async event => {
    const model = active(), xy = cursor(event);
    if (!down || !model || Math.hypot(...sub(xy, down)) > 4) return;
    clear();
    const id = request, revision = renderer.revision;
    const point = intersect(model, geometry.rayAt(...xy));
    if (!point) return;
    const hit = await geometry.pick(...xy).catch(() => null);
    if (id !== request || revision !== renderer.revision || model !== active() || (hit && geometry.depth(hit.point) + .5 < geometry.depth(point))) return;
    selection = {model, local: point.map((v, i) => v - model.matrix[i*4 + 3])};
    update();
  }, options);

  function projectDrag(point, axis, xy) {
    if (axis !== 'plane') return geometry.constrain({point, normal: axes[axis]}, ...xy, 'axis');
    const {eye, direction} = geometry.rayAt(...xy);
    const [sx, sz] = massing.site.grade, normal = [-sx, 1, -sz];
    const denom = dot(normal, direction);
    if (Math.abs(denom) < .02) return null;
    const distance = dot(normal, sub(point, eye)) / denom;
    return distance > 0 ? eye.map((v, i) => v + distance * direction[i]) : null;
  }
  function save(model) {
    try { localStorage.setItem(model.storageKey, JSON.stringify(model.offset)); } catch {}
  }
  pivot.addEventListener('pointerdown', event => {
    const axis = event.target.closest('[data-axis]')?.dataset.axis;
    if (!axis || event.button !== 0 || !selection || drag) return;
    const {point, model} = selection, start = projectDrag(point, axis, cursor(event));
    if (!start) return;
    event.preventDefault();
    pivot.setPointerCapture(event.pointerId);
    drag = {id: event.pointerId, model, point, start, axis, offset: model.offset};
  }, options);
  pivot.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const {point, axis, start, model, offset} = drag;
    const current = projectDrag(point, axis, cursor(event));
    if (!current) return;
    const clamp = value => Math.max(-30, Math.min(30, value));
    massing.move(renderer, model, clamp(offset[0]+current[0]-start[0]), clamp(offset[1]+current[2]-start[2]));
    update();
  }, options);
  pivot.addEventListener('lostpointercapture', event => {
    if (drag?.id === event.pointerId) {
      save(drag.model);
      drag = null;
    }
  }, options);
  pivot.querySelector('[data-reset]').onclick = () => {
    massing.move(renderer, selection.model, 0, 0);
    save(selection.model);
    update();
  };
  document.querySelector('.viewer-actions').addEventListener('click', clear, options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') clear();
  }, options);
  const observer = new ResizeObserver(update);
  observer.observe(canvas);
  return {update, dispose() { abort.abort(); observer.disconnect(); pivot.remove(); }};
}
