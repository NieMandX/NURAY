import {placementWriter, translated} from './massing-placement.js?v=2';
import {cross} from '../../src/district/math.js';

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);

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
    <button data-axis="x" aria-label="Вдоль фасада"><i></i></button>
    <button data-axis="z" aria-label="Поперёк фасада"><i></i></button>
    <button data-axis="plane" aria-label="Переместить комплекс" title="Перетащите по участку"></button>
    <button data-reset aria-label="Вернуть исходное положение" title="Вернуть исходное положение">↺</button>`;
  canvas.after(pivot);
  return pivot;
}

export function installMassingTools(renderer, geometry, editButton) {
  const {canvas, massing} = renderer, pivot = createPivot(canvas);
  const abort = new AbortController(), options = {signal: abort.signal};
  const active = () => massing.models.find(m => m.key === renderer.sceneLayers.massing);
  const cursor = event => {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  let selection, drag, down, request = 0, editing = false;
  editButton.disabled = false;
  editButton.setAttribute('aria-pressed', 'false');

  const status = document.createElement('button');
  status.className = 'massing-status';
  status.type = 'button';
  status.setAttribute('aria-live', 'polite');
  status.hidden = true;
  canvas.after(status);
  let timer;
  function report(label, state) {
    clearTimeout(timer);
    status.dataset.state = state;
    status.hidden = false;
    status.disabled = state !== 'failed';
    status.textContent = ({
      saving: label + ' · Сохраняю…',
      saved: label + ' · Положение сохранено',
      failed: label + ' · Не удалось сохранить на сайте. Повторить',
      offline: 'Общие координаты недоступны. Показаны локальные положения',
    })[state];
    status.onclick = state === 'failed' ? () => save(massing.models.find(m => m.label === label)) : null;
    if (state === 'saved' || state === 'offline') timer = setTimeout(() => { status.hidden = true; }, state === 'saved' ? 2000 : 6000);
  }
  const save = placementWriter(massing.site.positionsURL, report);
  if (massing.unavailable) report('', 'offline');

  function finish(cancel = false) {
    if (!drag) return;
    const {model, offset, id} = drag;
    drag = null;
    if (pivot.hasPointerCapture(id)) pivot.releasePointerCapture(id);
    if (cancel) massing.move(renderer, model, ...offset);
    else if (model.offset.some((v,i) => v !== offset[i])) save(model);
  }
  function clear(cancel = false) {
    finish(cancel);
    request++;
    selection = drag = down = null;
    pivot.hidden = true;
  }
  function setEditing(enabled) {
    clear(true);
    editing = enabled;
    editButton.setAttribute('aria-pressed', String(editing));
  }
  const measurements = ['distance-tool', 'area-tool'].map(id => document.getElementById(id));
  editButton.addEventListener('click', () => {
    if (!editing) measurements.find(button => button.getAttribute('aria-pressed') === 'true')?.click();
    setEditing(!editing);
  }, options);
  for (const button of measurements) {
    button.addEventListener('click', () => setEditing(false), options);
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
    for (const [axis, dir] of Object.entries(model.axes)) {
      const end = geometry.project(point.map((x, i) => x + dir[i]));
      const button = pivot.querySelector('[data-axis=' + axis + ']');
      button.hidden = !end || Math.hypot(...sub(end, pos)) < .01;
      if (end) button.style.transform = 'rotate(' + Math.atan2(end[1]-pos[1], end[0]-pos[0]) + 'rad)';
    }
    pivot.querySelector('[data-reset]').hidden = !model.offset.some(v => Math.abs(v) > .001);
  }

  document.addEventListener('pointerdown', event => {
    if (!editing || editButton.contains(event.target) || pivot.contains(event.target) || status.contains(event.target)) return;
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
    if (!editing || !down || !model || Math.hypot(...sub(xy, down)) > 4) return;
    clear();
    const id = request, revision = renderer.revision;
    const point = intersect(model, geometry.rayAt(...xy));
    if (!point) return;
    // A fast click after a variant switch may still see the previous depth buffer.
    const occluded = hit => hit && geometry.depth(hit.point) + .5 < geometry.depth(point);
    let hit = await geometry.pick(...xy).catch(() => null);
    if (occluded(hit)) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (id !== request || revision !== renderer.revision || model !== active()) return;
      hit = await geometry.pick(...xy).catch(() => hit);
    }
    if (id !== request || revision !== renderer.revision || model !== active() || occluded(hit)) return;
    selection = {model, local: point.map((v, i) => v - model.matrix[i*4 + 3])};
    update();
  }, options);

  function projectDrag(point, axis, xy) {
    if (axis !== 'plane') return geometry.constrain({point, normal: selection.model.axes[axis]}, ...xy, 'axis');
    const {eye, direction} = geometry.rayAt(...xy);
    const [sx, sz] = massing.site.grade, normal = [-sx, 1, -sz];
    const denom = dot(normal, direction);
    if (Math.abs(denom) < .02) return null;
    const distance = dot(normal, sub(point, eye)) / denom;
    return distance > 0 ? eye.map((v, i) => v + distance * direction[i]) : null;
  }
  pivot.addEventListener('pointerdown', event => {
    const axis = event.target.closest('[data-axis]')?.dataset.axis;
    if (!editing || !axis || event.button !== 0 || !selection || drag) return;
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
    const delta = translated(offset, current[0]-start[0], current[2]-start[2], axis === 'plane');
    massing.move(renderer, model, ...delta);
    update();
  }, options);
  pivot.addEventListener('pointerup', event => {
    if (drag?.id === event.pointerId) finish();
  }, options);
  pivot.addEventListener('pointercancel', event => {
    if (drag?.id === event.pointerId) { finish(true); update(); }
  }, options);
  pivot.addEventListener('lostpointercapture', event => {
    if (drag?.id === event.pointerId) finish();
  }, options);
  pivot.querySelector('[data-reset]').onclick = () => {
    if (!editing || !selection) return;
    massing.move(renderer, selection.model, 0, 0);
    save(selection.model);
    update();
  };
  document.querySelector('.viewer-actions').addEventListener('click', () => clear(), options);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { finish(true); clear(); }
  }, options);
  const observer = new ResizeObserver(update);
  observer.observe(canvas);
  return {update, dispose() { setEditing(false); editButton.disabled = true; clearTimeout(timer); status.remove(); abort.abort(); observer.disconnect(); pivot.remove(); }};
}
