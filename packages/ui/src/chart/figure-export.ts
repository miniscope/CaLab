/**
 * A figure on the page as a file: an SVG figure as standalone SVG markup (computed styles inlined,
 * so it renders the same outside the page and keeps the theme it was drawn in), or either an SVG
 * or a canvas figure as a PNG.
 */

/** Style properties copied onto every element of an exported SVG. */
const STYLE_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'text-anchor',
  'dominant-baseline',
  'visibility',
] as const;

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The figure as standalone SVG markup: a copy with every element's computed style written into
 * its `style` attribute (CSS variables resolved), the namespace set, and `width`/`height` set to
 * the drawn size in px (so an image of it has a size). The page's element is not changed.
 */
export function svgMarkup(svg: SVGSVGElement): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const src = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const dst = [copy, ...Array.from(copy.querySelectorAll('*'))];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const style = STYLE_PROPS.map((p) => [p, cs.getPropertyValue(p)] as const)
      .filter(([, v]) => v !== '')
      .map(([p, v]) => `${p}:${v}`)
      .join(';');
    if (style) (dst[i] as Element).setAttribute('style', style);
  });
  const { width, height } = svgSize(svg);
  copy.setAttribute('xmlns', SVG_NS);
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  return new XMLSerializer().serializeToString(copy);
}

/** The drawn size of an SVG in px: its box, else its `viewBox`, else 300 × 150. */
export function svgSize(svg: SVGSVGElement): { width: number; height: number } {
  const box = svg.getBoundingClientRect();
  if (box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) return { width: vb.width, height: vb.height };
  return { width: 300, height: 150 };
}

/**
 * A canvas as a PNG blob. With `scale`, the canvas is drawn at `scale` times its drawn size on the
 * page (its CSS box), without smoothing, so a canvas holding one pixel per data value (a heat map)
 * exports at the size it is seen; without, its own pixels.
 */
export function canvasPng(canvas: HTMLCanvasElement, scale?: number): Promise<Blob> {
  if (scale !== undefined) {
    const w = Math.round((canvas.clientWidth || canvas.width) * scale);
    const h = Math.round((canvas.clientHeight || canvas.height) * scale);
    const big = document.createElement('canvas');
    big.width = Math.max(1, w);
    big.height = Math.max(1, h);
    const ctx = big.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(canvas, 0, 0, big.width, big.height);
      return canvasPng(big);
    }
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('The figure could not be drawn as PNG.'))),
      'image/png',
    ),
  );
}

/**
 * An SVG figure as a PNG blob at `scale` times its drawn size (2 by default: sharp on a slide),
 * on the page's background colour so the figure reads the same as on screen.
 */
export async function svgPng(svg: SVGSVGElement, scale = 2, background?: string): Promise<Blob> {
  const { width, height } = svgSize(svg);
  const url = URL.createObjectURL(new Blob([svgMarkup(svg)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('The figure could not be drawn as PNG.'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The figure could not be drawn as PNG.');
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await canvasPng(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}
