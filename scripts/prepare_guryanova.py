"""Package an already verified 3 km Guryanova release for Object Storage.

The web build consumes only renderable objects. The survey, Blender project,
raw capture, audit evidence and editable geometry stay in the local workspace.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import tempfile


ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / 'moscow-fidelity/web-preview/guryanova/config.json'
CENTER = (13875.423213317275, 894.2852525174264)
PACK_LIMIT = 4 << 20


def encode(data):
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    for marker in (b'/Users/', b'/private/', b'/home/', b'file://', b'X-Amz-Signature', b'iamToken'):
        if marker in raw:
            raise ValueError(f'Local or private reference in public catalog ({marker!r})')
    return raw


def digest(body):
    return hashlib.sha256(body).hexdigest()


def read_asset(base, name):
    path = (base / name).resolve()
    path.relative_to(base.resolve())
    return path.read_bytes()


def packs(src, dest, chunks):
    index = dict(version=2, parts=[], entries={})
    buf = bytearray()

    def flush():
        name = f'mesh-{digest(buf)}.pack'
        (dest / name).write_bytes(buf)
        index['parts'].append(dict(url=name, bytes=len(buf)))
        buf.clear()

    for chunk in chunks:
        name = chunk['file']
        if name in index['entries']:
            continue
        data = read_asset(src / 'meshes', Path(name).name)
        if len(data) != chunk['downloadBytes'] or digest(gzip.decompress(data)) != chunk['sha256']:
            raise ValueError(f'Invalid geometry {name}')
        if buf and len(buf) + len(data) > PACK_LIMIT:
            flush()
        index['entries'][name] = [len(index['parts']), len(buf), len(data)]
        buf.extend(data)
    if buf:
        flush()
    (dest / 'mesh-pack.json').write_bytes(encode(index))


def build(src, dest):
    catalog = json.loads((src / 'tileset.json').read_bytes())
    proof = json.loads((src / 'validation.json').read_bytes())
    if not proof.get('passed') or not proof.get('canonicalPassed'):
        raise ValueError('Missing canonical or transport validation')
    x, y = CENTER
    expected = [x-1500, y-1500, x+1500, y+1500]
    tiles = catalog['tiles']
    if (catalog['extentMetres'] != 3000 or catalog['tileSizeM'] != 250
            or catalog['origin'] != [x, y, 0] or catalog['boundsMSK'] != expected
            or len(tiles) != 144 or {(t['east'], t['north']) for t in tiles} !=
            {(e, n) for e in range(12) for n in range(12)}):
        raise ValueError('Unexpected district grid or coordinate reference')
    for tile in tiles:
        west = (tile['east']-6)*250
        south = (6-tile['north'])*250
        box = tile['bounds']
        if (box['min'][0], box['max'][0], box['min'][2], box['max'][2]) != (west, west+250, south-250, south):
            raise ValueError(f"Incorrect local bounds on {tile['id']}")
    if not catalog['sourceSnapshot']['freshAcquisition'] or not catalog['objectLayer']['stats']['detailedModelGroups']:
        raise ValueError('Missing captured source or detailed objects')
    packs(src, dest, catalog['chunks'])
    (dest / 'textures').mkdir()
    for name, info in catalog['textures'].items():
        if Path(name).name != name or Path(name).suffix.lower() not in ('.png', '.webp', '.jpg', '.jpeg'):
            raise ValueError(f'Invalid texture name {name}')
        data = read_asset(src / 'textures', name)
        if digest(data) != info['sha256']:
            raise ValueError(f'Invalid texture {name}')
        (dest / 'textures' / name).write_bytes(data)
    for folder in ('library', 'fence-library'):
        preview = src / folder / 'preview.png'
        if preview.exists():
            shutil.copyfile(preview, dest / (folder + '-preview.png'))
    effects = json.loads((src / 'surface-effects.json').read_bytes())
    name = effects['file']
    if not effects['passed'] or Path(name).name != name or not name.endswith('.bin.gz'):
        raise ValueError('Invalid surface effects')
    data = read_asset(src, name)
    if digest(gzip.decompress(data)) != effects['sha256']:
        raise ValueError('Invalid effects checksum')
    (dest / name).write_bytes(data)
    (dest / 'surface-effects.json').write_bytes(encode(effects))
    catalog.pop('sourceChunks', None)
    catalog.pop('geometryRevision', None)
    catalog['sourceSnapshot'] = {k:catalog['sourceSnapshot'][k]
                                 for k in ('freshAcquisition', 'receiptSha256', 'acquiredAt')}
    raw = encode(catalog)
    (dest / 'tileset.json').write_bytes(raw)
    (dest / 'tileset.json.gz').write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
    summary = dict(adapter='fixed-district', passed=True, tiles=len(tiles), meshes=len(catalog['chunks']),
                   triangles=catalog['stats']['fullTriangles'], instances=sum(len(t['instances']) for t in tiles),
                   maxSeamGapM=proof['seams']['maxGapM'], objects=catalog['objectLayer']['stats'],
                   proofSha256=digest((src / 'validation.json').read_bytes()))
    (dest / 'validation.json').write_bytes(encode(summary))
    print(summary)


def prepare(src, output, manifest):
    config = json.loads(CONFIG.read_bytes())
    release = config['catalog'].split('/')[0]
    target = output / release
    if target.exists() or manifest.exists():
        raise FileExistsError('Use a new empty release destination and manifest')
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        dest = Path(temp) / release
        dest.mkdir()
        build(src, dest)
        rows = [dict(path=p.relative_to(temp).as_posix(), bytes=p.stat().st_size, sha256=digest(p.read_bytes()))
                for p in sorted(dest.rglob('*')) if p.is_file()]
        record = dict(version=1, baseURL=config['assetBase'], release=release, totalTiles=144, files=rows)
        dest.rename(target)
        manifest.write_bytes(encode(record) + b'\n')
        print(len(rows), 'objects,', sum(r['bytes'] for r in rows), 'bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    prepare(args.source, args.output, args.manifest)
