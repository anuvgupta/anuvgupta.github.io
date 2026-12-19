export interface WallpaperControls {
  /** Hours 0..24, or null to follow the real clock. */
  setTime(hours: number | null): void;
  getTime(): number;
  /** Pixelation level: an index into PIXEL_LEVELS (0 is off). */
  setPixels(level: number): void;
  getPixels(): number;
}
export function startWallpaper(
  container: HTMLElement,
  options?: { onProgress?: (fraction: number) => void; isHidden?: () => boolean; pixels?: number }
): Promise<WallpaperControls>;
