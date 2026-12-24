// Pixel centres, not whole blocks, define the grid. Splat a position into its
// four neighbouring centres, preserving the total number of samples.
// Source-over alpha is 1 - product(1 - opacity). In log-transmittance space
// this is a sum, so coincident samples require only one radial stamp.

export function density(points: Float32Array, left: number, top: number, sx: number, sz: number, width: number, height: number, radius: number, intensity: number) {
  // Very broad gradients can be sampled more sparsely before interpolation.
  // Keep the output dimensions and the radius in world coordinates unchanged.
  const step = Math.max(1, Math.floor(radius / 12));
  const r = radius / step,
    reach = Math.ceil(r),
    pad = reach + 1;
  const w = Math.ceil(width / step) + 2 * pad + 1,
    h = Math.ceil(height / step) + 2 * pad + 1;
  // Guard both ends of the accumulator for stamps just outside the image.
  // Shifting offsets once avoids a bounds check per kernel contribution.
  const guard = reach * (w + 1);
  const hit = new Float32Array(w * h),
    fog = new Float32Array(w * h + 2 * guard);
  let count = 0;
  for (let i = 0; i < points.length; i += 2) {
    const u = (points[i] - left) * sx,
      v = (points[i + 1] - top) * sz;
    if (u < -radius || v < -radius || u > width + radius || v > height + radius) continue;
    const px = u / step + pad - .5,
      pz = v / step + pad - .5;
    const x = Math.floor(px),
      z = Math.floor(pz);
    const fx = px - x,
      fz = pz - z,
      a = z * w + x;
    hit[a] += (1 - fx) * (1 - fz);
    hit[a + 1] += fx * (1 - fz);
    hit[a + w] += (1 - fx) * fz;
    hit[a + w + 1] += fx * fz;
    count++;
  }
  const opacity = Math.min(.9, .005 * Math.max(1, intensity));
  const offsets: number[] = [],
    weights: number[] = [];
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) {
    const t = Math.hypot(x, y) / r;
    if (t >= 1) continue;
    // Same 0, 35%, 70%, 100% stops as the original radial gradient.
    const a = t <= .35 ? 1 - .25 * t / .35 : t <= .7 ? .75 - .5 * (t - .35) / .35 : .25 * (1 - t) / .3;
    offsets.push(guard + y * w + x);
    weights.push(-Math.log1p(-a * opacity));
  }
  for (let i = 0; i < hit.length; i++) {
    const n = hit[i];
    if (!n) continue;
    for (let k = 0; k < offsets.length; k++) fog[i + offsets[k]] += n * weights[k];
  }
  return {
    count,
    alpha(x: number, y: number) {
      const u = (x + .5) / step + pad - .5,
        v = (y + .5) / step + pad - .5;
      const i = Math.floor(u),
        j = Math.floor(v),
        offset = guard + j * w + i;
      let value = fog[offset];
      if (step > 1) {
        const fx = u - i,
          fy = v - j;
        value = (value * (1 - fx) + fog[offset + 1] * fx) * (1 - fy) + (fog[offset + w] * (1 - fx) + fog[offset + w + 1] * fx) * fy;
      }
      return value <= 0 ? 0 : Math.round(-Math.expm1(-value) * 255);
    }
  };
}
