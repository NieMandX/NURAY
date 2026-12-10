import {projectAxes, readPlacements, validOffset} from './massing-placement.js?v=2';
import {buildMeshBvh, identityTransform, transformBounds} from '../../src/district/bvh.js?v=moscow-defaults-1';
import {openAsset} from '../../src/district/asset-fetch.js?v=asset-delivery-1';
import {sha256} from './merged-trace.js?v=large-region-1';

const finishes = [
  ['Titanium White', [1, 1, 1]],
  ['Pale Azure', [.635, .773, .843]],
  ['Light Gray', [.659, .659, .659]],
  ['Glossy White', [.918, .918, .918], .32],
  ['Celadon', [.655, .776, .651]],
].map(([name, rgb, roughness = .72]) => ({
  name, family: 'Массинг', color: rgb.map(c => ((c + .055) / 1.055) ** 2.4),
  roughness, metallic: 0, ior: 1.5, kind: 1, texture: null, alphaCutoff: 0,
}));

function place(model, site, dx, dz) {
  const [x, y, z] = site.origin;
  const [east, south] = site.grade;
  model.matrix[3] = x + dx;
  model.matrix[7] = y + east * dx + south * dz;
  model.matrix[11] = z + dz;
  model.offset = [dx, dz];
}

async function readModel(spec, index, site, base) {
  const stream = await openAsset(spec, base);
  const bytes = await new Response(stream).arrayBuffer();
  const vertexBytes = spec.vertexCount * 32, indexBytes = spec.triangles * 12;
  if (bytes.byteLength !== vertexBytes + indexBytes || await sha256(bytes) !== spec.decodedSha256) {
    throw Error('Повреждён файл варианта ' + spec.label);
  }
  const mesh = buildMeshBvh({vertices: bytes.slice(0, vertexBytes), indices: bytes.slice(vertexBytes)});
  const model = {
    ...spec, ...mesh, id: 1000000 + index, name: 'Проект ' + spec.label,
    vertexBytes, indexBytes, nodeBytes: mesh.nodes.byteLength, instanced: true,
    instanceCount: 1, matrix: identityTransform(), massingKey: spec.key,
    axes: projectAxes(spec.axisDegrees ?? 0, site.grade),
    storageKey: 'nuray-placement:' + spec.url,
  };
  return model;
}

export async function loadMassing(site, base) {
  const [models, shared] = await Promise.all([
    Promise.all(site.models.map((spec, i) => readModel(spec, i, site, base))),
    readPlacements(site.positionsURL, site.models),
  ]);
  for (const model of models) {
    let saved = shared?.[model.key];
    // Preserve pre-upgrade local edits until the first shared move of this
    // proposal. An explicit shared reset [0,0] takes priority over all caches.
    try {
      if (saved == null) saved = JSON.parse(localStorage.getItem(model.storageKey));
      else localStorage.setItem(model.storageKey, JSON.stringify(saved));
    } catch {}
    place(model, site, ...(validOffset(saved) ? saved : [0, 0]));
  }
  const massing = new SiteMassing(site, models);
  massing.unavailable = Boolean(site.positionsURL && !shared);
  return massing;
}

class SiteMassing {
  constructor(site, models) {
    this.site = site;
    this.models = models;
  }

  prepare(materials) {
    const first = materials.length;
    materials.push(...finishes);
    for (const model of this.models) {
      // The FBX material slots are local to the proposal. Bind explicit city
      // material IDs before uploading the shared raster/trace vertex buffer.
      const words = new Uint32Array(model.vertices);
      for (let i = 6; i < words.length; i += 8) words[i] = 0x80000000 | (first + words[i]);
    }
  }

  registerTiles(data) {
    this.prepare(data.materials);
    const [x, , z] = this.site.origin;
    const owner = data.tiles.find(({bounds: b}) =>
      x >= b.min[0] && x < b.max[0] && z >= b.min[2] && z < b.max[2]);
    if (!owner) throw Error('Участок проекта за границами района');
    for (const model of this.models) {
      data.chunks.push(model);
      (owner.instances ??= []).push({mesh: model.id, matrix: model.matrix});
    }
  }

  appendTransforms(bytes) {
    const source = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const result = new Float32Array(source.length + this.models.length * 12);
    result.set(source);
    this.models.forEach((model, index) => {
      model.instanceFirst = source.length / 12 + index;
      result.set(model.matrix, model.instanceFirst * 12);
    });
    return result;
  }

  uploadMerged(renderer) {
    for (const model of this.models) {
      let draw;
      if (renderer.gl) {
        renderer.assets.set(model.id, model);
        draw = renderer.uploadMesh(model);
      } else {
        const {device, mergedPlan, mergedArenas} = renderer;
        const descriptor = mergedPlan?.descriptors.get(model.id);
        draw = {...model};
        for (const [kind, data, usage] of [['vertex', model.vertices, GPUBufferUsage.VERTEX],
                                         ['index', model.indices, GPUBufferUsage.INDEX]]) {
          const buffer = descriptor ? mergedArenas[descriptor.page] :
            device.createBuffer({size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST});
          const offset = descriptor ? descriptor[kind] * 4 : 0;
          device.queue.writeBuffer(buffer, offset, data);
          draw[kind] = buffer;
          draw[kind + 'Offset'] = offset;
        }
        if (descriptor) device.queue.writeBuffer(mergedArenas[descriptor.page], descriptor.nodes * 4, model.nodes);
      }
      draw.localBounds = model.bounds;
      draw.bounds = transformBounds(model.bounds, model.matrix);
      renderer.rasterMeshes.set(model.id, draw);
      renderer.chunks.push(draw);
      const bytes = model.vertexBytes + model.indexBytes + (renderer.gl ? 48 : 0);
      renderer.stats.geometryBytes += bytes;
      renderer.streamStats.residentBytes += bytes;
    }
    renderer.streamStats.peakResidentBytes = renderer.streamStats.residentBytes;
  }

  move(renderer, model, dx, dz) {
    const draw = renderer.chunks.find(c => c.id === model.id);
    if (!draw || !renderer.ready) return;
    place(model, this.site, dx, dz);
    draw.bounds = transformBounds(model.bounds, model.matrix);
    const matrix = Float32Array.from(model.matrix), offset = draw.instanceFirst * 48;
    if (renderer.gl) {
      const gl = renderer.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, renderer.instanceBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, offset, matrix);
    } else {
      if (renderer.merged) renderer.mergedTransforms.set(matrix, offset / 4);
      if (renderer.merged || renderer.state.engine === 'raster') {
        renderer.device.queue.writeBuffer(renderer.instanceBuffer, offset, matrix);
      }
      if (renderer.mergedTraceReady) {
        if (renderer.state.engine === 'raster') renderer.mergedTraceReady = false;
        else renderer.rebuildMergedScene();
      } else if (!renderer.merged && renderer.state.engine !== 'raster') {
        if (!this.pendingTrace) {
          this.pendingTrace = requestAnimationFrame(() => {
            this.pendingTrace = null;
            if (renderer.running && renderer.ready && renderer.state.engine !== 'raster') {
              renderer.updateTiles(renderer.tileModes, {force: true}).catch(e => renderer.onError(e.message));
            }
          });
        }
      }
    }
    renderer.revision++;
    renderer.gpu = null;
    renderer.shadowDirty = true;
    renderer.waterFrameSignature = null;
    renderer.tracer.cache.invalidate();
    renderer.tracer.reset();
    renderer.publish(true);
  }
}
