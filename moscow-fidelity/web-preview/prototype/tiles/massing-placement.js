// Horizontal offsets are in scene metres. Keep the two local axes orthogonal
// in plan, then follow the existing pavement grade for the vertical component.
export function projectAxes(degrees, [sx, sz]) {
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const tangent = (x, z) => [x, x*sx + z*sz, z];
  return {x: tangent(c, s), z: tangent(-s, c)};
}

export function translated(offset, dx, dz, planar) {
  const clamp = n => Math.max(-30, Math.min(30, n));
  if (planar) return [clamp(offset[0]+dx), clamp(offset[1]+dz)];
  // Stop the whole axis drag at the boundary, without sliding sideways.
  let t = 1;
  for (const [i, d] of [dx, dz].entries()) {
    if (d) t = Math.min(t, (Math.sign(d)*30 - offset[i])/d);
  }
  return [clamp(offset[0]+t*dx), clamp(offset[1]+t*dz)];
}

export function validOffset(pair) {
  return Array.isArray(pair) && pair.length === 2 &&
    pair.every(n => Number.isFinite(n) && Math.abs(n) <= 30);
}

async function request(url, options) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9500);
  try {
    const response = await fetch(url, {cache: 'no-store', credentials: 'omit',
      signal: controller.signal, ...options});
    if (!response.ok) throw Error('HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timeout); }
}

export async function readPlacements(url, specs) {
  if (!url) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await request(url);
      if (specs.every(({key}) => result[key] === null || validOffset(result[key]))) return result;
    } catch { /* Retry a transient cold start. Keep scene loading even if offline. */ }
  }
  return null;
}

export function placementWriter(url, report) {
  // At most one request in flight per proposal. A second drag replaces only
  // an unsent intermediate value for this same proposal.
  const pending = new Map(), active = new Set();
  async function drain(key) {
    active.add(key);
    while (pending.has(key)) {
      const {label, offset} = pending.get(key);
      pending.delete(key);
      report(label, 'saving');
      try {
        const saved = await request(url, {method: 'POST', keepalive: true,
          body: JSON.stringify({key, offset})});
        if (!validOffset(saved[key]) || saved[key].some((v,i) => v !== offset[i])) throw Error('offset');
        if (!pending.has(key)) report(label, 'saved');
      } catch {
        if (!pending.has(key)) report(label, 'failed');
      }
    }
    active.delete(key);
  }
  return model => {
    const {key, label, storageKey, offset} = model;
    if (!validOffset(offset)) return;
    try { localStorage.setItem(storageKey, JSON.stringify(offset)); } catch {}
    if (!url) return;
    pending.set(key, {label, offset: offset.slice()});
    if (!active.has(key)) void drain(key);
  };
}
