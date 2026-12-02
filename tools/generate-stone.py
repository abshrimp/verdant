"""Bake a seamless weathered sandstone material. No third-party textures needed.

Albedo is sRGB; normal-XY and cavity occlusion are linear RGB. All channels
are opaque to keep Canvas-generated mip levels correct. Rebuild offline with
numpy, scipy and Pillow; the game only loads the finished images.
"""

from pathlib import Path
import numpy as np
from scipy.ndimage import map_coordinates, gaussian_filter
from PIL import Image

N = 1024
rng = np.random.default_rng(729518)
y, x = np.mgrid[0:N, 0:N].astype(np.float32) / N


def field(k, u=x, v=y):
    a = rng.random((k, k)).astype(np.float32)
    out = map_coordinates(a, [v * k, u * k], order=3, mode="grid-wrap", prefilter=True)
    return np.clip(out, 0, 1)


def fbm(scales, weights, u=x, v=y):
    return sum(w * field(k, u, v) for k, w in zip(scales, weights)) / sum(weights)


def smooth(a, b, v):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# Slow geological changes, swirls and thin, irregular bands of sediment.
warp_x = (field(5) - 0.5) * 0.11 + (field(18) - 0.5) * 0.023
warp_y = (field(5) - 0.5) * 0.11 + (field(22) - 0.5) * 0.019
u, v = x + warp_x, y + warp_y
cloud = fbm([3, 7, 15, 36], [0.42, 0.30, 0.18, 0.10], u, v)
patch = fbm([18, 39, 84, 170], [0.4, 0.3, 0.2, 0.1], u, v)
grain = fbm([100, 200, 400, 512], [0.17, 0.27, 0.32, 0.24])
sediment = 0.5 + 0.5 * np.sin(2 * np.pi * (v * 13 + u * 2 + field(9) * 0.65 + field(25) * 0.10))

# Local erosion depressions (broad and tiny), chips, and discontinuous fissures.
# Periodic warped Voronoi edge field, not an obvious repeating brick pattern.
K = 11
sites = rng.uniform(0.16, 0.84, (K, K, 2)).astype(np.float32)
gx = (u + (field(90) - 0.5) * 0.009) * K
gy = (v + (field(90) - 0.5) * 0.009) * K
ix = np.floor(gx).astype(np.int32)
iy = np.floor(gy).astype(np.int32)
d1 = np.full((N, N), 100, dtype=np.float32)
d2 = d1.copy()
for j in (-1, 0, 1):
    for i in (-1, 0, 1):
        cx = ix + i
        cy = iy + j
        a = sites[cy % K, cx % K]
        dd = (gx - cx - a[:, :, 0]) ** 2 + (gy - cy - a[:, :, 1]) ** 2
        d2 = np.minimum(d2, np.maximum(d1, dd))
        d1 = np.minimum(d1, dd)
edge = np.sqrt(d2) - np.sqrt(d1)
fissure = (1 - smooth(0.009, 0.052, edge)) * smooth(0.51, 0.77, field(19))
pits = smooth(0.65, 0.93, field(138)) * smooth(0.38, 0.72, patch)
smallpits = smooth(0.67, 0.92, field(430))
chips = smooth(0.60, 0.85, field(46)) * smooth(0.40, 0.67, cloud)
lichen = smooth(0.58, 0.79, fbm([16, 44, 120], [0.50, 0.32, 0.18])) * smooth(0.28, 0.70, field(8))
lichen *= 0.65 + 0.35 * field(260)

# Warm gray sandstone albedo, with mineral stains, dark cavities, and lichens.
val = 0.68 + (cloud - 0.5) * 0.27 + (patch - 0.5) * 0.19 + (grain - 0.5) * 0.17 + (sediment - 0.5) * 0.033
val -= fissure * 0.095 + pits * 0.095 + smallpits * 0.035 + chips * 0.052
val = np.clip(val, 0.35, 0.86)
base = np.stack([val * 1.025, val * 0.985, val * 0.917], axis=-1)
mineral = (field(12) - 0.5) * 0.07
base += mineral[:, :, None] * np.array([1, 0.45, -0.30], np.float32)
lichen_color = np.stack([0.49 + 0.10 * patch, 0.51 + 0.10 * patch, 0.35 + 0.10 * patch], axis=-1)
base = base * (1 - lichen[:, :, None] * 0.68) + lichen_color * lichen[:, :, None] * 0.68

# Approximate physical height variation across a 1.3m tile, in metres.
h = (
    0.018 * (cloud - 0.5)
    + 0.007 * (patch - 0.5)
    + 0.0027 * (grain - 0.5)
    + 0.0015 * (sediment - 0.5)
    - 0.0028 * fissure
    - 0.0034 * pits
    - 0.0011 * smallpits
    - 0.005 * chips
)
h = gaussian_filter(h, 0.58, mode="wrap")
slope_x = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * N / 1.3
slope_y = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5 * N / 1.3
normal = np.stack([-slope_x, -slope_y, np.ones_like(h)], axis=-1)
normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
ao = np.clip(1 - 0.22 * fissure - 0.24 * pits - 0.16 * chips - 0.08 * smallpits, 0.45, 1)
packed = np.stack([normal[:, :, 0] * 0.5 + 0.5, normal[:, :, 1] * 0.5 + 0.5, ao], axis=-1)

out = Path(__file__).resolve().parents[1] / "public/textures/stone"
out.mkdir(parents=True, exist_ok=True)


def rgb(a):
    return Image.fromarray(np.rint(np.clip(a, 0, 1) * 255).astype(np.uint8), "RGB")


rgb(base).save(out / "weathered-stone.jpg", quality=94, subsampling=0, optimize=True)
rgb(packed).save(out / "weathered-stone-normal-ao.png", optimize=True)
# Material swatch using the actual normal and AO. Useful for offline inspection.
light = np.array([-0.44, -0.30, 0.846])
light /= np.linalg.norm(light)
illum = (0.56 + 0.62 * np.maximum(normal @ light, 0)) * ao
rgb(base * illum[:, :, None]).resize((768, 768), Image.Resampling.LANCZOS).save(
    "/tmp/verdant-stone-swatch.png"
)
print("Baked stone maps:", N, "x", N)
