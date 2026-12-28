/**
 * Loads and validates site.json, the single manifest for all site content.
 * Anything wrong in it (typo'd key, bad URL, missing image) fails the build
 * with a message pointing at the exact field.
 */
import type { ImageMetadata } from 'astro';
import { z } from 'astro/zod';
import raw from '../site.json';
import { PAGE_TYPES, LINK_ICONS } from './theme';

// Every image under content/ can be referenced from the manifest by its path from the repo root.
const imageModules = import.meta.glob<{ default: ImageMetadata }>(
  '/content/**/*.{png,jpg,jpeg,webp,avif,gif,svg}',
  { eager: true }
);
const images = new Map(
  Object.entries(imageModules).map(([path, mod]) => [path.replace(/^\//, ''), mod.default])
);
// Videos (silent loops that play like GIFs) are copied as-is and referenced by URL.
const videoModules = import.meta.glob<string>('/content/**/*.{mp4,webm}', { eager: true, query: '?url', import: 'default' });
const videos = new Map(Object.entries(videoModules).map(([path, url]) => [path.replace(/^\//, ''), url]));
const normalizePath = (p: string) => p.trim().replace(/^\.?\//, '');

const url = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    let ok = false;
    try {
      ok = ['http:', 'https:', 'mailto:'].includes(new URL(value).protocol);
    } catch {}
    if (!ok) ctx.addIssue({ code: 'custom', message: `Must be a full https:// (or mailto:) URL, got "${value}"` });
  });

const image = z
  .string()
  .superRefine((value, ctx) => {
    if (!images.has(normalizePath(value))) {
      ctx.addIssue({
        code: 'custom',
        message: `Image not found: "${value}". Put it under content/ and use its path from the repo root, e.g. "content/projects/shot.png".`,
      });
    }
  })
  .transform((value) => images.get(normalizePath(value))!);

const linkIcon = z.enum(Object.keys(LINK_ICONS) as [keyof typeof LINK_ICONS, ...(keyof typeof LINK_ICONS)[]]);

const link = z.strictObject({
  label: z.string().min(1),
  url,
  icon: linkIcon.optional(),
});

// A bare string is shorthand for { src } / { url }. Normalizing first (instead of a union)
// keeps validation errors specific, e.g. "Image not found" rather than "Invalid input".
const shorthand = (key: string) => (v: unknown) => (typeof v === 'string' ? { [key]: v } : v);

// A screenshot is an image, or a video that plays silently on a loop.
const media = z
  .string()
  .superRefine((value, ctx) => {
    const key = normalizePath(value);
    if (!images.has(key) && !videos.has(key)) {
      ctx.addIssue({
        code: 'custom',
        message: `Image or video not found: "${value}". Put it under content/ and use its path from the repo root, e.g. "content/projects/shot.png".`,
      });
    }
  })
  .transform((value) => {
    const key = normalizePath(value);
    return images.has(key) ? { image: images.get(key)! } : { video: videos.get(key)! };
  });

const screenshot = z.preprocess(
  shorthand('src'),
  z.strictObject({ src: media, alt: z.string().optional() }).transform(({ src, alt }) => ({ ...src, alt }))
);

const repo = z.preprocess(shorthand('url'), z.strictObject({ url, label: z.string().min(1).optional() }));

const project = z.strictObject({
  name: z.string().min(1),
  // Blank lines separate paragraphs; a paragraph whose lines all start with "* " is a bullet list.
  // Inline, *word* is italic, **word** bold, and ***word*** both.
  description: z.string().optional(),
  // The year the project was started; shown on its card, which also notes when it predates Claude.
  year: z.number().int().min(1990).max(2100).optional(),
  screenshots: z.array(screenshot).max(3, 'At most 3 screenshots per project').default([]),
  github: z.array(repo).default([]),
  links: z.array(link.omit({ icon: true })).default([]),
});

// A tab on the Projects page, listing projects by name in the order shown. A project can sit in several tabs.
const section = z.strictObject({
  title: z.string().min(1),
  projects: z.array(z.string()).default([]),
});

const pageType = z.enum(Object.keys(PAGE_TYPES) as [keyof typeof PAGE_TYPES, ...(keyof typeof PAGE_TYPES)[]]);

const page = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/, 'Use lowercase letters, digits and dashes (it becomes the #link)'),
  type: pageType,
  title: z.string().min(1),
  subtitle: z.string().optional(),
});

const siteSchema = z
  .strictObject({
    name: z.string().min(1),
    // Shown in the browser tab, link previews, the Start menu header and the About heading; defaults to name.
    title: z.string().min(1).optional(),
    tagline: z.string().optional(),
    description: z.string().optional(),
    links: z.array(link).default([]),
    openOnLoad: z.string().nullable().optional(),
    pages: z.array(page).min(1, 'Add at least one page'),
    // The channel banner at /clankyard: the channel's name and the line under it.
    banner: z.strictObject({ title: z.string().min(1), subtitle: z.string().optional() }).optional(),
    projects: z.array(project).default([]),
    // Optional tabs for the Projects page; without them it lists every project.
    sections: z.array(section).optional(),
  })
  .superRefine((s, ctx) => {
    const ids = s.pages.map((p) => p.id);
    ids.forEach((id, i) => {
      if (ids.indexOf(id) !== i) ctx.addIssue({ code: 'custom', path: ['pages', i, 'id'], message: `Duplicate page id "${id}"` });
    });
    if (s.sections) {
      const names = s.projects.map((p) => p.name);
      names.forEach((name, i) => {
        if (names.indexOf(name) !== i) ctx.addIssue({ code: 'custom', path: ['projects', i, 'name'], message: `Duplicate project name "${name}"` });
      });
      const listed = new Set(s.sections.flatMap((t) => t.projects));
      s.sections.forEach((t, i) =>
        t.projects.forEach((name, j) => {
          if (!names.includes(name)) ctx.addIssue({ code: 'custom', path: ['sections', i, 'projects', j], message: `No project named "${name}"` });
        })
      );
      names.forEach((name, i) => {
        if (!listed.has(name)) ctx.addIssue({ code: 'custom', path: ['projects', i, 'name'], message: `"${name}" isn't in any section, so it would never show` });
      });
    }
    if (s.openOnLoad && !ids.includes(s.openOnLoad)) {
      ctx.addIssue({ code: 'custom', path: ['openOnLoad'], message: `"${s.openOnLoad}" is not a page id (${ids.join(', ')})` });
    }
  });

const result = siteSchema.safeParse(raw);
if (!result.success) {
  throw new Error(`site.json is invalid:\n${z.prettifyError(result.error)}`);
}

export const site = { ...result.data, title: result.data.title ?? result.data.name };
export type Site = typeof site;
export type Page = Site['pages'][number];
export type Project = Site['projects'][number];
export type Section = NonNullable<Site['sections']>[number];
