export type TimingInput = { field: "rate" | "seconds"; value: string };

// Keep the last edited field authoritative. Rounding only happens in the other input.
export function replayTiming(lengthMs: number, input: TimingInput) {
  const value = Number(input.value);
  const inverse = lengthMs / 1000 / value;
  if (!(value > 0 && inverse > 0 && Number.isFinite(value) && Number.isFinite(inverse))) return null;
  return input.field === "rate" ? {rate:value, seconds:inverse} : {rate:inverse, seconds:value};
}

export const showTiming = (n: number) => String(Number(n.toPrecision(9)));

// WebCodecs timestamps are in microseconds. Partition by absolute frame index
// to avoid accumulating errors at 24/30/60 fps, including a partial final frame.
export function videoClock(seconds: number, fps: number) {
  const duration = Math.round(seconds * 1e6);
  if (!Number.isSafeInteger(duration) || !Number.isInteger(fps) || fps < 1 || fps > 60)
    throw Error("视频时长或帧率超出范围");
  // A rounded boundary such as 1/24 s must not create a zero-length extra frame.
  const frames = Math.ceil((duration - .5) * fps / 1e6);
  if (frames < 2) throw Error("视频不足两帧，请增加回放时长或提高帧率");
  const at = (i: number) => i === frames ? duration : Math.round(i * 1e6 / fps);
  return {frames, frame(i: number) {
    const start = at(i);
    return {
      timestamp: start / 1e6, duration: (at(i + 1) - start) / 1e6,
      progress: i === frames - 1 ? 1 : start / duration
    };
  }};
}
