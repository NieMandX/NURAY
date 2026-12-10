"""Apply the two requested landmark heights to the immutable R7 delivery.

Run with Python + NumPy. The cache holds the unmodified public inputs and the
resulting standalone GLB. Only the small, version-bound differences go to Pages.
"""
import argparse
import gzip
import hashlib
import json
import shutil
import struct
from pathlib import Path
from urllib.parse import urljoin
from urllib.request import urlopen

import numpy as np


ROOT = Path(__file__).resolve().parents[3]
PAGE = ROOT / "moscow-fidelity/web-preview/ekaterinburg"
RELEASE = "assets-ekaterinburg-r7"
# Finished paving at the low front corner of RMK and the curved Vysotsky entrance.
# These are ground samples, not selectors for building geometry.
TARGETS = [
    ("РМК", "texture-2feb43c924186b9c.png", (18.48, -325.646), 87, 963),
    ("Высоцкий", "texture-dc134bfb3a5ceabc.png", (362.365, -846.321), 188, 14730),
]


def digest(buf):
    return hashlib.sha256(buf).hexdigest()


def get_file(path, url, sha):
    if not path.exists():
        tmp = path.with_suffix(".part")
        with urlopen(url, timeout=180) as src, tmp.open("wb") as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
        tmp.replace(path)
    if digest(np.memmap(path, mode="r", dtype="u1")) != sha:
        raise ValueError(f"Incorrect source digest: {path}")
    return path


def ground_at(v, faces, xz, paving):
    # Interpolate on the surface triangles themselves, not the nearest vertex.
    tri = v[faces[(v.view("<u4")[faces[:, 0], 6] & 0x7fffffff) == paving], :3]
    x, z = xz
    valid = ((tri[:, :, 0].min(1) <= x) & (tri[:, :, 0].max(1) >= x) &
             (tri[:, :, 2].min(1) <= z) & (tri[:, :, 2].max(1) >= z))
    heights = []
    for t in tri[valid].astype(float):
        mat = np.vstack([t[:, 0], t[:, 2], np.ones(3)])
        if abs(np.linalg.det(mat)) < 1e-10:
            continue
        weights = np.linalg.solve(mat, [x, z, 1])
        if min(weights) >= -1e-8:
            heights.append(float(weights @ t[:, 1]))
    return max(heights)


def stretch(v, ids, base, scale):
    """Keep the original rigid foot and transform normals by inverse transpose."""
    v[ids, 1] = base + (v[ids, 1].astype(float) - base) * scale
    xy = v[ids, 3].copy().view("<i2").reshape(-1, 2).astype(float) / 32767
    z = 1 - abs(xy).sum(1)
    xy -= np.copysign(np.maximum(-z, 0)[:, None], xy)
    xy[:, 1] /= scale
    normals = np.column_stack((xy, z))
    normals /= abs(normals).sum(1)[:, None]
    packed = np.where((z < 0)[:, None],
                      (1 - abs(normals[:, [1, 0]])) * np.where(normals[:, :2] >= 0, 1, -1),
                      normals[:, :2])
    v[ids, 3] = np.rint(packed * 32767).astype("<i2").copy().view("<f4").ravel()
    return normals / np.linalg.norm(normals, axis=1)[:, None]


def refit(nodes, faces, v, selected):
    # The BVH is a preorder tree with escape indices. No triangle is reordered.
    first, count = nodes.view("<u4")[:, [3, 7]].T
    leaves = np.flatnonzero(count)
    dirty = np.logical_or.reduceat(selected[faces].any(1), first[leaves])
    active = np.zeros(len(nodes), bool)
    for i in leaves[dirty]:
        ys = v[faces[first[i]:first[i] + count[i]], 1]
        nodes[i, 1] = np.nextafter(ys.min() - np.float32(.00002), np.float32(-np.inf))
        nodes[i, 5] = np.nextafter(ys.max() + np.float32(.00002), np.float32(np.inf))
        active[i] = True
    for i in np.flatnonzero(count == 0)[::-1]:
        left = i + 1
        right = left + 1 if count[left] else first[left]
        if active[left] or active[right]:
            nodes[i, 1] = min(nodes[left, 1], nodes[right, 1])
            nodes[i, 5] = max(nodes[left, 5], nodes[right, 5])
            active[i] = True
    assert nodes[0, 5] >= v[:, 1].max()


def changed_words(before, after, offset=0):
    a, b = (arr.view("<u4").reshape(-1) for arr in (before, after))
    idx = np.flatnonzero(a != b)
    return np.column_stack((idx + offset // 4, b[idx])).astype("<u4")


def write_diff(output, name, differences):
    raw = np.concatenate(differences).tobytes()
    blob = gzip.compress(raw, compresslevel=9, mtime=0)
    path = output / f"{name}-{digest(blob)[:12]}.bin"
    path.write_bytes(blob)
    return dict(url=path.name, bytes=len(blob), encoding="gzip",
                decodedBytes=len(raw), decodedSha256=digest(raw))


def build(cache, output):
    cache.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    cfg = json.loads((PAGE / "config.json").read_text(encoding="utf-8"))
    delivery = cfg["assetDelivery"][RELEASE + "/tileset.json"]
    base_url = urljoin(cfg["assetBase"], RELEASE + "/")
    release = json.loads((ROOT / "docs/assets-ekaterinburg-3km-r7-manifest.json").read_bytes())
    hashes = {a["path"]: a["sha256"] for a in release["files"]}

    def fetch(name, local):
        return get_file(cache / local, urljoin(base_url, name), hashes[RELEASE + "/" + name])

    catalog = json.loads(gzip.decompress(fetch("tileset.json.gz", "tileset.json.gz").read_bytes()))
    pack = json.loads(fetch("mesh-pack.json", "mesh-pack.json").read_bytes())
    compressed = fetch("greenwich-site.glb.gz", "city.glb.gz")
    source = cache / "city.glb"
    if not source.exists():
        with gzip.open(compressed, "rb") as src, source.open("wb") as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
    original = np.memmap(source, mode="r", dtype="u1")
    assert digest(original) == delivery["merged"]["decodedSha256"]
    length = struct.unpack_from("<I", original, 12)[0]
    header = original[20:20 + length]
    doc = json.loads(header.tobytes())
    scene = doc["extras"]["nuray"]
    materials = scene["materials"]
    draw = next(a for a in scene["draws"] if a["name"] == "city-2")
    ground = next(a for a in scene["draws"] if a["name"] == "city-1")
    record = next(a for a in scene["embeddedTrace"]["draws"] if a["id"] == draw["id"])
    primitives = doc["meshes"][0]["primitives"]
    attrs = next(p["attributes"] for p in primitives
                 if doc["accessors"][p["attributes"]["POSITION"]]["bufferView"] == draw["vertexView"])
    normal_view = doc["accessors"][attrs["NORMAL"]]["bufferView"]

    def start(k):
        return length + 28 + doc["bufferViews"][k]["byteOffset"]

    def view(k, dtype="<f4", width=8):
        size = doc["bufferViews"][k]["byteLength"]
        return original[start(k):start(k) + size].view(dtype).reshape(-1, width)

    v = view(draw["vertexView"]).copy()
    normals = view(normal_view, width=3).copy()
    faces = view(draw["indexView"], "<u4", 3)
    nodes = view(record["nodeView"]).copy()
    material = v.view("<u4")[:, 6] & 0x7fffffff
    selected = np.zeros(len(v), bool)
    roof = next(i for i, mat in enumerate(materials) if mat["family"] == "recessed-flat-roof")
    pavement = next(i for i, mat in enumerate(materials) if mat["family"] == "pedestrian-stone")
    edits, report = [], []
    for name, atlas, point, target, expected in TARGETS:
        ids = [i for i, mat in enumerate(materials) if (mat.get("texture") or "").endswith(atlas)]
        if name == "РМК":
            ids += [i for i, mat in enumerate(materials) if mat["name"] == "РМК · фасадное стекло"]
        mask = np.isin(material, ids)
        if name == "РМК":
            # The inset roof has a shared city material. Only include its faces
            # whose three corners exactly match the authored facade.
            corners = set(map(tuple, v[mask, :3]))
            roof_ids = np.flatnonzero(material == roof)
            mask[roof_ids] = [tuple(p) in corners for p in v[roof_ids, :3]]
        membership = mask[faces]
        assert np.all(membership.all(1) == membership.any(1)) and membership[:, 0].sum() == expected
        assert not (selected & mask).any()
        selected |= mask
        base, top = float(v[mask, 1].min()), float(v[mask, 1].max())
        level = ground_at(view(ground["vertexView"]), view(ground["indexView"], "<u4", 3), point, pavement)
        scale = (level + target - base) / (top - base)
        normals[mask] = stretch(v, mask, base, scale)
        assert v[mask, 1].min() == base and abs(float(v[mask, 1].max()) - level - target) < .00004
        report.append(dict(name=name, groundXZ=point, groundY=level, baseY=base, oldTopY=top,
                           topY=float(v[mask, 1].max()), height=target, scale=scale, triangles=expected))
        footprint = v[mask][:, [0, 2]]
        edits.append((ids, base, scale, expected, footprint.min(0), footprint.max(0)))
    refit(nodes, faces, v, selected)
    top = float(v[:, 1].max())
    draw["bounds"]["max"][1] = record["bounds"]["max"][1] = top
    doc["accessors"][attrs["POSITION"]]["max"][1] = top
    record.update(vertexSha256=digest(v), nodeSha256=digest(nodes))
    # Keep the original offsets, visibility layout and embedded trace topology.
    new_header = json.dumps(doc, separators=(",", ":")).encode()
    if len(new_header) > length:
        new_header = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode()
    assert len(new_header) <= length
    parts = [(20, np.frombuffer(new_header.ljust(length), "u1")), (start(draw["vertexView"]), v),
             (start(normal_view), normals), (start(record["nodeView"]), nodes)]
    changes = [changed_words(original[pos:pos + arr.nbytes], arr, pos) for pos, arr in parts]
    merged = write_diff(output, "landmarks-glb", changes)
    merged.update(sourceSha256=digest(original), headerSha256=digest(header))
    out = cache / "ekaterinburg-87-188.glb"
    shutil.copyfile(source, out)
    with out.open("r+b") as dst:
        for offset, arr in parts:
            dst.seek(offset)
            dst.write(arr)
    merged["resultSha256"] = digest(np.memmap(out, mode="r", dtype="u1"))

    # The tiled transport carries independent vertex ordering and BVHs. Use
    # the exact same transform for every piece of each authored landmark.
    chunks = {}
    for ids, base, scale, expected, lo, hi in edits:
        group = [c for c in catalog["chunks"] if c["category"] == "landmark" and
                 all(c["bounds"]["min"][a] >= lo[k] and c["bounds"]["max"][a] <= hi[k]
                     for k, a in enumerate((0, 2)))]
        total = 0
        for c in group:
            part, offset, size = pack["entries"][c["file"]]
            url = urljoin(base_url, pack["parts"][part]["url"])
            path = get_file(cache / f"{part}.pack", url, Path(url).stem.removeprefix("mesh-"))
            before = gzip.decompress(path.read_bytes()[offset:offset + size])
            assert digest(before) == c["sha256"]
            raw = bytearray(before)
            verts = np.frombuffer(raw, "<f4", c["vertexCount"] * 8).reshape(-1, 8)
            ix = np.frombuffer(raw, "<u4", c["triangles"] * 3, c["vertexBytes"]).reshape(-1, 3)
            bvh = np.frombuffer(raw, "<f4", c["nodeCount"] * 8,
                                c["vertexBytes"] + c["indexBytes"]).reshape(-1, 8)
            assert np.isin(verts.view("<u4")[:, 6] & 0x7fffffff, ids + [roof]).all()
            all_vertices = np.ones(len(verts), bool)
            stretch(verts, all_vertices, base, scale)
            refit(bvh, ix, verts, all_vertices)
            diff = changed_words(np.frombuffer(before, "u1"), np.frombuffer(raw, "u1"))
            entry = write_diff(output, "landmark-tile", [diff])
            entry.update(rawBytes=len(raw), resultSha256=digest(raw), maxY=float(verts[:, 1].max()))
            chunks[c["sha256"]] = entry
            total += len(ix)
        assert total == expected
    manifest = dict(merged=merged, chunks=chunks, heights=report)
    (output / "landmark-heights.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
                                                  encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".local")
    parser.add_argument("--output", type=Path, default=PAGE)
    args = parser.parse_args()
    build(args.cache, args.output)
