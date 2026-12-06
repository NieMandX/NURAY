"""Regrade the Radishcheva forecourt against the native mall landing.

Run on the completed city-rcc build. The archived DEM and previous release are
inputs only. All positions are in the canonical east/up/south scene frame.
"""
import argparse
import gzip
import json
from pathlib import Path
import shutil
import sys

import numpy as np

TILING = Path(__file__).resolve().parents[2] / "prototype/tiling"
sys.path.insert(0, str(TILING))
from canonical_store import copy_asset

# Position of the panorama, converted with the same projection as the city.
ORIGIN = np.array([-699.55028, -219.97228])
ALONG = np.array([1., -.185]) / np.hypot(1., .185)
INWARD = np.array([-ALONG[1], ALONG[0]])
GRID_MIN = np.array([-105., -88.])
STEP = .4
SHAPE = (540, 660)
PED = {"land", "pedestrian_path"}
STRUCTURE = {"building", "building_foundation", "landmark"}

def read(path):
    return json.loads(path.read_bytes())

def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")))

def arrays(full, c):
    raw = gzip.decompress((full / Path(c["file"]).name).read_bytes())
    vertices = np.frombuffer(raw, "<f4", count=c["vertexBytes"]//4).reshape(-1, 8)
    faces = np.frombuffer(raw, "<u4", offset=c["vertexBytes"]).reshape(-1, 3)
    return vertices, faces

def regional_faces(vertices, faces):
    xy = vertices[:, [0,2]] - ORIGIN
    # Include any triangle crossing the grid, even if its corners are outside.
    for start in range(0, len(faces), 120000):
        subset = faces[start:start+120000]
        tri = xy[subset]
        hit = ((tri.max(1)>=GRID_MIN) & (tri.min(1)<=GRID_MIN+np.array(SHAPE[::-1])*STEP)).all(1)
        yield from subset[hit]

def stamp(grid, tri, height_offset=0., mask=False):
    p = (tri[:,[0,2]]-ORIGIN-GRID_MIN)/STEP
    lo = np.maximum(0,np.ceil(p.min(0)).astype(int))
    hi = np.minimum(np.array(grid.shape[::-1])-1,np.floor(p.max(0)).astype(int))
    if (hi < lo).any():
        return
    a,b = p[1]-p[0],p[2]-p[0]
    det = a[0]*b[1]-a[1]*b[0]
    if abs(det)<1e-8:
        return
    xx = np.arange(lo[0],hi[0]+1)[None,:]-p[0,0]
    zz = np.arange(lo[1],hi[1]+1)[:,None]-p[0,1]
    u,v = (xx*b[1]-zz*b[0])/det,(zz*a[0]-xx*a[1])/det
    inside = (u>=-1e-8)&(v>=-1e-8)&(u+v<=1.00000001)
    view = grid[lo[1]:hi[1]+1,lo[0]:hi[0]+1]
    if mask:
        view[inside] = True
    else:
        h = tri[0,1]+u*(tri[1,1]-tri[0,1])+v*(tri[2,1]-tri[0,1])+height_offset
        view[inside] = np.fmax(view[inside],h[inside])

def blur(a):
    p = np.pad(a,1,mode="edge")
    return (p[1:-1,:-2]+p[1:-1,2:]+p[:-2,1:-1]+p[2:,1:-1])*.25

def smooth(x):
    t = np.clip(x,0.,1.)
    return t*t*(3.-2.*t)

def grade_field(full, scene):
    ref = np.full(SHAPE,np.nan)
    protected = np.zeros(SHAPE,bool)
    for c in scene["chunks"]:
        name = c["name"]
        if name not in PED | {"roadbed_flat","building"}:
            continue
        v, ix = arrays(full,c)
        if name=="building":
            keep = np.ones(len(ix), bool)
            for span in c.get("sourceObjectRanges", []):
                if is_portal(span):
                    keep[span["first"]:span["first"]+span["count"]] = False
            ix = ix[keep]
        for ids in regional_faces(v,ix):
            stamp(protected if name=="building" else ref, v[ids,:3].astype(float),
                  .12 if name=="roadbed_flat" else 0., mask=name=="building")
    # Extend the upper plaza datum through the opening from its lips. These
    # heights are only a displacement reference; there is no new covering face.
    known = np.isfinite(ref)
    filled = np.where(known,ref,0.)
    weight = known.astype(float)
    for _ in range(200):
        if weight.all():
            break
        count = blur(weight)
        grow = (weight==0)&(count>0)
        filled[grow] = blur(filled*weight)[grow]/count[grow]
        weight[grow] = 1.
    if not weight.all():
        raise ValueError("Surface grid coverage incomplete")
    for _ in range(32):
        filled = np.where(known,filled,blur(filled))
    # A short filter removes material seams from the common support field.
    for _ in range(2):
        filled = blur(filled)*.5+filled*.5
    z,x = np.indices(SHAPE)
    ex,sz = GRID_MIN[0]+x*STEP, GRID_MIN[1]+z*STEP
    along = ex*ALONG[0]+sz*ALONG[1]
    inward = ex*INWARD[0]+sz*INWARD[1]
    fade = (smooth((along+74)/66)*smooth((116-along)/62)*
            smooth((inward+53)/38)*smooth((103-inward)/54))
    # Leave existing neighbouring buildings and their aprons attached.
    distance = np.full(SHAPE,12.)
    distance[protected] = 0.
    for _ in range(31):
        p = np.pad(distance,1,mode="edge")
        distance = np.minimum(distance,STEP+np.minimum.reduce([p[1:-1,:-2],p[1:-1,2:],p[:-2,1:-1],p[2:,1:-1]]))
        distance = np.minimum(distance,STEP*2**.5+np.minimum.reduce([p[:-2,:-2],p[:-2,2:],p[2:,:-2],p[2:,2:]]))
    # Approximate visual grade, tied to the modelled entrance landing (~252.2 m).
    target = 252.13+.009*(inward-24.)-.002*(along-20.)
    delta = (target-filled)*fade*smooth((distance-1.6)/8.)
    return delta, filled+delta

def interpolate(field,x,z):
    uv = (np.column_stack([x,z])-ORIGIN-GRID_MIN)/STEP
    inside = ((uv>=0)&(uv<np.array(SHAPE[::-1])-1)).all(1)
    result = np.zeros(len(uv))
    px,pz = uv[inside].T
    i,j = px.astype(int),pz.astype(int)
    a,b = px-i,pz-j
    result[inside] = ((1-b)*((1-a)*field[j,i]+a*field[j,i+1])+
                      b*((1-a)*field[j+1,i]+a*field[j+1,i+1]))
    return result

def rotate_normals(words,gx,gz):
    signed = words.copy().view("<i2").reshape(-1,2).astype(float)/32767.
    x,y = signed.T
    z = 1.-abs(x)-abs(y)
    t = np.maximum(-z,0.)
    x,y = x-np.copysign(t,x),y-np.copysign(t,y)
    # Inverse transpose of (x, y + delta(x,z), z).
    n = np.column_stack([x-y*gx,y,z-y*gz])
    n /= np.abs(n).sum(1)[:,None]
    x,y,z = n.T
    xy = np.where((z<0)[:,None],(1-np.abs(n[:,[1,0]]))*np.where(n[:,:2]>=0,1.,-1.),n[:,:2])
    return np.rint(xy*32767).astype("<i2").copy().view("<u4").reshape(-1)

def deform(full,c,field):
    v,ix=arrays(full,c)
    x,z = v[:,0],v[:,2]
    selected = np.flatnonzero((x>ORIGIN[0]+GRID_MIN[0])&(x<ORIGIN[0]+150)&
                              (z>ORIGIN[1]+GRID_MIN[1])&(z<ORIGIN[1]+125))
    x,z=x[selected].astype(float),z[selected].astype(float)
    d=interpolate(field,x,z)
    active=abs(d)>1e-5
    if not active.any():
        return 0
    idx=selected[active];x,z=x[active],z[active]
    v=v.copy()
    v[idx,1]+=d[active]
    eps=.2
    gx=(interpolate(field,x+eps,z)-interpolate(field,x-eps,z))/(2*eps)
    gz=(interpolate(field,x,z+eps)-interpolate(field,x,z-eps))/(2*eps)
    words=v.view("<u4")
    words[idx,3]=rotate_normals(words[idx,3],gx,gz)
    c["bounds"]["min"][1]=float(v[:,1].min())
    c["bounds"]["max"][1]=float(v[:,1].max())
    p=full/Path(c["file"]).name
    with gzip.GzipFile(filename=str(p), mode="wb", compresslevel=4,mtime=0) as f:
        f.write(memoryview(v)); f.write(memoryview(ix))
    return len(idx)

def is_portal(span):
    return span["id"].startswith("building:Underpass_entrance_")

def move_portal_shells(full,scene,field,finished_grade):
    # The portal canopy is a rigid architectural object. Its low plinth is a
    # separate mesh between the sill and the surrounding walking surface.
    moves={}
    counts={}
    for role in ("building","building_foundation"):
        for c in scene["chunks"]:
            spans=[r for r in c.get("sourceObjectRanges",[]) if is_portal(r)]
            if c["name"]!=role or not spans:
                continue
            v,ix=arrays(full,c)
            edited=None
            for span in spans:
                ids=np.unique(ix[span["first"]:span["first"]+span["count"]])
                pts=v[ids,:3].astype(float)
                x,y,z=pts.T
                if role=="building":
                    cx=(x.min()+x.max())*.5;cz=(z.min()+z.max())*.5
                    if not interpolate(field,[cx],[cz])[0]:
                        continue
                    # Find the pavement change at the portal's original base
                    # elevation to retain its above-ground clearance on average.
                    new_rim = interpolate(finished_grade,x,z)
                    shift=float(np.median(new_rim)-y.min())
                    moves[span["id"]]=(shift,float(y.min()))
                    dy=shift
                else:
                    if span["id"] not in moves:
                        continue
                    shift,sill=moves[span["id"]]
                    dy=np.where(y>=sill-.025,shift,interpolate(field,x,z))
                if edited is None:
                    edited=v.copy()
                edited[ids,1]+=dy
                counts[c["id"]]=counts.get(c["id"],0)+len(ids)
            if edited is not None:
                c["bounds"]["min"][1]=float(edited[:,1].min())
                c["bounds"]["max"][1]=float(edited[:,1].max())
                with gzip.GzipFile(filename=str(full/Path(c["file"]).name),mode="wb",compresslevel=4,mtime=0) as f:
                    f.write(memoryview(edited));f.write(memoryview(ix))
    return counts

def update_surface_effects(out,field):
    # The road wear lookup stores world-space endpoint elevations, also used
    # to distinguish the two levels at underpasses. Its XY cell index is stable.
    import hashlib
    header=out/"surface-effects.json"
    if not header.exists():
        return
    meta=read(header)
    raw=gzip.decompress((out/meta["file"]).read_bytes())
    words=np.frombuffer(raw,"<f4").reshape(-1,4).copy()
    begin=2+meta["columns"]*meta["rows"]+2*meta["shoreSegments"]
    road=words[begin:begin+2*meta["roadSegments"]].reshape(-1,8)
    local=out/"surface-effects-source.npz"
    with np.load(local) as cache:
        saved={key:cache[key] for key in cache.files}
    if not np.allclose(road,saved["road"].astype("<f4")):
        raise ValueError("Unexpected road effects layout")
    for x,z,h in ((0,1,4),(2,3,5)):
        adjustment=interpolate(field,road[:,x],road[:,z])
        road[:,h]+=adjustment
        saved["road"][:,h]+=adjustment
    np.savez_compressed(local,**saved)
    binary=words.tobytes()
    digest=hashlib.sha256(binary).hexdigest()
    filename="surface-effects-"+digest[:12]+".bin.gz"
    (out/filename).write_bytes(gzip.compress(binary,mtime=0))
    write(header,{**meta,"file":filename,"sha256":digest})

def build(source,out):
    if out.exists():
        raise FileExistsError(out)
    shutil.copytree(source,out,copy_function=copy_asset,ignore=shutil.ignore_patterns("merged"))
    full=out/"canonical/full"
    scene=read(full/"scene.json")
    field,finished_grade=grade_field(full,scene)
    if np.max(abs(np.concatenate([field[0],field[-1],field[:,0],field[:,-1]])))>1e-8:
        raise ValueError("Grade boundary truncated")
    changed=set()
    counts={}
    for c in scene["chunks"]:
        if c.get("instanced") or c["name"] in STRUCTURE or c["name"]=="water":
            continue
        count=deform(full,c,field)
        if count:
            changed.add(c["id"]);counts[str(c["id"])]=count
            print(c["name"],count,flush=True)
    portal_counts=move_portal_shells(full,scene,field,finished_grade)
    changed.update(portal_counts)
    counts.update({str(k):v for k,v in portal_counts.items()})
    update_surface_effects(out,field)
    moved=0
    for instance in scene["instances"]:
        if not scene["chunks"][instance["mesh"]].get("instanced"):
            continue
        m=instance["matrix"]
        delta=interpolate(field,[m[3]],[m[11]])[0]
        if abs(delta)>1e-5:
            m[7]+=float(delta);changed.add(instance["mesh"]);moved+=1
    write(full/"scene.json",scene)
    proof=dict(changedVertices=counts,relocatedInstances=moved,source="Panorama, street alignment and native landing",
               note="Approximate local visual grade, independent of absolute vertical datum",parent=source.name)
    write(out/"greenwich-grade.json",proof)
    write(out/"greenwich-patch.json",dict(changedChunks=sorted(changed),geometryRevision=dict(type="greenwich-forecourt",parent=source.name)))
    print(proof,flush=True)

def validate_delivery(source,out):
    import hashlib
    from bvh_validation import validate as validate_bvh
    from verify_greenwich import verify
    proof=verify(source,out)
    catalog=read(out/"tileset.json")
    parent=read(source/"tileset.json")
    previous={c["id"]:c for c in parent["chunks"]}
    assert parent["stats"]["fullTriangles"]==catalog["stats"]["fullTriangles"]
    assert catalog["materials"]==parent["materials"] and catalog["sourceChunks"]==parent["sourceChunks"]
    tiles=set()
    changed=0
    for c in catalog["chunks"]:
        old=previous.pop(c["id"])
        if c["sha256"]==old["sha256"]:
            continue
        data=gzip.decompress((out/c["file"]).read_bytes())
        assert hashlib.sha256(data).hexdigest()==c["sha256"]
        start=c["vertexBytes"];end=start+c["indexBytes"]
        v=np.frombuffer(data,"<f4",count=start//4).reshape(-1,8)
        ix=np.frombuffer(data,"<u4",count=c["indexBytes"]//4,offset=start).reshape(-1,3)
        nodes=np.frombuffer(data,"<u4",count=c["nodeBytes"]//4,offset=end).reshape(-1,8)
        validate_bvh(v[ix,:3],nodes.view("<f4"),nodes)
        assert np.isfinite(v[:,:3]).all() and c["triangles"]==old["triangles"]
        tiles.add(c["tileId"]);changed+=1
    assert not previous
    proof.update(changedTileMeshes=changed,affectedTiles=sorted(tiles),transportBvhVerified=True)
    write(out/"greenwich-grade.json",proof)
    if "nativeStreetSupplement" in parent:
        catalog["nativeStreetSupplement"]=parent["nativeStreetSupplement"]
    write(out/"tileset.json",catalog)
    for name in ("canonical/validation.json","validation.json"):
        report=read(source/name)
        report.update(greenwichGrade=proof,geometryRevision=catalog["geometryRevision"])
        if name=="validation.json":
            report["bvhNodes"]=sum(c["nodeCount"] for c in catalog["chunks"])
        write(out/name,report)
    return proof

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path);parser.add_argument("destination",type=Path)
    args=parser.parse_args()
    build(args.source,args.destination)
    import os
    import subprocess
    subprocess.run([os.environ.get("NODE","node"),str(TILING/"pack_tiles.mjs"),str(args.destination),
                    str(args.destination/"greenwich-patch.json")],check=True,
                   env={**os.environ,"PYTHON":sys.executable})
    validate_delivery(args.source,args.destination)
