"""Pack a standard GLB whose raster and BVH traversal share every index and vertex."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from build_merged_trace import digest_range
from merged_asset import read_container, write_container


def primitive_ends(doc, view, expected_bytes):
    # The exporter groups contiguous triangle indices into one accessor per material.
    spans = sorted((a.get('byteOffset', 0), a['count']) for a in doc['accessors']
                   if a.get('bufferView') == view and a['type'] == 'SCALAR'
                   and a['componentType'] == 5125)
    cursor = 0
    ends = []
    for offset, count in spans:
        if offset != cursor or count <= 0 or count % 3:
            raise ValueError(f'Invalid index accessor in view {view}')
        cursor += count * 4
        ends.append(cursor // 12)
    if cursor != expected_bytes:
        raise ValueError(f'Index accessors do not cover view {view}')
    return ends


def build(source, destination):
    if source.resolve() == destination.resolve() or source.suffix != '.glb':
        raise ValueError('Provide a source GLB and a separate output path')
    doc, _, base, source_hash, size = read_container(source)
    data = doc['extras']['nuray']
    if data['format'] != 'nuray-merged-glb-v1' or 'embeddedTrace' in data:
        raise ValueError('Expected a NURAY merged scene without embedded acceleration')
    destination.parent.mkdir(parents=True, exist_ok=True)
    records = []
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        work = Path(temp)
        builder, output, ranges = work/'builder', work/'mesh.bvh', work/'primitive-ends'
        subprocess.run(['clang++', '-O3', '-std=c++17', str(Path(__file__).with_name('merged_bvh.cpp')),
                        '-o', str(builder)], check=True)
        binary = work/'payload.bin'
        with source.open('rb') as original, binary.open('w+b') as sink:
            original.seek(base)
            shutil.copyfileobj(original, sink, 8 << 20)
            for draw in data['draws']:
                vertices = doc['bufferViews'][draw['vertexView']]
                indices = doc['bufferViews'][draw['indexView']]
                vb, ib = vertices['byteLength'], indices['byteLength']
                vo, io = vertices['byteOffset'], indices['byteOffset']
                ends = primitive_ends(doc, draw['indexView'], ib)
                ranges.write_text('\n'.join(map(str, ends)))
                result = subprocess.run([str(builder), str(source), str(base+vo), str(vb),
                                         str(base+io), str(ib), str(output), str(ranges)],
                                        check=True, stdout=subprocess.PIPE, text=True)
                info = json.loads(result.stdout)
                if info['triangles'] != draw['triangles'] or output.stat().st_size != ib + 32*info['nodeCount']:
                    raise ValueError(f'Invalid BVH for {draw["name"]}')
                with output.open('rb') as accelerator:
                    # Reuse the standard index buffer, including material boundaries and winding.
                    reordered = accelerator.read(ib)
                    sink.seek(io)
                    sink.write(reordered)
                    start = sink.seek(0, 2)
                    nodes = accelerator.read()
                    sink.write(nodes)
                view_id = len(doc['bufferViews'])
                doc['bufferViews'].append(dict(buffer=0, byteOffset=start, byteLength=len(nodes)))
                records.append(dict(id=draw['id'], vertexBytes=vb, indexBytes=ib,
                                    vertexSha256=digest_range(original, base+vo, vb),
                                    indexSha256=hashlib.sha256(reordered).hexdigest(),
                                    nodeView=view_id, nodeBytes=len(nodes), nodeSha256=hashlib.sha256(nodes).hexdigest(),
                                    **info))
                print(f'{len(records)}/{len(data["draws"])} {draw["name"]}', flush=True)
            doc['buffers'][0]['byteLength'] = sink.seek(0, 2)
        data['embeddedTrace'] = dict(format='nuray-merged-trace-v1', draws=records,
                                     sourceHeaderSha256=source_hash)
        if size + sum(r['nodeBytes'] for r in records) + len(json.dumps(data['embeddedTrace'])) + 1024 >= 2**32:
            raise ValueError('Output exceeds the GLB limit')
        write_container(work, doc, binary)
        (work/'model.glb').replace(destination)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    build(args.source, args.destination)
