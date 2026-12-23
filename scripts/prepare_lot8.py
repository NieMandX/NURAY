"""Build the LOT8 plaza, tower and the cut in the Moscow City terrain.
GLB positions use metres, Y up. Both input models have the same Max origin.
"""
import argparse
import gzip
import json
import struct
from collections import defaultdict
from pathlib import Path
import numpy as np
import shapely as sh
from scipy.spatial import cKDTree
from prepare_aurus import ROOT, sha, surface_height, tree, unpack

OFFSET=np.array([312.913,-11.94,-1706.02174])
VERTEX=np.dtype([('p','<3f4'),('n','<2i2'),('t','<2f4'),('m','<u4'),('tint','<f4')])

def project(t):
    return t[...,[0,2]]

def extent(t):
    polys=sh.polygons(project(t))
    return sh.union_all(polys[sh.area(polys)>1e-7],grid_size=.003)

def make_vertices(p,n,uv,material):
    octa=n/np.abs(n).sum(1,keepdims=True)
    xy=octa[:,:2].copy()
    i=octa[:,2]<0
    xy[i]=(1-abs(xy[i,::-1]))*np.where(xy[i]>=0,1,-1)
    v=np.zeros(len(p),VERTEX)
    v['p']=p; v['n']=np.round(xy*32767)
    v['t']=uv; v['m']=material|0x80000000; v['tint']=1.
    return v

def read_glb(buf):
    size=struct.unpack_from('<I',buf,12)[0]
    doc=json.loads(buf[20:20+size])
    def read(i):
        a=doc['accessors'][i]; b=doc['bufferViews'][a['bufferView']]
        k={'SCALAR':1,'VEC2':2,'VEC3':3}[a['type']]
        assert 'byteStride' not in b
        return np.frombuffer(buf,{5123:'<u2',5125:'<u4',5126:'<f4'}[a['componentType']],
            a['count']*k,28+size+b.get('byteOffset',0)+a.get('byteOffset',0)).reshape(-1,k)
    for node in doc['nodes']:
        assert set(node)=={'name','mesh'} and node['name'].startswith('L8_')
        for pr in doc['meshes'][node['mesh']]['primitives']:
            m=doc['materials'][pr['material']]
            attr=pr['attributes']
            p=read(attr['POSITION']).astype(float)+OFFSET
            n=read(attr['NORMAL']); uv=read(attr['TEXCOORD_0'])
            faces=read(pr['indices']).reshape(-1,3).astype('<u4')
            assert np.isfinite(p).all() and np.isfinite(uv).all() and np.allclose(np.linalg.norm(n,axis=1),1,atol=.0002)
            yield node['name'][3:],m['name'][3:],m['pbrMetallicRoughness'],p,n,uv,faces

def triangulate(poly):
    for pg in sh.get_parts(poly):
        if pg.geom_type!='Polygon' or pg.area<1e-7: continue
        for g in sh.get_parts(sh.constrained_delaunay_triangles(pg)):
            if g.area>1e-7: yield np.asarray(g.exterior.coords)[:3]

def cut(c,pack,plot):
    # Clip only the terrain intersecting the new parcel. Interpolate the old
    # triangles in their own plane so the adjacent kerbs/roads do not move.
    data=gzip.decompress(pack[c['offset']:c['offset']+c['downloadBytes']])
    assert sha(data)==c['sha256']
    v=np.frombuffer(data,VERTEX,c['vertexCount'])
    f=np.frombuffer(data,'<u4',c['triangles']*3,c['vertexBytes']).reshape(-1,3)
    t=v['p'][f].astype(float); xz=project(t)
    shapes=sh.polygons(xz)
    hit=sh.intersects(plot,shapes)
    vertical=sh.area(shapes)<1.e-7
    hit[vertical]=sh.contains(plot,sh.points(xz[vertical].mean(1)))
    if not hit.any():return
    extras=[]; seam=[]; area=0.
    for j in np.flatnonzero(hit&~vertical):
        poly=sh.difference(shapes[j],plot)
        area+=shapes[j].area-poly.area
        M=np.vstack((xz[j].T,np.ones(3)))
        for tri in triangulate(poly):
            weights=np.linalg.solve(M,np.vstack((tri.T,np.ones(3)))).T
            row=v[f[j]].copy()
            row['p']=weights@t[j]
            row['t']=weights@row['t']
            row['n']=np.rint(weights@row['n'])
            row['tint']=weights@row['tint']
            p=row['p'].astype(float)
            a=np.cross(p[1]-p[0],p[2]-p[0])[1]
            if abs(a)<1.e-8:continue
            extras.append(row if a>0 else row[::-1])
        edge=sh.intersection(plot.exterior,shapes[j])
        for line in sh.get_parts(edge):
            if line.length<.0002:continue
            q=np.array(line.coords)
            points=np.linalg.solve(M,np.vstack((q.T,np.ones(len(q))))).T@t[j]
            seam.extend(zip(points[:-1],points[1:]))
    if not extras:raise ValueError('empty terrain cut')
    points=np.concatenate([v,np.concatenate(extras)])
    faces=np.vstack((f[~hit],np.arange(len(v),len(points)).reshape(-1,3)))
    ids,inv=np.unique(faces,return_inverse=True)
    return points[ids],inv.reshape(-1,3),np.array(seam),area

def surfaces(t,mat):
    t=np.asarray(t)
    normal=np.cross(t[:,1]-t[:,0],t[:,2]-t[:,0])
    length=np.linalg.norm(normal,axis=1)
    ok=length>1e-6
    p=t[ok].reshape(-1,3)
    n=np.repeat(normal[ok]/length[ok,None],3,axis=0)
    uv=np.c_[p[:,0]+p[:,2],p[:,1]]
    return make_vertices(p,n,uv,mat),np.arange(len(p)).reshape(-1,3)

def seat_trees(rows,ground,roads,foot):
    # The additional GLB contains the two planted rows flanking the footpath.
    # Each hexagonal stem identifies a tree. Keep crown and stem rigid together.
    _,_,_,p,_,_,f=next(row for row in rows if row[1]=='Bark')
    stems=p[f].reshape(-1,12,3,3)
    assert len(stems)==16
    roots=project(stems.mean((1,2)))
    assert not sh.intersects(sh.points(roots),foot).any()
    assert sh.distance(sh.points(roots),roads).min()>3
    lift=ground(roots)-stems[:,:,:,1].min((1,2))-.02
    index=cKDTree(roots)
    for _,_,_,p,n,uv,f in rows:
        _,i=index.query(project(p))
        assert not np.ptp(i[f],axis=1).any()
        p[:,1]+=lift[i]

def fallback(material,palette):
    # Constrained GPUs reuse the already-resident palette with a per-vertex
    # luminance adjustment. This leaves the other Moscow assets unchanged.
    col=np.array(material['color'])
    def score(m):
        x=np.array(m['color'])
        return np.linalg.norm(col/col.sum()-x/x.sum())+.22*abs(m['metallic']-material['metallic'])+.19*abs(m['roughness']-material['roughness'])+.09*abs(np.log(x.sum()/col.sum()))+.6*abs(m['opacity']-material['opacity'])
    k=min((k for k,m in enumerate(palette) if (m['opacity']==1)==(material['opacity']==1) and not m['texture']),key=lambda k:score(palette[k]))
    return k,float(col.sum()/sum(palette[k]['color']))

def generate(model,context,dest):
    site=json.loads((ROOT/'interchange/site.json').read_text('utf8'))
    aurus=json.loads((ROOT/'aurus/oasis.json').read_text('utf8'))
    pack=(ROOT/'interchange/site.bin').read_bytes()
    assert sha(pack)==site['packSha256'] and site['catalog']==aurus['catalog']
    offset=aurus['materialOffset']+len(aurus['materials'])
    buf=model.read_bytes(); green=context.read_bytes()
    rows=list(read_glb(buf)); outside=list(read_glb(green))
    def nearby(c):
        a,b=c['bounds']['min'],c['bounds']['max']
        return b[0]>35 and a[0]<230 and b[2]>-1770 and a[2]<-1490
    source=[c for c in site['chunks'] if nearby(c)]
    def original(kinds):
        return np.concatenate([unpack(c,pack) for c in source if c['name'] in kinds])
    ground=surface_height(original({'land','pedestrian_path'}))
    roads=extent(original({'roadbed_flat','roadbed_overpass'}))
    lower=[]; plaza=[]
    for name,key,m,p,n,uv,f in rows:
        if key=='Asphalt':continue
        if name=='Site_Paving':plaza.append(p[f])
        else:lower.append(p[f][p[f,1].min(1)<OFFSET[1]+1.7])
    solid=extent(np.concatenate(lower))
    paving=extent(np.concatenate(plaza))
    outer=max(sh.get_parts(sh.union(solid,paving).buffer(.25).buffer(-.25)),key=lambda g:g.area)
    plot=sh.Polygon(outer.exterior).simplify(.015)
    assert sh.is_valid(plot) and plot.distance(roads)>.45 and solid.distance(roads)>2
    assert plot.disjoint(extent(original({'pedestrian_path','curb_top'})))
    assert plot.disjoint(extent(np.concatenate([unpack(c,pack) for c in source if c['name'].startswith('NEW_BUILDS')])))
    seat_trees(outside,ground,roads,plot)
    print('Lot, clearance to road (m) at architecture and paving:',plot.area,solid.distance(roads),plot.distance(roads),flush=True)
    materials=[];palette={};meshes=defaultdict(list)
    for name,key,m,p,n,uv,f in rows+outside:
        # Keep the actual street, including its markings and corner radius.
        if key=='Asphalt':continue
        rgba=m['baseColorFactor']; a=round(rgba[3],4)
        if key not in palette:
            palette[key]=offset+len(materials)
            materials.append(dict(name='LOT8_'+key,color=rgba[:3],metallic=m['metallicFactor'],roughness=m['roughnessFactor'],
                kind=1,texture=None,ior=1.52,alphaCutoff=0,family='landmark',opacity=a))
        v=make_vertices(p,n,uv,palette[key])
        group='trees' if name.startswith('Trees_') else 'solid' if a==1 else f'glass-{round(1000*a)}'
        meshes[group,a].append((v,f))
    doc=dict(catalog=site['catalog'],origin=site['origin'],sourceSha256=sha(buf),contextSha256=sha(green),
        siteSha256=sha(pack),anchor=OFFSET.tolist(),materials=materials,materialOffset=offset,terrain=[],chunks=[],
        clearance=round(solid.distance(roads),3),plotClearance=round(plot.distance(roads),3),retire={},instances=[])
    package=bytearray()
    remap=[fallback(m,aurus['materials']) for m in materials]
    def emit(chunk,v,f,compact=False):
        f=np.asarray(f,'<u4')
        p=v['p'];q=p[f].astype(float)
        assert np.isfinite(q).all()
        f=f[np.linalg.norm(np.cross(q[:,1]-q[:,0],q[:,2]-q[:,0]),axis=1)>1.e-8]
        nodes,order=tree(p,f)
        tail=f[order].tobytes()+nodes+order.tobytes()
        raw=v.tobytes()+tail; digest=sha(raw)
        chunk_data=gzip.compress(raw,compresslevel=7,mtime=0)
        if compact:
            ids=(v['m']&0x7fffffff)-offset
            v2=v.copy()
            v2['m']=(np.array([j for j,_ in remap],dtype='<u4')[ids]+aurus['materialOffset'])|0x80000000
            v2['tint']=np.array([x for _,x in remap])[ids]
            chunk['compactSha256']=sha(v2.tobytes()+tail)
        chunk.update(file='lot8/'+digest+'.bin.gz',sha256=digest,downloadBytes=len(chunk_data),
            vertexCount=len(v),vertexBytes=v.nbytes,indexBytes=f.nbytes,nodeBytes=len(nodes),lineageBytes=order.nbytes,nodeCount=len(nodes)//32,
            triangles=len(f),bounds={'min':p.min(0).tolist(),'max':p.max(0).tolist()},format='nuray-tile-mesh-v1',offset=len(package))
        doc['chunks'].append(chunk);package.extend(chunk_data)
    # The two original ground meshes are registered exactly once, with a
    # cut following the perimeter. Their source IDs and tile ownership stay intact.
    walls=[];area=0;coverage={}
    for c in source:
        if c['name']!='land':continue
        patch=cut(c,pack,plot)
        if not patch:continue
        v,f,seam,part=patch;area+=part
        coverage[c['tileId']]=part
        doc['terrain'].append({k:c[k] for k in ('id','sha256','name','tileId','triangles')})
        emit(c.copy(),v,f)
        walls.extend(seam)
    seam=np.array(walls)
    length=np.linalg.norm(project(seam[:,0]-seam[:,1]),axis=1).sum()
    print('cut',area,'perimeter in city / design',length,plot.length,flush=True)
    assert abs(area-plot.area)<.3 and abs(length-plot.length)<.2
    # Close the basement and the exposed retaining wall around the descending
    # ramp. Only a narrow strip at the perimeter is visible above the subgrade.
    floor=OFFSET[1]-6.2
    def skirts(edges):
        bottom=edges.copy();bottom[:,:,1]=floor
        strip=np.concatenate((edges,bottom[:,::-1]),axis=1)
        return strip[:,[[0,1,2],[0,2,3],[2,1,0],[3,2,0]]].reshape(-1,3,3)
    pit=np.array(list(triangulate(plot)))
    q=np.stack((pit[:,:,0],np.full(pit.shape[:2],floor),pit[:,:,1]),axis=2)
    q[np.cross(q[:,1]-q[:,0],q[:,2]-q[:,0])[:,1]<0]=q[np.cross(q[:,1]-q[:,0],q[:,2]-q[:,0])[:,1]<0,::-1]
    slab=np.concatenate(plaza)
    edges=slab[:,[0,1,1,2,2,0]].reshape(-1,2,3)
    near=sh.distance(sh.points(project(edges.mean(1))),plot.exterior)<.16
    edges=edges[near & (np.linalg.norm(project(edges[:,0]-edges[:,1]),axis=1)>.001)]
    # Only open edges exposed above the adjoining city paving need a return.
    keys=np.round(edges,3);reverse=keys[:,0,0]>keys[:,1,0];keys[reverse]=keys[reverse,::-1]
    _,first,num=np.unique(keys.reshape(-1,6),axis=0,return_index=True,return_counts=True)
    edges=edges[first[num==1]]
    edges=edges[edges[:,:,1].max(1)>ground(project(edges.mean(1)))-.15]
    meshes['solid',1].append(surfaces(np.vstack((skirts(seam),skirts(edges),q)),palette['Concrete']))
    doc['compact']=[[k+aurus['materialOffset'],v]for k,v in remap]
    tile=max(coverage,key=coverage.get)
    for (group,opacity),parts in meshes.items():
        v=np.concatenate([r for r,_ in parts]);first=0;faces=[]
        for r,f in parts:faces.append(f+first);first+=len(r)
        p=v['p']
        c=dict(id='city-towers:LOT8-'+group,name='LOT8 / '+group,tileId=tile,category='landmark',instanced=False,
            objectGeometry=True,sourceChunk=93000+len(doc['chunks']),anchor=((p.max(0)+p.min(0))*.5).tolist())
        if group=='trees':c['layer']='vegetation'
        if opacity<1:c['opacity']=opacity
        emit(c,v,np.vstack(faces),True)
    doc['packSha256']=sha(package)
    dest.mkdir(exist_ok=True,parents=True)
    (dest/'lot8.bin').write_bytes(package)
    (dest/'lot8.json').write_text(json.dumps(doc,separators=(',',':'))+'\n',encoding='utf8')
    print(len(materials),len(package),[(c['name'],c['triangles'])for c in doc['chunks']])

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('model',type=Path)
    args.add_argument('context',type=Path)
    args.add_argument('--dest',type=Path,default=ROOT/'lot8')
    options=args.parse_args()
    generate(options.model,options.context,options.dest)
