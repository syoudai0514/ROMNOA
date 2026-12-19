import { createHash } from "node:crypto";
import { DomUtils } from "htmlparser2";
import { z } from "zod";
import {
  articleSchema,
  sourceInfo,
  newest,
  type Article,
} from "../src/lib/model.js";
import { japanDay } from "../src/lib/discovery-model.js";
import { matchesSearch, type SearchScope } from "../src/lib/search-model.js";
import { parseIndexMetadata } from "./discovery.js";
import {
  archiveConfigured,
  blobStore,
  type ArchiveStore,
} from "./news-archive.js";
import { fetchPublicPhoto } from "./public-photo-fetch.js";
import { searchTextService } from "./search-content.js";

export const FIRST_ARCHIVE_MONTH = "2005-01";
type Source = Article["sourceId"];
const sources: Source[] = ["hamusoku", "alfalfa"];
const pageSchema = z.object({
  articles: z.array(articleSchema).max(100),
  next: z.boolean(),
  at: z.number(),
});
type Page = z.infer<typeof pageSchema>;
const positionSchema = z.object({ month: z.string(), page: z.number().int().min(1).max(9999) });
const positionsSchema = z.object({
  hamusoku: positionSchema.nullable(),
  alfalfa: positionSchema.nullable(),
});
type Positions = z.infer<typeof positionsSchema>;
type Position = z.infer<typeof positionSchema>;
type IndexSource = keyof Positions;
const indexSources: IndexSource[] = ["hamusoku", "alfalfa"];
const progressSchema = z.object({ version: z.literal(2), positions: positionsSchema, at: z.number().finite() });
const legacyProgressSchema = z.object({ cursor: z.string().nullable(), at: z.number().finite() });
class IndexFailure extends Error {
  constructor(readonly code: string) { super(code); }
}
export function indexFailureCode(error: unknown) {
  return error instanceof IndexFailure ? error.code : "archive_index_unexpected";
}
function earlier(month: string): Position | null {
  return month > FIRST_ARCHIVE_MONTH ? { month: previousMonth(month), page: 1 } : null;
}
function legacyCursor(positions: Positions) {
  const month = indexSources.flatMap((s) => positions[s]?.month || []).sort().pop();
  if (!month) return null;
  // An older deployment can safely repeat pages, but must never skip unfinished ones.
  return archiveCursor(month, indexSources.map((s) => positions[s]?.month === month ? positions[s]!.page : 1));
}
export function previousMonth(month: string) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
}
export function archiveCursor(month: string, pages: number[] = [1, 1]) {
  return `${month}:${pages.join(":")}`;
}
export function parseArchiveCursor(cursor: string, from: string, to: string) {
  const m = cursor.match(
    /^(\d{4}-(?:0[1-9]|1[0-2])):(0|[1-9]\d{0,3}):(0|[1-9]\d{0,3})$/,
  );
  if (!m || m[1] < from || m[1] > to || (!Number(m[2]) && !Number(m[3])))
    throw Error("invalid_archive_cursor");
  return { month: m[1], pages: [Number(m[2]), Number(m[3])] };
}
export function parseArchivePage(
  html: string,
  source: Source,
  month: string,
  page: number,
) {
  const parsed = parseIndexMetadata(html, source);
  const title = DomUtils.findOne(
    (n) => n.name === "title",
    parsed.doc.children,
  );
  const [year, mon] = month.split("-").map(Number);
  if (
    !title ||
    !new RegExp(`${year}年0?${mon}月`).test(DomUtils.textContent(title))
  )
    throw Error("archive_structure_changed");
  // Sidebars can repeat current stories: only dates in the requested month belong here.
  const articles = parsed.articles.filter((a) =>
    japanDay(a.publishedAt!).startsWith(month),
  );
  const origin = new URL(sourceInfo.find((s) => s.id === source)!.url).origin;
  const next = DomUtils.findAll(
    (n) => n.name === "a",
    parsed.doc.children,
  ).some((n) => {
    try {
      const u = new URL(n.attribs.href || "", origin);
      return (
        u.origin === origin &&
        u.pathname === `/archives/${month}.html` &&
        u.searchParams.get("p") === String(page + 1) &&
        [...u.searchParams.keys()].every((k) => k === "p")
      );
    } catch {
      return false;
    }
  });
  return { articles, next };
}
export async function fetchArchivePage(
  source: Source,
  month: string,
  page: number,
  fetcher: typeof fetch = fetchPublicPhoto,
) {
  const origin = sourceInfo.find((s) => s.id === source)!.url;
  const res = await fetcher(
    `${origin}archives/${month}.html${page > 1 ? `?p=${page}` : ""}`,
    {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: "text/html",
        "User-Agent": "ROMNOA/0.1 (+https://github.com/syoudai0514/ROMNOA)",
      },
    },
  ).catch(() => { throw new IndexFailure("archive_fetch_failed"); });
  if (res.status === 404 || res.status === 410) {
    await res.body?.cancel();
    return { articles: [], next: false };
  }
  if (
    !res.ok ||
    !res.body ||
    !/text\/html/.test(res.headers.get("content-type") || "")
  ) {
    await res.body?.cancel();
    throw new IndexFailure(!res.ok ? `archive_http_${res.status}` : "archive_invalid_response");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const p = await reader.read();
      if (p.done) break;
      size += p.value.length;
      if (size > 2_000_000) throw new IndexFailure("archive_too_large");
      chunks.push(p.value);
    }
  } catch (error) {
    if (error instanceof IndexFailure) throw error;
    throw new IndexFailure("archive_read_failed");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  try {
    return parseArchivePage(Buffer.concat(chunks).toString("utf8"), source, month, page);
  } catch {
    throw new IndexFailure("archive_structure_changed");
  }
}
export class RoundupIndex {
  private pages = new Map<string, Page>();
  private pending = new Map<string, Promise<Page>>();
  private persisted = new WeakSet<Page>();
  constructor(
    private store: ArchiveStore | null = null,
    private load = fetchArchivePage,
    private now = Date.now,
    private body = (a: Article, signal: AbortSignal) =>
      searchTextService.get(a, signal),
  ) {}
  async page(source: Source, month: string, page: number) {
    if (
      !sources.includes(source) ||
      !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) ||
      month < FIRST_ARCHIVE_MONTH ||
      month > japanDay(this.now()).slice(0, 7) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 9999
    )
      throw Error("invalid_archive_page");
    const key = `roundup-index/v1/${source}/${month}/${page}.json`;
    const fresh = (p: Page) =>
      this.now() - p.at >= 0 &&
      this.now() - p.at <
        (month === japanDay(this.now()).slice(0, 7) ? 600000 : 30 * 86400000);
    const memory = this.pages.get(key);
    if (memory && fresh(memory)) return memory;
    const pending = this.pending.get(key);
    if (pending) return pending;
    const work = (async () => {
      if (this.store)
        try {
          const raw = await this.store.read(key);
          const parsed = raw && pageSchema.safeParse(JSON.parse(raw));
          if (parsed && parsed.success && fresh(parsed.data)) {
            this.persisted.add(parsed.data);
            this.remember(key, parsed.data);
            return parsed.data;
          }
        } catch {
          /* Fetch the public index if optional storage is unavailable. */
        }
      const loaded = await this.load(source, month, page).catch((error) => {
        throw error instanceof IndexFailure ? error : new IndexFailure("archive_fetch_failed");
      });
      const parsed = pageSchema.safeParse({ ...loaded, at: this.now() });
      if (!parsed.success) throw new IndexFailure("archive_invalid_metadata");
      const p = parsed.data;
      this.remember(key, p);
      if (this.store)
        try {
          await this.store.write(key, JSON.stringify(p));
          this.persisted.add(p);
        } catch {
          console.error("ROMNOA roundup_index_write_failed");
        }
      return p;
    })();
    this.pending.set(key, work);
    try {
      return await work;
    } finally {
      this.pending.delete(key);
    }
  }
  private remember(key: string, page: Page) {
    this.pages.delete(key);
    this.pages.set(key, page);
    if (this.pages.size > 128)
      this.pages.delete(this.pages.keys().next().value!);
  }
  async search(
    query: string,
    scope: SearchScope,
    cursor: string | undefined,
    from = `${FIRST_ARCHIVE_MONTH}-01`,
    to = japanDay(this.now()),
  ) {
    const start = from.slice(0, 7),
      end = to.slice(0, 7);
    const current = parseArchiveCursor(
      cursor || archiveCursor(end),
      start,
      end,
    );
    const rows = await Promise.all(
      sources.map(async (source, i) => {
        if (!current.pages[i]) return { source, data: null, error: false };
        try {
          return {
            source,
            data: await this.page(source, current.month, current.pages[i]),
            error: false,
          };
        } catch {
          return { source, data: null, error: true };
        }
      }),
    );
    const failed = rows.some((r) => r.error);
    const candidates = [
      ...new Map(
        rows
          .flatMap((r) => r.data?.articles || [])
          .filter(
            (a) =>
              japanDay(a.publishedAt!) >= from &&
              japanDay(a.publishedAt!) <= to,
          )
          .map((a) => [a.id, a]),
      ).values(),
    ];
    let unverified = 0;
    const found = new Set<string>();
    const queue = [...candidates];
    const signal = AbortSignal.timeout(22000);
    await Promise.all(
      Array.from({ length: scope === "body" ? 6 : 1 }, async () => {
        while (queue.length) {
          const a = queue.shift()!;
          if (matchesSearch(a.title, query)) {
            found.add(a.id);
            continue;
          }
          if (scope === "title") continue;
          if (signal.aborted) {
            unverified++;
            continue;
          }
          const text = await this.body(a, signal).catch(() => null);
          if (text === null) unverified++;
          else if (matchesSearch(`${a.title}\n${text}`, query)) found.add(a.id);
        }
      }),
    );
    const pages = current.pages.map((n, i) =>
      !n ? 0 : rows[i].error ? n : rows[i].data?.next ? n + 1 : 0,
    );
    if (pages.some((p) => p > 9999)) throw Error("archive_page_limit");
    // Advance successful sources independently; retain only the failed page.
    const next: string | null = pages.some(Boolean)
      ? archiveCursor(current.month, pages)
      : current.month > start
        ? archiveCursor(previousMonth(current.month))
        : null;
    const collection = `search:${createHash("sha256")
      .update(
        `${query}\n${scope}\narchive\n${cursor || archiveCursor(end)}\n${from}\n${to}`,
      )
      .digest("hex")}`;
    return {
      query,
      scope,
      articles: candidates.filter((a) => found.has(a.id)).sort(newest),
      collection,
      candidateCount: candidates.length,
      unverifiedCount: unverified,
      excludedCount: candidates.length - found.size - unverified,
      sources: rows
        .filter((r, i) => current.pages[i] > 0)
        .map((r) => ({
          id: r.source,
          status: r.error ? ("error" as const) : ("ok" as const),
          fetchedAt: r.data ? new Date(r.data.at).toISOString() : null,
        })),
      archive: {
        cursor: next,
        month: current.month,
        complete: !next,
        failed,
        from,
        to,
        pages: rows.filter((r) => r.data).length,
      },
      generatedAt: new Date(this.now()).toISOString(),
    };
  }
  async record() {
    if (!this.store) throw new IndexFailure("archive_storage_unavailable");
    const path = "roundup-index/v1/progress.json";
    const month = japanDay(this.now()).slice(0, 7);
    let positions: Positions = { hamusoku: { month, page: 1 }, alfalfa: { month, page: 1 } };
    let raw: string | null;
    try {
      raw = await this.store.read(path);
    } catch {
      throw new IndexFailure("archive_progress_read_failed");
    }
    let at = 0;
    if (raw !== null) {
      try {
        const data = JSON.parse(raw);
        if (data?.version === 2) {
          const progress = progressSchema.parse(data);
          positions = progress.positions;
          at = progress.at;
          for (const s of indexSources) {
            const p = positions[s];
            if (p) parseArchiveCursor(archiveCursor(p.month, [p.page, 0]), FIRST_ARCHIVE_MONTH, month);
          }
        } else {
          const progress = legacyProgressSchema.parse(data);
          if (data?.version !== undefined) throw Error("unknown_progress_version");
          at = progress.at;
          if (progress.cursor === null) positions = { hamusoku: null, alfalfa: null };
          else {
            const c = parseArchiveCursor(progress.cursor, FIRST_ARCHIVE_MONTH, month);
            for (const [i, s] of indexSources.entries()) {
              positions[s] = c.pages[i] ? { month: c.month, page: c.pages[i] } : earlier(c.month);
            }
          }
        }
      } catch {
        throw new IndexFailure("archive_progress_invalid");
      }
    }
    const started = this.now();
    let pages = 0;
    const failures: { source: IndexSource; month: string; page: number; code: string }[] = [];
    const blocked = new Set<IndexSource>();
    const result = (paused = false) => ({ pages, cursor: legacyCursor(positions), positions, complete: indexSources.every((s) => positions[s] === null), failures, paused });
    if (result().complete) return result();
    if (at && started >= at && started - at < 3000) return result(true);
    for (let i = 0; i < 4 && this.now() - started < 24000; i++) {
      const active = indexSources.filter((s) => positions[s] && !blocked.has(s));
      if (!active.length) break;
      const rows = await Promise.all(active.map(async (source) => {
        const p = positions[source]!;
        try {
          const data = await this.page(source, p.month, p.page);
          if (!this.persisted.has(data)) {
            try {
              await this.store!.write(`roundup-index/v1/${source}/${p.month}/${p.page}.json`, JSON.stringify(data));
              this.persisted.add(data);
            } catch { throw new IndexFailure("archive_page_write_failed"); }
          }
          if (data.next && p.page === 9999) throw new IndexFailure("archive_page_limit");
          return { source, next: data.next ? { month: p.month, page: p.page + 1 } : earlier(p.month) };
        } catch (error) {
          const failure = { source, ...p, code: indexFailureCode(error) };
          failures.push(failure);
          blocked.add(source);
          console.error("ROMNOA roundup_index_record_failed", failure);
          return null;
        }
      }));
      const next = { ...positions };
      let advanced = 0;
      for (const row of rows) if (row) { next[row.source] = row.next; advanced++; }
      if (!advanced) break;
      try {
        await this.store.write(path, JSON.stringify({ version: 2, positions: next, cursor: legacyCursor(next), at: this.now() }));
      } catch {
        throw new IndexFailure("archive_progress_write_failed");
      }
      positions = next;
      pages += advanced;
    }
    return result();
  }
}
export const roundupIndex = new RoundupIndex(
  archiveConfigured() ? blobStore : null,
);
