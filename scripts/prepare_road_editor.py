"""Build the editor's compact, local sidecar. No changes to the immutable city."""
import collections, gzip, hashlib, json, math, subprocess as sp
from pathlib import Path

root = Path(__file__).resolve().parents[1] / 'moscow-fidelity/web-preview/prototype/tiles'
city = root / 'assets-moscow-10km-20261108-r1'
destination = root / 'road-editor' / 'city-v1.json.gz'
index = json.loads((city/'sectors-v1/index.json').read_bytes())
ox,oy,oz = index['origin']
frame = index['manualAreas']['initial']
a,b,c,d = frame['boundsMSK']
bounds = [a-ox,oy-d,c-ox,oy-b]
layers = {'Main_road','Other_road','Internal_road','Oneway_intercity_road',
          'Oneway_other_road','Oneway_internal_road','Segmental_road'}
extra_layers = {'Oneway_main_road','Magistral_road_standard','Oneway_magistral_road_standard',
                'Other_road_pay','Intercity_road_pay','Intercity_road','Magistral_road_standard_pay',
                'Intercity_road_tunnel','Internal_road_tunnel','Main_road_tunnel',
                'Magistral_road_standard_tunnel','Under_construction_road','Uncovered_road'}

def read_arrays():
    # Streaming read of two consecutive arrays in the multi-GB registry.
    with sp.Popen(['gzip','-dc',str(city/'canonical/urban-model.json.gz')],stdout=sp.PIPE) as proc:
        try:
            dec = json.JSONDecoder()
            from io import TextIOWrapper
            stream = TextIOWrapper(proc.stdout, encoding='utf8')
            buf = ''
            for key in ('features','roadProfiles'):
                marker = ',"'+key+'":['
                while marker not in buf:
                    block = stream.read(1024*256)
                    if not block: raise ValueError('Missing '+key)
                    buf = buf[-64:] + block
                buf = buf.split(marker,1)[1]
                pos = 0
                while True:
                    if len(buf)-pos < 8192:
                        buf = buf[pos:] + stream.read(1024*256)
                        pos = 0
                    if buf[pos]==']':
                        buf=buf[pos+1:]
                        break
                    if buf[pos]==',':pos+=1
                    try:
                        obj,pos=dec.raw_decode(buf,pos)
                    except ValueError:
                        block=stream.read(1024*256)
                        if not block:raise
                        buf=buf[pos:]+block
                        pos=0
                        continue
                    yield key,obj
        finally:
            proc.stdout.close()
            proc.terminate()

def clip(points):
    runs=[]
    for p,q in zip(points,points[1:]):
        lo,hi=0.,1.
        for axis,m,M in [(0,a,c),(1,b,d)]:
            dx=q[axis]-p[axis]
            if abs(dx)<1e-10:
                if not m<=p[axis]<=M:lo=2.
            else:
                x,y=sorted(((m-p[axis])/dx,(M-p[axis])/dx))
                lo,hi=max(lo,x),min(hi,y)
        if hi-lo<1e-8:continue
        u,v=[[x+t*(y-x) for x,y in zip(p,q)] for t in (lo,hi)]
        if not runs or math.dist(runs[-1][-1][:2],u[:2])>.01:runs.append([u])
        if math.dist(u[:2],v[:2])>.001:runs[-1].append(v)
    return [r for r in runs if len(r)>1]

def sources():
    elevated=[]
    for key,f in read_arrays():
        if key=='features':
            if f['layer'] not in layers|extra_layers or f['geometryType']!='polyline':continue
            levels=[f['properties'].get(k,0) for k in ('db_segment_level','db_segment_begin_level','db_segment_end_level')]
            level=max(levels,key=abs)
            if not level and f['layer'] in layers:continue
            if f['layer'].endswith('_tunnel') and level>=0:level=-1
            for part,line in enumerate(clip([p[:2] for p in f['coordinates']])):
                pts=[line[0]]
                for p,q in zip(line,line[1:]):
                    n=max(1,math.ceil(math.dist(p,q)/8))
                    pts.extend([[x+(y-x)*j/n for x,y in zip(p,q)] for j in range(1,n+1)])
                elevated.append((f['id']+'.'+str(part),level,pts))
        else:
            widths={cs['station']:math.dist(cs['xy'][0],cs['xy'][-1]) for cs in f['crossSections']}
            pts=[[*xy,z,widths.get(i,0)] for i,(xy,z) in enumerate(zip(f['stationsXY'],f['heightM']))]
            for i,line in enumerate(clip(pts)):
                yield f['id']+('.'+str(i) if i else ''),0,line
    yield from elevated

def floors():
    # Keep grades apart even at identical XY coordinates.
    cells=collections.defaultdict(list)
    kinds={'roadbed_flat':0,'roadbed_overpass':1,'roadbed_tunnel':-1,'roadbed_tunnel_descent':-1}
    tiles=set(frame['tileIds'])
    for path in (city/'sectors-v1').glob('*.json.gz'):
        for chunk in json.load(gzip.open(path))['chunks']:
            if chunk['tileId'] not in tiles or chunk['name'] not in kinds:continue
            data=gzip.open(city/chunk['file']).read()
            assert hashlib.sha256(data).hexdigest()==chunk['sha256']
            size=chunk['vertexBytes']
            f=memoryview(data)[:size].cast('f')
            v=[(f[i],f[i+2],f[i+1]) for i in range(0,len(f),8)]
            idx=memoryview(data)[size:size+chunk['indexBytes']].cast('I')
            level=kinds[chunk['name']]
            for i in range(0,len(idx),3):
                tri=v[idx[i]],v[idx[i+1]],v[idx[i+2]]
                xs,zs,_=zip(*tri)
                for x in range(math.floor(min(xs)/12),math.floor(max(xs)/12)+1):
                    for z in range(math.floor(min(zs)/12),math.floor(max(zs)/12)+1):
                        cells[(level,x,z)].append(tri)
    return cells

def section(cells,x,z,ux,uz,level):
    # Intersect a cross-section line with the actual triangles, then merge
    # only adjacent intervals on the same physical floor.
    spans=[]
    seen=set()
    for step in range(-24,25,4):
        for tri in cells.get(((level>0)-(level<0),math.floor((x-step*uz)/12),math.floor((z+step*ux)/12)),()):
            if tri in seen:continue
            seen.add(tri)
            a,b,c=tri
            ds=[(u-x)*ux+(v-z)*uz for u,v,h in tri]
            if min(ds)>0 or max(ds)<0:continue
            pts=[]
            for j in range(3):
                if (ds[j]>=0)==(ds[j-1]>=0):continue
                t=ds[j]/(ds[j]-ds[j-1])
                p,q=tri[j],tri[j-1]
                u,v,h=[a+t*(b-a) for a,b in zip(p,q)]
                pts.append(((v-z)*ux-(u-x)*uz,h))
            if len(pts)==2:spans.append(tuple(sorted(pts)))
    merged=[]
    for (lo,y),(hi,h) in sorted(spans):
        for run in merged:
            if lo<=run[1]+.06 and abs(y-run[2])<.45:
                if hi>run[1]:run[1:]=hi,h
                break
        else:merged.append([lo,hi,h])
    choices=[r for r in merged if r[0]<=.4 and r[1]>=-.4 and r[1]-r[0]>=1.6]
    if choices:
        chosen = sorted(choices,key=lambda r:r[2]*(-1 if level<0 else 1))[min(len(choices),max(1,abs(level)))-1]
        # Height follows the axis, not the last edge of a merged interval
        # (which can be tens of metres away at a junction).
        ys = [y+(h-y)*(-lo)/(hi-lo) for (lo,y),(hi,h) in spans if lo<=0<=hi and hi-lo>1e-8]
        if ys:chosen[2]=min(ys,key=lambda v:abs(v-chosen[2]))
        return chosen

def main():
    import statistics
    rows=list(sources())
    print('Clipped axes',len(rows),flush=True)
    cells=floors()
    print('Surface cells',len(cells),flush=True)
    result=[]
    for key,level,pts in rows:
        # Some source axes are levelled even where the scene only has
        # surface asphalt. Keep the rendered floor as the binding.
        if level and not any(section(cells,p[0]-ox,oy-p[1],1,0,level) for p in pts):
            level=0
        line=[]
        sections=[]
        contacts=0
        for i,p in enumerate(pts):
            prev,nxt=pts[max(0,i-1)],pts[min(i+1,len(pts)-1)]
            dx,dz=nxt[0]-prev[0],prev[1]-nxt[1]
            length=math.hypot(dx,dz) or 1
            x,z=p[0]-ox,oy-p[1]
            hit=section(cells,x,z,dx/length,dz/length,level)
            if hit:contacts+=1
            sections.append((hit,-dz/length,dx/length))
            y=p[2]-oz if len(p)>2 else (hit[2] if hit else None)
            width=hit[1]-hit[0] if hit else (p[3] if len(p)>3 else 0)
            line.append([x,y,z,width])
        known=[i for i,row in enumerate(line) if row[1]!=None]
        if not known:continue
        sizes=[w for x,y,z,w in line if 2<=w<=40]
        width=statistics.median(sizes) if sizes else 7
        # A directional reference can be centred on just one carriageway
        # of an undivided slab. Only re-centre the working spline where
        # consecutive cross-sections support the same lateral shift.
        offsets=[(hit[0]+hit[1])/2 for hit,_,_ in sections
                 if hit and abs(hit[1]-hit[0]-width)<.2*width]
        shift=statistics.median(offsets) if offsets else 0
        recenter=(level>=0 and width>=8 and abs(shift)>.11*width
                  and sum(abs(s-shift)<width*.07 for s in offsets)>=.65*len(line))
        for i,row in enumerate(line):
            if row[1]==None:
                row[1]=line[min(known,key=lambda j:abs(j-i))][1]
            if not (width*.5<row[3]<width*1.6):row[3]=width
            if recenter:
                _,nx,nz=sections[i]
                row[0]=min(bounds[2],max(bounds[0],row[0]+shift*nx))
                row[2]=min(bounds[3],max(bounds[1],row[2]+shift*nz))
        result.append(dict(id=key,level=level,estimated=not sizes,reference=not contacts,width=round(width,2),
                           points=[[round(v,3) for v in row] for row in line]))
    assert len(set(o['id'] for o in result))==len(result)
    destination.parent.mkdir(exist_ok=True)
    output=dict(origin=index['origin'],bounds=bounds,roads=result)
    destination.write_bytes(gzip.compress(json.dumps(output,separators=(',',':')).encode(),mtime=0))
    print(destination,destination.stat().st_size,collections.Counter((o['level'],o['estimated']) for o in result))
    print('Unique',len(set(o['id'] for o in result)),'references',sum(r['reference'] for r in result))

if __name__=='__main__': main()
