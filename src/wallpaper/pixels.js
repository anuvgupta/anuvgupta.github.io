// The pixelation levels, on their own (nothing here touches the browser) so
// the options widget can list them at build time.
//
// Pixelation: the frame is rendered at twice the pixel grid, box-filtered
// down to it (PixelatePass) and scaled up with nearest-neighbour sampling,
// so the pixels are real, filtered rather than sampled, and the whole post
// chain (atmosphere, bloom) stays consistent. `px` is the size of one
// wallpaper pixel in CSS pixels; 0 means the normal resolution.
export const PIXEL_LEVELS = [
  { name: 'Off', px: 0 },
  { name: 'Mild', px: 3 },
  { name: 'Strong', px: 6 },
];
