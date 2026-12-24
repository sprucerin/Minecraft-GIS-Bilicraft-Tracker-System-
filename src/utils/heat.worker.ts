import { bakeHeatmap, type BakeHeatmapOptions } from "./heatmapBaker";
self.onmessage = ({
  data
}: {
  data: {
    xy: Float32Array;
    options: BakeHeatmapOptions;
  };
}) => {
  try {
    const out = bakeHeatmap(data.xy, data.options);
    if (!out) throw Error("无法创建热力图");
    const canvas = (out.canvas as OffscreenCanvas).transferToImageBitmap();
    self.postMessage({
      ...out,
      canvas
    }, {
      transfer: [canvas]
    });
  } catch (err) {
    self.postMessage({
      error: String(err)
    });
  }
};
