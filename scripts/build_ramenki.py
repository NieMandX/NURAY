"""Materialize the nine selected Moscow sectors as an independent Pages scene.

The immutable Moscow release is a build input only. Read it locally or restore
the selected bytes from its pinned public Yandex manifest. Browser assets have
no references to that release. Model-space coordinates and source IDs survive.
"""
import argparse
import concurrent.futures
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import time
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / 'docs/assets-moscow-10km-20261110-manifest.json'
DEST = ROOT / 'moscow-fidelity/web-preview/ramenki/assets-ramenki-r1'
# The viewer displays one-based column/row labels, north pointing upwards.
CELLS = {(east, north) for east in (2, 3, 4) for north in (2, 3, 4)}
PART_SIZE = 4 << 20


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Source:
    def __init__(self, local):
        self.local = local
        m = json.loads(MANIFEST.read_bytes())
        self.base = m['baseURL'] + m['release'] + '/'
        self.files = {r['path'].split('/', 1)[1]: r for r in m['files'] + m['packs']}

    def read(self, name, interval=None):
        info = self.files[name]
        if self.local:
            with (self.local / name).open('rb') as f:
                if interval:
                    f.seek(interval[0])
                data = f.read(interval[1] - interval[0] if interval else -1)
        else:
            headers = {}
            if interval:
                headers['Range'] = f'bytes={interval[0]}-{interval[1]-1}'
            # A unique query also keeps intermediaries from caching a different range.
            url = self.base + name + (f'?range={interval[0]}-{interval[1]-1}' if interval else '')
            for attempt in range(4):
                try:
                    with urlopen(Request(url, headers=headers), timeout=90) as r:
                        if interval and (r.status != 206 or r.headers.get('Content-Range') !=
                                f'bytes {interval[0]}-{interval[1]-1}/{info["bytes"]}'):
                            raise OSError('Wrong byte range for ' + name)
                        data = r.read()
                    break
                except OSError:
                    if attempt == 3:
                        raise
                    time.sleep(2 ** attempt)
        if interval:
            if len(data) != interval[1] - interval[0]:
                raise ValueError('Short range for ' + name)
        elif len(data) != info['bytes'] or sha(data) != info['sha256']:
            raise ValueError('Integrity check failed: ' + name)
        return data


def write_meshes(src, out, chunks):
    import numpy as np
    # Coalesce neighbouring source ranges. Discard the gaps before writing
    # compact, individually cacheable district-only parts for static hosting.
    entries = {}
    groups = []
    for c in sorted(chunks, key=lambda c: src.files[c['file']]['pack']['offset']):
        name = c['file']
        if name in entries:
            continue
        r = src.files[name]
        start = r['pack']['offset']
        end = start + r['bytes']
        if not groups or end - groups[-1][0] > PART_SIZE or start - groups[-1][1] > 32768:
            groups.append([start, end, []])
        groups[-1][1] = end
        groups[-1][2].append((start, end, c))
        entries[name] = None

    def fetch(group):
        start, end, items = group
        data = src.read('meshes.pack', (start, end))
        return [(c, data[a-start:b-start]) for a, b, c in items]

    parts, part, used = [], bytearray(), set()

    def flush():
        digest = sha(part)
        name = f'mesh-{digest[:20]}.pack'
        (out / name).write_bytes(part)
        parts.append({'url': name, 'bytes': len(part)})
        part.clear()

    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        for group in pool.map(fetch, groups):
            for c, data in group:
                name = c['file']
                if sha(data) != src.files[name]['sha256']:
                    raise ValueError('Compressed mesh mismatch: ' + name)
                raw = gzip.decompress(data)
                if sha(raw) != c['sha256'] or len(raw) != sum(c[k] for k in ('vertexBytes','indexBytes','nodeBytes','lineageBytes')):
                    raise ValueError('Invalid tile: ' + name)
                materials = np.frombuffer(raw, '<u4', count=c['vertexBytes']//4)[6::8]
                used.update(map(int, np.unique(materials & 0x7fffffff)))
                if part and len(part) + len(data) > PART_SIZE:
                    flush()
                entries[name] = [len(parts), len(part), len(data)]
                part.extend(data)
    if part:
        flush()
    (out / 'mesh-pack.json').write_bytes(encode({'version': 2, 'parts': parts, 'entries': entries}))
    return used


def crop_effects(src, out, bounds):
    import numpy as np
    # Copy the exact existing per-cell shoreline/road candidates within the
    # selected grid, sharing their original segment endpoints across cells.
    meta = json.loads(src.read('surface-effects.json'))
    raw = gzip.decompress(src.read(meta['file']))
    if sha(raw) != meta['sha256']:
        raise ValueError('Invalid surface field')
    srcfield = np.frombuffer(raw, '<f4').reshape(-1, 4)
    x0,z0,step,cols = srcfield[0]
    x,z = ((bounds[:2] - srcfield[0,:2])/step).round().astype(int)
    width,height = ((bounds[2:] - bounds[:2])/step).round().astype(int)
    if not np.allclose([x0+x*step,z0+z*step,x0+(x+width)*step,z0+(z+height)*step],bounds):
        raise ValueError('Region does not align with the source surface grid')
    cells = srcfield[2:2+int(cols)*int(srcfield[1,0])].reshape(-1,int(cols),4)[z:z+height,x:x+width].reshape(-1,4).astype(int)
    headers = np.zeros_like(cells, dtype='<f4')
    offsets, segments, lists = {}, [], []
    for i, cell in enumerate(cells):
        for k in (0,2):
            start,count = cell[k:k+2]
            if not count:
                continue
            ids = srcfield[start:start+(count+3)//4].ravel()[:count].astype(int)
            group = []
            for old in ids:
                if old not in offsets:
                    offsets[old] = 2+len(cells)+len(segments)*2
                    segments.append(srcfield[old:old+2])
                group.append(offsets[old])
            lists.append((i,k,group))
    base = 2+len(cells)+len(segments)*2
    tail = []
    for i,k,group in lists:
        headers[i,k:k+2] = [base+len(tail)//4,len(group)]
        tail.extend(group + [0]*(-len(group)%4))
    body = np.concatenate([np.array([[bounds[0],bounds[1],step,width],[height,2,0,0]],'<f4'),
                           headers,np.asarray(segments,'<f4').reshape(-1,4),np.asarray(tail,'<f4').reshape(-1,4)]).tobytes()
    digest = sha(body)
    name = 'surface-effects-'+digest[:16]+'.bin.gz'
    (out/name).write_bytes(gzip.compress(body,mtime=0))
    (out/'surface-effects.json').write_bytes(encode(dict(version=2,file=name,sha256=digest,float4Count=len(body)//16,
        columns=int(width),rows=int(height),cellMetres=float(step),segments=len(segments),passed=True)))


def build(src, out):
    import numpy as np
    index = json.loads(src.read('sectors-v1/index.json'))
    shards = [s for s in index['manualAreas']['shards'] if (s['east']+1,s['north']+1) in CELLS]
    tiles, meshes = [], {c['id']:c for c in index['chunks']}
    for s in shards:
        raw = gzip.decompress(src.read(s['asset']['url']))
        shard = json.loads(raw)
        if sha(raw) != s['asset']['decodedSha256'] or sorted(s['tileIds']) != sorted(t['id'] for t in shard['tiles']):
            raise ValueError('Invalid sector '+s['id'])
        tiles.extend(shard['tiles'])
        meshes.update((c['id'],c) for c in shard['chunks'])
    bounds = [min(t['boundsMSK'][i] for t in tiles) if i<2 else max(t['boundsMSK'][i] for t in tiles) for i in range(4)]
    if (bounds != [-1875,4000,1125,7000] or len(tiles)!=144 or len(shards)!=9 or
            {(t['east'],t['north']) for t in tiles} != {(x,y) for x in range(4,16) for y in range(4,16)}):
        raise ValueError('Selected tiles do not cover the Ramenki square')
    ids = {i for t in tiles for i in t['chunks']+t['coarseChunks']} | {p['mesh'] for t in tiles for p in t['instances']}
    chunks = [meshes[i] for i in sorted(ids)]
    material_ids = write_meshes(src, out, chunks)
    materials = index['materials']
    for i,m in enumerate(materials):
        if i not in material_ids:
            m['texture'] = None
    textures = sorted({m['texture'] for m in materials if m.get('texture')})
    def texture(name):
        p = out/name
        p.parent.mkdir(exist_ok=True,parents=True)
        p.write_bytes(src.read(name))
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        list(pool.map(texture,textures))
    catalog = {k:index[k] for k in ('version','format','crsProj','tileSizeM','origin','axes')}
    catalog.update(name='Moscow · Ramenki · SSA',regionName='Раменки',extentMetres=3000,grid=dict(rows=12,columns=12),
        boundsMSK=bounds,tiles=tiles,chunks=chunks,materials=materials,
        textures={Path(n).name:index['textures'][Path(n).name] for n in textures},
        geography={**index['geography'],'label':'Москва · Раменки'})
    raw = encode(catalog)
    (out/'tileset.json').write_bytes(raw)
    (out/'tileset.json.gz').write_bytes(gzip.compress(raw,compresslevel=6,mtime=0))
    ox,oy,_ = catalog['origin']
    crop_effects(src,out,np.array([bounds[0]-ox,oy-bounds[3],bounds[2]-ox,oy-bounds[1]]))
    summary = dict(passed=True,adapter='fixed-district',boundsMSK=bounds,sourceRelease=MANIFEST.stem,
        cells=sorted(CELLS),tiles=len(tiles),meshes=len(chunks),instances=sum(len(t['instances']) for t in tiles),
        sourceTileIds=[t['id'] for t in tiles], catalogSha256=sha(raw))
    (out/'validation.json').write_bytes(encode(summary))
    print(f"Ramenki: {len(tiles)} tiles, {len(chunks)} meshes, {len(textures)} textures, {summary['instances']} instances.",flush=True)


def write_inventory(out):
    files = sorted(p for p in out.rglob('*') if p.is_file() and p.name != 'project-files.json')
    inventory = {p.relative_to(out).as_posix(): {'bytes': p.stat().st_size, 'sha256': sha(p.read_bytes())}
                 for p in files}
    (out / 'project-files.json').write_bytes(encode(inventory))


def restore(out, release):
    base = f'https://niemandx.github.io/NURAY/ramenki/{release}/'
    with urlopen(base + 'project-files.json', timeout=60) as response:
        index = json.load(response)
    def fetch(item):
        name, spec = item
        dest = out / name
        if not dest.resolve().is_relative_to(out.resolve()) or any(c in name for c in '?#:'):
            raise ValueError('Invalid district asset name: ' + name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with urlopen(base + name, timeout=90) as response, dest.open('wb') as f:
            shutil.copyfileobj(response, f)
        if dest.stat().st_size != spec['bytes'] or sha(dest.read_bytes()) != spec['sha256']:
            raise ValueError('District asset integrity check failed: ' + name)
    with concurrent.futures.ThreadPoolExecutor(5) as pool:
        list(pool.map(fetch, index.items()))
    if 'tileset.json' not in index or 'mesh-pack.json' not in index:
        raise ValueError('Incomplete district inventory')
    (out / 'project-files.json').write_bytes(encode(index))


def write_entry():
    project = DEST.parent
    title = json.loads((project/'config.json').read_text())['title']
    template = (project.parent/'prototype/tiles/index.html').read_text()
    html = template.replace('<head>', '<head><base href="../prototype/tiles/" data-project="ramenki">', 1)
    html = html.replace('<title>Inn.vision</title>', f'<title>Inn.vision · {title}</title>', 1)
    html = html.replace('id="region-title">Городская сцена', f'id="region-title">{title}', 1)
    html = html.replace('class="viewer-header"', 'class="viewer-header viewer-header-centered viewer-header-petersburg"', 1)
    (project/'index.html').write_text(html)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,help='Local assets-moscow-10km-20261108-r1 directory; otherwise read from Yandex')
    parser.add_argument('--output',type=Path)
    parser.add_argument('--release',choices=('assets-ramenki-r1','assets-ramenki-r2'),default=DEST.name,
                        help='District release to restore with --from-pages')
    parser.add_argument('--entry-only',action='store_true',help='Render the page shell using the shared city viewer')
    parser.add_argument('--from-pages', action='store_true', help='Restore only the published district, verifying its file hashes')
    args = parser.parse_args()
    if args.release != DEST.name and not args.from_pages:
        parser.error('Use scripts/ramenki_site/build.py to build the parcel from source')
    args.output = args.output or DEST.with_name(args.release)
    if args.entry_only or args.output == DEST.with_name(args.release):
        write_entry()
    if args.entry_only:
        raise SystemExit(0)
    args.output.parent.mkdir(exist_ok=True,parents=True)
    if args.output.exists():
        parser.error('Choose an unused release directory')
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        stage=Path(tmp)/'release'
        stage.mkdir()
        if args.from_pages:
            restore(stage,args.release)
        else:
            build(Source(args.source),stage)
            write_inventory(stage)
        stage.rename(args.output)
