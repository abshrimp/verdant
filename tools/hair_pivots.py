"""Let whole hair strands swing, not only their tips (used by optimize-avatar.py).

In the VRoid sample avatar each hair strand's spring chain starts halfway down
the strand, and everything above that point is skinned rigidly to the head.
Only the lower half can move, so the hair looks like it only swings at the ends.

For every hair chain this adds a pivot joint at the top of the strand (on the
line of the chain, where the strand meets the scalp) and makes it the new root
of the spring chain, so the whole strand can swing about the scalp. Head weight
in the upper strand is handed over to the pivot gradually: none at the scalp
(the hair stays attached), most of it towards the old chain root. New nodes are
appended, so every existing node, joint and humanoid index stays the same.
"""

import struct
import numpy as np

# Share of the head weight handed to the pivot near the old chain root.
HANDOVER = 0.9
# Handover ramps from the scalp (0) to the old chain root (1) over this range.
RAMP = (0.1, 0.75)


def _accessor(gltf, blobs, index):
    a = gltf["accessors"][index]
    dtype = {5123: np.uint16, 5125: np.uint32, 5126: np.float32, 5121: np.uint8}[a["componentType"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
    view = gltf["bufferViews"][a["bufferView"]]
    assert not view.get("byteStride"), "interleaved accessors are not supported"
    start = a.get("byteOffset", 0)
    arr = np.frombuffer(blobs[a["bufferView"]], dtype, a["count"] * width, start).reshape(a["count"], width)
    return arr.copy(), a["bufferView"], start


def _write(blobs, view, start, arr):
    b = bytearray(blobs[view])
    raw = arr.tobytes()
    b[start : start + len(raw)] = raw
    blobs[view] = bytes(b)


def _quat_matrix(q):
    x, y, z, w = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def add_hair_pivots(gltf, blobs):
    nodes = gltf["nodes"]
    parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}

    def local(i):
        n = nodes[i]
        m = np.eye(4)
        m[:3, :3] = _quat_matrix(n.get("rotation", [0, 0, 0, 1])) * np.array(n.get("scale", [1, 1, 1]))
        m[:3, 3] = n.get("translation", [0, 0, 0])
        return m

    def world(i):
        m = np.eye(4)
        chain = []
        while i is not None:
            chain.append(i)
            i = parent.get(i)
        for k in reversed(chain):
            m = m @ local(k)
        return m

    groups = gltf["extensions"]["VRM"]["secondaryAnimation"]["boneGroups"]
    hair_groups = [g for g in groups if not g.get("comment")]
    root_of = {}
    for g in hair_groups:
        for r in g["bones"]:
            stack = [r]
            while stack:
                k = stack.pop()
                root_of[k] = r
                stack += nodes[k].get("children", [])

    mesh_index = next(i for i, m in enumerate(gltf["meshes"]) if m.get("name", "").startswith("Hair"))
    mesh = gltf["meshes"][mesh_index]
    skin_index = next(n["skin"] for n in nodes if n.get("mesh") == mesh_index)
    skin = gltf["skins"][skin_index]
    joints_list = skin["joints"]
    head = next(h["node"] for h in gltf["extensions"]["VRM"]["humanoid"]["humanBones"] if h["bone"] == "head")
    head_slot = joints_list.index(head)

    attrs = mesh["primitives"][0]["attributes"]
    assert all(p["attributes"]["JOINTS_0"] == attrs["JOINTS_0"] for p in mesh["primitives"])
    pos, _, _ = _accessor(gltf, blobs, attrs["POSITION"])
    J, jv, js = _accessor(gltf, blobs, attrs["JOINTS_0"])
    W, wv, ws = _accessor(gltf, blobs, attrs["WEIGHTS_0"])
    root_slot = {s: root_of[n] for s, n in enumerate(joints_list) if n in root_of}

    # Strand root per primitive: the chain root carrying most of its spring weight.
    prim_verts = []
    for p in mesh["primitives"]:
        idx, _, _ = _accessor(gltf, blobs, p["indices"])
        verts = np.unique(idx.ravel())
        total = {}
        for s, r in root_slot.items():
            total[r] = total.get(r, 0.0) + float(W[verts][J[verts] == s].sum())
        if total and max(total.values()) > 1e-3:
            prim_verts.append((max(total, key=total.get), verts))

    head_world = world(head)
    axes = {}
    for r, verts in prim_verts:
        if r in axes:
            axes[r]["verts"].append(verts)
            continue
        end = r
        while nodes[end].get("children"):
            end = nodes[end]["children"][0]
        rp, ep = world(r)[:3, 3], world(end)[:3, 3]
        length = np.linalg.norm(ep - rp)
        axes[r] = {"rp": rp, "dir": (ep - rp) / length, "len": length, "verts": [verts]}

    pivots = {}
    for r, a in axes.items():
        verts = np.unique(np.concatenate(a["verts"]))
        t = (pos[verts] - a["rp"]) @ a["dir"] / a["len"]
        a["top"] = float(t.min())
        scalp = a["rp"] + a["dir"] * a["top"] * a["len"]
        inv_head = np.linalg.inv(head_world)
        pivot_local = (inv_head @ np.append(scalp, 1))[:3]
        root_local = inv_head[:3, :3] @ (a["rp"] - scalp)
        k = len(nodes)
        nodes.append(
            {
                "name": "HairPivot_" + nodes[r]["name"],
                "translation": [float(v) for v in pivot_local],
                "children": [r],
            }
        )
        nodes[r]["translation"] = [float(v) for v in root_local]
        nodes[head]["children"] = [k if c == r else c for c in nodes[head]["children"]]
        parent[r] = k
        parent[k] = head
        pivots[r] = k
    for g in hair_groups:
        g["bones"] = [pivots.get(b, b) for b in g["bones"]]

    # Skin: the pivots become joints of the hair skin (inverse bind = inverse rest).
    ibm, _, _ = _accessor(gltf, blobs, skin["inverseBindMatrices"])
    extra = []
    for r, k in pivots.items():
        joints_list.append(k)
        extra.append(np.linalg.inv(world(k)).T.reshape(16))
    ibm = np.concatenate([ibm, np.array(extra, np.float32)]).astype(np.float32)
    blobs.append(ibm.tobytes())
    gltf["bufferViews"].append({"buffer": 0, "byteOffset": 0, "byteLength": len(blobs[-1])})
    gltf["accessors"].append(
        {"bufferView": len(gltf["bufferViews"]) - 1, "componentType": 5126, "count": len(ibm), "type": "MAT4"}
    )
    skin["inverseBindMatrices"] = len(gltf["accessors"]) - 1

    # Weights: hand head weight in the upper strand over to the strand's pivot.
    done = set()
    moved = 0
    for r, verts in prim_verts:
        a, slot = axes[r], joints_list.index(pivots[r])
        lo, hi = RAMP
        for v in verts:
            if v in done:
                continue
            done.add(v)
            hs = np.where((J[v] == head_slot) & (W[v] > 0))[0]
            if not len(hs):
                continue
            t = float((pos[v] - a["rp"]) @ a["dir"] / a["len"])
            u = min(1.0, max(0.0, (t - a["top"]) / -a["top"]))
            x = min(1.0, max(0.0, (u - lo) / (hi - lo)))
            share = HANDOVER * x * x * (3 - 2 * x) * W[v, hs[0]]
            free = np.where(W[v] <= 0)[0]
            if share < 1e-4 or not len(free):
                continue
            J[v, free[0]] = slot
            W[v, free[0]] = share
            W[v, hs[0]] -= share
            moved += 1
    _write(blobs, jv, js, J.astype(np.uint16))
    _write(blobs, wv, ws, W.astype(np.float32))
    return {"pivots": len(pivots), "vertices": moved}
