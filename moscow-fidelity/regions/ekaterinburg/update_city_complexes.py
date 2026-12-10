"""Rebuild two exterior details on an immutable copy of the validated R8 district.

Geometry is ours. References: IOP 451 (2018) 012049, figs 1–3, UGMK's
Iset project (212 m), and the on-screen exterior reference. No map tiles
or third-party textures are required. Scene X=east, Y=up, Z=south.
"""
import argparse, gzip, hashlib, json
from pathlib import Path
import numpy as np
from landmark_heights import ground_at

ISET='building:Administrative_house_1267273050415572'
CENTRE='landmark:1267273050397628:model_9_yeltsincenter'
def read(p):return json.loads(p.read_bytes())
def write(p,x):p.write_text(json.dumps(x,ensure_ascii=False,separators=(',',':'),allow_nan=False))
def load(folder,c):
    data=gzip.decompress((folder/Path(c['file']).name).read_bytes())
    u=np.frombuffer(data,'<u4',c['vertexBytes']//4).reshape(-1,8)
    f=np.frombuffer(data,'<u4',offset=c['vertexBytes']).reshape(-1,3)
    return u,f

class Builder:
    def __init__(self):self.verts=[];self.faces=[]
    def face(self,points,material,normal=None):
        p=np.array(points,dtype=np.float64)
        n=np.cross(p[1]-p[0],p[2]-p[0])
        if normal is not None and np.dot(n,normal)<0:p=p[::-1];n=-n
        denom=np.abs(n).sum()
        if denom<1e-8:raise ValueError('Degenerate face')
        n/=denom
        if n[2]<0:n[:2]=(1-abs(n[1::-1]))*np.where(n[:2]>=0,1,-1)
        u=np.zeros((len(p),8),'<u4');u.view('<f4')[:,:3]=p
        u[:,3]=np.rint(n[:2]*32767).astype('<i2').view('<u4')[0];u[:,6]=0x80000000 | material
        i=sum(map(len,self.verts)) if not self.verts else self.count
        self.count=i+len(p);self.verts.append(u)
        self.faces.extend((i,i+k,i+k+1) for k in range(1,len(p)-1))

def group_rebuild(folder,c,tag,build):
    u,f=load(folder,c);groups=c['sourceObjectRanges']
    rg=next(g for g in groups if g['id']==tag)
    i,n=rg['first'],rg['count'];obj=f[i:i+n];v=u.view('<f4')
    keep,b,report=build(v,obj)
    assert all((q[:,6]&0x80000000).all() for q in b.verts)
    new=np.array(b.faces,'<u4')+len(u);nf=np.vstack([f[:i],obj[keep],new,f[i+n:]])
    du=len(new)+int(keep.sum())-n
    for g in groups:
        if g is rg:g['count']+=du
        elif g['first']>=i+n:g['first']+=du
    nu=np.vstack([u]+b.verts);used=np.unique(nf)
    nu=nu[used];nf=np.searchsorted(used,nf).astype('<u4')
    # Every unchanged neighbour, including UVs, shading and ordering, stays byte-identical.
    assert np.array_equal(nu[nf[:i]],u[f[:i]]) and np.array_equal(nu[nf[i+n+du:]],u[f[i+n:]])
    assert np.array_equal(nu[nf[i:i+keep.sum()]],u[obj[keep]])
    raw=nu.tobytes()+nf.tobytes();path=folder/Path(c['file']).name
    path.write_bytes(gzip.compress(raw,compresslevel=2,mtime=0))
    c.update(vertexCount=len(nu),vertexBytes=nu.nbytes,triangles=len(nf),
             bounds=dict(min=nu.view('<f4')[:,:3].min(0).tolist(),max=nu.view('<f4')[:,:3].max(0).tolist()))
    return dict(**report,source=tag,oldTriangles=n,preservedTriangles=int(keep.sum()),addedTriangles=len(new),
                topY=float(nu.view('<f4')[nf[i:i+rg['count']],1].max()) if rg['count'] else None,change=du)

def run(root):
    folder=root/'canonical/full';s=read(folder/'scene.json')
    assert not (root/'complexes-proof.json').exists()
    def mat(name,color,rough,metal):
        s['materials'].append(dict(name=name,family='architectural-glazing',color=color,roughness=rough,metallic=metal,ior=1.5,kind=1,texture=None,alphaCutoff=0))
        return len(s['materials'])-1
    glass=mat('Исеть · серебристо-синее остекление',[.13,.228,.296],.23,.46)
    reveal=mat('Исеть · боковая грань эркера',[.064,.118,.165],.31,.38)
    band=mat('Исеть · межэтажный пояс',[.125,.17,.19],.41,.4)
    trim=mat('Исеть · стойки короны',[.33,.38,.40],.29,.62)
    skylight=mat('Ельцин Центр · стекло купола',[.23,.382,.485],.23,.42)
    frame=mat('Ельцин Центр · каркас купола',[.54,.59,.60],.35,.48)
    sample=(-1075.,-1688.);ground=[]
    for c in s['chunks']:
        if c['category']!='land' or not all(c['bounds']['min'][k]<=sample[j]<=c['bounds']['max'][k] for j,k in enumerate([0,2])):continue
        u,f=load(folder,c)
        try:ground.append(ground_at(u.view('<f4'),f,sample,1))
        except ValueError:pass
    base=max(ground);assert abs(base-250.01926)<.002
    def tower(v,obj):
        t=v[obj,:3];keep=t[:,:,1].max(1)<400
        assert t[:,:,1].max()>406 and keep.any() and (~keep).any()
        cx,cz=-1097.06836,-1688.3885;bottom=float(t[:,:,1].min());top=base+212;roof=top-10.0
        b=Builder();n=32;tau=np.pi*2
        # A shallow setback at each vertical glazing bay forms the toothed perimeter.
        def pos(a,r,y):return np.array([cx+r*np.cos(a),y,cz+r*np.sin(a)])
        for j in range(n):
            a=.008+j*tau/n;aa=a+tau/n
            def side(y,Y,r,R,A,B,mt):b.face([pos(A,r,y),pos(B,R,y),pos(B,R,Y),pos(A,r,Y)],mt,[np.cos((A+B)/2),0,np.sin((A+B)/2)])
            for k in range(52):
                y=bottom+(roof-bottom)*k/52;Y=bottom+(roof-bottom)*(k+1)/52
                side(y,Y-.28,19.65,20.18,a,aa-.006,glass)
                side(Y-.28,Y,19.65,20.18,a,aa-.006,band)
                side(y,Y,20.18,19.65,aa-.006,aa,reveal)
            b.face([pos(a,19.65,roof),pos(aa-.006,20.18,roof),[cx,roof,cz]],64,[0,1,0])
            b.face([pos(aa-.006,20.18,roof),pos(aa,19.65,roof),[cx,roof,cz]],64,[0,1,0])
            # Slender separate fins above the recessed roof, allowing gaps of sky in silhouette.
            fin0=a-.012;fin1=a+.012;r=19.65;ri=r-.42
            corners=[(fin0,ri),(fin0,r),(fin1,r),(fin1,ri)]
            for j2 in range(4):
                A,R=corners[j2];B,S=corners[(j2+1)%4]
                P,Q=pos(A,R,roof),pos(B,S,roof)
                nrm=(P+Q)/2-pos(a,(ri+r)/2,roof)
                b.face([P,Q,pos(B,S,top),pos(A,R,top)],trim,nrm)
            b.face([pos(A,R,top) for A,R in corners],trim,[0,1,0])
        return keep,b,dict(name='Исеть',groundXZ=sample,groundMaterial=1,groundY=base,oldTopY=float(t[:,:,1].max()),targetMetres=212,roofY=roof,facadeBays=n,crownFins=n,sourceNote='Existing podium and registration. Reconstructed above-ground silhouette. Crown height and bay widths are visual estimates.')
    def centre(v,obj):
        t=v[obj,:3];cx,cz=-1027.072,-1848.743
        rad=np.hypot(t[:,:,0]-cx,t[:,:,2]-cz)
        target=(rad.max(1)<13.3)&(t[:,:,1].min(1)>264.8)&(t[:,:,1].max(1)>265)
        assert 60<=target.sum()<=400,target.sum()
        # Ring positions from the actual surveyed-in mesh; retain the exact seam.
        verts=np.unique(t[target].reshape(-1,3),axis=0);ys=np.unique(np.round(verts[:,1],2))
        rings=[verts[np.isclose(verts[:,1],y,atol=.008,rtol=0)] for y in ys]
        assert len(rings)>=5 and len(rings[-1])==1
        pole=rings[-1][0].astype(float);b=Builder()
        rings=[q[np.argsort(np.arctan2(q[:,2]-cz,q[:,0]-cx))].astype(float) for q in rings[:-1]]
        assert all(len(q)==16 for q in rings)
        # One pane per half facet, with real narrow metal caps. Preserve original dome outline.
        rings=[np.stack((q,.5*(q+np.roll(q,-1,axis=0))),axis=1).reshape(-1,3) for q in rings]
        def pane(points):
            mid=np.mean(points,axis=0);n=mid-[cx,259,cz];b.face(points,skylight,n)
            for P,Q in zip(points,np.roll(points,-1,axis=0)):
                # Put a thin strip inside each pane edge. Raised by 20 mm for depth stability.
                I=mid-(P+Q)*.5;axis=Q-P
                d=I-axis*np.dot(I,axis)/np.dot(axis,axis)
                # Clip at common fractional inset towards the facet's centre for watertight mitres.
                frac=min(.14,.075/max(np.linalg.norm(d),.001));normal=np.cross(points[1]-points[0],points[2]-points[0]);normal/=np.linalg.norm(normal)
                if np.dot(normal,n)<0:normal=-normal
                lift=normal*.020
                b.face([P+lift,Q+lift,Q+frac*(mid-Q)+lift,P+frac*(mid-P)+lift],frame,n)
        for i,q in enumerate(rings):
            for j,P in enumerate(q):
                k=(j+1)%len(q)
                if i==len(rings)-1: pts=[P,q[k],pole]
                else:pts=[P,q[k],rings[i+1][k],rings[i+1][j]]
                pane(np.array(pts))
        return ~target,b,dict(name='Ельцин Центр',domeApex=pole.tolist(),oldTopY=float(t[:,:,1].max()),domeMeridians=32,sourceNote='Existing complete model, including curved wings and podium. Reglazed the dome at the original surveyed-in ring positions.')
    proof=[]
    for cid,tag,fn in [(120,ISET,tower),(119,CENTRE,centre)]:proof.append(group_rebuild(folder,s['chunks'][cid],tag,fn))
    assert abs(proof[0]['topY']-base-212)<.00004 and proof[1]['oldTopY']==proof[1]['topY']
    s['stats']['uniqueTriangles']+=sum(q['change'] for q in proof)
    s['stats']['expandedTriangles']=sum(s['chunks'][i['mesh']]['triangles'] for i in s['instances'])
    write(folder/'scene.json',s);patch=read(root/'north-patch.json');patch['changedChunks']=[119,120];write(root/'height-patch.json',patch)
    write(root/'complexes-proof.json',proof);print(json.dumps(proof,ensure_ascii=False),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('city',type=Path);run(parser.parse_args().city)
