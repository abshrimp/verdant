#!/usr/bin/env python3
"""Original periodic galactic sky, inspired by wide-field astrophotography.
No photograph pixels or downloaded assets are used. Output is sRGB-like
encoded linear radiance, for sampling as rgba8unorm-srgb.
"""

from pathlib import Path
import numpy as np
from scipy.ndimage import map_coordinates
from PIL import Image

W, H = 4096, 2048
rng = np.random.default_rng(194201)
lon = (np.arange(W, dtype=np.float32) + 0.5) / W * 2 * np.pi - np.pi
lat = (0.5 - (np.arange(H, dtype=np.float32) + 0.5) / H) * np.pi
x = lon[None, :]
y = lat[:, None]


def noise(nx, ny):
    # Interpolate a truly periodic longitude field (three copies avoid
    # spline boundary artefacts). Pixel-centre coordinates agree with WGSL.
    a = rng.random((ny, nx), dtype=np.float32)
    a = np.tile(a, (1, 3))
    yy = np.broadcast_to(np.linspace(0, ny - 1, H, dtype=np.float32)[:, None], (H, W))
    xx = np.broadcast_to((nx + (np.arange(W, dtype=np.float32) + 0.5) * nx / W - 0.5)[None, :], (H, W))
    return np.clip(map_coordinates(a, [yy, xx], order=3, mode="nearest"), 0, 1).astype(np.float32)


n0 = noise(12, 7)
n1 = noise(28, 15)
n2 = noise(65, 34)
n3 = noise(151, 80)
n4 = noise(355, 184)
n5 = noise(750, 380)
f = 0.35 * n0 + 0.25 * n1 + 0.18 * n2 + 0.11 * n3 + 0.07 * n4 + 0.04 * n5
core = np.exp(-0.5 * (x / 0.63) ** 2)
# A broader, lumpy bulge and thinner asymmetric star-cloud lane.
center = 0.037 * np.sin(x * 2) + 0.025 * np.sin(x * 7 + 0.4)
width = 0.067 + 0.105 * core + 0.078 * (n0 - 0.2)
plane = np.exp(-0.5 * ((y - center) / width) ** 2)
halo = np.exp(-0.5 * ((y - center) / (0.15 + 0.15 * core)) ** 2)
# Forked Great Rift, interrupted by irregular absorbing dust clouds.
warp = 0.048 * np.sin(x * 3.7 + 0.2) + 0.055 * (n1 - 0.5) + 0.032 * (n2 - 0.5)
ridge1 = np.exp(-0.5 * ((y - warp) / (0.022 + 0.022 * core)) ** 2)
ridge2 = np.exp(-0.5 * ((y - warp - 0.078 * np.sin(x * 2.1 + 1.1) - 0.032) / (0.016 + 0.026 * core)) ** 2)
dustfield = 0.37 * n1 + 0.26 * n2 + 0.20 * n3 + 0.11 * n4 + 0.06 * n5
knots = np.clip((dustfield - 0.42) * 3.5, 0, 1)
extinction = np.clip(
    (ridge1 * (0.35 + 0.80 * n3) + ridge2 * (0.28 + 0.85 * n2) + knots * 0.82) * (0.68 + 0.32 * core), 0, 0.96
)
filaments = (0.14 + 0.86 * np.clip((f - 0.30) * 2.3, 0, 1)) * (0.38 + 1.20 * n3) * (0.70 + 0.65 * n4)
glow = plane * (0.031 + 0.235 * core) * filaments * (1 - extinction * 0.96)
outer = halo * (0.008 + 0.022 * core) * (0.35 + 0.65 * n1)
# Warm old stellar population, blue-white outer clouds and faint pink H-II regions.
warm = np.clip(0.24 + 0.72 * core + 0.30 * (n2 - 0.5), 0, 1)
color = np.zeros((H, W, 3), np.float32)
color[:, :, 0] = glow * (0.69 + 0.52 * warm) + outer * 0.52
color[:, :, 1] = glow * (0.83 + 0.06 * warm) + outer * 0.68
color[:, :, 2] = glow * (1.20 - 0.67 * warm) + outer * 1.02
nebula = (
    plane * np.maximum(0, n3 * 0.53 + n4 * 0.29 + n2 * 0.18 - 0.70) ** 1.8 * 2.4 * (1 - extinction * 0.70)
)
color += nebula[:, :, None] * np.array([0.75, 0.18, 0.38], np.float32)
# Only diffuse stellar light, nebulae and interstellar extinction; no baked
# point stars. Explicit stars are generated and projected in the GPU pass.
# The central bulge has multiple irregular, overlapping clouds and filaments.
veins = np.clip((n2 * 0.43 + n3 * 0.33 + n4 * 0.17 + n5 * 0.07 - 0.43) * 4.0, 0, 1)
color *= (1.0 - 0.42 * veins * plane)[:, :, None]
color *= (1.0 + 0.17 * (n4 - 0.5) + 0.07 * (n5 - 0.5))[:, :, None]
# Avoid a discontinuity where longitude is undefined at either pole.
pole = np.clip((np.abs(y) - 1.36) / 0.205, 0, 1)
color = color * (1 - pole[:, :, None]) + color.mean(axis=1, keepdims=True) * pole[:, :, None]
# IEC sRGB encoding for hardware linear sampling and mipmaps.
c = np.clip(color, 0, 1)
encoded = np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)
img = Image.fromarray(np.uint8(np.clip(encoded * 255 + 0.5, 0, 255)))
out = Path(__file__).resolve().parents[1] / "public/textures/sky/milky-way.png"
out.parent.mkdir(parents=True, exist_ok=True)
img.save(out, optimize=True)
print(out, img.size)
