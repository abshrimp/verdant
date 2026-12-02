"""Bake seamless linear-RGB foam lace, fine pores and patch density at 256²."""

from pathlib import Path
import numpy as np
from PIL import Image

N = 256
rng = np.random.default_rng(180412)
y, x = np.mgrid[:N, :N].astype(np.float32) / N


def field(n, u=x, v=y):
    a = rng.random((n, n))
    gx, gy = u * n, v * n
    ix, iy = np.floor(gx).astype(int), np.floor(gy).astype(int)
    fx, fy = gx - ix, gy - iy
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    a0 = a[iy % n, ix % n] * (1 - fx) + a[iy % n, (ix + 1) % n] * fx
    a1 = a[(iy + 1) % n, ix % n] * (1 - fx) + a[(iy + 1) % n, (ix + 1) % n] * fx
    return a0 * (1 - fy) + a1 * fy


wx = (field(5) - 0.5) * 0.10 + (field(13) - 0.5) * 0.035
wy = (field(5) - 0.5) * 0.10 + (field(13) - 0.5) * 0.035


def cells(n, warp, width):
    gx, gy = (x + wx * warp) * n, (y + wy * warp) * n
    ix, iy = np.floor(gx).astype(int), np.floor(gy).astype(int)
    ux, uy = gx - ix, gy - iy
    sites = rng.uniform(0.07, 0.93, (n, n, 2))
    f1 = np.full((N, N), 100.0)
    f2 = f1.copy()
    for j in (-1, 0, 1):
        for i in (-1, 0, 1):
            a = sites[(iy + j) % n, (ix + i) % n]
            d = np.hypot(i + a[..., 0] - ux, j + a[..., 1] - uy)
            f2 = np.minimum(f2, np.maximum(f1, d))
            f1 = np.minimum(f1, d)
    # Vary thickness and break up the cell edges with another periodic field.
    return np.clip(1 - (f2 - f1) / width, 0, 1) ** 0.7


mass = 0.65 * field(4) + 0.24 * field(9) + 0.11 * field(21)
mass = np.clip((mass - 0.16) / 0.68, 0, 1)
coarse = cells(12, 1.0, 0.16 + 0.14 * field(17))
fine = cells(31, 0.72, 0.13 + 0.10 * field(29))
micro = cells(53, 0.32, 0.15)
# Larger froth islands feed into the fine membrane, leaving clear water between.
islands = np.clip((field(7) + 0.30 * field(19) - 0.63) * 2.2, 0, 1)
r = np.clip(0.12 + 0.58 * coarse + 0.17 * fine + 0.18 * islands, 0, 1)
g = np.clip(0.15 + 0.60 * fine + 0.23 * micro, 0, 1)
rgb = np.stack([r, g, mass], axis=-1)
out = Path(__file__).resolve().parents[1] / "public/textures/water/foam-lace.png"
Image.fromarray(np.round(rgb * 255).astype("uint8"), "RGB").save(out, optimize=True)
print(out)
