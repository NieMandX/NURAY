"""Measure the quarter's common grade, building rigidity and actual portal opening."""
import argparse
import hashlib
from pathlib import Path
import numpy as np
from grade_greenwich_quarter import CORE, GREEN, Shore, WATER, arrays, group, read, uv, write
from verify_greenwich import inspect

def canonical(source,out):
    base=source/'canonical/full';full=out/'canonical/full'
    s=read(full/'scene.json');parent=read(base/'scene.json')
    proof=read(out/'greenwich-quarter-grade.json')
    origin=np.array(proof['planeOriginXZ']);slope=np.array(proof['slopeXZ'])
    shore=Shore(full,s)
    checks={};rigid={};points=0
    assert s['materials']==parent['materials'] and s['textures']==parent['textures']
    for c,old in zip(s['chunks'],parent['chunks'],strict=True):
        assert c['id']==old['id'] and c.get('sourceObjectRanges')==old.get('sourceObjectRanges')
        a=full/Path(c['file']).name;b=base/a.name
        if c.get('instanced') or c['name'] in WATER:
            assert hashlib.sha256(a.read_bytes()).digest()==hashlib.sha256(b.read_bytes()).digest()
            continue
        v,ix=arrays(full,c);v0,ix0=arrays(base,old)
        assert np.array_equal(ix,ix0) and np.array_equal(v[:,[0,2]],v0[:,[0,2]])
        kind=c['name']
        if kind in ('building','landmark'):
            for r in c['sourceObjectRanges']:
                ids=ix[r['first']:r['first']+r['count']].ravel()
                dy=v[ids,1]-v0[ids,1]
                k=group(r);l,h=rigid.get(k,(np.inf,-np.inf))
                rigid[k]=min(l,dy.min()),max(h,dy.max())
        if kind not in ('land','roadbed_flat','pedestrian_path','curb_top','green_curb_top','paint'):continue
        for start in range(0,len(v),150000):
            vs=v[start:start+150000];ab=uv(vs[:,0],vs[:,2])
            # Leave one terrain-cell margin around the two blending boundaries.
            # All other samples in the quarter, including private courts, qualify.
            mask=((ab>=CORE[0]+12)&(ab<=CORE[1]-12)).all(1)&(shore.factor(ab)>=1.)
            if kind=='paint':
                mask &= (vs.view('<u4')[:,6]&0x80000000)!=0
            if not np.any(mask):continue
            local=vs[mask]
            target=proof['planeOriginHeight']+(local[:,[0,2]].astype(float)-origin)@slope
            material=local.view('<u4')[:,6]&0x7fffffff
            lift=np.zeros(len(target)) if kind=='roadbed_flat' else np.full(len(target),.003 if kind=='paint' else .2 if kind=='green_curb_top' else .1)
            if kind=='land':lift[np.isin(material,GREEN)]=.2
            errors=np.abs(local[:,1]-target-lift)
            stats=checks.setdefault(kind,dict(count=0,worstM=0.,over2cm=0))
            stats['count']+=len(errors);stats['worstM']=max(stats['worstM'],float(errors.max()));stats['over2cm']+=int((errors>.02).sum())
            points+=len(errors)
    max_distortion=float(max(h-l for l,h in rigid.values()))
    assert max_distortion<.0001,max_distortion
    for a,b in zip(s['instances'],parent['instances'],strict=True):
        assert a['mesh']==b['mesh'] and a['matrix'][:7]+a['matrix'][8:]==b['matrix'][:7]+b['matrix'][8:]
    portal=inspect(out)
    print('GRADE',checks,'PORTAL',portal,'RIGID',max_distortion,flush=True)
    assert portal['portalSamples']==49 and portal['minimumCanopyClearance']>=2.1
    assert min(portal['twoUndergroundClearances'])>=2.2 and not portal['rampBacktracks']
    assert all(v['worstM']<.02 for v in checks.values()),checks
    proof.update(after=portal,planeChecks=checks,rigidAssembliesChecked=len(rigid),
                 maxRigidHeightChangeWithinObjectM=max_distortion,verticesChecked=points)
    write(out/'greenwich-quarter-grade.json',proof)

def delivery(source,out):
    from bvh_validation import validate
    import gzip
    proof=read(out/'greenwich-quarter-grade.json')
    assert proof['verticesChecked']>10000
    parent=read(source/'tileset.json');catalog=read(out/'tileset.json')
    assert catalog['geometryRevision']['type']=='greenwich-quarter-grade'
    assert catalog['sourceChunks']==parent['sourceChunks'] and catalog['materials']==parent['materials']
    by_id={c['id']:c for c in parent['chunks']}
    tiles=set();count=0
    for c in catalog['chunks']:
        old=by_id.pop(c['id'])
        if c['sha256']==old['sha256']:continue
        data=gzip.decompress((out/c['file']).read_bytes())
        assert hashlib.sha256(data).hexdigest()==c['sha256']
        x=c['vertexBytes'];y=x+c['indexBytes']
        v=np.frombuffer(data,'<f4',count=x//4).reshape(-1,8)
        ix=np.frombuffer(data,'<u4',offset=x,count=c['indexBytes']//4).reshape(-1,3)
        nodes=np.frombuffer(data,'<u4',offset=y,count=c['nodeBytes']//4).reshape(-1,8)
        validate(v[ix,:3],nodes.view('<f4'),nodes)
        assert np.isfinite(v[:,:3]).all()
        tiles.add(c['tileId']);count+=1
    assert not by_id
    if 'nativeStreetSupplement' in parent:catalog['nativeStreetSupplement']=parent['nativeStreetSupplement']
    write(out/'tileset.json',catalog)
    proof.update(transportMeshesVerified=count,updatedMeshTiles=sorted(t for t in tiles if t is not None))
    write(out/'greenwich-quarter-grade.json',proof)
    for n in ('validation.json','canonical/validation.json'):
        report=read(source/n)
        report.update(greenwichQuarterGrade=proof,geometryRevision=catalog['geometryRevision'])
        if n=='validation.json':report['bvhNodes']=sum(c['nodeCount'] for c in catalog['chunks'])
        write(out/n,report)
    print('VERIFIED',count,'meshes',flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('stage',choices=['canonical','delivery'])
    p.add_argument('source',type=Path);p.add_argument('output',type=Path);s=p.parse_args()
    (canonical if s.stage=='canonical' else delivery)(s.source,s.output)
