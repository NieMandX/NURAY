"""Export the viewer's coated window panes as portable glTF PBR textures."""

import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image


def export_glazing(source: Path, destination: Path):
    data = source.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + size])
    binary = bytearray(data[28 + size:])
    view = doc["bufferViews"][doc["images"][0]["bufferView"]]
    start = view["byteOffset"]
    atlas = np.asarray(Image.open(io.BytesIO(binary[start:start + view["byteLength"]])).convert("RGB")) / 255.
    linear = np.where(atlas <= .04045, atlas / 12.92, ((atlas + .055) / 1.055) ** 2.4)
    blue = linear[:, :, 2]
    chroma = (blue - linear[:, :, 0]) / np.maximum(.045, blue)
    t = np.clip((chroma - .20) / (.39 - .20), 0, 1)
    pane = t * t * (3 - 2 * t)
    tinted = linear * (1 + pane[:, :, None] * (np.array([.055, .078, .10]) - 1))
    albedo = np.where(tinted <= .0031308, tinted * 12.92, 1.055 * tinted ** (1 / 2.4) - .055)
    orm = np.stack((np.ones_like(pane), .80 + (.095 - .80) * pane, np.zeros_like(pane)), axis=2)
    # KHR_materials_specular reads the alpha channel. Match the Fresnel
    # reflectance of a coated pane and an ordinary dielectric frame.
    coating_f0 = ((1.99 - 1) / (1.99 + 1)) ** 2
    weight = (.04 + (coating_f0 - .04) * pane) / coating_f0
    spec = np.stack((np.ones_like(pane),) * 3 + (weight,), axis=2)

    # In the metric source the one PNG is the last buffer view.
    assert view is doc["bufferViews"][-1]
    del binary[start:]
    doc["bufferViews"].pop()
    doc["images"].clear()
    doc["textures"].clear()
    for name, pixels in (("Facade and dome", albedo), ("Pane roughness", orm), ("Coating reflectance", spec)):
        file = io.BytesIO()
        Image.fromarray(np.rint(np.clip(pixels, 0, 1) * 255).astype("uint8")).save(file, format="PNG")
        png = file.getvalue()
        binary.extend(b"\0" * (-len(binary) % 4))
        doc["images"].append(dict(name=name, mimeType="image/png", bufferView=len(doc["bufferViews"])))
        doc["textures"].append(dict(source=len(doc["images"]) - 1))
        doc["bufferViews"].append(dict(buffer=0, byteOffset=len(binary), byteLength=len(png)))
        binary.extend(png)
    binary.extend(b"\0" * (-len(binary) % 4))
    doc["buffers"][0]["byteLength"] = len(binary)
    mat = doc["materials"][0]
    mat["pbrMetallicRoughness"].update(roughnessFactor=1, metallicRoughnessTexture=dict(index=1))
    mat["extensions"] = dict(KHR_materials_ior=dict(ior=1.99),
                             KHR_materials_specular=dict(specularTexture=dict(index=2)))
    doc["extensionsUsed"] = list(mat["extensions"])
    header = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    prefix = struct.pack("<4sIIII", b"glTF", 2, 28 + len(header) + len(binary), len(header), 0x4e4f534a)
    destination.write_bytes(prefix + header + struct.pack("<I4s", len(binary), b"BIN\0") + binary)
