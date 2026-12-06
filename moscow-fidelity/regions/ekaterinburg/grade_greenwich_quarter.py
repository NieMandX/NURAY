"""Regrade the Greenwich neighbourhood from city-rcc's canonical terrain triangles.

The published DEM is the immutable input. Completed street surfaces, underground
levels and furniture receive the same terrain displacement. Building assemblies
translate rigidly. Only foundation bottoms follow individual ground contacts.
"""
import argparse
import gzip
import hashlib
from pathlib import Path
import shutil
import zipfile

import numpy as np
import shapely as sh
from scipy.ndimage import distance_transform_edt, map_coordinates

from grade_greenwich import ALONG, INWARD, ORIGIN, arrays, copy_asset, read, rotate_normals, smooth, write
from terrain_store import read_terrain_arrays

# Metres along Radishcheva and towards the opposite end of the mall.
CORE = np.array([[-298., -184.], [384., 550.]])
COLLAR = 220.
MAX_GRADE = .0015
GREEN = [2,119,120,121,122]
WATER = {'water','water-bridge-continuation','waterfront-bank'}

def uv(x,z):
    return np.stack(((x-ORIGIN[0])*ALONG[0]+(z-ORIGIN[1])*ALONG[1],
                     (x-ORIGIN[0])*INWARD[0]+(z-ORIGIN[1])*INWARD[1]),axis=-1)

def xz(ab):
    return ORIGIN + ab[...,0,None]*ALONG + ab[...,1,None]*INWARD

def weights(ab,shore):
    outside = np.maximum(np.maximum(CORE[0]-ab, ab-CORE[1]),0.)
    return (1-smooth(np.linalg.norm(outside,axis=-1)/COLLAR))*shore.factor(ab)

class Shore:
    """Hold the waterline in place with a 90 m landward transition."""
    def __init__(self, full, scene):
        self.start=CORE[0]-COLLAR-32
        self.step=3.
        n=np.ceil((CORE[1]+COLLAR+32-self.start)/self.step).astype(int)+1
        wet=[]
        for c in scene['chunks']:
            if c['name'] not in WATER:continue
            v,ix=arrays(full,c)
            p=uv(v[:,0],v[:,2])[ix]
            ok=((p.max(1)>=self.start-4)&(p.min(1)<=self.start+n*self.step+4)).all(1)
            wet.extend(sh.polygons(p[ok]))
        boundary=sh.union_all([p for p in wet if p.area>1e-6],grid_size=.005)
        b,a=np.indices(tuple(n[::-1]))
        mask=sh.intersects_xy(boundary,self.start[0]+a*self.step,self.start[1]+b*self.step)
        self.distance=distance_transform_edt(~mask)*self.step
    def factor(self,ab):
        shape=ab.shape[:-1]
        q=((ab.reshape(-1,2)-self.start)/self.step).T[::-1]
        d=map_coordinates(self.distance,q,order=1,mode='nearest',prefilter=False)
        return smooth((d.reshape(shape)-12.)/90.)

class Terrain:
    def __init__(self,source,out,scene):
        self.origin=np.array(scene['origin'][:2])
        full=source/'canonical/full'
        self.shore=Shore(full,scene)
        cache=source/'canonical/terrain.npz'
        polygons,planes=read_terrain_arrays(cache)
        local_corners=xz(np.array([[a,b] for a in [CORE[0,0]-COLLAR-36,CORE[1,0]+COLLAR+36]
                                          for b in [CORE[0,1]-COLLAR-36,CORE[1,1]+COLLAR+36]]))
        world=local_corners*[1,-1]+self.origin
        ids=sh.STRtree(polygons).query(sh.box(*world.min(0),*world.max(0)))
        self.polys=polygons[ids]
        self.tree=sh.STRtree(self.polys)
        self.old=self.old[ids]
        # Uniform sampling gives each part of the quarter equal influence.
        b,a=np.mgrid[CORE[0,1]:CORE[1,1]:15.,CORE[0,0]:CORE[1,0]:15.]
        ab=np.c_[a.ravel(),b.ravel()]
        ab=ab[self.shore.factor(ab)>.999]
        coords=xz(ab)
        self.centre=coords.mean(0)
        A=np.c_[coords-self.centre,np.ones(len(coords))]
        p=self.lookup(coords)
        H=self.values(self.old[p],coords)
        keep=np.ones(len(H),bool)
        for _ in range(5):
            fit=np.linalg.lstsq(A[keep],H[keep],rcond=None)[0]
            r=H-A@fit
            keep=abs(r-np.median(r))<max(.2,2.7*1.4826*np.median(abs(r-np.median(r))))
        self.slope=fit[:2]*min(1.,MAX_GRADE/max(1e-12,np.linalg.norm(fit[:2])))
        self.h=float(np.median(H[keep]-(coords[keep]-self.centre)@self.slope))
        pts=sh.get_coordinates(self.polys).reshape(-1,4,2)[:,:3].copy()
        local=(pts-self.origin)*[1,-1]
        oldh=np.sum(self.old[:,None,:2]*pts,axis=2)+self.old[:,None,2]
        w=weights(uv(local[:,:,0],local[:,:,1]),self.shore)
        dy=(self.target(local)-oldh)*w
        diff=pts[:,1:]-pts[:,:1]
        self.delta=np.zeros_like(self.old)
        active=np.any(w>0,axis=1)
        self.delta[active,:2]=np.linalg.solve(diff[active],(dy[:,1:]-dy[:,:1])[active,:,None])[:,:,0]
        self.delta[active,2]=dy[active,0]-(self.delta[active,:2]*pts[active,0]).sum(1)
        # Keep the new grade as a real terrain cache for subsequent edits.
        planes[ids[active]]+=self.delta[active]
        dst=out/'canonical/terrain.npz'
        tmp=dst.with_suffix('.tmp')
        with zipfile.ZipFile(cache) as inp, zipfile.ZipFile(tmp,'w',zipfile.ZIP_DEFLATED,compresslevel=3,allowZip64=True) as dest:
            for name in inp.namelist():
                with dest.open(name,'w',force_zip64=True) as stream:
                    if name=='planes.npy':
                        np.lib.format.write_array(stream,planes,allow_pickle=False)
                    else:
                        with inp.open(name) as original:shutil.copyfileobj(original,stream,1<<20)
        tmp.replace(dst)
        self.proof=dict(coreMetres=CORE.tolist(),edgeBlendM=COLLAR,waterBufferM=12,waterBlendM=90,
                        planeOriginXZ=self.centre.tolist(),planeOriginHeight=self.h,slopeXZ=self.slope.tolist(),
                        percentGrade=float(100*np.linalg.norm(self.slope)),fitSamples=int(keep.sum()),
                        sourceTerrainTrianglesChanged=int(active.sum()))
    def target(self,p):
        return self.h+(p-self.centre)@self.slope
    def values(self,coeff,p):
        world=p*[1,-1]+self.origin
        return (world*coeff[...,:2]).sum(-1)+coeff[...,2]
    def lookup(self,p):
        world=p*[1,-1]+self.origin
        a,i=self.tree.query(sh.points(world),predicate='intersects')
        found=np.full(len(p),-1)
        found[a]=i
        missing=found<0
        if missing.any():
            q=sh.points(world[missing])
            idx=self.tree.nearest(q)
            if np.any(sh.distance(q,self.polys[idx])>.0002):
                raise ValueError('Terrain missing at active positions')
            found[missing]=idx
        return found
    def sample(self,p):
        out=np.zeros((len(p),3))
        ab=uv(p[:,0],p[:,1])
        valid=((ab>=CORE[0]-COLLAR-20)&(ab<=CORE[1]+COLLAR+20)).all(1)
        inds=np.flatnonzero(valid)
        for batch in range(0,len(inds),100000):
            k=inds[batch:batch+100000]
            coeff=self.delta[self.lookup(p[k])]
            out[k,0]=self.values(coeff,p[k])
            out[k,1:]=coeff[:,:2]*[1,-1]
        return out
    def transformed(self,p):
        ix=self.lookup(p)
        return self.values(self.old[ix]+self.delta[ix],p)

def save_mesh(full,c,v,ix):
    path=full/Path(c['file']).name
    c['bounds']['min'][1]=float(v[:,1].min());c['bounds']['max'][1]=float(v[:,1].max())
    with gzip.GzipFile(filename=str(path),mode='wb',compresslevel=4,mtime=0) as f:
        f.write(memoryview(v));f.write(memoryview(ix))

def group(span):
    return span['id'].replace('_roof_','_')

def assemblies(full,scene,terrain):
    bounds={}
    for c in scene['chunks']:
        if c['name'] not in ('building','landmark'):continue
        v,ix=arrays(full,c)
        for r in c['sourceObjectRanges']:
            p=v[ix[r['first']:r['first']+r['count']].ravel(),:3]
            lo,hi=p.min(0),p.max(0)
            k=group(r)
            if k in bounds:
                lo=np.minimum(lo,bounds[k][0]);hi=np.maximum(hi,bounds[k][1])
            bounds[k]=lo,hi
    moves={}
    for k,(lo,hi) in bounds.items():
        p=((lo+hi)[[0,2]]*.5).astype(float)
        w=float(weights(uv(*p),terrain.shore))
        if w<1e-8:continue
        # The Greenwich source has a buried bottom slab and a raised entry landing.
        # Apply that measured difference only to native meshes with a matching
        # horizontal entrance platform in the small panorama witness footprint.
        landing=0.
        if k.startswith('landmark:') and np.all(lo[[0,2]]<ORIGIN+[36,37]) and np.all(hi[[0,2]]>ORIGIN+[36,37]):
            landing=.85
            p=ORIGIN+[31.,33.]
        # In a planar street block, set the shell just into the lowest pavement
        # under its footprint. Keep upper extensions on their parent's datum.
        original=lo[1]+landing
        spread=np.abs((hi-lo)[[0,2]]*terrain.slope).sum()*.5 if not landing else 0.
        shift=w*(terrain.target(p)+.095-spread-original)
        moves[k]=(float(shift),float(lo[1]))
    return moves

def apply_mesh(full,c,terrain,moves):
    v,ix=arrays(full,c)
    kind=c['name']
    new=v.copy()
    if kind in ('building','landmark','building_foundation'):
        for r in c.get('sourceObjectRanges',[]):
            move=moves.get(group(r))
            if move is None:continue
            shift,sill=move
            idx=np.unique(ix[r['first']:r['first']+r['count']])
            y=v[idx,1].astype(float)
            if kind=='building_foundation':
                p=v[idx][:,[0,2]].astype(float)
                old_top=y>=sill-.0001
                adj=terrain.sample(p)[:,0]
                new[idx,1]=np.where(old_top,y+shift,np.minimum(y+adj,sill+shift-.005))
            else:
                new[idx,1]=y+shift
    else:
        for start in range(0,len(v),180000):
            vv=v[start:start+180000]
            p=vv[:,[0,2]].astype(float)
            d=terrain.sample(p)
            active=np.flatnonzero(np.any(abs(d)>1e-8,axis=1))
            if not len(active):continue
            j=start+active
            new[j,1]=v[j,1]+d[active,0]
            words=new.view('<u4')
            words[j,3]=rotate_normals(words[j,3],d[active,1],d[active,2])
            # Smooth source normals can retain a ghost of the former relief.
            # Ordinary contact sheets now have the normal of their common plane.
            if kind in ('roadbed_flat','land','pedestrian_path','curb_top','green_curb_top','paint'):
                q=p[active]
                inside=weights(uv(q[:,0],q[:,1]),terrain.shore)>.9999999
                if kind=='paint':
                    inside &= (vv.view('<u4')[active,6]&0x80000000)!=0
                planar=j[inside]
                n=np.full(len(planar),np.uint32(32767<<16))
                words[planar,3]=rotate_normals(n,*terrain.slope)
    n=int(np.count_nonzero(new[:,1]!=v[:,1]))
    if n:save_mesh(full,c,new,ix)
    return n

def effects(out,terrain):
    meta=read(out/'surface-effects.json')
    words=np.frombuffer(gzip.decompress((out/meta['file']).read_bytes()),'<f4').copy().reshape(-1,4)
    start=2+meta['columns']*meta['rows']+2*meta['shoreSegments']
    road=words[start:start+2*meta['roadSegments']].reshape(-1,8)
    file=out/'surface-effects-source.npz'
    with np.load(file) as s: saved={k:s[k] for k in s.files}
    assert np.allclose(road,saved['road'].astype('<f4'))
    for x,z,h in ((0,1,4),(2,3,5)):
        d=terrain.sample(road[:,[x,z]].astype(float))[:,0]
        road[:,h]+=d;saved['road'][:,h]+=d
    np.savez_compressed(file,**saved)
    data=words.tobytes();digest=hashlib.sha256(data).hexdigest()
    filename='surface-effects-'+digest[:12]+'.bin.gz'
    (out/filename).write_bytes(gzip.compress(data,mtime=0))
    write(out/'surface-effects.json',{**meta,'file':filename,'sha256':digest})

def build(source,out):
    if out.exists():raise FileExistsError(out)
    shutil.copytree(source,out,copy_function=copy_asset,ignore=shutil.ignore_patterns('merged'))
    full=out/'canonical/full';scene=read(full/'scene.json')
    terrain=Terrain(source,out,scene)
    print('COMMON PLANE',terrain.proof,flush=True)
    moves=assemblies(full,scene,terrain)
    counts={}
    for c in scene['chunks']:
        if c.get('instanced') or c['name'] in WATER:continue
        n=apply_mesh(full,c,terrain,moves)
        if n:counts[c['id']]=n
        print('MESH',c['id'],c['name'],n,flush=True)
    changed=set(counts)
    items=[i for i in scene['instances'] if scene['chunks'][i['mesh']].get('instanced')]
    points=np.array([[i['matrix'][3],i['matrix'][11]] for i in items])
    d=terrain.sample(points)[:,0]
    for i,dy in zip(items,d):
        if abs(dy)>1e-5:
            i['matrix'][7]+=float(dy);changed.add(i['mesh'])
    effects(out,terrain)
    write(full/'scene.json',scene)
    write(out/'greenwich-quarter-grade.json',{**terrain.proof,'rigidAssemblies':len(moves),'relocatedInstances':int(sum(abs(d)>1e-5)),
          'changedVertices':counts,'parent':source.name,'heightPolicy':'Local visual plane, not surveyed absolute heights.'})
    write(out/'greenwich-quarter-patch.json',dict(changedChunks=sorted(changed),geometryRevision=dict(type='greenwich-quarter-grade',parent=source.name)))
    print('CANONICAL GEOMETRY COMPLETE',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path);parser.add_argument('output',type=Path)
    p=parser.parse_args()
    build(p.source,p.output)
