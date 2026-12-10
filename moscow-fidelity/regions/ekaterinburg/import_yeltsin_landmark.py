"""Place the Yandex Maps pilot landmark in an isolated copy of the R9 city."""

import argparse
import hashlib
import json
import struct
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from pyproj import Proj, Transformer

from update_city_complexes import CENTRE, group_rebuild, load, read, write
from yeltsin_glazing import export_glazing


SOURCE_HASH = "073643e638294119d64dc93925a5a4b437a8e7cc12e0b6288c116f2a3b163263"
# Origin obtained by unprojecting the canvas centre to the map ground plane
# at zooms 19 and 20 and applying the building's render-time model matrix.
ORIGIN_LON_LAT = (60.591155, 56.844917)


def read_model(path):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != SOURCE_HASH:
        raise ValueError("This placement is calibrated for a different source mesh")
    json_size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + json_size])
    binary = memoryview(data)[28 + json_size:]

    def view(index):
        layout = doc["bufferViews"][index]
        start = layout["byteOffset"]
        return binary[start:start + layout["byteLength"]]

    xyz = np.frombuffer(view(0), "<f4").reshape(-1, 3)
    uv = np.frombuffer(view(1), "<f4").reshape(-1, 2)
    faces = np.frombuffer(view(2), "<u2").reshape(-1, 3)
    assert len(xyz) == len(uv) == 11948 and len(faces) == 10678
    return xyz.astype(float), uv, faces, bytes(view(doc["images"][0]["bufferView"]))


def project(xyz, scene, region):
    lon, lat = ORIGIN_LON_LAT
    mx, my = Transformer.from_crs(4326, 3395, always_xy=True).transform(lon, lat)
    tr = Transformer.from_crs(3395, region["crs_proj"], always_xy=True)
    e, n = tr.transform(mx + xyz[:, 0], my - xyz[:, 2])
    scale = 1.0 / Proj("epsg:3395").get_factors(lon, lat).parallel_scale
    return np.column_stack((e - scene["origin"][0], xyz[:, 1] * scale, scene["origin"][1] - n))


def foundation(folder, scene, xyz):
    # Register the rigid model to the lower pavement along its actual foot.
    # Repeated render vertices must not weight the sampled perimeter.
    contacts = np.unique(xyz[xyz[:, 1] < .15].round(2), axis=0)
    heights = np.full(len(contacts), -np.inf)
    for chunk in scene["chunks"]:
        if chunk["category"] != "land":
            continue
        low, high = (np.array(chunk["bounds"][k]) for k in ("min", "max"))
        if np.any(xyz.max(0)[[0, 2]] < low[[0, 2]]) or np.any(xyz.min(0)[[0, 2]] > high[[0, 2]]):
            continue
        vertices, faces = load(folder, chunk)
        tri = vertices.view("<f4")[faces, :3].astype(float)
        lo, hi = tri.min(1), tri.max(1)
        for i, (x, y, z) in enumerate(contacts):
            mask = (lo[:, 0] <= x) & (hi[:, 0] >= x) & (lo[:, 2] <= z) & (hi[:, 2] >= z)
            for t in tri[mask]:
                m = np.vstack((t[:, 0], t[:, 2], np.ones(3)))
                if abs(np.linalg.det(m)) < 1e-8:
                    continue
                weights = np.linalg.solve(m, [x, z, 1])
                if min(weights) >= -1e-8:
                    heights[i] = max(heights[i], weights @ t[:, 1] - y)
    samples = heights[np.isfinite(heights)]
    if len(samples) < 12:
        raise ValueError("Insufficient ground coverage for landmark foundation")
    return float(samples.min()), len(samples), float(samples.max())


def surface_vertices(xyz, uv, faces, material):
    tris = xyz[faces]
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    assert (np.linalg.norm(normals, axis=1) > 0).all()
    normals /= np.abs(normals).sum(axis=1, keepdims=True)
    oct_xy = np.where(normals[:, 2, None] < 0,
                      (1 - abs(normals[:, [1, 0]])) * np.where(normals[:, :2] >= 0, 1, -1),
                      normals[:, :2])
    packed = np.rint(oct_xy * 32767).astype("<i2").copy().view("<u4").ravel()
    words = np.zeros((faces.size, 8), "<u4")
    words.view("<f4")[:, :3] = tris.reshape(-1, 3)
    words[:, 3] = packed.repeat(3)
    words.view("<f4")[:, 4:6] = uv[faces.ravel()]
    words[:, 6] = 0x80000000 | material
    rows, remap = np.unique(words.view("V32"), return_inverse=True)
    return rows.view("<u4").reshape(-1, 8), remap.reshape(-1, 3)


def metric_copy(source, destination, xyz, scene, origin):
    """Keep the original topology, UVs and PNG with local-metre vertex positions."""
    data = source.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + size])
    binary = bytearray(data[28 + size:])
    positions = (xyz - origin).astype("<f4")
    accessor = doc["accessors"][0]
    view = doc["bufferViews"][accessor["bufferView"]]
    start = view["byteOffset"]
    assert positions.nbytes == view["byteLength"]
    binary[start:start + positions.nbytes] = positions.tobytes()
    accessor.update(min=positions.min(0).tolist(), max=positions.max(0).tolist())
    doc["extras"] = dict(sceneTranslation=origin.tolist(), cityOriginEN=scene["origin"][:2],
                         originLonLat=ORIGIN_LON_LAT, units="metres", axes=["east", "up", "south"])
    header = json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode()
    header += b" " * (-len(header) % 4)
    container = struct.pack("<4sIIII", b"glTF", 2, 28 + len(header) + len(binary), len(header), 0x4e4f534a)
    destination.write_bytes(container + header + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def run(root, source):
    folder = root / "canonical/full"
    scene = read(folder / "scene.json")
    if (root / "yeltsin-placement.json").exists() or not (root / "complexes-proof.json").exists():
        raise ValueError("Expected an unused copy of the R9 city")
    positions, uv, faces, atlas = read_model(source)
    region = read(Path(__file__).with_name("north-strip.json"))
    xyz = project(positions, scene, region)
    base, samples, high_ground = foundation(folder, scene, xyz)
    xyz[:, 1] += base
    digest = hashlib.sha256(atlas).hexdigest()
    texture = f"yeltsin-center-{digest[:16]}.png"
    for directory in (folder, root / "textures"):
        (directory / texture).write_bytes(atlas)
    scene["textures"][texture] = {"sha256": digest, "bytes": len(atlas)}
    material = len(scene["materials"])
    scene["materials"].append(dict(name="Ельцин Центр · Яндекс Карты", family="landmark",
                                   texture=f"textures/{texture}", color=[1, 1, 1],
                                   roughness=.8, metallic=0, ior=1.5, kind=13, alphaCutoff=0))
    vertices, indices = surface_vertices(xyz, uv, faces, material)
    def replace(_v, previous):
        return (np.zeros(len(previous), dtype=bool),
                SimpleNamespace(verts=[vertices], faces=indices),
                dict(name="Ельцин Центр", sourceGLBSha256=SOURCE_HASH, originLonLat=ORIGIN_LON_LAT,
                     heightMetres=float(np.ptp(xyz[:, 1])), baseY=base, groundContacts=samples,
                     highestGround=high_ground, bounds=[xyz.min(0).tolist(), xyz.max(0).tolist()],
                     uvAtlasSha256=digest, horizontalCRS="project MSK-66 approximation"))
    owned = {c["category"]: c for c in scene["chunks"] if CENTRE in c.get("sourceObjectIds", [])}
    if set(owned) != {"landmark", "foundation"}:
        raise ValueError("Unexpected owners of the original landmark")
    chunk = owned["landmark"]
    proof = group_rebuild(folder, chunk, CENTRE, replace)
    # The old retaining skirt followed the old plaza. Its walls would
    # protrude through the new waterfront once the original plaza is gone.
    skirt = owned["foundation"]
    def remove_skirt(_vertices, previous):
        return (np.zeros(len(previous), dtype=bool),
                SimpleNamespace(verts=[], faces=np.empty((0, 3), dtype="<u4")), {})
    removed = group_rebuild(folder, skirt, CENTRE, remove_skirt)
    skirt["sourceObjectRanges"] = [g for g in skirt["sourceObjectRanges"] if g["id"] != CENTRE]
    skirt["sourceObjectIds"].remove(CENTRE)
    proof["oldFoundationTrianglesRemoved"] = -removed["change"]
    scene["stats"]["uniqueTriangles"] += proof["change"] + removed["change"]
    scene["stats"]["expandedTriangles"] = sum(scene["chunks"][i["mesh"]]["triangles"] for i in scene["instances"])
    write(folder / "scene.json", scene)
    patch = read(root / "height-patch.json")
    patch["geometryRevision"]["landmarkUpdate"] = "yeltsin-center-yandex"
    patch["changedChunks"] = [chunk["id"], skirt["id"]]
    write(root / "yeltsin-patch.json", patch)
    write(root / "yeltsin-placement.json", proof)
    origin = project(np.zeros((1, 3)), scene, region)[0]
    origin[1] = base
    metric = source.with_name("yeltsin-center-metres.glb")
    metric_copy(source, metric, xyz, scene, origin)
    export_glazing(metric, source.with_name("yeltsin-center-glass.glb"))
    print(json.dumps(proof, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city", type=Path)
    parser.add_argument("source_glb", type=Path)
    args = parser.parse_args()
    run(args.city, args.source_glb)
