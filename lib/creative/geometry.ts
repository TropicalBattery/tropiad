export type RectBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export function rectsOverlap(a: RectBox, b: RectBox, pad = 0): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

export function rectInsideCanvas(
  r: RectBox,
  width: number,
  height: number,
  inset = 0
): boolean {
  return (
    r.x >= inset &&
    r.y >= inset &&
    r.x + r.w <= width - inset &&
    r.y + r.h <= height - inset
  );
}
