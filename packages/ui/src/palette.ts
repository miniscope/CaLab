/**
 * Okabe-Ito qualitative palette: colorblind-safe under deuteranopia, protanopia and
 * tritanopia. From Okabe & Ito (2008); popularized for scientific figures by Wong, "Points of
 * view: Color blindness", Nature Methods 8:441 (2011). CaLab's one definition of chart series
 * colour: every series and metric colour is drawn from it so no red/green pair ever
 * distinguishes two co-plotted series.
 *
 * Dependency-free (no Solid, no uPlot), so stores and workers import it from
 * `@calab/ui/palette` without pulling in UI code.
 */
export const OKABE_ITO = {
  black: '#000000',
  orange: '#e69f00',
  skyBlue: '#56b4e9',
  bluishGreen: '#009e73',
  yellow: '#f0e442',
  blue: '#0072b2',
  vermillion: '#d55e00',
  reddishPurple: '#cc79a7',
} as const;

/** The orange / purple diverging map (dependency-free), re-exported for stores and view models. */
export { ORANGE_PURPLE_LUT, orangePurpleRGB } from './chart/colormap.ts';

/** The viridis map as a CSS colour (dependency-free), for view models that colour by order. */
export { viridisCss } from './chart/colormap.ts';
