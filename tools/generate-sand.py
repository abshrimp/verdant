"""Tileable original packed sand material (R: grain/pebble tone, GB: height slopes, opaque alpha)."""

from pathlib import Path
import numpy as np
from scipy.ndimage import gaussian_filter, zoom
from PIL import Image

N = 512
rng = np.random.default_rng(119)
y, x = np.mgrid[:N, :N] / N


def field(s):
    a = gaussian_filter(rng.normal(size=(N, N)), s, mode="wrap")
    return a / max(a.std(), 1e-9)


warp = field(18)
phase = 2 * np.pi * (5 * x + 11 * y + 0.075 * warp + 0.045 * np.sin(2 * np.pi * (2 * x - y)))
ripples = (0.5 + 0.5 * np.cos(phase)) ** 3
fine = field(0.65)
medium = field(3.2)
macro = field(24)
pebbles = np.zeros((N, N))
stones = np.zeros_like(pebbles)
for _ in range(190):
    cx, cy = rng.random(2)
    r = rng.uniform(0.003, 0.014)
    angle = rng.uniform(0, 2 * np.pi)
    dx = (x - cx + 0.5) % 1 - 0.5
    dy = (y - cy + 0.5) % 1 - 0.5
    u = dx * np.cos(angle) + dy * np.sin(angle)
    v = dy * np.cos(angle) - dx * np.sin(angle)
    rr = (u / r) ** 2 + (v / (r * rng.uniform(0.52, 0.95))) ** 2
    cap = np.maximum(0, 1 - rr) ** 0.75
    pebbles = np.maximum(pebbles, cap * rng.uniform(0.6, 1))
    stones = np.maximum(stones, np.clip((1 - rr) * 7, 0, 1) * rng.uniform(0.45, 1))
height = 0.16 * ripples + 0.045 * fine + 0.035 * medium + 0.55 * pebbles
sx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
sy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
tone = 0.54 + 0.10 * fine + 0.055 * medium + 0.05 * macro + 0.05 * ripples
tone = tone * (1 - stones * 0.85) + 0.12 * stones * 0.85
packed = np.stack([tone, 0.5 + sx * 2.3, 0.5 + sy * 2.3, np.ones_like(tone)], axis=2)
out = Path(__file__).resolve().parents[1] / "public/textures/sand/sand-packed.png"
out.parent.mkdir(parents=True, exist_ok=True)
Image.fromarray(np.uint8(np.clip(packed, 0, 1) * 255 + 0.5), "RGBA").save(out)
