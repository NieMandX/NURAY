"""Remove the four above-ground obstructions at the Radishcheva crossing.

Run with YELTSIN_CITY ASSETS_EKATERINBURG_R10 PAGE_DIR after radishcheva_height.py.
The merged patch includes the previous height correction. Both revisions use
the same immutable R10 source, so there is still only one update per mesh.
"""
import argparse
from collections import Counter, defaultdict
import gzip
import json
from pathlib import Path
import struct

import numpy as np

from landmark_heights import changed_words, digest, write_diff
from radishcheva_height import contains_xz, surfaces


# Interior roof picks in the local east/south frame, grouped by the two
# pavement sides. The small southern kiosk shares its owner's entrance mesh.
PICKS = [
    (-676.10, -194.50, 'Underpass_entrance'),
    (-682.10, -201.70, 'Underpass_entrance'),
    (-693.24, -262.73, 'Underpass_entrance'),
    (-687.36, -253.26, 'Technical_house'),
]


def read_chunk(full, chunk):
    raw = gzip.decompress((full / Path(chunk['file']).name).read_bytes())
    vertices = np.frombuffer(raw, '<f4', chunk['vertexCount'] * 8).reshape(-1, 8)
    faces = np.frombuffer(raw, '<u4', chunk['triangles'] * 3, chunk['vertexBytes']).reshape(-1, 3)
    return vertices, faces


def signature(triangle):
    return tuple(sorted(row.tobytes() for row in triangle))


def obstructions(full):
    chunks = json.loads((full / 'scene.json').read_bytes())['chunks']
    picked = [set() for _ in PICKS]
    for chunk in chunks:
        if chunk['name'] != 'building':
            continue
        candidates = [i for i, (x, z, _) in enumerate(PICKS) if contains_xz(chunk['bounds'], (x, z))]
        if not candidates:
            continue
        vertices, faces = read_chunk(full, chunk)
        for i in candidates:
            x, z, kind = PICKS[i]
            for face, _ in surfaces(vertices, faces, (x, z)):
                for span in chunk['sourceObjectRanges']:
                    if span['first'] <= face < span['first'] + span['count']:
                        if span['id'].startswith('building:' + kind + '_'):
                            picked[i].add(span['id'])
                        break
    assert all(len(ids) == 1 for ids in picked), 'Missing or ambiguous roof'
    owners = set.union(*picked)
    ranges = defaultdict(list)
    targets = Counter()
    for chunk in chunks:
        if chunk['name'] not in ('building', 'building_foundation'):
            continue
        spans = [s for s in chunk.get('sourceObjectRanges', []) if s['id'] in owners]
        if not spans:
            continue
        vertices, faces = read_chunk(full, chunk)
        for span in spans:
            start, count = span['first'], span['count']
            triangles = vertices[faces[start:start + count]]
            # Fail closed if a newer source joins another structure to the pick.
            assert np.ptp(triangles[:, :, :3], axis=(0, 1)).max() < 16
            targets.update(signature(t) for t in triangles)
            ranges[chunk['id']].append((start, count))
    return sorted(owners), ranges, targets


def omit_faces(faces, indices, offset):
    # Zero-area triangles keep all primitive and BVH offsets stable. Every
    # replacement point lies inside the original leaf, even at clipped seams.
    faces[indices, 1:] = faces[indices, :1]
    positions = offset // 4 + 3 * indices[:, None] + np.array([1, 2])
    return np.column_stack((positions.ravel(), faces[indices, 1:].ravel())).astype('<u4')


def merged_patch(path, page, prior, targets):
    raw = np.memmap(path, dtype='u1', mode='c')
    assert digest(raw) == prior['sourceSha256']
    size, = struct.unpack_from('<I', raw, 12)
    original_header = raw[20:20 + size].copy()
    payload = gzip.decompress((page / prior['url']).read_bytes())
    assert digest(payload) == prior['decodedSha256']
    words = np.frombuffer(payload, '<u4').reshape(-1, 2)
    raw.view('<u4')[words[:, 0]] = words[:, 1]
    assert digest(raw) == prior['resultSha256']
    header = raw[20:20 + size].tobytes()
    gltf = json.loads(header)
    scene = gltf['extras']['nuray']
    trace = {record['id']: record for record in scene['embeddedTrace']['draws']}

    def view(index, dtype, width):
        spec = gltf['bufferViews'][index]
        offset = 28 + size + spec['byteOffset']
        return offset, raw[offset:offset + spec['byteLength']].view(dtype).reshape(-1, width)

    # Replace the previous header portion with the composite header below.
    diffs = [words[words[:, 0] >= (20 + size) // 4]]
    found = Counter()
    positions = np.array([np.frombuffer(row, '<f4')[:3] for tri in targets for row in tri])
    lo, hi = positions.min(0), positions.max(0)
    for draw in scene['draws']:
        if draw['instanced'] or not any(contains_xz(draw['bounds'], (x,z)) for x,z,_ in PICKS):
            continue
        _, vertices = view(draw['vertexView'], '<f4', 8)
        offset, faces = view(draw['indexView'], '<u4', 3)
        nearby = (vertices[:, 0] >= lo[0]) & (vertices[:, 0] <= hi[0])
        nearby &= (vertices[:, 2] >= lo[2]) & (vertices[:, 2] <= hi[2])
        selected = []
        for i in np.flatnonzero(nearby[faces[:, 0]]):
            key = signature(vertices[faces[i]])
            if key in targets:
                selected.append(i)
                found[key] += 1
        if not selected:
            continue
        previous = trace[draw['id']]['indexSha256'].encode()
        assert previous == digest(faces).encode() and header.count(previous) == 1
        diffs.append(omit_faces(faces, np.array(selected), offset))
        header = header.replace(previous, digest(faces).encode())
    assert found == targets, 'Merged face coverage mismatch'
    raw[20:20 + size] = np.frombuffer(header, dtype='u1')
    diffs.append(changed_words(original_header, raw[20:20 + size], 20))
    edits = np.concatenate(diffs)
    edits = edits[np.argsort(edits[:,0])]
    assert np.all(edits[1:,0] > edits[:-1,0])
    spec = write_diff(page, 'greenwich-crossing-glb', [edits])
    spec.update(sourceSha256=prior['sourceSha256'], headerSha256=prior['headerSha256'], resultSha256=digest(raw))
    return spec


def tile_patches(assets, page, ranges):
    catalog = json.loads((assets / 'tileset.json').read_bytes())
    pack = json.loads((assets / 'mesh-pack.json').read_bytes())
    expected = {(chunk, i) for chunk, spans in ranges.items()
                for start, count in spans for i in range(start, start + count)}
    covered = set()
    patches = {}
    for c in catalog['chunks']:
        source = c['sourceChunk']
        if source not in ranges or not any(contains_xz(c['bounds'], (x,z)) for x,z,_ in PICKS):
            continue
        part, offset, size = pack['entries'][c['file']]
        with (assets / pack['parts'][part]['url']).open('rb') as stream:
            stream.seek(offset)
            data = bytearray(gzip.decompress(stream.read(size)))
        assert digest(data) == c['sha256']
        faces = np.frombuffer(data, '<u4', c['triangles'] * 3, c['vertexBytes']).reshape(-1, 3)
        lineage = np.frombuffer(data, '<u4', c['triangles'], c['vertexBytes'] + c['indexBytes'] + c['nodeBytes'])
        selected = np.zeros(len(lineage), dtype=bool)
        for start, count in ranges[source]:
            selected |= (lineage >= start) & (lineage < start + count)
        if not selected.any():
            continue
        covered.update((source, int(i)) for i in lineage[selected])
        edits = omit_faces(faces, np.flatnonzero(selected), c['vertexBytes'])
        spec = write_diff(page, 'greenwich-crossing-tile', [edits])
        spec.update(rawBytes=len(data), resultSha256=digest(data), maxY=c['bounds']['max'][1])
        patches[c['sha256']] = spec
    assert covered == expected, 'Clipped face coverage mismatch'
    return patches


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('city', 'assets', 'page'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    prior = json.loads((args.page / 'radishcheva-height.json').read_bytes())
    owners, ranges, targets = obstructions(args.city / 'canonical/full')
    merged = merged_patch(args.city / 'merged/model-rt.glb', args.page, prior['merged'], targets)
    tiles = tile_patches(args.assets, args.page, ranges)
    assert tiles.keys().isdisjoint(prior['chunks'])
    update = dict(merged=merged, chunks={**prior['chunks'], **tiles}, heights=prior['heights'],
                  crossing=dict(owners=owners, removedTriangles=sum(targets.values())))
    (args.page / 'greenwich-crossing.json').write_text(json.dumps(update, indent=2) + '\n')
    print(update['crossing'], len(tiles), 'changed chunks')
