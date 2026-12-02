"""Synthesise VERDANT's combat effects (CC0).

Usage: python tools/make-sfx.py <superpowers-asset-packs checkout> public/audio/sfx
Needs numpy, scipy and ffmpeg (libmp3lame). Recorded layers come from the CC0
Superpowers asset packs (https://github.com/sparklinlabs/superpowers-asset-packs).
"""

import subprocess, sys, os
import numpy as np
from scipy.signal import butter, sosfilt

SR = 44100
rng = np.random.default_rng(1234)
SRC, OUT = sys.argv[1], sys.argv[2]


def t_axis(d):
    return np.arange(int(SR * d)) / SR


def bp(x, lo, hi, order=4):
    sos = butter(order, [lo, min(hi, SR / 2 - 100)], btype="band", fs=SR, output="sos")
    return sosfilt(sos, x)


def lp(x, f, order=4):
    return sosfilt(butter(order, f, btype="low", fs=SR, output="sos"), x)


def hp(x, f, order=4):
    return sosfilt(butter(order, f, btype="high", fs=SR, output="sos"), x)


def env(d, attack=0.002, decay=20.0):
    t = t_axis(d)
    return (1 - np.exp(-t / max(attack, 1e-4))) * np.exp(-t * decay)


def noise(d):
    return rng.standard_normal(int(SR * d))


def pad(x, n):
    return np.pad(x, (0, max(0, n - len(x))))


def mix(*parts):
    n = max(len(p) for p, _ in parts)
    out = np.zeros(n)
    for p, at in parts:
        i = int(at * SR)
        seg = p[: max(0, n - i)]
        out[i : i + len(seg)] += seg
    return out


def load(path, rate=1.0):
    raw = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            os.path.join(SRC, path),
            "-af",
            f"asetrate={int(44100 * rate)},aresample=44100",
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)


def softclip(x, drive=2.0):
    return np.tanh(x * drive) / np.tanh(drive)


def sweep(f0, f1, d, k=8.0):
    t = t_axis(d)
    f = f1 + (f0 - f1) * np.exp(-k * t)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


def save(name, x, loud=-16):
    x = x / (np.max(np.abs(x)) + 1e-9) * 0.9
    nz = np.nonzero(np.abs(x) > 1e-3)[0]
    if len(nz):
        x = x[: nz[-1] + int(0.01 * SR)]
    p = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "f32le",
            "-ar",
            str(SR),
            "-ac",
            "1",
            "-i",
            "-",
            "-af",
            f"loudnorm=I={loud}:TP=-1.0",
            "-ar",
            "44100",
            "-ac",
            "1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "112k",
            os.path.join(OUT, name + ".mp3"),
        ],
        input=x.astype(np.float32).tobytes(),
    )
    assert p.returncode == 0, name


# Combat --------------------------------------------------------------------
# The sword swings are the woosh sources above, converted as they are (see
# credits/audio.md); they are not generated here.
mon = [
    load("medieval-fantasy/sounds/monster-1.wav", 0.72),
    load("medieval-fantasy/sounds/monster-2.wav", 0.62),
]
for i, m in enumerate(mon):  # roar: pitched-down growl, saturated, doubled, with rumble and echo
    m2 = np.interp(np.arange(0, len(m), 0.85), np.arange(len(m)), m)
    growl = softclip(mix((m, 0), (m2 * 0.7, 0.03)), 2.2)
    rumble = lp(noise(len(growl) / SR + 0.4), 120) * env(len(growl) / SR + 0.4, 0.05, 4) * 0.8
    dry = mix((growl, 0), (rumble, 0))
    echo = mix((dry, 0), (dry * 0.35, 0.11), (dry * 0.18, 0.23))
    save(f"roar-{i + 1}", echo, -13)
boom = load("top-down-shooter/sounds/explosion-1.wav", 0.62)
sub = softclip(sweep(110, 34, 0.8, 6) * env(0.8, 0.003, 4.5), 2.5)
debris = [
    (hp(noise(0.03), 1500) * env(0.03, 0.001, 120) * (0.2 + 0.3 * rng.random()), 0.06 + 0.45 * rng.random())
    for _ in range(14)
]
crunch = bp(noise(0.5), 250, 2200) * env(0.5, 0.004, 9) * 0.7
save("slam", mix((sub * 0.55, 0), (lp(boom, 3500) * 1.4, 0), (crunch, 0), *debris), -11)
t = t_axis(0.55)
warn = (
    (
        np.sign(np.sin(2 * np.pi * np.cumsum(500 + 900 * np.clip(t / 0.35, 0, 1) ** 1.3) / SR)) * 0.25
        + sweep(700, 1500, 0.55, 4) * 0.5
    )
    * (0.6 + 0.4 * np.sin(2 * np.pi * 22 * t))
    * env(0.55, 0.01, 4)
)
shimmer = sum(a * np.sin(2 * np.pi * f * t) for a, f in [(0.2, 2637), (0.15, 3951), (0.1, 5274)]) * env(
    0.55, 0.05, 7
)
save(
    "alert", mix((lp(warn, 5000), 0), (shimmer, 0.04), (lp(noise(0.08), 300) * env(0.08, 0.001, 40), 0)), -16
)
imp = load("western-fps-2d/sounds/impact-2.ogg", 0.85)
crack = hp(noise(0.09), 2000) * env(0.09, 0.0005, 55)
thump = softclip(sweep(160, 55, 0.3, 18) * env(0.3, 0.002, 14), 2.5)
save(
    "hurt",
    mix(
        (thump * 0.45, 0),
        (crack * 1.1, 0),
        (pad(imp, 1) * 1.1, 0),
        (bp(noise(0.15), 400, 2500) * env(0.15, 0.002, 25) * 0.6, 0),
    ),
    -12,
)
pu = load("ninja-adventure/sounds/power-up.ogg")
notes = [523.25, 659.25, 783.99, 1046.5, 1318.5]
arp = mix(
    *[
        (
            (np.sin(2 * np.pi * f * t_axis(0.5)) + 0.3 * np.sin(4 * np.pi * f * t_axis(0.5)))
            * env(0.5, 0.004, 7)
            * 0.35,
            0.06 * k,
        )
        for k, f in enumerate(notes)
    ]
)
save("levelup", mix((pu * 0.7, 0), (arp, 0.02), (arp * 0.3, 0.18)), -13)
print("done")


# Sword hits ---------------------------------------------------------------
# A hit should read as "the blade connected": a hard transient, a punchy body
# thump that drops in pitch, a mid "smack", a short cutting hiss, and the CC0
# hit recordings for texture. Short and dry so rapid combos stay readable.
hr = np.random.default_rng(2026)


def hnoise(d):
    return hr.standard_normal(int(SR * d))


def sword_hit(rec, heavy=False):
    d = 0.42 if heavy else 0.26
    # Laptop and phone speakers barely play below ~150 Hz, so the punch sits in
    # the low mids and the "connect" in a bright smack and crack.
    click = hp(hnoise(0.006), 2000) * env(0.006, 0.0002, 600) * 1.6
    thump = softclip(
        sweep(280 if heavy else 340, 85 if heavy else 120, d, 30 if heavy else 42)
        * env(d, 0.0015, 16 if heavy else 26),
        3.0,
    ) * (0.9 if heavy else 0.7)
    smack = bp(hnoise(0.08), 900, 4200) * env(0.08, 0.0004, 48) * 2.1
    crack = softclip(np.sign(np.sin(2 * np.pi * 1150 * t_axis(0.025))) * env(0.025, 0.0003, 160), 1.5) * 0.35
    cut = hp(hnoise(0.13), 3500) * env(0.13, 0.003, 28) * 0.55
    layers = [(click, 0), (thump, 0), (smack, 0.0005), (crack, 0.001), (cut, 0.003), (lp(rec, 7000) * 0.8, 0)]
    if heavy:
        impact = lp(load("western-fps-2d/sounds/impact-1.ogg", 0.85), 6000)
        boom = lp(load("top-down-shooter/sounds/explosion-1.wav", 0.75), 1800)
        n = min(len(boom), int(SR * 0.35))
        boom = boom[:n] * env(n / SR, 0.002, 10)[:n]
        layers += [(impact * 1.0, 0), (boom * 0.3, 0.006)]
    return softclip(mix(*layers), 1.7)


hits = [load("prehistoric-platformer/sound/hit-1.wav"), load("prehistoric-platformer/sound/hit-2.wav")]
save("hit-1", sword_hit(hits[0]), -13)
save("hit-2", sword_hit(hits[1]), -13)
save("hit-heavy", sword_hit(hits[0], heavy=True), -11)
