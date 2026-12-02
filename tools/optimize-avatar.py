"""Shrink the VRM avatar for download.

Usage: python tools/optimize-avatar.py <original AvatarSample_D.vrm> public/models/AvatarSample_D.vrm.gz

The game only samples each material's base colour texture (NativeAvatar.js).
Those images are re-encoded as WebP (lossless for the small face textures, q90
for the large ones, alpha always lossless); every other
image (normal / matcap / outline / specular maps and the thumbnail) is replaced
by a 1x1 PNG so all glTF and VRM indices stay valid. Geometry, skeleton,
morphs and metadata are copied unchanged, except that hair_pivots.py gives each
hair strand a pivot at the scalp so whole strands swing. The result is gzip-compressed
(NativeAvatar unpacks it with DecompressionStream): 16.9 MB -> 1.9 MB.
"""

import gzip, io, json, os, struct, sys
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hair_pivots import add_hair_pivots

QUALITY = 90
src, dst = sys.argv[1], sys.argv[2]
data = open(src, "rb").read()
json_len = struct.unpack("<I", data[12:16])[0]
gltf = json.loads(data[20 : 20 + json_len])
bin_start = 20 + json_len + 8
bin_chunk = data[bin_start : bin_start + struct.unpack("<I", data[20 + json_len : 24 + json_len])[0]]

used = set()
for m in gltf["materials"]:
    tex = m.get("pbrMetallicRoughness", {}).get("baseColorTexture")
    if tex is not None:
        used.add(gltf["textures"][tex["index"]]["source"])

buf = io.BytesIO()
Image.new("RGBA", (1, 1), (128, 128, 255, 255)).save(buf, "PNG")
TINY = buf.getvalue()

views = gltf["bufferViews"]
image_views = {img["bufferView"]: i for i, img in enumerate(gltf["images"])}
blobs = []
for v_index, view in enumerate(views):
    start = view.get("byteOffset", 0)
    blob = bin_chunk[start : start + view["byteLength"]]
    if v_index in image_views:
        i = image_views[v_index]
        if i in used:
            im = Image.open(io.BytesIO(blob))
            im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            enc = io.BytesIO()
            if im.width * im.height <= 1024 * 512:
                # Eyes, brows, lashes, mouth: small and close to the camera, keep them exact.
                im.save(enc, "WEBP", lossless=True, exact=True, method=6)
            else:
                # exact keeps the colour under transparent texels, so filtered cut-out
                # edges (hair) do not pick up dark fringes.
                im.save(enc, "WEBP", quality=QUALITY, alpha_quality=100, exact=True, method=6)
            blob = enc.getvalue()
            gltf["images"][i]["mimeType"] = "image/webp"
        else:
            blob = TINY
            gltf["images"][i]["mimeType"] = "image/png"
    blobs.append(blob)
hair = add_hair_pivots(gltf, blobs)
out = bytearray()
new_views = []
for view, blob in zip(gltf["bufferViews"], blobs):
    while len(out) % 4:
        out.append(0)
    new_views.append(dict(view, byteOffset=len(out), byteLength=len(blob)))
    out += blob
while len(out) % 4:
    out.append(0)
gltf["bufferViews"] = new_views
gltf["buffers"][0]["byteLength"] = len(out)

js = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode()
js += b" " * (-len(js) % 4)
total = 12 + 8 + len(js) + 8 + len(out)
glb = (
    struct.pack("<4sII", b"glTF", 2, total)
    + struct.pack("<I4s", len(js), b"JSON")
    + js
    + struct.pack("<I4s", len(out), b"BIN\0")
    + bytes(out)
)
packed = gzip.compress(glb, 9, mtime=0) if dst.endswith(".gz") else glb
open(dst, "wb").write(packed)
print(
    f"{len(data) / 1e6:.1f} MB -> {total / 1e6:.1f} MB, {len(packed) / 1e6:.1f} MB as written ({len(used)} colour textures as WebP, {hair['pivots']} hair pivots, {hair['vertices']} hair vertices reweighted)"
)
