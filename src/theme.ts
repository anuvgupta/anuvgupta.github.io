/** Theme-level mappings: which page types exist and which icon each page type and link uses. */

// fit: the window sizes itself to its content instead of filling most of the desktop.
// address: the window shows an Explorer-style address bar.
// maximize: the window can be maximized (a small dialog just looks empty filling the screen).
// starfield: the window's content sits over an animated pixel-art night sky.
export const PAGE_TYPES = {
  projects: { icon: '/img/icons/projects.svg', fit: false, address: true, maximize: true, starfield: true },
  resume: { icon: '/img/icons/resume.svg', fit: true, address: false, maximize: true, starfield: false },
  about: { icon: '/img/icons/about.svg', fit: true, address: false, maximize: false, starfield: false },
  banner: { icon: '/img/icons/banner.svg', fit: false, address: false, maximize: false, starfield: false },
} as const;

/** The middle of a 16:9 channel banner that YouTube shows on every device (1546 x 423 of 2560 x 1440), as shares of it. */
const BANNER_SAFE = { width: 1546 / 2560, height: 423 / 1440 };

/**
 * The banner window inside that area: its size as a share of it, and where it sits in the room left over
 * (0 is the left or top edge, 1 the right or bottom), a little right of and above the middle.
 */
const BANNER_WINDOW = { width: 0.58, height: 0.9, x: 0.72, y: 0.35 };

/** Where that puts the banner window on a 16:9 page, as shares of the page's width and height. */
export const BANNER_RECT = {
  left: (1 - BANNER_SAFE.width) / 2 + BANNER_SAFE.width * (1 - BANNER_WINDOW.width) * BANNER_WINDOW.x,
  top: (1 - BANNER_SAFE.height) / 2 + BANNER_SAFE.height * (1 - BANNER_WINDOW.height) * BANNER_WINDOW.y,
  width: BANNER_SAFE.width * BANNER_WINDOW.width,
  height: BANNER_SAFE.height * BANNER_WINDOW.height,
};

export const LINK_ICONS = {
  github: '/img/icons/github.svg',
  linkedin: '/img/icons/linkedin.svg',
  link: '/img/icons/link.svg',
} as const;

/** The UI is Windows XP from DAY_START to DAY_END (hours, local time) and Windows 98 the rest of the night. */
export const UI_DAY_START = 6;
export const UI_DAY_END = 19;

/** Projects started before this year were made "B.C. (Before Claude)", and their cards say so. */
export const CLAUDE_ERA_START = 2024;

/** The user picture in the Start menu header and on the About page. */
export const USER_PICTURE = '/img/icons/terminal.svg';

export function repoName(url: string) {
  try {
    const u = new URL(url);
    return u.pathname.replace(/^\/+|\/+$/g, '') || u.hostname;
  } catch {
    return url;
  }
}
