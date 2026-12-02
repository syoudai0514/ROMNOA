import { smartFlashGallery, smartFlashPosition } from "./smartflash-gallery.js";
import { encountSocial } from "./encount-social.js";
import { mdprSocial } from "./mdpr-social.js";
import { realSoundGallery, realSoundImageKey } from "./realsound-gallery.js";
import { crankSocial } from "./crank-social.js";
import { voisGallery } from "./vois-gallery.js";
import { dailyGallery } from "./daily-gallery.js";
import { nikkansportsGallery } from "./nikkansports-gallery.js";
import { declaredGallery } from "./declared-gallery.js";
import { oriconGallery, oriconPhotoTarget } from "./oricon-gallery.js";
import { entameGallery, entamePhotoKey } from "./entame-gallery.js";
import { mdprGallery } from "./mdpr-gallery.js";
import { bunshunGallery } from "./bunshun-gallery.js";
import { collectLinkedPhotos } from "./linked-photo-parser.js";
import { siblingGallery } from "./sibling-gallery.js";
import { largestOnPage, pageImageUrls, thumbnailGallery } from "./photo-source.js";
import { sliderGallery } from "./slider-gallery.js";
import { verticalGallery } from "./vertical-gallery.js";
import { fetchPublicPhoto } from "./public-photo-fetch.js";
import { getCache } from "@vercel/functions";
import { Parser } from "htmlparser2";
import { z } from "zod";
import { yahooArticleUrl, yahooImageUrl } from "../src/lib/yahoo-model.js";
import { rankPhotoLinks } from "../src/lib/photo-link-classifier.js";
import {
  photoFeatureTarget,
  linkedPhotoTarget,
  linkedImageUrl,
  mantanPhotoUrl,
  yahooPictureSchema,
  photoFeatureSchema,
  photoThumbnailSchema,
  yahooPhotoMetadataSchema,
  yahooPhotoGallerySchema,
  yahooSocialGallerySchema,
  embeddedPostSchema,
  MAX_GALLERY_PAGES,
  type YahooPhotoMetadata,
  type YahooPhotoGallery,
  type YahooSocialGallery,
  type YahooPicture,
  type PhotoFeature,
} from "../src/lib/yahoo-photos-model.js";

const MAX_BYTES = 2_000_000,
  HOUR = 3_600_000,
  DAY = 86_400_000;
function clean(s: unknown, limit = 500) {
  return typeof s === "string"
    ? s
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, limit)
    : "";
}
const object = (s: unknown): Record<string, unknown> =>
  s && typeof s === "object" && !Array.isArray(s)
    ? (s as Record<string, unknown>)
    : {};
const array = (s: unknown) => (Array.isArray(s) ? s : []);
const articleDataSchema = z.object({
  kind: z.literal("article"),
  pictures: z.array(yahooPictureSchema).max(40),
  features: z.array(photoFeatureSchema).max(12),
});
const galleryDataSchema = z.object({
  kind: z.literal("gallery"),
  complete: z.boolean().optional(),
  posts: z.array(embeddedPostSchema).max(12).optional(),
  picture: yahooPictureSchema,
  pictures: z.array(yahooPictureSchema).max(80).optional(),
  pages: z.array(photoFeatureSchema.shape.url).min(1).max(MAX_GALLERY_PAGES),
  thumbnails: z.array(photoThumbnailSchema).max(MAX_GALLERY_PAGES).default([]),
  title: z.string().max(500),
});
const socialDataSchema = z.object({
  kind: z.literal("social"),
  posts: z.array(embeddedPostSchema).min(1).max(12),
  title: z.string().max(500),
});
const dataSchema = z.discriminatedUnion("kind", [
  articleDataSchema,
  galleryDataSchema,
  socialDataSchema,
]);
type PhotoData = z.infer<typeof dataSchema>;

export function parseYahooPhotoMetadata(
  html: string,
  articleId: string,
): z.infer<typeof articleDataSchema> {
  if (!yahooArticleUrl(articleId) || Buffer.byteLength(html) > MAX_BYTES)
    throw Error("invalid_article");
  const states: unknown[] = [];
  let script = "",
    active = false;
  new Parser(
    {
      onopentag(n) {
        if (n === "script") {
          active = true;
          script = "";
        }
      },
      ontext(s) {
        if (active) script += s;
      },
      onclosetag(n) {
        if (n !== "script" || !active) return;
        active = false;
        const match = script.match(
          /^\s*window\.__PRELOADED_STATE__\s*=\s*(\{[\s\S]*\})\s*;?\s*$/,
        );
        if (match) {
          try {
            states.push(JSON.parse(match[1]));
          } catch {
            /* fail below */
          }
        }
      },
    },
    { decodeEntities: false },
  ).end(html);
  if (states.length !== 1) throw Error("article_structure_changed");
  const detail = object(object(states[0]).articleDetail);
  if (
    detail.contentId !== new URL(articleId).pathname.slice(10) ||
    detail.newsLink !== articleId
  )
    throw Error("article_mismatch");
  const pictures: YahooPicture[] = [];
  for (const raw of array(detail.richObjectItems).slice(0, 40)) {
    const item = object(raw);
    const url = [
      object(item.view).uri,
      object(item.resizedViewUrl).jpeg,
      object(item.thumb).uri,
    ]
      .filter((s): s is string => typeof s === "string")
      .map(yahooImageUrl)
      .find(Boolean);
    if (url)
      pictures.push({
        url,
        alt: clean(item.alt) || clean(item.caption),
        caption: clean(item.caption),
        credit: clean(item.credit, 200),
      });
  }
  const inline: PhotoFeature[] = [],
    related: PhotoFeature[] = [];
  function add(title: unknown, raw: unknown, isInline = true) {
    if (typeof raw !== "string") return;
    const target = isInline ? linkedPhotoTarget(raw) : photoFeatureTarget(raw),
      label = clean(title),
      list = isInline ? inline : related;
    if (target && label && !list.some((f) => f.url === target.url))
      list.push({ title: label, url: target.url });
  }
  // New Yahoo rich-body trees may omit the legacy paragraph link fields.
  let visited = 0;
  function visit(raw: unknown, depth = 0): string {
    if (++visited > 10000 || depth > 80) return "";
    const node = object(raw);
    const text =
      clean(node.value) ||
      array(node.children)
        .map((c) => visit(c, depth + 1))
        .join("");
    if (node.tagName === "a") add(text, object(node.attributes).href);
    return text.slice(0, 500);
  }
  for (const node of array(detail.richBody)) visit(node);
  // The inline photo-feature link is the primary destination. Related links
  // follow it; ranking/ad widgets and arbitrary anchors are never traversed.
  for (const paragraph of array(detail.paragraphs).slice(0, 100)) {
    for (const text of array(object(paragraph).textDetails).slice(0, 100)) {
      const link = object(object(text).link);
      add(link.linkText, link.linkURL);
      for (const part of array(object(text).paragraphItems).slice(0, 100)) {
        const p = object(part),
          l = object(p.link);
        add(l.linkText || p.text, l.linkURL);
      }
    }
  }
  for (const raw of array(detail.relatedLink).slice(0, 20)) {
    const l = object(raw);
    // Some publishers put the article's own gallery only in relatedLink.
    // Accept it only with both publisher-host and native article-ID evidence.
    const target = typeof l.uri === "string" ? linkedPhotoTarget(l.uri) : null;
    const nativeId = clean(detail.amandaId).match(
      /^\d{8}-(\d{5,})-[a-z0-9]+$/i,
    )?.[1];
    let ownGallery = false;
    try {
      const publisher = new URL(String(object(detail.media).mediaUrl));
      const candidate = target && new URL(target.url);
      ownGallery =
        !!candidate &&
        !!nativeId &&
        candidate.hostname.replace(/^www\./, "") ===
          publisher.hostname.replace(/^www\./, "") &&
        candidate.pathname.split("/").includes(nativeId) &&
        /\/(?:photo|gallery|img|images)(?:\/|$)/i.test(candidate.pathname) &&
        rankPhotoLinks([{ url: candidate.href, title: clean(l.title) }])
          .length === 1;
    } catch {
      /* no publisher provenance */
    }
    add(l.title, l.uri, ownGallery);
  }
  // Only links with photo evidence become features; social posts, shops and
  // plain related stories are left to the article body.
  const features: PhotoFeature[] = [];
  for (const f of [...rankPhotoLinks(inline), ...related])
    if (!features.some((x) => x.url === f.url)) features.push(f);
  return articleDataSchema.parse({
    kind: "article",
    pictures,
    features: features.slice(0, 12),
  });
}

export function parseMantanPhotoPage(
  html: string,
  pageUrl: string,
): z.infer<typeof galleryDataSchema> {
  const target = photoFeatureTarget(pageUrl);
  if (!target || Buffer.byteLength(html) > MAX_BYTES)
    throw Error("invalid_gallery");
  const candidates: { url: string; score: number; alt: string }[] = [];
  const pages = new Set<string>();
  const thumbnails = new Map<string, string>();
  const context: { blocked: boolean; main: boolean }[] = [];
  let thumbnailPage: string | null = null;
  let title = "",
    inTitle = false,
    nodes = 0,
    depth = 0;
  new Parser(
    {
      onopentag(n, a) {
        if (++nodes > 60000 || ++depth > 160)
          throw Error("gallery_too_complex");
        const parent = context[context.length - 1];
        const blocked =
          !!parent?.blocked ||
          ["script", "style", "iframe", "aside", "nav", "footer"].includes(n) ||
          a.hidden !== undefined ||
          a["aria-hidden"] === "true" ||
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style || "") ||
          /(?:^|[-_\s])(?:ad|ads|advert|advertisement|sponsored|banner)(?:$|[-_\s])|recommend|related|ranking/i.test(
            `${a.class || ""} ${a.id || ""}`,
          );
        const main =
          !!parent?.main ||
          /(?:^|\s)photo__photo(?:--[^\s]+)?(?:\s|$)/.test(a.class || "");
        context.push({ blocked, main });
        if (n === "title") inTitle = true;
        if (blocked) return;
        if (
          n === "a" &&
          /(?:^|\s)photo__photolist-item(?:\s|$)/.test(a.class || "")
        ) {
          const linked = photoFeatureTarget(a.href || "", target.url);
          if (
            linked &&
            linked.family === target.family &&
            linked.host === target.host &&
            pages.size < 80
          ) {
            pages.add(linked.url);
            thumbnailPage = linked.url;
          }
        }
        if (n === "img" && thumbnailPage) {
          const url = mantanPhotoUrl(a.src || "", target.family);
          if (url) thumbnails.set(thumbnailPage, url);
        }
        if (
          n === "img" &&
          main &&
          /(?:^|\s)photo__image(?:\s|$)/.test(a.class || "")
        ) {
          const add = (raw: string, score: number) => {
            const url = mantanPhotoUrl(raw, target.family);
            if (url) candidates.push({ url, score, alt: clean(a.alt) });
          };
          add(a.src || "", 1);
          // Commas also occur inside the publisher's image-transform URLs.
          for (const m of (a.srcset || "").matchAll(
            /(https:\/\/storage\.mantan-web\.jp\/[^\s]+)\s+(\d+(?:\.\d+)?)(x|w)/g,
          ))
            add(m[1], Number(m[2]));
        }
      },
      ontext(s) {
        if (inTitle) title += s;
      },
      onclosetag(n) {
        context.pop();
        depth = Math.max(0, depth - 1);
        if (n === "title") inTitle = false;
        if (n === "a") thumbnailPage = null;
      },
    },
    { decodeEntities: true },
  ).end(html);
  candidates.sort((a, b) => b.score - a.score);
  if (!candidates.length || !pages.has(target.url))
    throw Error("gallery_structure_changed");
  const best = candidates[0];
  return galleryDataSchema.parse({
    kind: "gallery",
    picture: {
      url: best.url,
      alt: best.alt,
      caption: best.alt,
      credit: "MANTANWEB",
    },
    pages: [...pages].sort(),
    thumbnails: [...thumbnails].map(([pageUrl, url]) => ({ pageUrl, url })),
    title: clean(title),
  });
}

export async function fetchPhotoHtml(
  url: string,
  fetcher: typeof fetch = fetchPublicPhoto,
): Promise<string> {
  if (yahooArticleUrl(url) !== url && linkedPhotoTarget(url)?.url !== url)
    throw Error("target_not_allowed");
  // Follow a few redirects within the same site (e.g. WordPress attachment
  // IDs to their permalink). Other origins are never followed.
  let finalUrl = url,
    res: Response | undefined;
  for (let hop = 0; ; hop++) {
    res = await fetcher(finalUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: "text/html",
        "User-Agent": "ROMNOA/0.1 (+https://github.com/syoudai0514/ROMNOA)",
      },
    });
    if (![301, 302, 303, 307, 308].includes(res.status)) break;
    await res.body?.cancel();
    let next: string | null = null;
    try {
      next = linkedPhotoTarget(
        new URL(res.headers.get("location") || "", finalUrl).href,
      )?.url ?? null;
    } catch {
      /* invalid location */
    }
    if (
      hop >= 2 ||
      yahooArticleUrl(url) ||
      !next ||
      new URL(next).origin !== new URL(url).origin
    )
      throw Error("photo_source_unavailable");
    finalUrl = next;
  }
  if (
    !res.ok ||
    !res.body ||
    !/text\/html/i.test(res.headers.get("content-type") || "")
  ) {
    await res.body?.cancel();
    // A WordPress attachment (photo) page may be closed while its article,
    // named by the link itself, is public. Read the article instead.
    const parent = attachmentParent(url);
    if (parent && [403, 404, 410].includes(res.status)) {
      const text: string = await fetchPhotoHtml(parent, fetcher);
      return `${redirectMarker(parent)}${text.replace(/^<!--romnoa-final-url:[^>]*-->/, "")}`;
    }
    throw Error("photo_source_unavailable");
  }
  if (Number(res.headers.get("content-length")) > MAX_BYTES) {
    await res.body.cancel();
    throw Error("page_too_large");
  }
  const reader = res.body.getReader(),
    chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_BYTES) throw Error("page_too_large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const buffer = Buffer.concat(chunks);
  const declared =
    res.headers.get("content-type")?.match(/charset=["']?([\w-]+)/i)?.[1] ||
    buffer
      .subarray(0, 4096)
      .toString("ascii")
      .match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ||
    "utf-8";
  let text: string;
  try {
    text = new TextDecoder(declared).decode(buffer);
  } catch {
    text = buffer.toString("utf8");
  }
  return finalUrl === url ? text : `${redirectMarker(finalUrl)}${text}`;
}
// /archives/123/photo-name?postparent_id=123 → /archives/123 (same origin).
export function attachmentParent(raw: string) {
  try {
    const u = new URL(raw);
    const id = u.searchParams.get("postparent_id")?.match(/^\d+/)?.[0];
    const m = u.pathname.match(/^(\/[\w-]+\/(\d+))\/[^/]+\/?$/);
    if (!id || !m || m[2] !== id) return null;
    const parent = `${u.origin}${m[1]}`;
    return linkedPhotoTarget(parent)?.url === parent ? parent : null;
  } catch {
    return null;
  }
}
// Internal marker recording the same-origin URL a photo page redirected to.
const redirectMarker = (url: string) =>
  `<!--romnoa-final-url:${encodeURIComponent(url)}-->`;
function redirectedUrl(html: string, url: string) {
  const m = html.match(/^<!--romnoa-final-url:([^>\s]+)-->/);
  if (!m) return url;
  try {
    const final = decodeURIComponent(m[1]);
    return linkedPhotoTarget(final)?.url === final &&
      new URL(final).origin === new URL(url).origin
      ? final
      : url;
  } catch {
    return url;
  }
}
// The production service and bulk audit use exactly the same resolver.
export async function resolvePhotoPage(
  html: string,
  requested: string,
  load = fetchPhotoHtml,
) {
  // Parse a redirected page at its final address, but keep the requested
  // address as the gallery page the article links to.
  const url = redirectedUrl(html, requested);
  const result = await resolveAt(html, url, load);
  if (url === requested || result.data.kind !== "gallery") return result;
  const swap = (p: string) => (p === url ? requested : p);
  return {
    ...result,
    data: galleryDataSchema.parse({
      ...result.data,
      pages: result.data.pages.map(swap),
      thumbnails: result.data.thumbnails.map((t) => ({ ...t, pageUrl: swap(t.pageUrl) })),
    }),
  };
}
async function resolveAt(html: string, url: string, load: typeof fetchPhotoHtml) {
  const adapters = [
    [
      "mantan",
      () => (photoFeatureTarget(url) ? parseMantanPhotoPage(html, url) : null),
    ],
    ["crank-social", () => crankSocial(html, url)],
    ["mdpr-social", () => mdprSocial(html, url)],
    ["encount-social", () => encountSocial(html, url)],
    ["vois", () => voisGallery(html, url)],
    ["realsound", () => realSoundGallery(html, url)],
    ["declared", () => declaredGallery(html, url)],
    ["nikkansports", () => nikkansportsGallery(html, url)],
    ["daily", () => dailyGallery(html, url)],
    ["oricon", () => oriconGallery(html, url)],
    ["entame", () => entameGallery(html, url)],
    ["mdpr", () => mdprGallery(html, url)],
    ["arena", () => bunshunGallery(html, url)],
    ["smartflash", () => smartFlashGallery(html, url)],
    ["vertical", () => verticalGallery(html, url, load)],
    ["slider", () => sliderGallery(html, url)],
    ["sibling", () => siblingGallery(html, url)],
    ["generic", () => collectLinkedPhotos(html, url, load)],
  ] as const;
  // A publisher-specific adapter that recognises its markup but finds an
  // unexpected roster no longer hides the page: later structural adapters
  // still try, and only if none succeeds is the first error reported.
  let failure: unknown = null;
  let imageUrls: ReturnType<typeof pageImageUrls> | undefined;
  for (const [strategy, parse] of adapters) {
    let data: Awaited<ReturnType<typeof parse>>;
    try {
      data = await parse();
    } catch (e) {
      if (
        e instanceof Error &&
        // A publisher API that names a different photo than its roster is
        // a wrong answer, not a missing one: never fall back past it.
        ["page_too_large", "target_not_allowed", "photo_mismatch"].includes(e.message)
      )
        throw e;
      failure ??= e;
      continue;
    }
    if (data?.kind === "social")
      return { strategy, data: socialDataSchema.parse(data) };
    // Never present navigation thumbnails as the gallery's photographs: an
    // adapter whose photos all declare a tiny rendition is treated as failed.
    if (data) {
      // Use the largest rendition of each photo that this page itself links
      // (<picture><source>, og:image, a link to the original), never a guess.
      const urls = (imageUrls ??= pageImageUrls(html, url));
      const up = <T extends { url: string }>(p: T): T => ({ ...p, url: largestOnPage(p.url, urls) });
      data = {
        ...data,
        picture: up(data.picture),
        ...("pictures" in data && data.pictures ? { pictures: data.pictures.map(up) } : {}),
      } as typeof data;
      const shown = [data.picture, ...("pictures" in data && data.pictures ? data.pictures : [])];
      if (thumbnailGallery(data.picture.url, shown.map((p) => p.url))) {
        failure ??= Error("thumbnail_only_gallery");
        continue;
      }
    }
    if (data)
      return {
        strategy,
        data: galleryDataSchema.parse({
          ...data,
          complete:
            !("truncated" in data && data.truncated) &&
            (strategy !== "generic" ||
              (!failure &&
                data.pages.length > 1 &&
                (("linkedPages" in data && data.linkedPages.length > 0) ||
                  ("pictures" in data && data.pictures?.length === 0)))),
        }),
      };
  }
  throw failure instanceof Error ? failure : Error("gallery_structure_changed");
}
const entrySchema = z.object({
  data: dataSchema.nullable(),
  fetchedAt: z.number(),
  checkedAt: z.number(),
  failed: z.boolean(),
});
type Entry = z.infer<typeof entrySchema>;
export interface PhotoCache {
  get(k: string): Promise<Entry | undefined>;
  set(k: string, e: Entry): Promise<void>;
}
export class MemoryPhotoCache implements PhotoCache {
  private data = new Map<string, Entry>();
  async get(k: string) {
    return this.data.get(k);
  }
  async set(k: string, e: Entry) {
    this.data.delete(k);
    this.data.set(k, e);
    if (this.data.size > 120) this.data.delete(this.data.keys().next().value!);
  }
}
function cacheAdapter(): PhotoCache {
  if (!process.env.VERCEL) return new MemoryPhotoCache();
  const cache = getCache({ namespace: "romnoa-yahoo-photos-v35" });
  // Refresh affected galleries previously cached as a single image.
  const key = (url: string) => {
    const page = new URL(url);
    if (smartFlashPosition(page)) return `smartflash-slides:${url}`;
    if (oriconPhotoTarget(page)) return `oricon-roster:${url}`;
    return url;
  };
  return {
    async get(k) {
      const p = entrySchema.safeParse(await cache.get(key(k)));
      return p.success ? p.data : undefined;
    },
    async set(k, e) {
      await cache.set(key(k), e, {
        ttl: 86400,
        name: "ROMNOA article photo metadata",
      });
    },
  };
}
export class PhotoAccessError extends Error {}
export class YahooPhotoService {
  private pending = new Map<string, Promise<Entry>>();
  constructor(
    private cache: PhotoCache,
    private load = fetchPhotoHtml,
    private now = Date.now,
  ) {}
  async imageSource(
    articleId: string,
    feature: string,
    page: string,
    thumbnail: boolean,
  ) {
    const meta = await this.get(articleId);
    if (
      meta.kind !== "article" ||
      !meta.features.some((f) => f.url === feature)
    )
      throw new PhotoAccessError("feature_not_linked");
    const first = await this.entry(feature),
      gallery = first.data!;
    if (gallery.kind !== "gallery" || !gallery.pages.includes(page))
      throw new PhotoAccessError("page_not_linked");
    let url: string | undefined;
    if (thumbnail)
      url = gallery.thumbnails.find((t) => t.pageUrl === page)?.url;
    else {
      const selected = await this.get(articleId, feature, page);
      if (selected.kind === "gallery") url = selected.picture.url;
    }
    if (
      !url ||
      !(photoFeatureTarget(feature)
        ? mantanPhotoUrl(url, photoFeatureTarget(feature)?.family)
        : linkedImageUrl(url))
    )
      throw Error("image_not_available");
    return {
      url,
      referer: (gallery.pictures?.length
        ? page
        : thumbnail
          ? feature
          : page
      ).split("#")[0],
    };
  }
  private async entry(url: string): Promise<Entry> {
    const pending = this.pending.get(url);
    if (pending) return pending;
    const work = (async () => {
      let old: Entry | undefined;
      try {
        const p = entrySchema.safeParse(await this.cache.get(url));
        if (p.success) old = p.data;
      } catch {
        /* source remains available */
      }
      const now = this.now(),
        usable =
          old?.data && now - old.fetchedAt >= 0 && now - old.fetchedAt < DAY;
      if (
        old &&
        now - old.checkedAt >= 0 &&
        now - old.checkedAt < (old.failed ? 60000 : HOUR)
      ) {
        if (usable) return old;
        throw Error("photo_source_unavailable");
      }
      let entry: Entry;
      try {
        const html = await this.load(url);
        const data = yahooArticleUrl(url)
          ? parseYahooPhotoMetadata(html, url)
          : (await resolvePhotoPage(html, url, this.load)).data;
        entry = { data, fetchedAt: now, checkedAt: now, failed: false };
      } catch {
        entry = {
          data: usable && old ? old.data : null,
          fetchedAt: usable && old ? old.fetchedAt : 0,
          checkedAt: now,
          failed: true,
        };
      }
      try {
        await this.cache.set(url, entry);
      } catch {
        /* cache is optional */
      }
      if (!entry.data) throw Error("photo_source_unavailable");
      return entry;
    })();
    this.pending.set(url, work);
    try {
      return await work;
    } finally {
      this.pending.delete(url);
    }
  }
  async get(
    articleId: string,
    feature?: string,
    page?: string,
  ): Promise<YahooPhotoMetadata | YahooPhotoGallery | YahooSocialGallery> {
    if (yahooArticleUrl(articleId) !== articleId)
      throw new PhotoAccessError("invalid_article");
    if (
      (page && !feature) ||
      (feature && linkedPhotoTarget(feature)?.url !== feature) ||
      (page && linkedPhotoTarget(page)?.url !== page)
    )
      throw new PhotoAccessError("invalid_feature");
    const meta = await this.entry(articleId),
      data = meta.data!;
    if (data.kind !== "article") throw Error("wrong_cache_kind");
    if (!feature)
      return yahooPhotoMetadataSchema.parse({
        ...data,
        articleId,
        fetchedAt: new Date(meta.fetchedAt).toISOString(),
        status: meta.failed ? "cached" : "ok",
      });
    if (!data.features.some((f) => f.url === feature))
      throw new PhotoAccessError("feature_not_linked");
    const first = await this.entry(feature),
      gallery = first.data!;
    if (gallery.kind === "social") {
      if (page && page !== feature) throw new PhotoAccessError("page_not_linked");
      return yahooSocialGallerySchema.parse({ ...gallery, articleId, featureUrl: feature, pageUrl: feature, fetchedAt: new Date(Math.min(meta.fetchedAt, first.fetchedAt)).toISOString(), status: meta.failed || first.failed ? "cached" : "ok" });
    }
    if (gallery.kind !== "gallery") throw Error("wrong_cache_kind");
    const label =
      data.features.find((f) => f.url === feature)?.title.normalize("NFKC") ||
      "";
    const expected = Number(
      label
        .match(/(?:写真|画像|全)\s*(\d+)\s*枚|(?:全)?\s*(\d+)\s*枚/)
        ?.slice(1)
        .find(Boolean) || 0,
    );
    if (expected > 1 && gallery.pages.length < expected)
      throw Error("incomplete_gallery");
    const selected = page || feature;
    if (!gallery.pages.includes(selected))
      throw new PhotoAccessError("page_not_linked");
    const current =
        selected === feature || gallery.pictures?.length
          ? first
          : await this.entry(selected),
      photo = current.data!;
    if (photo.kind !== "gallery") throw Error("wrong_cache_kind");
    if (
      new URL(feature).hostname === "www.daily.co.jp" &&
      (gallery.pages.join("\n") !== photo.pages.join("\n") ||
        gallery.thumbnails.map((t) => t.url).join("\n") !==
          photo.thumbnails.map((t) => t.url).join("\n"))
    )
      throw Error("gallery_structure_changed");
    if (
      new URL(feature).hostname === "www.nikkansports.com" &&
      gallery.pages.join("\n") !== photo.pages.join("\n")
    )
      throw Error("gallery_structure_changed");
    if (/(^|\.)oricon\.co\.jp$/.test(new URL(feature).hostname)) {
      const paths = (g: typeof gallery) =>
        g.pages.map((p) => new URL(p).pathname).join("\n");
      if (paths(photo) !== paths(gallery))
        throw Error("gallery_structure_changed");
    }

    if (/^(?:www\.)?voisjp\.me$/.test(new URL(feature).hostname)) {
      const thumb = gallery.thumbnails.find((t) => t.pageUrl === selected);
      if (!thumb || gallery.pages.join("\n") !== photo.pages.join("\n"))
        throw Error("gallery_structure_changed");
    }

    if (new URL(feature).hostname === "realsound.jp" && /\/photo\//.test(new URL(feature).pathname)) {
      const thumb = gallery.thumbnails.find((t) => t.pageUrl === selected);
      if (!thumb || gallery.pages.join("\n") !== photo.pages.join("\n") || realSoundImageKey(thumb.url, feature) !== realSoundImageKey(photo.picture.url, feature))
        throw Error("gallery_structure_changed");
    }

    const entameArticle =
      new URL(feature).hostname === "entamenext.com" &&
      new URL(feature).pathname.match(/^\/articles\/gallery\/(\d+)\/\d+$/);
    if (entameArticle) {
      const keys = (g: typeof gallery) =>
        g.thumbnails.map((t) => entamePhotoKey(t.url, entameArticle[1]));
      const thumb = gallery.thumbnails.find((t) => t.pageUrl === selected);
      if (
        !thumb ||
        keys(gallery).some((key) => !key) ||
        keys(gallery).join("\n") !== keys(photo).join("\n") ||
        entamePhotoKey(thumb.url, entameArticle[1]) !==
          entamePhotoKey(photo.picture.url, entameArticle[1])
      )
        throw Error("gallery_structure_changed");
    }
    if (
      new URL(feature).hostname === "mdpr.jp" &&
      /^\/photo\/detail\/\d+$/.test(new URL(feature).pathname)
    ) {
      const thumb = gallery.thumbnails.find((t) => t.pageUrl === selected);
      if (
        !thumb ||
        photo.pages.join("\n") !== gallery.pages.join("\n") ||
        new URL(thumb.url).origin !== new URL(photo.picture.url).origin ||
        new URL(thumb.url).pathname !== new URL(photo.picture.url).pathname
      )
        throw Error("gallery_structure_changed");
    }
    // For numbered HTML galleries, do not substitute a recommendation if a
    // listed photo page changes or fails to expose its matching photograph.
    const id = new URL(selected).pathname.match(/\/(\d+)\.html$/)?.[1];
    const thumb = gallery.thumbnails.find((t) => t.pageUrl === selected);
    if (
      id &&
      thumb &&
      !gallery.pictures?.length &&
      new URL(thumb.url).pathname
        .split("/")
        .pop()
        ?.match(new RegExp(`^${id}\\.(?:jpe?g|png|webp|avif)$`, "i")) &&
      (!new URL(photo.picture.url).pathname
        .split("/")
        .pop()
        ?.match(new RegExp(`^${id}\\.(?:jpe?g|png|webp|avif)$`, "i")) ||
        !photo.pages.includes(feature))
    )
      throw Error("gallery_structure_changed");
    return yahooPhotoGallerySchema.parse({
      kind: "gallery",
      posts: photo.posts,
      complete: gallery.complete,
      articleId,
      featureUrl: feature,
      pageUrl: selected,
      picture: gallery.pictures?.length
        ? gallery.pictures[gallery.pages.indexOf(selected)]
        : photo.picture,
      pages: gallery.pages,
      thumbnails: gallery.thumbnails,
      title: photo.title,
      fetchedAt: new Date(
        Math.min(meta.fetchedAt, first.fetchedAt, current.fetchedAt),
      ).toISOString(),
      status: meta.failed || first.failed || current.failed ? "cached" : "ok",
    });
  }
}
export const yahooPhotoService = new YahooPhotoService(cacheAdapter());
export async function handleYahooPhotos(
  request: Request,
  engine = yahooPhotoService,
  enabled = true,
) {
  const headers = {
    "Cache-Control": "private, no-store",
    "Vercel-CDN-Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method !== "GET")
    return Response.json(
      { error: "GETを使用してください。" },
      { status: 405, headers: { ...headers, Allow: "GET" } },
    );
  const p = new URL(request.url).searchParams,
    article = p.get("article") || "",
    feature = p.get("feature") || undefined,
    page = p.get("page") || undefined;
  if (
    yahooArticleUrl(article) !== article ||
    (feature && linkedPhotoTarget(feature)?.url !== feature) ||
    (page && (!feature || linkedPhotoTarget(page)?.url !== page)) ||
    [...p.keys()].some(
      (k) =>
        !["article", "feature", "page"].includes(k) || p.getAll(k).length !== 1,
    )
  )
    return Response.json(
      { error: "対応していない写真リンクです。" },
      { status: 400, headers },
    );
  if (!enabled)
    return Response.json(
      { error: "この機能は現在利用できません。" },
      { status: 403, headers },
    );
  try {
    return Response.json(await engine.get(article, feature, page), { headers });
  } catch (e) {
    return Response.json(
      {
        code:
          e instanceof Error && e.message === "incomplete_gallery"
            ? "incomplete_gallery"
            : undefined,
        error:
          e instanceof PhotoAccessError
            ? "この記事に紐づく写真ではありません。"
            : "写真を取得できませんでした。再試行してください。",
      },
      { status: e instanceof PhotoAccessError ? 403 : 503, headers },
    );
  }
}
