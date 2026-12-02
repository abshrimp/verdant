export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export class Vec3 {
  constructor(x = 0, y = 0, z = 0) {
    this.set(x, y, z);
  }
  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  copy(v) {
    return this.set(v.x, v.y, v.z);
  }
  clone() {
    return new Vec3(this.x, this.y, this.z);
  }
  add(v) {
    return this.set(this.x + v.x, this.y + v.y, this.z + v.z);
  }
  sub(v) {
    return this.set(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  addScaledVector(v, s) {
    return this.set(this.x + v.x * s, this.y + v.y * s, this.z + v.z * s);
  }
  multiplyScalar(s) {
    return this.set(this.x * s, this.y * s, this.z * s);
  }
  lengthSq() {
    return this.x * this.x + this.y * this.y + this.z * this.z;
  }
  length() {
    return Math.hypot(this.x, this.y, this.z);
  }
  normalize() {
    return this.multiplyScalar(1 / (this.length() || 1));
  }
  lerp(v, a) {
    return this.addScaledVector(v.clone().sub(this), a);
  }
  cross(v) {
    return this.set(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x);
  }
  dot(v) {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }
  rotateY(a) {
    let c = Math.cos(a),
      s = Math.sin(a);
    return this.set(this.x * c + this.z * s, this.y, this.z * c - this.x * s);
  }
  toArray() {
    return [this.x, this.y, this.z];
  }
}
export function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
export function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q,
    [a, b, c] = s,
    xx = x * x,
    yy = y * y,
    zz = z * z,
    xy = x * y,
    xz = x * z,
    yz = y * z,
    wx = w * x,
    wy = w * y,
    wz = w * z;
  return new Float32Array([
    (1 - 2 * (yy + zz)) * a,
    2 * (xy + wz) * a,
    2 * (xz - wy) * a,
    0,
    2 * (xy - wz) * b,
    (1 - 2 * (xx + zz)) * b,
    2 * (yz + wx) * b,
    0,
    2 * (xz + wy) * c,
    2 * (yz - wx) * c,
    (1 - 2 * (xx + yy)) * c,
    0,
    ...t,
    1
  ]);
}
export function transform(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]
  ];
}
export function unitQuat(q) {
  const n = Math.hypot(...q) || 1;
  return q.map(x => x / n);
}
export function quatBlend(a, b, t) {
  let sign = a.reduce((n, v, i) => n + v * b[i], 0) < 0 ? -1 : 1;
  return unitQuat(a.map((x, i) => x * (1 - t) + b[i] * t * sign));
}
export function perspectiveReverse(fovy, aspect, n = 0.1, f = 300000) {
  let y = 1 / Math.tan(fovy * 0.5);
  return new Float32Array([
    y / aspect,
    0,
    0,
    0,
    0,
    y,
    0,
    0,
    0,
    0,
    n / (f - n),
    -1,
    0,
    0,
    (n * f) / (f - n),
    0
  ]);
}
export class Camera {
  constructor() {
    this.position = new Vec3();
    this.forward = new Vec3(0, 0, -1);
    this.up = new Vec3(0, 1, 0);
    this.right = new Vec3(1, 0, 0);
    this.aspect = 1;
    this.fov = Math.PI / 3;
  }
  lookAt(target) {
    this.forward.copy(target).sub(this.position).normalize();
    this.right
      .copy(this.forward)
      .cross(new Vec3(0, 1, 0))
      .normalize();
    this.up.copy(this.right).cross(this.forward).normalize();
  }
  setAngles(yaw, pitch) {
    this.lookAt(
      this.position
        .clone()
        .add(new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)))
    );
  }
  matrix() {
    const p = this.position,
      r = this.right,
      u = this.up,
      b = this.forward.clone().multiplyScalar(-1);
    return mul(
      perspectiveReverse(this.fov, this.aspect),
      new Float32Array([
        r.x,
        u.x,
        b.x,
        0,
        r.y,
        u.y,
        b.y,
        0,
        r.z,
        u.z,
        b.z,
        0,
        -r.dot(p),
        -u.dot(p),
        -b.dot(p),
        1
      ])
    );
  }
}
