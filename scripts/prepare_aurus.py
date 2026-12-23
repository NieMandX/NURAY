"""Pack an AURUS Oasis GLB in the same Max frame as the Moscow City interchange."""
import argparse, gzip, hashlib, json, struct, zlib
from collections import defaultdict
from pathlib import Path
import numpy as np
import shapely as sh
from scipy.spatial import cKDTree

ROOT=Path(__file__).resolve().parents[1]/'moscow-fidelity/web-preview/prototype/tiles'
sha=lambda data:hashlib.sha256(data).hexdigest()
def tree(p,f):
    low=p[f].min(1); high=p[f].max(1); center=.5*(low+high)
    nodes=[];order=[]
    def visit(ids):
        i=len(nodes);nodes.append(None)
        lo=low[ids].min(0);hi=high[ids].max(0)
        if len(ids)<=8:
            first,count=len(order),len(ids);order.extend(ids)
        else:
            axis=np.ptp(center[ids],axis=0).argmax();mid=len(ids)//2
            group=ids[np.argpartition(center[ids,axis],mid)]
            visit(group[:mid]);visit(group[mid:])
            first,count=len(nodes),0
        nodes[i]=struct.pack('<3fI3fI',*lo,first,*hi,count)
    visit(np.arange(len(f)))
    assert sorted(order)==list(range(len(f)))
    return b''.join(nodes),np.array(order,'<u4')

def unpack(c,pack):
    b=gzip.decompress(pack[c['offset']:c['offset']+c['downloadBytes']])
    assert sha(b)==c['sha256']
    a=np.frombuffer(b,dtype='<f4',count=c['vertexCount']*8).reshape(-1,8)[:,:3]
    f=np.frombuffer(b,dtype='<u4',offset=c['vertexBytes'],count=c['triangles']*3).reshape(-1,3)
    return a[f].astype(float)

def surface_height(tris):
    # Evaluate the actual top of the triangulated pavement, including tile seams.
    u=tris[:,1]-tris[:,0];v=tris[:,2]-tris[:,0]
    normals=np.cross(u,v)
    keep=np.abs(normals[:,1])>1.e-6
    normals=normals[keep];base=tris[keep,0]
    index=sh.STRtree(sh.polygons(tris[keep][:,:,[0,2]]))
    def sample(xz):
        ip,it=index.query(sh.points(xz),predicate='intersects')
        d=xz[ip]-base[it][:,[0,2]]
        h=base[it,1]-(d*normals[it][:,[0,2]]).sum(1)/normals[it,1]
        result=np.full(len(xz),-np.inf)
        np.maximum.at(result,ip,h)
        assert np.isfinite(result).all(),('missing pavement',xz[~np.isfinite(result)][:3])
        return result
    return sample

def ripples():
    # A seamless, stationary fine wave field in paving UV space. Keep the
    # rooftop pool independent from the Moscow River water plane and foam.
    y,x=np.mgrid[:512,:512]*(2*np.pi/512)
    rng=np.random.default_rng(42)
    tilt=sum(np.sin(x*rng.integers(-19,20)+y*rng.integers(8,50)+rng.uniform(-3,3)) for _ in range(32))/4
    q=0.76+0.12*tilt+.046*np.sin(7*x+13*y+tilt)
    v=np.clip(np.sqrt(np.clip(q,0,1))*255,0,255).astype('u1')
    def section(tag,values):
        return struct.pack('>I',len(values))+tag+values+struct.pack('>I',zlib.crc32(tag+values))
    data=b''.join(b'\x00'+row.tobytes() for row in v)
    return (b'\x89PNG\r\n\x1a\n'+section(b'IHDR',struct.pack('>2I5B',512,512,8,0,0,0,0))
            +section(b'IDAT',zlib.compress(data,9))+section(b'IEND',b''))

def recess_entry(p):
    # The portal is concave in plan. Pull back only the low detail interior
    # proxy behind its deepest glazing (27 m). Coordinates in the GLB frame.
    u_axis=np.array([-.57860823,-.81560562])
    v_axis=np.array([-.81560562,.57860823])
    xz=p[:,[0,2]]-[-59.0109611,216.51251789]
    u=xz@u_axis;v=xz@v_axis
    amount=np.clip((u-34)/21,0,1)*np.clip((111-u)/15,0,1)
    amount*=np.clip((43-v)/25,0,1)*np.clip((17.8-p[:,1])/8,0,1)
    p[:,[0,2]]+=amount[:,None]*16.4*v_axis

def generate(model,dest):
    site=json.loads((ROOT/'interchange/site.json').read_text('utf8'))
    river=json.loads((ROOT/'riverfront.json').read_text('utf8'))
    original=(ROOT/'interchange/site.bin').read_bytes()
    assert sha(original)==site['packSha256'] and river['catalog']==site['catalog']
    old,=[c for c in site['chunks'] if c['name'].lower().endswith('/ aurus')]
    O=unpack(old,original)
    # cm -> metres and Y-up are already applied by GLB. The 21 Dec Max export
    # differs from the base interchange frame by (+8.913, +2.02174) in plan.
    anchor=np.array([304+8.913,O[:,:,1].min()+3.10,-1704-2.02174])
    def nearby(kinds):
        a,b=O.min((0,1))-8,O.max((0,1))+8
        return np.concatenate([unpack(c,original)for c in site['chunks']
            if c['id'].split('/')[-1] in kinds and all(c['bounds']['min'][k]<b[k] and c['bounds']['max'][k]>a[k] for k in (0,2))])
    ground=surface_height(nearby({'land','pedestrian_path'}))
    roads=sh.union_all(sh.polygons(nearby({'roadbed_flat'})[:,:,[0,2]]),grid_size=.003)
    buf=model.read_bytes()
    assert buf[:4]==b'glTF'
    length=struct.unpack_from('<I',buf,12)[0]
    gl=json.loads(buf[20:20+length]);body=buf[28+length:]
    def read(i):
        a=gl['accessors'][i];v=gl['bufferViews'][a['bufferView']]
        assert 'byteStride' not in v
        at=v.get('byteOffset',0)+a.get('byteOffset',0)
        dt={5121:'u1',5123:'<u2',5125:'<u4',5126:'<f4'}[a['componentType']]
        n={'SCALAR':1,'VEC2':2,'VEC3':3}[a['type']]
        return np.frombuffer(body,dt,a['count']*n,at).reshape(-1,n)
    offset=river['materialOffset']+len(river['materials'])
    materials=[];palette={};meshes=defaultdict(list)
    # Preserve the city texture-layer budget via intensity variation on foliage and interiors.
    aliases={'Leaf1':'Leaf2','Leaf3':'Leaf4','Leaf5':'Leaf4','Suite0':'Suite5','Suite1':'Suite2','Suite3':'Suite4','Suite6':'Suite5'}
    pbr={m['name'][8:]:m['pbrMetallicRoughness'] for m in gl['materials']}
    towers=[];base=[];threshold=[];removed=0
    for node in gl['nodes']:
        assert set(node)=={'mesh','name'} and node['name'].startswith('AURUS_')
        for pr in gl['meshes'][node['mesh']]['primitives']:
            at=pr['attributes'];idx=read(pr['indices']).reshape(-1,3).astype('<u4')
            key=gl['materials'][pr['material']]['name'][8:]
            if key=='Paving': # coincident site underlay, replaced by the existing NURAY ground
                removed+=len(idx);continue
            p=read(at['POSITION']).astype(float)
            if node['name'] in ('AURUS_Garden_Interior_Walls','AURUS_Garden_Floors'):
                recess_entry(p)
            p+=anchor
            n=read(at['NORMAL']).copy();uv=read(at['TEXCOORD_0'])
            assert np.isfinite(p).all() and np.isfinite(n).all() and np.isfinite(uv).all()
            assert np.allclose(np.linalg.norm(n,axis=1),1,atol=.0002)
            if node['name'].startswith(('AURUS_Tower_','AURUS_Ribs_')):towers.append(p)
            h=p[:,1]-anchor[1]
            low=(h<5.56)&(h>-2.0)
            if low.any():
                # Keep the glazed storey upright. Follow the street at entrances,
                # blend out ABOVE door heads, leave the rest of the shell untouched.
                y=ground(p[low][:,[0,2]])
                fade=np.clip((5.56-h[low])/3.45,0.,1.)
                plinth=anchor[1]-.715
                p[low,1]+=(y-plinth-.036)*fade
                p[low,1]=np.maximum(p[low,1],y-.090)
                if node['name']=='AURUS_Lobby_Glass':
                    edge=h[low]<-.69;threshold.extend((y-p[low,1])[edge])
            if h.min()<1:
                base.append(p[idx][h[idx].min(1)<1])
            slot=aliases.get(key,key);m=pbr[slot];col=m['baseColorFactor'][:3]
            alpha=round(m['baseColorFactor'][3],4)
            if slot not in palette:
                palette[slot]=offset+len(materials)
                water=slot in ('PoolWater','Shallows')
                if water:col=[.18,.39,.395] if slot=='PoolWater' else [.43,.64,.59]
                materials.append(dict(name='AURUS_'+slot,color=col,metallic=m['metallicFactor'],roughness=m['roughnessFactor'],
                    kind=1,texture='ripples.png' if water else None,ior=1.52,alphaCutoff=0,family='landmark',opacity=alpha))
            if key in ('PoolWater','Shallows'):uv=uv*.25
            octa=n/np.abs(n).sum(1,keepdims=True)
            xy=octa[:,:2].copy();ix=octa[:,2]<0
            xy[ix]=(1-abs(xy[ix,::-1]))*np.where(xy[ix]>=0,1,-1)
            v=np.zeros(len(p),[('p','<3f4'),('n','<2i2'),('t','<2f4'),('m','<u4'),('tint','<f4')])
            v['p']=p;v['n']=np.round(32767*xy).astype('<i2');v['t']=uv
            v['m']=palette[slot]|0x80000000
            v['tint']=sum(pbr[key]['baseColorFactor'][:3])/sum(col)
            if key=='GuardGlass':idx=np.vstack([idx,idx[:,::-1]])
            cat='trees' if node['name'].endswith(('_Trunks','_Canopy','_Understory','_Ornamentals')) else 'solid' if alpha==1 else f'glass-{round(1000*alpha)}'
            meshes[cat,alpha].append((v,idx))
    assert offset+len(materials)<=512
    old_high=O.reshape(-1,3);old_high=old_high[old_high[:,1]>115]
    match=cKDTree(np.concatenate(towers)).query(old_high)[0]
    assert np.median(match)<.002
    footprint=sh.union_all(sh.polygons(np.concatenate(base)[:,:,[0,2]]),grid_size=.003)
    assert footprint.disjoint(roads) and min(threshold)>0 and max(threshold)<.10
    print('Alignment median, road clearance, sill overlap min/max',np.median(match),footprint.distance(roads),min(threshold),max(threshold))
    doc=dict(catalog=site['catalog'],origin=site['origin'],sourceSha256=sha(buf),materialOffset=offset,materials=materials,
        replaces={k:old[k]for k in ('id','sha256','name','tileId','triangles')},chunks=[],retire={},instances=[])
    package=bytearray()
    for (key,alpha),parts in meshes.items():
        vertices=np.concatenate([v for v,_ in parts])
        first=0;faces=[]
        for v,f in parts:faces.append(f+first);first+=len(v)
        f=np.vstack(faces)
        p=vertices['p']
        t=p[f].astype(float)
        valid=np.linalg.norm(np.cross(t[:,1]-t[:,0],t[:,2]-t[:,0]),axis=1)>1.e-8
        f=f[valid]
        nodes,order=tree(p,f)
        raw=vertices.tobytes()+f[order].tobytes()+nodes+order.tobytes()
        digest=sha(raw);pack=gzip.compress(raw,compresslevel=7,mtime=0)
        c=dict(id='city-towers:AURUS-'+key,name='AURUS / '+key,tileId=old['tileId'],category='landmark',instanced=False,objectGeometry=True,
          sourceChunk=old['sourceChunk'],sourceNode=old['sourceNode'],file='aurus/'+digest+'.bin.gz',sha256=digest,downloadBytes=len(pack),
          vertexCount=len(p),vertexBytes=vertices.nbytes,indexBytes=f.nbytes,nodeBytes=len(nodes),lineageBytes=order.nbytes,nodeCount=len(nodes)//32,
          triangles=len(f),bounds={'min':p.min(0).tolist(),'max':p.max(0).tolist()},format='nuray-tile-mesh-v1',offset=len(package),
          anchor=((p.max(0)+p.min(0))*.5).tolist())
        if key=='trees':c['layer']='vegetation'
        if alpha<1:c['opacity']=alpha
        doc['chunks'].append(c);package.extend(pack)
        print(key,len(f),len(pack),'omitted degenerate',int((~valid).sum()))
    doc['packSha256']=sha(package)
    dest.mkdir(exist_ok=True,parents=True)
    (dest/'ripples.png').write_bytes(ripples())
    (dest/'oasis.bin').write_bytes(package)
    (dest/'oasis.json').write_text(json.dumps(doc,ensure_ascii=False,separators=(',',':'))+'\n',encoding='utf8')
    print('Total',len(package),'bytes',sum(c['triangles']for c in doc['chunks']),'tris;',removed,'underlay triangles skipped')

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('model',type=Path)
    args.add_argument('--dest',type=Path,default=ROOT/'aurus')
    opt=args.parse_args();generate(opt.model,opt.dest)
