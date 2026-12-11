"""Build the R10 height adjustment from the picked roof and pavement in scene metres.

Usage: radishcheva_height.py YELTSIN_CITY ASSETS_EKATERINBURG_R10 PAGE_DIR
The source GLB and packed tiles remain immutable. The viewer applies the same
revision to full GLB reads, partial reads, and original tile lineages.
"""
import argparse
import gzip
import json
import struct
from pathlib import Path

import numpy as np

from landmark_heights import changed_words, digest, refit, write_diff

ROOF_XZ = (-911.532, -167.535)
PAVING_XZ = (-900.347, -166.831)
HEIGHT = 16.0


def contains_xz(bounds, point):
    return all(bounds['min'][axis] <= val <= bounds['max'][axis] for axis, val in zip((0, 2), point))


def surfaces(vertices, faces, point):
    x, z = point
    pos = vertices[:, :3]
    lo = (pos[:, 0] <= x, pos[:, 2] <= z)
    hi = (pos[:, 0] >= x, pos[:, 2] >= z)
    mask = np.logical_and.reduce([axis[faces].any(1) for axis in (*lo, *hi)])
    for i in np.flatnonzero(mask):
        tri = pos[faces[i]].astype(float)
        matrix = np.vstack((tri[:, 0], tri[:, 2], np.ones(3)))
        if abs(np.linalg.det(matrix)) > 1e-8:
            weights = np.linalg.solve(matrix, [x, z, 1])
            if weights.min() >= -1e-8:
                yield i, float(weights @ tri[:, 1])


def source(full):
    scene = json.loads((full/'scene.json').read_bytes())
    ground, roofs = [], []
    for c in scene['chunks']:
        category = c['category']
        if category not in ('land', 'building'):
            continue
        point = PAVING_XZ if category == 'land' else ROOF_XZ
        if not contains_xz(c['bounds'], point):
            continue
        raw = gzip.decompress((full/Path(c['file']).name).read_bytes())
        v = np.frombuffer(raw, '<f4', c['vertexCount']*8).reshape(-1, 8)
        f = np.frombuffer(raw, '<u4', c['triangles']*3, c['vertexBytes']).reshape(-1, 3)
        for face, y in surfaces(v, f, point):
            if category == 'land':
                ground.append(y)
            elif scene['materials'][int(v.view('<u4')[f[face, 0], 6] & 0x7fffffff)]['family'] == 'recessed-flat-roof':
                owner = next(r for r in c['sourceObjectRanges'] if r['first'] <= face < r['first'] + r['count'])
                sel = f[owner['first']:owner['first']+owner['count']]
                roofs.append((c['id'], owner, v[sel].copy(), y))
    assert len(roofs) == 1 and ground, 'The roof or the ground sample is ambiguous'
    chunk, owner, triangles, roof = roofs[0]
    positions = triangles[..., :3]
    base, top = float(positions[..., 1].min()), float(positions[..., 1].max())
    rise = max(ground) + HEIGHT - top
    assert base < roof < top and rise > 0
    # The source contains vertical facade faces and an intact upper assembly.
    # Translating every top corner equally preserves both roof relief and normals.
    y = positions[..., 1]
    upper = y >= roof - .001
    assert np.all(upper | (np.abs(y-base) < .001))
    def face_normals(p):
        n = np.cross(p[:, 1]-p[:, 0], p[:, 2]-p[:, 0])
        return n / np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1e-20)
    shifted = positions.astype(float)
    shifted[..., 1] += upper * rise
    assert np.allclose(face_normals(positions.astype(float)), face_normals(shifted), atol=1e-5)
    report = dict(source=owner['id'], groundXZ=PAVING_XZ, groundY=max(ground), baseY=base, oldTopY=top,
                  topY=max(ground)+HEIGHT, height=HEIGHT, roofRise=rise, triangles=owner['count'])
    return chunk, owner, triangles, upper * rise, report


def merged_patch(path, output, config, triangles, dy, report):
    # Private mapping allows hashing the corrected asset without duplicating a 1.5 GB file.
    raw = np.memmap(path, dtype='u1', mode='c')
    initial = digest(raw)
    assert initial == config['merged']['decodedSha256'] == config['webglRaster']['decodedSha256']
    length, = struct.unpack_from('<I', raw, 12)
    head = raw[20:20+length]
    old_head = head.copy()
    doc = json.loads(head.tobytes())
    scene = doc['extras']['nuray']
    diffs = []
    def buffer(i, dtype, width):
        b = doc['bufferViews'][i]
        pos = 28+length+b['byteOffset']
        return pos, raw[pos:pos+b['byteLength']].view(dtype).reshape(-1, width)
    # Match exact packed source vertices, including material and normals. Nearby attached
    # wings may use the same material or share XZ coordinates with the selected roof.
    shifts = {row.tobytes():delta for row,delta in zip(triangles.reshape(-1,8),dy.ravel())}
    lo, hi = triangles[..., :3].min((0,1)), triangles[..., :3].max((0,1))
    hits = 0
    trace = {r['id']:r for r in scene['embeddedTrace']['draws']}
    header = old_head.tobytes()
    for d in scene['draws']:
        if d['instanced'] or not contains_xz(d['bounds'], ROOF_XZ):
            continue
        off, v = buffer(d['vertexView'], '<f4', 8)
        ids = np.flatnonzero((v[:,0]>=lo[0]) & (v[:,0]<=hi[0]) & (v[:,2]>=lo[2]) & (v[:,2]<=hi[2]))
        active = np.array([i for i in ids if v[i].tobytes() in shifts],dtype=int)
        if not len(active):
            continue
        mask = np.zeros(len(v),bool)
        mask[active] = True
        _, f = buffer(d['indexView'], '<u4',3)
        selected = mask[f]
        assert np.array_equal(selected.all(1),selected.any(1))
        hits += int(selected[:,0].sum())
        shifts_y = [shifts[v[i].tobytes()] for i in active]
        v[active,1] = v[active,1].astype(float) + shifts_y
        assert abs(v[active,1].max()-report['topY']) < 4e-5 and v[active,1].max() < d['bounds']['max'][1]
        upper_ids = active[np.array(shifts_y)>0]
        diffs.append(np.column_stack((off//4+upper_ids*8+1,v.view('<u4')[upper_ids,1])).astype('<u4'))
        rec = trace[d['id']]
        node_off,nodes = buffer(rec['nodeView'],'<f4',8)
        before = nodes.copy()
        refit(nodes,f,v,mask)
        diffs.append(changed_words(before,nodes,node_off))
        for key, array in [('vertexSha256',v), ('nodeSha256',nodes)]:
            original_hash = rec[key].encode('ascii')
            assert header.count(original_hash) == 1
            header = header.replace(original_hash, digest(array).encode('ascii'))
    assert hits == report['triangles']
    assert len(header) == length
    head[:] = np.frombuffer(header,dtype='u1')
    diffs.append(changed_words(old_head,head,20))
    seq = np.concatenate(diffs)
    seq = seq[np.argsort(seq[:,0])]
    assert np.all(np.diff(seq[:,0].astype('i8'))>0)
    spec = write_diff(output,'radishcheva-glb',[seq])
    spec.update(sourceSha256=initial,headerSha256=digest(old_head),resultSha256=digest(raw))
    return spec


def tile_patches(assets,output,chunk,owner,triangles,dy,report):
    catalog = json.loads((assets/'tileset.json').read_bytes())
    pack = json.loads((assets/'mesh-pack.json').read_bytes())
    lo, hi = triangles[..., :3].min((0,1)),triangles[..., :3].max((0,1))
    specs = {}
    covered = set()
    tops=[]
    for c in catalog['chunks']:
        if c['sourceChunk']!=chunk or any(c['bounds']['max'][i]<lo[i] or c['bounds']['min'][i]>hi[i] for i in (0,2)):
            continue
        part,offset,size = pack['entries'][c['file']]
        with (assets/pack['parts'][part]['url']).open('rb') as f:
            f.seek(offset)
            before=gzip.decompress(f.read(size))
        assert digest(before)==c['sha256']
        data=bytearray(before)
        v=np.frombuffer(data,'<f4',c['vertexCount']*8).reshape(-1,8)
        ix=np.frombuffer(data,'<u4',c['triangles']*3,c['vertexBytes']).reshape(-1,3)
        node_off=c['vertexBytes']+c['indexBytes']
        nodes=np.frombuffer(data,'<f4',c['nodeCount']*8,node_off).reshape(-1,8)
        lineage=np.frombuffer(data,'<u4',c['triangles'],node_off+c['nodeBytes']).astype(int)-owner['first']
        used=(lineage>=0)&(lineage<len(triangles))
        if not used.any():
            continue
        ids=np.unique(ix[used])
        assert not np.isin(ix[~used],ids).any()
        original=v[:,1].copy()
        shifts=np.zeros(len(v))
        assigned=np.zeros(len(v),bool)
        for face,src in zip(ix[used],lineage[used]):
            covered.add(src)
            ys=triangles[src,:,1].astype(float)
            delta=dy[src]
            spread=np.ptp(ys)
            # Tile clipping can introduce intermediate side-wall vertices. The source
            # face supplies the exact affine displacement at each clipping intersection.
            if np.ptp(delta)==0:
                offset_y=np.full(3,delta[0])
            else:
                offset_y=(original[face].astype(float)-ys.min())/spread*delta.max()
            assert np.allclose(shifts[face][assigned[face]],offset_y[assigned[face]],atol=.0002)
            shifts[face]=offset_y
            assigned[face]=True
        v[ids,1]=original[ids].astype(float)+shifts[ids]
        tops.append(float(v[ids,1].max()))
        refit(nodes,ix,v,assigned)
        spec=write_diff(output,'radishcheva-tile',[changed_words(np.frombuffer(before,'u1'),np.frombuffer(data,'u1'))])
        spec.update(rawBytes=len(data),resultSha256=digest(data),maxY=float(v[:,1].max()))
        specs[c['sha256']]=spec
    assert len(covered)==len(triangles) and abs(max(tops)-report['topY'])<4e-5
    return specs


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ('city','assets','page'):
        parser.add_argument(arg,type=Path)
    args=parser.parse_args()
    cfg=json.loads((args.page/'config.json').read_bytes())
    delivery=cfg['assetDelivery'][cfg['catalog']]
    chunk,owner,tri,dy,report=source(args.city/'canonical/full')
    merged=merged_patch(args.city/'merged/model-rt.glb',args.page,delivery,tri,dy,report)
    chunks=tile_patches(args.assets,args.page,chunk,owner,tri,dy,report)
    (args.page/'radishcheva-height.json').write_text(json.dumps(dict(merged=merged,chunks=chunks,heights=[report]),indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(report,indent=2,ensure_ascii=False),len(chunks),'tiles')
