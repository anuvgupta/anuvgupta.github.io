/**
 * Lays out the project cards as masonry: each card, in order, goes to the top of whichever column is shortest so
 * far, so the reading order runs across the columns and no column ends far above the others. The grid has 1px
 * rows, and each card spans as many rows as it is tall plus the gap below it; dense auto-placement then puts it
 * in the first column with room, which is the shortest one. Spans follow the cards' heights as screenshots load
 * and as the window is resized.
 */

const GAP = 14; // px below each card, matching the column gap

for (const grid of document.querySelectorAll<HTMLElement>('.project-grid')) {
  const cards = [...grid.querySelectorAll<HTMLElement>(':scope > .project')];
  const span = (card: HTMLElement, height: number) => {
    // A hidden tab's cards measure 0; leave them alone until they're shown.
    if (height > 0) card.style.gridRowEnd = `span ${Math.ceil(height) + GAP}`;
  };
  grid.classList.add('masonry');
  const watch = new ResizeObserver((entries) => {
    for (const e of entries) span(e.target as HTMLElement, e.borderBoxSize[0]?.blockSize ?? e.contentRect.height);
  });
  for (const card of cards) watch.observe(card, { box: 'border-box' });
}
