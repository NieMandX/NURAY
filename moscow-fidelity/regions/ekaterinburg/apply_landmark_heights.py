"""Bake the approved R7 landmark heights into a new district's canonical source."""
from pathlib import Path
import gzip, json, argparse
import numpy as np
from landmark_heights import stretch

def run(root, published):
    heights = json.loads(published.read_bytes())['heights']
    assets = {'РМК': 'model_9_coppercompany', 'Высоцкий': 'model_9_visotskiy'}
    full = root / 'canonical/full'
    scene = json.loads((full/'scene.json').read_bytes())
    totals = {s['name']: [] for s in heights}
    changed = []
    for c in scene['chunks']:
        if c['category'] != 'landmark':
            continue
        members = [(a, h) for a in c.get('sourceObjectRanges', []) for h in heights
                   if a['id'].rsplit(':',1)[-1] == assets[h['name']]]
        if not members:
            continue
        path = full / Path(c['file']).name
        raw = bytearray(gzip.decompress(path.read_bytes()))
        v = np.frombuffer(raw, '<f4', c['vertexCount']*8).reshape(-1,8)
        f = np.frombuffer(raw, '<u4', offset=c['vertexBytes']).reshape(-1,3)
        for group, h in members:
            faces = np.zeros(len(f),bool)
            faces[group['first']:group['first']+group['count']] = True
            used = np.zeros(len(v),bool); used[f[faces].ravel()] = True
            assert not used[f[~faces].ravel()].any()
            low,high = map(float,(v[used,1].min(),v[used,1].max()))
            stretch(v, used, h['baseY'], h['scale'])
            totals[h['name']].append((group['count'],low,high,float(v[used,1].max())))
        c['bounds'] = dict(min=v[:,:3].min(0).tolist(),max=v[:,:3].max(0).tolist())
        temp=path.with_suffix('.tmp')
        temp.write_bytes(gzip.compress(raw,compresslevel=2,mtime=0));temp.replace(path)
        changed.append(c['id'])
    assert len(heights)==2
    for h in heights:
        rows=totals[h['name']]
        assert sum(r[0] for r in rows)==h['triangles']
        assert min(r[1] for r in rows)==h['baseY'] and max(r[2] for r in rows)==h['oldTopY']
        assert max(r[3] for r in rows)==h['topY'] and abs(h['topY']-h['groundY']-h['height'])<.00004
    (full/'scene.json').write_text(json.dumps(scene,ensure_ascii=False,separators=(',',':')))
    patch=json.loads((root/'north-patch.json').read_bytes()); patch['changedChunks']=changed
    (root/'height-patch.json').write_text(json.dumps(patch))
    print('Verified original and updated heights:',totals,flush=True)
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('city',type=Path);p.add_argument('published',type=Path)
    a=p.parse_args();run(a.city,a.published)
