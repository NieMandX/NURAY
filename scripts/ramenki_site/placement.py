"""Use the stored MSK origin; recover model datum using homologous road sections."""

import subprocess

import numpy as np
from scipy import ndimage as ndi

HALF = 225
SIZE = 2 * HALF + 1


def heights(binary, triangles):
    if not triangles:
        return np.full((SIZE, SIZE), np.nan)
    data = np.concatenate(triangles).astype("<f4")
    result = subprocess.run(
        [binary, str(SIZE), "1", str(-HALF), str(-HALF)],
        input=data.tobytes(),
        capture_output=True,
        check=True,
    )
    return np.frombuffer(result.stdout, "<f4").reshape(SIZE, SIZE)


def carriageway(row, predicted):
    cells = np.flatnonzero(np.isfinite(row) & (row > -40))
    runs = np.split(cells, np.flatnonzero(np.diff(cells) > 1) + 1)
    strips = [g for g in runs if 19 <= len(g) <= 42 and abs(g.mean() - HALF - predicted) < 15]
    return min(strips, key=lambda g: abs(g.mean() - HALF - predicted)) if strips else None


def filled(grid):
    absent = ~np.isfinite(grid)
    return grid[tuple(ndi.distance_transform_edt(absent, return_distances=False, return_indices=True))]


MARGIN = 62.0


ROAD_SKEW = 0.39
ROAD_NORM = np.hypot(1, ROAD_SKEW)
GRADE_STATIONS = (-167, -78, 78, 167)


def station(x, z):
    return (z - ROAD_SKEW * x) / ROAD_NORM


def frontage_grade(city, project, datum):
    """Measure each end of the service road, keeping the divided highway separate."""

    def lane(row, z):
        hits = np.flatnonzero(np.isfinite(row))
        runs = np.split(hits, np.flatnonzero(np.diff(hits) > 1) + 1)
        options = [g for g in runs if 9 <= len(g) <= 23 and abs(g.mean() - HALF + ROAD_SKEW * z + 36) < 14]
        return min(options, key=lambda g: abs(g.mean() - HALF + ROAD_SKEW * z + 36)) if options else None

    offsets = []
    for end in (-1, 1):
        samples = []
        for distance in range(120, 151):
            z = end * distance
            r = HALF + z
            c, p = lane(city[r], z), lane(project[r], z)
            if c is not None and p is not None:
                samples.append(np.median(city[r, c]) - np.median(project[r, p]) - datum)
        if len(samples) < 8:
            raise ValueError("Too few frontage road cross sections")
        offsets.append(float(np.median(samples)))
    return offsets


def split_grades(tri, labels):
    # Split exactly where the grade changes so thin asphalt triangles interpolate
    # a plane within each station interval, preserving the original crossfall.
    from geometry import halfplane

    for s in GRADE_STATIONS:
        d = station(tri[..., 0], tri[..., 2]) - s
        split = (d.min(1) < 0) & (d.max(1) > 0)
        if split.any():
            a, la = halfplane(tri[split], labels[split], d[split], True)
            b, lb = halfplane(tri[split], labels[split], d[split], False)
            tri = np.concatenate((tri[~split], a, b))
            labels = np.concatenate((labels[~split], la, lb))
    return tri, labels


class Placement:
    def __init__(self, binary, city, project, boundary):
        # Both plans use metres. Compare the wide carriageway across transects
        # on the north and south sides, independently of the designed service lanes.
        croad = heights(binary, city["road"])
        proad = heights(binary, project["road"])
        controls = []
        for z in range(-150, 111, 10):
            r = z + HALF
            predicted = -110 - 0.39 * z
            old = carriageway(croad[r], predicted)
            new = carriageway(proad[r], predicted)
            if old is None or new is None:
                continue
            common = np.intersect1d(old, new)
            if len(common) < 15:
                continue
            controls.append(
                [
                    z,
                    round(float(old.mean() - HALF), 2),
                    round(float(new.mean() - HALF), 2),
                    round(float(np.median(croad[r, common] - proad[r, common])), 3),
                ]
            )
        if len(controls) < 12 or np.ptp(np.array(controls)[:, 0]) < 170:
            raise ValueError("Insufficient independent road sections to register project")
        a = np.array(controls)
        self.dy = float(np.median(a[:, 3]))
        slopes = [np.polyfit(a[:, 0], a[:, j], 1)[0] for j in (1, 2)]
        self.check = {
            "roadSections": controls,
            "medianCenterlineOffsetM": round(float(np.median(abs(a[:, 1] - a[:, 2]))), 2),
            "directionDifferenceDeg": round(float(abs(np.diff(np.degrees(np.arctan(slopes)))[0])), 2),
            "datumShiftM": self.dy,
            "gradeDifferenceRangeM": [float(a[:, 3].min()), float(a[:, 3].max())],
        }
        if self.check["medianCenterlineOffsetM"] > 5 or self.check["directionDifferenceDeg"] > 3:
            raise ValueError("Roads disagree with source MSK origin or axes")
        self.boundary = boundary
        # Preserve internal level differences (deck, underpass, ravine). Warp
        # only the peripheral strip using the top surfaces of both scenes.
        pground = heights(binary, project["ground"])
        cground = heights(binary, city["ground"])
        self.delta = ndi.gaussian_filter(filled(cground) - filled(pground) - self.dy, 15)
        self.ends = frontage_grade(croad, proad, self.dy)
        self.check["frontageGradeOffsetsM"] = self.ends
        if not np.all(np.isfinite(self.delta)):
            raise ValueError("No terrain for boundary transition")

    def inward(self, xz):
        return np.minimum.reduce([xz[..., 0] * nx + xz[..., 1] * nz + d for nx, nz, d in self.boundary])

    def warp(self, tri, road=False):
        x, z = tri[..., 0], tri[..., 2]
        along = station(x, z)
        profile = np.interp(along, GRADE_STATIONS, [self.ends[0], 0, 0, self.ends[1]])
        if road:
            tri[..., 1] += self.dy + profile
            return
        radial = np.minimum.reduce([x * nx + z * nz + d for nx, nz, d in self.boundary[:-1]])
        west = (x + ROAD_SKEW * z + 67) / ROAD_NORM
        taper = np.clip(np.maximum(1 - radial / MARGIN, 1 - west / 16), 0, 1)
        field = ndi.map_coordinates(
            self.delta, [z.ravel() + HALF, x.ravel() + HALF], order=1, mode="nearest"
        ).reshape(x.shape)
        weight = np.clip((x + ROAD_SKEW * z) / 50, 0, 1)
        weight = weight * weight * (3 - 2 * weight)
        tri[..., 1] += self.dy + (1 - weight) * profile + weight * field * taper * taper * (3 - 2 * taper)


def refine_margin(tri, labels, placement):
    # Long ground triangles need samples through the transition. Bisect long
    # edges near the boundary and leave the central architecture as authored.
    result, keys = [], []
    for _ in range(18):
        xz = tri[:, :, [0, 2]]
        edge = xz - np.roll(xz, -1, axis=1)
        sizes = (edge * edge).sum(axis=2)
        split = (sizes.max(axis=1) > 7**2) & (placement.inward(xz).min(axis=1) < MARGIN + 2)
        result.append(tri[~split])
        keys.append(labels[~split])
        if not split.any():
            return np.concatenate(result), np.concatenate(keys)
        rows = np.arange(sum(split))
        ids = sizes[split].argmax(axis=1)
        v = tri[split]
        a, b, c = [v[rows, (ids + i) % 3] for i in range(3)]
        mid = (a + b) * 0.5
        tri = np.concatenate((np.stack((a, mid, c), axis=1), np.stack((mid, b, c), axis=1)))
        labels = np.tile(labels[split], (2, 1))
    raise ValueError("Failed to subdivide parcel boundary")
