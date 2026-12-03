"""Read the public ProVision release as data, without executing its JavaScript."""

import base64
import concurrent.futures
import gzip
import json
import re
from urllib.request import urlopen

import numpy as np

REVISION = "f2429b20a86a7665e902005fb3b18860fb87d123"
URL = f"https://raw.githubusercontent.com/NieMandX/ProVision-Pages/{REVISION}/assets/"
FIELDS = ("positions", "normals", "uvs", "indices", "edges")


def source(cache):
    cache.mkdir(parents=True, exist_ok=True)

    def read(name):
        path = cache / name
        if not path.exists():
            with urlopen(URL + name, timeout=100) as response:
                data = response.read()
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(path)
        return path.read_text()

    spec = read("scene.js")
    model = json.loads(spec.splitlines()[0].removeprefix("window.RAMENKI_MODEL=").rstrip(";"))
    meshes = json.loads(re.search(r"^  const meshes=(.+);", spec, re.MULTILINE)[1])
    parts = json.JSONDecoder().raw_decode(spec.split("    files:", 1)[1])[0]
    images = {}

    def part(name):
        assert re.fullmatch(r"assets/packed-\d+-[a-f0-9]+\.js", name)
        text = read(name.split("/")[1]).strip()
        match = re.fullmatch(
            r"window\.ProVisionModelParts\.put\((\d+),(\d+),(\d+),(\[.*\]),'([^']*)'\);", text
        )
        if not match:
            raise ValueError("Invalid ProVision part " + name)
        data = gzip.decompress(base64.b85decode(match[5])[: int(match[3])])
        if len(data) != int(match[2]):
            raise ValueError("Incomplete " + name)
        return data, json.loads(match[4])

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for data, rows in pool.map(part, parts):
            at = 0
            for mesh, field, mode, lanes, length in rows:
                buf = memoryview(data)[at : at + length]
                at += length
                if mesh < 0:
                    images[field] = bytes(buf)
                elif field != 4:
                    if mode == "raw":
                        words = np.frombuffer(buf, "<u4").reshape(-1, lanes)
                    else:
                        stream = (
                            np.frombuffer(buf, "u1")
                            .reshape(lanes, 4, -1)
                            .transpose(0, 2, 1)
                            .copy()
                            .view("<u4")[:, :, 0]
                        )
                        if mode == "xor":
                            stream = np.bitwise_xor.accumulate(stream, axis=1)
                        elif mode == "delta":
                            stream = np.cumsum((stream >> 1) ^ (0 - (stream & 1)), axis=1, dtype="<u4")
                        elif mode != "shuffle":
                            raise ValueError("Unsupported field encoding " + mode)
                        words = stream.T.copy()
                    meshes[mesh][FIELDS[field]] = words.view("<f4") if field < 3 else words
            assert at == len(data)
    assert sum(len(m["indices"]) for m in meshes) == model["metadata"]["triangleCount"]
    model.update(meshes=meshes, images=images)
    return model
