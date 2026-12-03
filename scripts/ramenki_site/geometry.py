"""Clip indexed city and project faces in plan; keep winding and face provenance."""

import numpy as np


def planes(polygon):
    polygon = np.asarray(polygon, dtype=float)
    edge = np.roll(polygon, -1, axis=0) - polygon
    normals = np.column_stack((-edge[:, 1], edge[:, 0]))
    normals /= np.linalg.norm(normals, axis=1)[:, None]
    return np.column_stack((normals, -(polygon * normals).sum(axis=1)))


def distances(tri, plane):
    return tri[..., 0] * plane[0] + tri[..., 2] * plane[1] + plane[2]


def halfplane(tri, labels, dist, inside):
    def collect(mask, array, out):
        if mask.any():
            out.append(array[mask])

    side = dist >= 0 if inside else dist < 0
    count = side.sum(1)
    faces, tags = [], []
    collect(count == 3, tri, faces)
    collect(count == 3, labels, tags)
    for n in (1, 2):
        hit = count == n
        if not hit.any():
            continue
        v, d, tag = tri[hit], dist[hit], labels[hit]
        pivot = (side[hit] if n == 1 else ~side[hit]).argmax(1)
        rows = np.arange(len(v))
        a, b, c = [v[rows, (pivot + i) % 3] for i in range(3)]
        da, db, dc = [d[rows, (pivot + i) % 3] for i in range(3)]
        ab = a + (b - a) * (da / (da - db))[:, None]
        ac = a + (c - a) * (da / (da - dc))[:, None]
        if n == 1:
            faces.append(np.stack((a, ab, ac), axis=1))
            tags.append(tag)
        else:
            faces.extend((np.stack((ab, b, c), axis=1), np.stack((ab, c, ac), axis=1)))
            tags.extend((tag, tag))
    return (np.concatenate(faces), np.concatenate(tags)) if faces else (tri[:0], labels[:0])


def clip(tri, labels, boundary, inside=True):
    # Split only boundary-crossing faces. Fully interior/exterior faces retain
    # their original three vertices, including near-coplanar façade triangles.
    full = np.ones(len(tri), bool)
    outside = np.zeros(len(tri), bool)
    for p in boundary:
        d = distances(tri, p)
        full &= d.min(1) >= 0
        outside |= d.max(1) < 0
    keep = full if inside else outside
    faces, tags = [tri[keep]], [labels[keep]]
    cut = ~(full | outside)
    tri, labels = tri[cut], labels[cut]
    for p in boundary:
        if not len(tri):
            break
        d = distances(tri, p)
        if not inside:
            t, l = halfplane(tri, labels, d, False)
            faces.append(t)
            tags.append(l)
        tri, labels = halfplane(tri, labels, d, True)
    if inside:
        faces.append(tri)
        tags.append(labels)
    return np.concatenate(faces), np.concatenate(tags)


def unpack(words):
    f = words.view("<f4")
    xy = words[:, 3].copy().view("<i2").reshape(-1, 2).astype(float) / 32767.0
    z = 1 - np.abs(xy).sum(1)
    xy[z < 0] = (1 - abs(xy[z < 0, ::-1])) * np.where(xy[z < 0] >= 0, 1, -1)
    norm = np.column_stack((xy, z))
    norm /= np.maximum(1e-12, np.linalg.norm(norm, axis=1))[:, None]
    return np.column_stack((f[:, :3], norm, f[:, 4:6], f[:, 7]))


def pack(tri, labels):
    v = tri.reshape(-1, 9)
    words = np.zeros((len(v), 8), "<u4")
    f = words.view("<f4")
    f[:, :3], f[:, 4:6], f[:, 7] = v[:, :3], v[:, 6:8], v[:, 8]
    n = v[:, 3:6] / np.maximum(1e-12, np.abs(v[:, 3:6]).sum(axis=1))[:, None]
    xy = n[:, :2].copy()
    mask = n[:, 2] < 0
    xy[mask] = (1 - np.abs(xy[mask, ::-1])) * np.where(xy[mask] >= 0, 1, -1)
    words[:, 3] = np.rint(xy * 32767).astype("<i2").view("<u4").ravel()
    words[:, 6] = np.repeat(labels[:, 0], 3)
    unique, ids = np.unique(words.view("V32").ravel(), return_inverse=True)
    vertices = unique.view("<u4").reshape(-1, 8)
    faces = ids.reshape(-1, 3).astype("<u4")
    pos = vertices.view("<f4")[:, :3][faces].astype(float)
    live = np.any(np.cross(pos[:, 1] - pos[:, 0], pos[:, 2] - pos[:, 0]) != 0, axis=1)
    return vertices, faces[live], labels[live, 1]
