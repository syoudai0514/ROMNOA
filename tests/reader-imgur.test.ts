import { describe, expect, it, vi } from "vitest";
import { extractArticle } from "../server/reader";
import { resolveReaderImgurImages } from "../server/reader-imgur";
import {
  readerDocumentSchema,
  readerPictures,
  unresolvedImgurPages,
} from "../src/lib/reader-model";
import { article } from "./fixtures";

const result = () =>
  extractArticle(
    `<div class="article_body">
  <div class="eye-catch"><img src="https://livedoor.blogimg.jp/amosaic/imgs/8/5/cover.jpg"></div>
  <p><a href="https://imgur.com/TyNSNV5">最初の画像</a></p>
  <p><a href="https://imgur.com/kRcDo5d">次の画像</a></p>
  <p><a href="https://imgur.com/Empty01">削除済み</a></p>
  <p><a href="https://imgur.com/Other01">別画像への誘導</a></p>
  <p><a href="https://imgur.com/a/album01">アルバム</a></p>
  <div class="related"><a href="https://imgur.com/Related1">別記事の画像</a></div>
  </div>`,
    article(11113051, {
      sourceId: "alfalfa",
      id: "https://alfalfalfa.com/articles/11113051.html",
      url: "https://alfalfalfa.com/articles/11113051.html",
    }),
  );

const post = (url: string, imageId: string) =>
  new Response(
    `<html><head><link rel="canonical" href="${url}">
    <meta property="og:image" content="https://i.imgur.com/${imageId}.jpeg?fb">
  </head></html>`,
    { headers: { "content-type": "text/html" } },
  );

describe("extensionless Imgur article links", () => {
  it("adds the two published images to an existing reader document and ignores unrelated or removed files", async () => {
    const load = vi.fn(
      async (raw: URL | string | Request, options?: RequestInit) => {
        const url = String(raw);
        const id = new URL(url).pathname.split("/").pop()!.split(".")[0];
        if (options?.method === "HEAD") {
          expect(options.redirect).toBe("error");
          if (id === "Empty01")
            return Response.redirect("https://i.imgur.com/removed.png");
          return new Response(null, {
            headers: { "content-type": "image/jpeg" },
          });
        }
        expect(new URL(url).hostname).toBe("imgur.com");
        expect(["TyNSNV5", "kRcDo5d", "Empty01", "Other01"]).toContain(id);
        return post(url, id === "Other01" ? "Wrong01" : id);
      },
    );
    const cached = result();
    const upgraded = readerDocumentSchema.parse(
      await resolveReaderImgurImages(cached, load),
    );
    expect(upgraded.links).toEqual(cached.links);
    expect(upgraded.fetchedAt).toBe(cached.fetchedAt);
    expect(readerPictures(upgraded).map((picture) => picture.url)).toEqual([
      "https://livedoor.blogimg.jp/amosaic/imgs/8/5/cover.jpg",
      "https://i.imgur.com/TyNSNV5.jpeg",
      "https://i.imgur.com/kRcDo5d.jpeg",
    ]);
    expect(
      load.mock.calls.every(([url]) => !String(url).includes("Wrong01")),
    ).toBe(true);
    expect(unresolvedImgurPages(upgraded)).toEqual([]);
  });
});
