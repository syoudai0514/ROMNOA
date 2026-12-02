import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { oriconGallery } from "../server/oricon-gallery";
const html = readFileSync(
  new URL("./fixtures/oricon-gallery.html", import.meta.url),
  "utf8",
);
const feature = "https://www.oricon.co.jp/news/2460879/photo/2/?anc=112";
it("preserves the explicit photo roster and resolves the full current image despite tracking", () => {
  const g = oriconGallery(html, feature)!;
  expect(g.pages).toEqual([
    "https://www.oricon.co.jp/news/2460879/photo/1/",
    feature,
    "https://www.oricon.co.jp/news/2460879/photo/3/",
  ]);
  expect(g.picture.url).toContain("_p_o_85515691.jpg");
  expect(g.picture.alt).toContain("穂波あみ");
  expect(JSON.stringify(g)).not.toContain("recommend");
});
it("rejects a photo for a different article or a mismatched declared image", () => {
  expect(() =>
    oriconGallery(
      html.replaceAll(
        "/upimg/news/2461000/2460879/",
        "/upimg/news/2461000/999999/",
      ),
      feature,
    ),
  ).toThrow("gallery_structure_changed");
  expect(() =>
    oriconGallery(
      html.replace(
        'id="param-photo_id" name="param-photo_id" value="2"',
        'id="param-photo_id" name="param-photo_id" value="1"',
      ),
      feature,
    ),
  ).toThrow("gallery_structure_changed");
});

it("decodes publisher pages using their declared legacy character set", async () => {
  const { fetchPhotoHtml } = await import("../server/yahoo-photos");
  const load = async () =>
    new Response(new Uint8Array([0x93, 0xfa, 0x96, 0x7b]), {
      headers: { "content-type": "text/html; charset=Shift_JIS" },
    });
  expect(
    await fetchPhotoHtml(
      "https://publisher.example/photo/1",
      load as typeof fetch,
    ),
  ).toBe("日本");
});

it("serves an entire 83-photo gallery and preserves the linked starting position", async () => {
  const { YahooPhotoService, MemoryPhotoCache } = await import(
    "../server/yahoo-photos"
  );
  const article = `https://news.yahoo.co.jp/articles/${"a".repeat(40)}`;
  const path = "/news/2496709/photo/";
  const photoPage = (n: number) => `https://www.oricon.co.jp${path}${n}/`;
  const linked = `${photoPage(66)}?anc=181`;
  const image = (n: number, size: "o" | "s") =>
    `https://contents.oricon.co.jp/upimg/news/2497000/2496709/photo_p_${size}_${n}.jpg`;
  const roster = Array.from({ length: 83 }, (_, i) => {
    const n = i + 1;
    return `<li><a href="${path}${n}/"><img src="${image(n, "s")}"></a></li>`;
  }).join("");
  const page = (
    n: number,
  ) => `<meta property="og:image" content="${image(n, "o")}">
    <input id="param-photo_id" value="${n}">
    <div id="main_photo"><img src="${image(n, "o")}" alt="写真 ${n}"></div>
    <ul class="photo_thumbs">${roster}</ul>`;
  const state = {
    articleDetail: {
      contentId: article.split("/").pop(),
      newsLink: article,
      paragraphs: [
        {
          textDetails: [
            { link: { linkText: "【写真】表彰式", linkURL: linked } },
          ],
        },
      ],
    },
  };
  const service = new YahooPhotoService(new MemoryPhotoCache(), async (url) => {
    if (url === article)
      return `<script>window.__PRELOADED_STATE__ = ${JSON.stringify(state)};</script>`;
    if (url === linked) return page(66);
    if (url === photoPage(83)) return page(83);
    throw Error("unexpected photo page");
  });
  const gallery = await service.get(article, linked);
  if (gallery.kind !== "gallery") throw Error("expected gallery");
  expect(gallery.complete).toBe(true);
  expect(gallery.pages).toEqual(
    Array.from({ length: 83 }, (_, i) =>
      i === 65 ? linked : photoPage(i + 1),
    ),
  );
  expect(gallery.thumbnails).toHaveLength(83);
  expect(gallery.picture.url).toBe(image(66, "o"));
  expect(
    await service.imageSource(article, linked, photoPage(83), false),
  ).toEqual({
    url: image(83, "o"),
    referer: photoPage(83),
  });
  await expect(service.get(article, linked, photoPage(84))).rejects.toThrow(
    "page_not_linked",
  );
});
