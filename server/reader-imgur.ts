import { DomUtils, parseDocument } from "htmlparser2";
import {
  imgurPhotoPage,
  readerImageFromLink,
  readerPictures,
  unresolvedImgurPages,
  type ReaderDocument,
} from "../src/lib/reader-model.js";
import { fetchPublicPhoto } from "./public-photo-fetch.js";

const MAX_HTML_BYTES = 128_000;
const IMAGE_TYPE = /^image\/(?:jpeg|png|gif|webp)(?:\s*;|$)/i;

async function imgurImage(
  page: string,
  sourceId: string,
  load: typeof fetch,
  signal: AbortSignal,
) {
  const response = await load(page, {
    redirect: "error",
    signal,
    headers: { Accept: "text/html" },
  });
  if (
    !response.ok ||
    !response.body ||
    !/^text\/html\b/i.test(response.headers.get("content-type") || "")
  ) {
    await response.body?.cancel();
    if (response.status === 429 || response.status >= 500)
      throw Error("imgur_unavailable");
    return null;
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_HTML_BYTES) return null;
      parts.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const doc = parseDocument(Buffer.concat(parts).toString("utf8"));
  const head = DomUtils.findOne((node) => node.name === "head", doc.children);
  if (!head) return null;
  const canonical = DomUtils.findOne(
    (node) => node.name === "link" && node.attribs.rel === "canonical",
    head.children,
  );
  if (!canonical || imgurPhotoPage(canonical.attribs.href || "") !== page)
    return null;
  const meta = DomUtils.findAll((node) => node.name === "meta", head.children);
  if (meta.some((node) => /^og:video(?::|$)/.test(node.attribs.property || "")))
    return null;
  const declared = meta.find((node) => node.attribs.property === "og:image")
    ?.attribs.content;
  if (!declared) return null;
  // Imgur adds ?fb for the share-card crop. Keep the exact declared file ID
  // and extension while dropping only that known presentation flag.
  const url = readerImageFromLink(page, sourceId, [
    declared.replace(/\?fb$/, ""),
  ]);
  if (!url) return null;
  const image = await load(url, { method: "HEAD", redirect: "error", signal });
  // Missing Imgur files may redirect to removed.png. Reject that redirect.
  return image.ok && IMAGE_TYPE.test(image.headers.get("content-type") || "")
    ? url
    : null;
}

export async function resolveReaderImgurImages(
  document: ReaderDocument,
  load = fetchPublicPhoto,
) {
  const known = new Set(readerPictures(document).map((picture) => picture.url));
  const pages = unresolvedImgurPages(document).slice(
    0,
    Math.min(8, 80 - known.size, 600 - document.blocks.length),
  );
  if (!pages.length) return document;
  const signal = AbortSignal.timeout(6500);
  const results = await Promise.allSettled(
    pages.map((page) => imgurImage(page, document.sourceId, load, signal)),
  );
  const blocks = [...document.blocks];
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    const url = result.value;
    if (!url || known.has(url)) continue;
    known.add(url);
    blocks.push({ type: "image", url, alt: "記事内の画像", role: "body" });
  }
  if (results.every((result) => result.status === "fulfilled"))
    return { ...document, imgurLinksChecked: true as const, blocks };
  // Keep confirmed images even when another lookup timed out; a later open
  // can retry the outstanding links without discarding the cached article.
  return blocks.length > document.blocks.length
    ? { ...document, blocks }
    : document;
}
