"""Install the public Test+ parcel into a new Ramenki district release."""

import argparse
import collections
import gzip
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from scipy.spatial import ConvexHull

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build_ramenki import DEST, encode, write_inventory
from geometry import clip, pack, planes, unpack
from placement import (
    HALF,
    MARGIN,
    ROAD_NORM,
    ROAD_SKEW,
    Placement,
    heights,
    refine_margin,
    split_grades,
)
from provision import REVISION, source

HERE = Path(__file__).resolve().parent
BVH = HERE.parents[1] / "moscow-fidelity/prototype/tiling/merged_bvh.cpp"
NEXT = DEST.with_name("assets-ramenki-r2")


class MeshStore:
    def __init__(self, base, out, tmp):
        self.base, self.out, self.tmp = base, out, tmp
        self.index = json.loads((base / "mesh-pack.json").read_bytes())
        self.original = [s["url"] for s in self.index["parts"]]
        self.cache = {}
        for p in self.index["parts"]:
            p["url"] = "../" + base.name + "/" + p["url"]
        self.buffer = bytearray()

    def read(self, c):
        part, start, size = self.index["entries"][c["file"]]
        if part not in self.cache:
            self.cache[part] = (self.base / self.original[part]).read_bytes()
        raw = gzip.decompress(self.cache[part][start : start + size])
        assert hashlib.sha256(raw).hexdigest() == c["sha256"]
        words = np.frombuffer(raw, "<u4", count=c["vertexBytes"] // 4).reshape(-1, 8)
        f = np.frombuffer(raw, "<u4", offset=c["vertexBytes"], count=c["indexBytes"] // 4).reshape(-1, 3)
        lineage = np.frombuffer(raw, "<u4", offset=c["vertexBytes"] + c["indexBytes"] + c["nodeBytes"])
        assert len(f) == len(lineage)
        return words, f, lineage

    def flush(self):
        if not self.buffer:
            return
        name = "mesh-" + hashlib.sha256(self.buffer).hexdigest()[:20] + ".pack"
        (self.out / name).write_bytes(self.buffer)
        self.index["parts"].append({"url": name, "bytes": len(self.buffer)})
        self.buffer.clear()

    def write(self, tri, labels, descriptor):
        if not len(tri):
            return None
        vertices, faces, lineage = pack(tri, labels)
        if not len(faces):
            return None
        v, ix = vertices.tobytes(), faces.tobytes()
        src = self.tmp / "mesh.bin"
        src.write_bytes(v + ix)
        info = json.loads(
            subprocess.check_output(
                [self.tmp / "bvh", src, "0", str(len(v)), str(len(v)), str(len(ix)), self.tmp / "sorted.bin"]
            )
        )
        sorted_data = (self.tmp / "sorted.bin").read_bytes()
        # Stable occurrence ordering also preserves lineage for duplicate faces.
        before = faces.view("V12").ravel()
        after = np.frombuffer(sorted_data, "V12", count=len(faces))
        order = np.argsort(before, kind="stable")
        reordered = np.argsort(after, kind="stable")
        assert np.array_equal(before[order], after[reordered])
        new_lineage = np.empty(len(faces), "<u4")
        new_lineage[reordered] = lineage[order]
        raw = v + sorted_data + new_lineage.tobytes()
        digest = hashlib.sha256(raw).hexdigest()
        file = "meshes/" + digest + ".bin.gz"
        gz = gzip.compress(raw, compresslevel=5, mtime=0)
        if file not in self.index["entries"]:
            if self.buffer and len(self.buffer) + len(gz) > 4 << 20:
                self.flush()
            self.index["entries"][file] = [len(self.index["parts"]), len(self.buffer), len(gz)]
            self.buffer.extend(gz)
        return dict(
            descriptor,
            file=file,
            sha256=digest,
            downloadBytes=len(gz),
            vertexCount=len(vertices),
            vertexBytes=len(v),
            indexBytes=len(ix),
            nodeBytes=info["nodeCount"] * 32,
            lineageBytes=new_lineage.nbytes,
            nodeCount=info["nodeCount"],
            triangles=len(faces),
            bounds=info["bounds"],
            format="nuray-tile-mesh-v1",
        )


def material_table(catalog, model, out, base_name):
    for m in catalog["materials"]:
        if m.get("texture"):
            m["texture"] = "../" + base_name + "/" + m["texture"]
    start = len(catalog["materials"])
    # Published ProVision road-view overrides from assets/viewer.js. Use the
    # district renderer's reflective glazing approximation for the two glass slots.
    overrides = {
        "Glass_Base": ("66748b", 0.16, 0.18),
        "Material #68": ("626e80", 0.18, 0.14),
        "V02R_End_Light_Aluminium": ("b6b9c3", 0.34, 0.66),
        "Трава": ("53623e", 0.89, 0),
        "Дорожное Покрытие - Асфальт": ("44444d", 0.23, 0),
        "Дорожное Покрытие - Асфальт Светлый": ("56565f", 0.30, 0),
    }
    (out / "textures").mkdir()
    for m in model["materials"]:
        s = np.asarray(m["color"])
        rough, metal = m["roughness"], m.get("metalness", 0)
        if m["name"] in overrides:
            rgb, rough, metal = overrides[m["name"]]
            s = np.array(list(bytes.fromhex(rgb))) / 255
        linear = np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)
        texture = None
        if m.get("texture"):
            data = model["images"][m["texture"]]
            digest = hashlib.sha256(data).hexdigest()
            name = "provision-" + digest[:16] + Path(m["texture"]).suffix
            texture = "textures/" + name
            (out / texture).write_bytes(data)
            catalog["textures"][name] = {"bytes": len(data), "sha256": digest}
        if m["name"] == "Дорожное Покрытие - Асфальт":
            catalog["materials"].append(dict(next(x for x in catalog["materials"] if x["name"] == "Асфальт")))
            continue
        if m["name"] == "Вода":
            water = next((x for x in catalog["materials"] if x["kind"] == 12), None)
            if water:
                catalog["materials"].append(dict(water))
                continue
        catalog["materials"].append(
            {
                "name": "ProVision · " + m["name"],
                "family": "ProVision",
                "color": linear.tolist(),
                "roughness": rough,
                "metallic": metal,
                "ior": m.get("ior", 1.5),
                "kind": 1,
                "texture": texture,
                "alphaCutoff": 0,
            }
        )
    return start


def overlaps(bounds, center, extent):
    return not (
        np.any(np.array(bounds["min"])[[0, 2]] - center > extent)
        or np.any(np.array(bounds["max"])[[0, 2]] - center < -extent)
    )


def ground_inputs(catalog, model, store, center):
    city = collections.defaultdict(list)
    project = collections.defaultdict(list)
    for c in catalog["chunks"]:
        if c.get("instanced") or not overlaps(c["bounds"], center, HALF):
            continue
        category = c["category"]
        if not (category.startswith("roadbed") or category in ("land", "pedestrian_path")):
            continue
        w, f, _ = store.read(c)
        v = w.view("<f4")[:, :3].copy()
        v[:, [0, 2]] -= center
        city["road" if category.startswith("roadbed") else "ground"].append(v[f])
    for m in model["meshes"]:
        if m["material"] not in (15, 17, 19, 20, 25, 26, 28) or "подошва" in m["name"].lower():
            continue
        t = m["positions"][m["indices"]]
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        ok = (abs(n[:, 1]) > np.linalg.norm(n, axis=1) * 0.5) & (t[:, :, 1].min(1) > -40)
        k = "road" if m["material"] in (19, 20) else "ground"
        project[k].append(t[ok])
    return city, project


def planting_ground(binary, model):
    """Preserve existing plants where the new design has exposed planted ground."""
    from scipy.ndimage import distance_transform_edt

    green, obstacle = [], []
    for m in model["meshes"]:
        if m["material"] >= 30 and m["material"] <= 34 or "подошва" in m["name"].lower():
            continue
        tr = m["positions"][m["indices"]]
        tr = tr[tr[:, :, 1].min(1) > -40]
        if m["material"] in (17, 25, 35, 36):
            green.append(tr)
        else:
            obstacle.append(tr)
    ground = heights(binary, green)
    built = heights(binary, obstacle)
    available = np.isfinite(ground) & (~np.isfinite(built) | (built < ground - 0.2))
    clearance = distance_transform_edt(available)
    return ground, clearance


def project_boundary(model):
    sole = next(m for m in model["meshes"] if "подошва" in m["name"].lower())
    xz = sole["positions"][:, [0, 2]].astype(float)
    outline = xz[ConvexHull(xz).vertices]
    # Inscribe a convex polygon a few metres inside the cutaway's actual rim.
    # This removes the display cap while retaining the junctions on the site.
    angles = np.arange(32) * 2 * np.pi / 32
    dirs = np.column_stack((np.cos(angles), np.sin(angles)))
    rim = outline[np.argmax(outline @ dirs.T, axis=0)]
    poly = rim[ConvexHull(rim).vertices] * 0.978
    return np.vstack((planes(poly), np.array([1.0, ROAD_SKEW, 67.0]) / ROAD_NORM))


def roadside_camera(cx, cz):
    # Look up the approach from the north at the bases of both towers.
    eye = np.array([-25.0, 7.0, -206.0])
    target = np.array([0.0, 62.0, 20.0])
    ray = eye - target
    return {
        "yaw": float(np.arctan2(ray[0], ray[2])),
        "pitch": float(np.arctan2(ray[1], np.hypot(ray[0], ray[2]))),
        "distance": float(np.linalg.norm(ray)),
        "target": [cx + target[0], target[1], cz + target[2]],
    }


def build(base, out, cache, tmp):
    model = source(cache)
    assert model["units"] == "m" and model["up"] == "Y"
    catalog = json.loads((base / "tileset.json").read_bytes())
    original = {c["id"]: c for c in catalog["chunks"]}
    chunks = original.copy()
    tiles = catalog["tiles"]
    ox, north, _ = catalog["origin"]
    cx = model["origin"][0] - ox
    cz = model["origin"][2] + north
    center = np.array([cx, cz])
    boundary = project_boundary(model)
    store = MeshStore(base, out, tmp)
    for file, target in [(BVH, "bvh"), (HERE / "surfaces.cpp", "surface")]:
        subprocess.run(["c++", "-O2", "-std=c++17", file, "-o", tmp / target], check=True)
    city, project = ground_inputs(catalog, model, store, center)
    placement = Placement(tmp / "surface", city, project, boundary)
    print("Road registration:", placement.check, flush=True)
    start = material_table(catalog, model, out, base.name)
    changed = removed_instances = replanted = 0
    green, clearance = planting_ground(tmp / "surface", model)
    region = [t for t in tiles if overlaps(t["bounds"], center, 190)]

    def local_points(a):
        a[..., 0] -= cx
        a[..., 2] -= cz

    def absolute(a):
        a[..., 0] += cx
        a[..., 2] += cz

    for t in region:
        old = t["instances"]
        t["instances"] = []
        for i in old:
            matrix = i["matrix"]
            x, z = matrix[3] - cx, matrix[11] - cz
            if placement.inward(np.array([x, z])) >= 0:
                item = original[i["mesh"]]
                row, col = round(z) + HALF, round(x) + HALF
                reserve = 1.5 if "bush" in item["name"] else 3.0
                if item["category"] != "vegetation" or clearance[row, col] < reserve:
                    continue
                foot = np.array([[x, green[row, col], z]], dtype=float)
                placement.warp(foot)
                matrix[7] = float(foot[0, 1])
                replanted += 1
            t["instances"].append(i)
        removed_instances += len(old) - len(t["instances"])
        for key in set(t["chunks"] + t["coarseChunks"]):
            c = original[key]
            if not overlaps(c["bounds"], center, 190):
                continue
            w, f, line = store.read(c)
            v = unpack(w)
            local_points(v)
            xyz = v[f]
            labs = np.column_stack((w[f[:, 0], 6], line))
            tr, ls = clip(xyz, labs, boundary, False)
            if len(tr) == len(xyz) and np.array_equal(ls, labs) and np.array_equal(tr, xyz):
                continue
            absolute(tr)
            new = store.write(tr, ls, c)
            changed += 1
            if new:
                chunks[key] = new
            else:
                del chunks[key]
                for attr in ("chunks", "coarseChunks"):
                    if key in t[attr]:
                        t[attr].remove(key)
    imported = 0
    peaks = {}
    for mi, m in enumerate(model["meshes"]):
        if m["material"] in (30, 31, 32, 33, 34) or "подошва" in m["name"].lower():
            continue
        uvs = m.get("uvs")
        if uvs is None:
            uvs = np.zeros((len(m["positions"]), 2), dtype="<f4")
        v = np.column_stack((m["positions"], m["normals"], uvs, np.zeros(len(m["positions"])))).astype(float)
        f = m["indices"]
        tri = v[f]
        ls = np.column_stack(
            (
                np.full(len(f), 0x80000000 + start + m["material"], np.uint32),
                np.arange(len(f), dtype=np.uint32),
            )
        )
        # Retain modeled basements; exclude only illustrative extrusions to the display plinth.
        live = tri[:, :, 1].min(1) > -60
        tri, ls = clip(tri[live], ls[live], boundary)
        if not len(tri):
            continue
        rigid = m["group"] in ("tall", "short", "podium") or m["name"] in (
            "V03_Interior_Cores",
            "Object009",
            "Object010",
            "Object011",
        )
        if rigid:
            tri[..., 1] += placement.dy
        else:
            road = m["material"] in (19, 20, 22, 24)
            if not road:
                tri, ls = refine_margin(tri, ls, placement)
            tri, ls = split_grades(tri, ls)
            placement.warp(tri, road=road)
        absolute(tri)
        if m["group"] in ("tall", "short"):
            peaks[m["group"]] = max(peaks.get(m["group"], -1e9), float(tri[:, :, 1].max()))
        for t in region:
            x0, z0 = np.asarray(t["bounds"]["min"])[[0, 2]]
            x1, z1 = np.asarray(t["bounds"]["max"])[[0, 2]]
            if (
                tri[:, :, 0].max() < x0
                or tri[:, :, 0].min() > x1
                or tri[:, :, 2].max() < z0
                or tri[:, :, 2].min() > z1
            ):
                continue
            local, tags = clip(tri, ls, planes([(x0, z0), (x1, z0), (x1, z1), (x0, z1)]))
            key = f"{t['id']}:provision-{mi}"
            desc = {
                "id": key,
                "tileId": t["id"],
                "name": m["name"],
                "category": "project",
                "objectGeometry": False,
                "sourceChunk": f"ProVision/{mi}",
                "sourceObjectId": m["objectId"],
                "projectGroup": m["group"],
            }
            row = store.write(local, tags, desc)
            if row:
                chunks[key] = row
                t["chunks"].append(key)
                t["coarseChunks"].append(key)
                imported += row["triangles"]
    store.flush()
    for t in region:
        for lod, attr in [("fullTriangles", "chunks"), ("coarseTriangles", "coarseChunks")]:
            t[lod] = sum(chunks[i]["triangles"] for i in t[attr]) + sum(
                chunks[i["mesh"]]["triangles"] for i in t["instances"]
            )
        # Preserve horizontal tile limits; extend existing culling bounds for tower roofs.
        for axis in (1,):
            for op, side in ((min, "min"), (max, "max")):
                ys = [chunks[i]["bounds"][side][axis] for i in t["chunks"]]
                for attr in ("bounds", "contentBounds"):
                    t[attr][side][axis] = op([t[attr][side][axis], *ys])
    assert imported > 600000 and removed_instances > 0
    for k in ("tall", "short"):
        assert abs(peaks[k] - (model["metadata"]["groupBounds"][k]["max"][1] + placement.dy)) < 0.002
    print(
        "Imported",
        imported,
        "triangles, city chunks modified",
        changed,
        "instances superseded",
        removed_instances,
        flush=True,
    )
    catalog["chunks"] = list(chunks.values())
    live = {c["file"] for c in chunks.values()}
    store.index["entries"] = {k: v for k, v in store.index["entries"].items() if k in live}
    assert set(store.index["entries"]) == live
    (out / "mesh-pack.json").write_bytes(encode(store.index))
    camera = lambda yaw, pitch, distance, y: {
        "yaw": yaw,
        "pitch": pitch,
        "distance": distance,
        "target": [cx, y, cz],
    }
    catalog["witnessViews"] = {
        "provision-towers": camera(-2.48, 0.39, 690, 86),
        "provision-plan": camera(0, 1.56, 605, placement.dy),
        "provision-street": roadside_camera(cx, cz),
    }
    catalog["witnessViewLabels"] = {
        "provision-towers": "Две башни",
        "provision-plan": "Участок сверху",
        "provision-street": "У дороги",
    }
    raw = encode(catalog)
    (out / "tileset.json").write_bytes(raw)
    (out / "tileset.json.gz").write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))
    proof = json.loads((base / "validation.json").read_bytes())
    proof.update(
        meshes=len(chunks),
        instances=sum(len(t["instances"]) for t in tiles),
        catalogSha256=hashlib.sha256(raw).hexdigest(),
        project={
            "revision": REVISION,
            "sourceFBXSha256": model["metadata"]["sourceSHA256"],
            "centerMSK": [model["origin"][0], -model["origin"][2]],
            "scale": 1,
            "rotationDegrees": 0,
            "centerViewerXZ": center.tolist(),
            "roadFit": placement.check,
            "transitionWidthM": MARGIN,
            "affectedTiles": [t["id"] for t in region],
            "projectTriangles": imported,
            "topViewerY": peaks,
            "replacedCityInstances": removed_instances,
            "retainedPlantsOnSite": replanted,
        },
    )
    (out / "validation.json").write_bytes(encode(proof))
    write_inventory(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, default=DEST)
    parser.add_argument("--output", type=Path, default=NEXT)
    parser.add_argument(
        "--cache", type=Path, default=Path(tempfile.gettempdir()) / "nuray-provision" / REVISION
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Use a new release directory")
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temp:
        tmp = Path(temp)
        out = tmp / "release"
        out.mkdir()
        build(args.base, out, args.cache, tmp)
        out.rename(args.output)
