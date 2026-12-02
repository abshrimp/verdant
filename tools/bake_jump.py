#!/usr/bin/env python3
"""Preserve the existing ground clips verbatim; bake ACCAD jumps.
Usage: python tools/bake_jump.py /path/to/Female1_bvh.zip
NumPy and SciPy required offline only. Physics owns the world root trajectory.
"""

import sys, json, zipfile
import numpy as np
import retarget_accad as a
from scipy.spatial.transform import Rotation as R

# Flight and landing were segmented from the source root and toe trajectories.
# Jump: two-foot takeoff. Hop: single-foot takeoff while running.
SPECS = [
    ("jump", "land", "Female1_C20_RunToJumpToWalk", 39, 53, 66, 0.265),
    ("jumpMoving", "landMoving", "Female1_C19_RunToHopToWalk", 36, 46, 55, 0.160),
]


def shoe_floor(clip):
    # Evaluate the actual skinned shoe vertices, not ankle proxies.
    n = len(clip["times"])
    q = np.repeat(a.restq[None], n, axis=0)
    t = np.repeat(a.restt[None], n, axis=0)
    t[:, a.ids["hips"]] = np.array(clip["hips"]).reshape(-1, 3)
    for k, v in clip["rotations"].items():
        q[:, a.ids[k]] = np.array(v).reshape(-1, 4)
    gq, gp = a.fk(q, t)
    minimum = np.full(n, np.inf)
    for node in a.ns:
        if "mesh" not in node:
            continue
        for prim in a.j["meshes"][node["mesh"]]["primitives"]:
            if "Shoes" not in a.j["materials"][prim["material"]]["name"]:
                continue
            ids = np.unique(a.accessor(prim["indices"]))
            at = prim["attributes"]
            pos = a.accessor(at["POSITION"])[ids]
            weights = a.accessor(at["WEIGHTS_0"])[ids]
            joints = a.accessor(at["JOINTS_0"])[ids]
            skin = a.j["skins"][node["skin"]]
            ib = a.accessor(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
            result = np.zeros((n, len(ids)))
            for k in range(4):
                ji = joints[:, k]
                nodeids = np.array(skin["joints"])[ji]
                loc = np.einsum("vij,vj->vi", ib[ji, :, :], np.c_[pos, np.ones(len(pos))])[:, :3]
                yr = (
                    R.from_quat(gq[:, nodeids].reshape(-1, 4))
                    .as_matrix()
                    .reshape(n, len(ids), 3, 3)[:, :, 1, :]
                )
                result += weights[None, :, k] * (np.einsum("nvi,vi->nv", yr, loc) + gp[:, nodeids, 1])
            minimum = np.minimum(minimum, result.min(1) * a.scale + a.offset)
    return minimum


def build(z, spec):
    jkey, lkey, name, start, contact, end, arc = spec
    src = a.load(z, name)
    clip, sole = a.bake(src, start, end, False, True)
    h = np.array(clip["hips"]).reshape(-1, 3)
    # Keep the recorded arm timing, but reduce the very broad balance gestures
    # toward the relaxed idle stance. This is a modest stylistic correction,
    # not an independently captured game-specific jump.
    idle = json.loads((a.ROOT / "public/animations/locomotion.json").read_text())["clips"]["idle"][
        "rotations"
    ]
    for key, track in clip["rotations"].items():
        if not any(key.endswith(x) for x in ("Shoulder", "UpperArm", "LowerArm", "Hand")) or key not in idle:
            continue
        q = np.array(track).reshape(-1, 4)
        ref = np.array(idle[key][:4])
        ref = np.where((q @ ref)[:, None] < 0, -ref, ref)
        amount = 0.32 if jkey == "jumpMoving" else 0.18
        q = (1 - amount) * q + amount * ref
        q /= np.linalg.norm(q, axis=1, keepdims=True)
        clip["rotations"][key] = q.ravel().tolist()
    ground = shoe_floor(clip)
    cut = contact - start
    p = np.linspace(0, 1, cut + 1)
    # Remove source-space flight altitude; game physics supplies all of it.
    # Keep the capture's changing pose, lateral sway and relative pelvis motion.
    correction = np.zeros(len(h))
    correction[: cut + 1] = (1 - p) * ground[0] + p * ground[cut] + 4 * arc * p * (1 - p)
    # Landing retains the captured knee compression and recovery, aligning the
    # approximate shoe sole with the floor; no synthetic limb rotation or IK.
    correction[cut:] = ground[cut:]
    h[:, 1] -= correction / a.scale
    rotations = {k: np.array(v).reshape(-1, 4) for k, v in clip["rotations"].items()}

    def part(lo, hi):
        n = hi - lo + 1
        dt = src["dt"]
        duration = (n - 1) * dt
        return {
            "source": "ACCAD " + name + ".bvh",
            "sourceFrames": [start + lo, start + hi],
            "sourceFrameTime": dt,
            "duration": round(duration, 6),
            "times": (np.arange(n) * dt).round(6).tolist(),
            "hips": h[lo : hi + 1].round(7).ravel().tolist(),
            "rotations": {k: v[lo : hi + 1].round(7).ravel().tolist() for k, v in rotations.items()},
            "rootMotion": "in-place, world trajectory controlled by engine",
            "sourceFlightArcRemovedMeters": arc,
        }

    return {jkey: part(0, cut), lkey: part(cut, len(h) - 1)}


def main():
    out = json.loads((a.ROOT / "public/animations/locomotion.json").read_text())
    out["source"] = "Unmodified ground locomotion + ACCAD Female1 captured jump/hop and landing"
    out["airTiming"] = {
        "mode": "physics",
        "movingThreshold": 1.8,
        "takeoffBlendSeconds": 0.085,
        "landingBlendFraction": 0.45,
    }
    with zipfile.ZipFile(sys.argv[1]) as z:
        for s in SPECS:
            out["clips"].update(build(z, s))
    p = a.ROOT / "public/animations/hybrid.json"
    p.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(p)


if __name__ == "__main__":
    main()
