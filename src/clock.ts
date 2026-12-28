/**
 * The desktop's clock: the real one, unless the page locks it to an hour of the day (Desktop.astro's
 * clockHour, in the html element's data-clock-hour). Then every reader gets today at that time.
 */
export function now() {
  const d = new Date();
  const locked = Number(document.documentElement.dataset.clockHour);
  if (document.documentElement.dataset.clockHour && Number.isFinite(locked)) {
    d.setHours(Math.floor(locked), Math.round((locked % 1) * 60), 0, 0);
  }
  return d;
}
