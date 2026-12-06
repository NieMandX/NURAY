"""Detach the approved Greenwich site buildings and finish pavement beneath them."""
import argparse
import gzip
import shutil
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import Polygon
from grade_greenwich import arrays, copy_asset, read, write

IDENTITY = [1,0,0,0,0,1,0,0,0,0,1,0]
GROUP = 'greenwich-site-buildings'

def footprint(triangles):
    xz = triangles[:, :, [0,2]]
    a, b = xz[:,1]-xz[:,0], xz[:,2]-xz[:,0]
    valid = abs(a[:,0]*b[:,1]-a[:,1]*b[:,0]) > 1e-6
    return shapely.union_all(shapely.polygons(xz[valid]))

def save(full, c, vertices, faces, spans):
    ids, inverse = np.unique(faces, return_inverse=True)
    verts = np.ascontiguousarray(vertices[ids])
    faces = inverse.astype('<u4').reshape(-1,3)
    c.update(vertexCount=len(verts), vertexBytes=verts.nbytes, triangles=len(faces),
             bounds=dict(min=verts[:,:3].min(0).tolist(), max=verts[:,:3].max(0).tolist()))
    if spans:
        c.update(sourceObjectRanges=spans, sourceObjectIds=sorted({r['id'] for r in spans}))
    with gzip.GzipFile(str(full / c['file']), 'wb', compresslevel=4, mtime=0) as f:
        f.write(verts.tobytes()); f.write(faces.tobytes())

def append_chunk(scene,name):
    n=len(scene['chunks'])
    c=dict(id=n,name=name,category='building' if name==GROUP else 'ground',file=f'mesh-{n:03}.bin.gz')
    scene['chunks'].append(c)
    scene['instances'].append(dict(mesh=n,matrix=IDENTITY.copy()))
    return c

def pavement(full, scene, outline):
    # Intersect the actual ground triangles. This preserves ramps and curbs and
    # follows the original grade even at the edge of the regraded quarter.
    verts=[]; covered=[]; lo,bo,hi,to=outline.bounds
    for c in scene['chunks']:
        if c['name']!='land':continue
        v,ix=arrays(full,c)
        tri=v[ix][:,:,:3]
        valid=(tri[:,:,0].min(1)<=hi)&(tri[:,:,0].max(1)>=lo)&(tri[:,:,2].min(1)<=to)&(tri[:,:,2].max(1)>=bo)
        for t in tri[valid]:
            p=t[:,[0,2]].astype(float);g=Polygon(p)
            if g.area<1e-6:continue
            clipped=g.intersection(outline)
            if clipped.area<1e-6:continue
            covered.append(clipped)
            coeff=np.linalg.solve(np.column_stack([p,np.ones(3)]),t[:,1])
            for poly in shapely.get_parts(shapely.constrained_delaunay_triangles(clipped)):
                q=np.array(poly.exterior.coords[:3])
                verts.extend(np.column_stack([q[:,0],q@coeff[:2]+coeff[2]+.012,q[:,1]]))
    missing=outline.difference(shapely.union_all(covered))
    # The per-building paving sits above an unbroken court. Hide these pads
    # with their buildings so a clear site shows the actual surrounding finish.
    if missing.area > .0001:
        raise ValueError(f'Existing courtyard is missing {missing.area:.3f} m² under the buildings')
    pos=np.array(verts,dtype='<f4').reshape(-1,3,3)
    winding=np.cross(pos[:,1]-pos[:,0],pos[:,2]-pos[:,0])[:,1]<0
    pos[winding]=pos[winding][:,[0,2,1]]
    v=np.zeros((pos.size//3,8),dtype='<f4');v[:,:3]=pos.reshape(-1,3)
    v.view('<u4')[:,3]=32767<<16
    v.view('<u4')[:,6]=7
    return v, np.arange(len(v),dtype='<u4').reshape(-1,3)

def build(source,out):
    config=read(Path(__file__).with_name('greenwich-site.json'))
    targets=set(config['buildings']);zone=Polygon(config['boundaryXZ'])
    shutil.copytree(source,out,copy_function=copy_asset,ignore=shutil.ignore_patterns('merged'))
    full=out/'canonical/full';scene=read(full/'scene.json')
    found=set();outlines=[];selected_v=[];selected_i=[];selected_spans=[]
    changes=[];vertex_offset=face_offset=0
    for c in scene['chunks']:
        if c['name'] not in ('building','building_foundation'):continue
        spans=c['sourceObjectRanges']
        if not any(r['id'].replace('_roof_','_') in targets for r in spans):continue
        v,ix=arrays(full,c);keep=[];keep_spans=[];offset=0
        assert sum(r['count'] for r in spans)==len(ix)
        for r in spans:
            block=ix[r['first']:r['first']+r['count']]
            key=r['id'].replace('_roof_','_')
            if key not in targets:
                keep_spans.append({**r,'first':offset});offset+=len(block);keep.append(block);continue
            ids,inv=np.unique(block,return_inverse=True)
            selected_v.append(v[ids]);selected_i.append(inv.reshape(-1,3)+vertex_offset)
            selected_spans.append({**r,'first':face_offset})
            face_offset+=len(block);vertex_offset+=len(ids)
            if c['name']=='building':
                found.add(key);outlines.append(footprint(v[block,:3]))
        save(full,c,v,np.concatenate(keep),keep_spans);changes.append(c['id'])
    assert found==targets
    outline=shapely.union_all(outlines)
    assert outline.difference(zone).area<.01
    group=append_chunk(scene,GROUP);group.update(objectGeometry=True,displayGroup='siteBuildings')
    save(full,group,np.concatenate(selected_v),np.concatenate(selected_i),selected_spans)
    v,ix=pavement(full,scene,outline)
    actual=footprint(v[ix,:3]);assert actual.symmetric_difference(outline).area<.1
    ground=append_chunk(scene,'greenwich-site-pavement');save(full,ground,v,ix,[])
    for key in ('uniqueTriangles','expandedTriangles'):scene['stats'][key]+=len(ix)
    write(full/'scene.json',scene)
    write(out/'greenwich-site-patch.json',dict(changedChunks=changes+[group['id'],ground['id']],geometryRevision=dict(type='greenwich-site',parent=source.name)))
    proof=dict(buildings=len(targets),buildingTriangles=face_offset,pavementTriangles=len(ix),pavementAreaM2=outline.area)
    write(out/'greenwich-site-proof.json',proof);print(proof,flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('source',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args();build(args.source,args.output)
