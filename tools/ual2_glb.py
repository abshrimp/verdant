import json, struct, numpy as np
from scipy.spatial.transform import Rotation as R, Slerp


class GLB:
    def __init__(s, path):
        b = open(path, "rb").read()
        n = struct.unpack_from("<I", b, 12)[0]
        s.j = json.loads(b[20 : 20 + n])
        m = struct.unpack_from("<I", b, 20 + n)[0]
        s.bin = b[28 + n : 28 + n + m]
        s.nodes = s.j["nodes"]
        s.parents = {c: i for i, x in enumerate(s.nodes) for c in x.get("children", [])}
        s.q = np.array([x.get("rotation", [0, 0, 0, 1]) for x in s.nodes], float)
        s.t = np.array([x.get("translation", [0, 0, 0]) for x in s.nodes], float)
        s.sc = np.array([x.get("scale", [1, 1, 1]) for x in s.nodes], float)
        s.idx = {x.get("name"): i for i, x in enumerate(s.nodes)}

    def acc(s, i):
        a = s.j["accessors"][i]
        v = s.j["bufferViews"][a["bufferView"]]
        k = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[a["type"]]
        dt = {5126: "<f4", 5123: "<u2", 5125: "<u4", 5121: "u1"}[a["componentType"]]
        sz = np.dtype(dt).itemsize
        return np.ndarray(
            (a["count"], k),
            dtype=dt,
            buffer=s.bin,
            offset=v.get("byteOffset", 0) + a.get("byteOffset", 0),
            strides=(v.get("byteStride", k * sz), sz),
        ).astype(float)

    def anim(s, name, fps=30):
        a = next(x for x in s.j["animations"] if x["name"] == name)
        dur = max(s.acc(sm["input"])[-1, 0] for sm in a["samplers"])
        times = np.linspace(0, dur, int(round(dur * fps)) + 1)
        N = len(times)
        q = np.repeat(s.q[None], N, 0)
        t = np.repeat(s.t[None], N, 0)
        for ch in a["channels"]:
            k = ch["target"]["node"]
            p = ch["target"]["path"]
            sm = a["samplers"][ch["sampler"]]
            x = s.acc(sm["input"])[:, 0]
            y = s.acc(sm["output"])
            qq = np.clip(times, x[0], x[-1])
            if p == "rotation":
                q[:, k] = Slerp(x, R.from_quat(y))(qq).as_quat() if len(x) > 1 else np.repeat(y[:1], N, 0)
            elif p == "translation":
                t[:, k] = np.stack([np.interp(qq, x, y[:, d]) for d in range(3)], 1)
        return times, q, t

    def fk(s, q, t):
        N = q.shape[0]
        gq = np.zeros_like(q)
        gp = np.zeros_like(t)
        done = set()

        def g(i):
            if i in done:
                return
            if i in s.parents:
                k = s.parents[i]
                g(k)
                pr = R.from_quat(gq[:, k])
                gq[:, i] = (pr * R.from_quat(q[:, i])).as_quat()
                gp[:, i] = gp[:, k] + pr.apply(t[:, i] * s.sc[k])
            else:
                gq[:, i] = q[:, i]
                gp[:, i] = t[:, i]
            done.add(i)

        for i in range(q.shape[1]):
            g(i)
        return gq, gp
