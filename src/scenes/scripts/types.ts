export type CustomCanvasDrawFn = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  simTimeSec: number,
  params: Record<string, unknown>,
) => void;
