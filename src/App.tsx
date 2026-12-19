import { SavedTopicFilters } from "./components/SavedTopicFilters";
import { useSavedTopics } from "./lib/use-saved-topics";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRegisterSW } from "virtual:pwa-register/react";
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  ChevronRight,
  Clock3,
  Grid2X2,
  Home,
  Leaf,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  WifiOff,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ArticleRow } from "./components/ArticleRow";
import { BookmarkTransfer } from "./components/BookmarkTransfer";
import { ShareRomnoa } from "./components/ShareRomnoa";
import { Reader } from "./components/Reader";
import { YahooNews } from "./components/YahooNews";
import { yahooCategories } from "./lib/yahoo-model";
import { HomeFilters, CategoryChips } from "./components/HomeFilters";
import { DayTitle, dayLabel } from "./components/DateFilter";
import { SortControl } from "./components/SortControl";
import { ArticleSearch } from "./components/ArticleSearch";
import { MySearch } from "./components/MySearch";
import { mergeLocalSearch, searchDay } from "./lib/search-results";
import { useSearch, savedArticleCollection } from "./lib/use-search";
import {
  normalizeSearch,
  validSearch,
  type SearchScope,
} from "./lib/search-model";
import { useDiscovery } from "./lib/use-discovery";
import { japanDay, shiftDay } from "./lib/discovery-model";
import {
  articleDate,
  categories,
  filterArticles,
  groupArticles,
  sourceInfo,
  type Article,
  type Category,
  type Sort,
} from "./lib/model";
import {
  loadPreferences,
  markRead,
  persistPreferences,
  type Preferences,
} from "./lib/storage";
import { useFeed } from "./lib/use-feed";

type Tab = "home" | "search" | "categories" | "saved" | "settings";
const tabs: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "ホーム", icon: Home },
  { id: "search", label: "検索", icon: Search },
  { id: "categories", label: "カテゴリ", icon: Grid2X2 },
  { id: "saved", label: "保存", icon: Bookmark },
  { id: "settings", label: "設定", icon: Settings2 },
];
const categoryDescriptions: Record<string, string> = {
  ニュース: "世の中の、いまを知る",
  暮らし: "毎日のこと、気になること",
  エンタメ: "好きな作品、新しい楽しみ",
  ゲーム: "遊びの話を、もっと",
  テクノロジー: "ちょっと先の、あたりまえ",
  話題: "思わず誰かに話したい",
};

type ReaderSelection = {
  articles: Article[];
  index: number;
  from?: string;
  collection?: string;
  collections?: Record<string, string>;
  resolved?: { index: number; article: Article; from: string };
};

export default function App() {
  const [initial] = useState(loadPreferences);
  const [prefs, setPrefs] = useState<Preferences>(initial.value);
  const prefsRef = useRef(prefs);
  const [notice, setNotice] = useState(initial.warning);
  const [tab, setTab] = useState<Tab>("home");
  const [channel, setChannel] = useState<"roundup" | "yahoo">("yahoo");
  const [category, setCategory] = useState<Category>("すべて");
  const [yahooCategory, setYahooCategory] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [shelfQuery, setShelfQuery] = useState("");
  const query =
    tab === "search" ? searchQuery : tab === "saved" ? shelfQuery : "";
  const setQuery = (value: string) =>
    tab === "search" ? setSearchQuery(value) : setShelfQuery(value);
  const [homeSort, setHomeSort] = useState<Sort>("newest");
  const [searchSort, setSearchSort] = useState<Sort>("newest");
  const [shelfOrder, setShelfOrder] = useState<"saved" | "date">("saved");
  const [shelfSort, setShelfSort] = useState<Sort>("newest");
  const sort =
    tab === "search" ? searchSort : tab === "saved" ? shelfSort : homeSort;
  const setSort = (value: Sort) =>
    tab === "search"
      ? setSearchSort(value)
      : tab === "saved"
        ? setShelfSort(value)
        : setHomeSort(value);
  const [date, setDate] = useState("");
  // News home: the day's topics or 新着. One date is shared by every home
  // view (news トピックス・新着, roundup 新着・人気); "" means today, live.
  const [yahooView, setYahooView] = useState<"topics" | "latest">("topics");
  const [newsFirstDay, setNewsFirstDay] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResultPage, setSearchResultPage] = useState(1);
  const [searchScope, setSearchScope] = useState<SearchScope>("title");
  const [mySearchOpen, setMySearchOpen] = useState(false);
  const [savedView, setSavedView] = useState<"saved" | "history">("saved");
  const [searchUnreadOnly, setSearchUnreadOnly] = useState(false);
  const [homeUnreadOnly, setHomeUnreadOnly] = useState(false);
  // Search period, as in news search: empty means every date.
  const [searchFrom, setSearchFrom] = useState("");
  const [searchTo, setSearchTo] = useState("");
  const searchPeriod = !!(searchFrom || searchTo);
  const invalidSearchPeriod = !!(searchFrom && searchTo && searchFrom > searchTo);
  const [ngInput, setNgInput] = useState("");
  const [expanded, setExpanded] = useState<string[]>([]);
  const [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [readerTrail, setReaderTrail] = useState<ReaderSelection[]>([]);
  const [systemDark, setSystemDark] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const {
    feed,
    loading: feedLoading,
    error: feedError,
    offline,
    cached: feedCached,
    storageError: feedStorageError,
    refresh: refreshFeed,
  } = useFeed();
  const yahooActive =
    channel === "yahoo" && ["home", "search", "saved"].includes(tab);
  const searchActive = tab === "search" && !yahooActive && !!searchTerm;
  const [yahooRefresh, setYahooRefresh] = useState(0);
  const [yahooBusy, setYahooBusy] = useState(false);
  const pastSearch = useSearch(
    searchActive && !invalidSearchPeriod ? searchTerm : "",
    searchScope,
    searchFrom,
    searchTo,
  );
  const discoveryMode =
    tab === "home" && !yahooActive && !searchActive
      ? sort === "popular"
        ? "popular"
        : // Today is the live feed; a past day comes from the day's archive.
          date && date !== japanDay()
          ? "date"
          : null
      : null;
  // The popular view ranks one day at a time, starting with today; it never
  // mixes every fetched day into one ranking.
  const popularHome =
    tab === "home" && !yahooActive && !searchActive && sort === "popular";
  useEffect(() => {
    if (popularHome && !date) setDate(japanDay());
  }, [popularHome, date]);
  // The oldest day the current home view can show.
  const homeMinDay = yahooActive
    ? yahooView === "topics"
      ? shiftDay(japanDay(), -6)
      : newsFirstDay && newsFirstDay < japanDay()
        ? newsFirstDay
        : japanDay()
    : "2005-01-01";
  const discovery = useDiscovery(
    discoveryMode,
    popularHome && !date ? japanDay() : date,
  );
  const viewFeed = searchActive
    ? pastSearch.data
    : discoveryMode
      ? discovery.data
      : feed;
  const loading = searchActive
    ? pastSearch.loading
    : discoveryMode
      ? discovery.loading
      : feedLoading;
  const error = searchActive
    ? pastSearch.error
    : discoveryMode
      ? discovery.error
      : feedError;
  const cached = searchActive
    ? false
    : discoveryMode
      ? discovery.cached
      : feedCached;
  const storageError = discoveryMode
    ? discovery.storageError
    : feedStorageError;
  const headerBusy = yahooActive ? yahooBusy : loading;
  const refresh = searchActive
    ? pastSearch.refresh
    : discoveryMode
      ? discovery.refresh
      : refreshFeed;
  const fullPopularity =
    discoveryMode === "popular" && discovery.data?.rankingBasis === "bookmarks";
  const effectiveSort =
    sort === "popular" &&
    ((searchActive && !pastSearch.data?.bookmarks) ||
      (fullPopularity && !discovery.data?.bookmarks))
      ? "newest"
      : sort;
  const ranks = useMemo(
    () =>
      Object.fromEntries(
        (discovery.data?.ranks || []).map((r) => [r.id, r.rank]),
      ),
    [discovery.data],
  );
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW: (_url, registration) => {
      void registration?.update();
    },
  });
  const scrollPositions = useRef<Record<string, number>>({});
  const viewKey = `${tab}:${channel}:${category}:${savedView}${searchActive ? `:search:${searchTerm}:${searchScope}:${sort}` : discoveryMode ? `:${sort}:${date}` : ""}`;
  const previousView = useRef(viewKey);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const dark =
    prefs.theme === "dark" || (prefs.theme === "system" && systemDark);
  function update(next: Preferences | ((prev: Preferences) => Preferences)) {
    const value = typeof next === "function" ? next(prefsRef.current) : next;
    prefsRef.current = value;
    setPrefs(value);
    if (!persistPreferences(value))
      setNotice(
        "端末に保存できませんでした。容量やブラウザの設定をご確認ください。この変更は再起動すると失われます。",
      );
  }
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const change = () => setSystemDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.font = prefs.fontSize;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", dark ? "#151d19" : "#f7f8f4");
  }, [dark, prefs.fontSize]);
  useEffect(() => {
    const listener = (e: StorageEvent) => {
      if (e.key === "romnoa:preferences:v1") {
        const result = loadPreferences();
        prefsRef.current = result.value;
        setPrefs(result.value);
        if (result.warning) setNotice(result.warning);
      }
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, []);
  useLayoutEffect(() => {
    if (previousView.current !== viewKey) {
      previousView.current = viewKey;
      window.scrollTo(0, scrollPositions.current[viewKey] || 0);
    }
  }, [viewKey]);
  useEffect(() => {
    const key = `romnoa:scroll:${viewKey}`;
    try {
      const saved = Number(sessionStorage.getItem(key));
      if (saved) requestAnimationFrame(() => window.scrollTo(0, saved));
    } catch {
      /* best effort */
    }
    const save = () => {
      scrollPositions.current[viewKey] = window.scrollY;
      try {
        sessionStorage.setItem(key, String(window.scrollY));
      } catch {
        /* best effort */
      }
    };
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, [viewKey]);
  // Restore after asynchronous feed loading makes the list tall enough.
  useEffect(() => {
    if (feed && tab === "home") {
      try {
        const y = Number(sessionStorage.getItem(`romnoa:scroll:${viewKey}`));
        if (y) requestAnimationFrame(() => window.scrollTo(0, y));
      } catch {
        /* best effort */
      }
    }
  }, [feed]);

  const all = feed?.articles || [];
  const searchArticles = useMemo(
    () =>
      mergeLocalSearch(
        pastSearch.data?.articles || [],
        [...prefs.saved, ...prefs.history.map((h) => h.article)],
        searchTerm,
      ),
    [pastSearch.data, prefs.saved, prefs.history, searchTerm],
  );
  const remoteSearchIds = useMemo(
    () => new Set(pastSearch.data?.articles.map((a) => a.id) || []),
    [pastSearch.data],
  );
  const localSearchCount = searchArticles.filter(
    (a) => !remoteSearchIds.has(a.id),
  ).length;
  const base =
    tab === "saved"
      ? savedView === "saved"
        ? prefs.saved
        : prefs.history.map((h) => h.article)
      : searchActive
        ? searchArticles
        : discoveryMode
          ? discovery.data?.articles || []
          : tab === "search" && !query
            ? []
            : all;
  const listedArticles = useMemo(() => {
    const filtered = filterArticles(base, {
      category,
      query: searchActive || (tab === "saved" && savedView === "saved") ? "" : query,
      sort: effectiveSort,
      read: prefs.read,
      hiddenSources: prefs.hiddenSources,
      ngWords: prefs.ngWords,
      ranks,
      includeUnmeasured: searchActive || fullPopularity,
      popularity: searchActive
        ? pastSearch.data?.bookmarks || undefined
        : fullPopularity
          ? discovery.data?.bookmarks || undefined
          : undefined,
    });
    const inPeriod = (a: (typeof filtered)[number]) => {
      if (!searchPeriod || invalidSearchPeriod) return true;
      const day = a.publishedAt ? japanDay(a.publishedAt) : "";
      return !!day && (!searchFrom || day >= searchFrom) && (!searchTo || day <= searchTo);
    };
    const visible = filtered.filter(
      (a) =>
        (tab === "search"
          ? (!searchUnreadOnly || !prefs.read[a.id]) && inPeriod(a)
          : tab !== "home" || !homeUnreadOnly || !prefs.read[a.id]),
    );
    if (tab === "saved" && savedView === "saved" && shelfOrder === "saved") {
      const positions = new Map(prefs.saved.map((a, i) => [a.id, i]));
      return visible.sort(
        (a, b) => positions.get(a.id)! - positions.get(b.id)!,
      );
    }
    if (tab === "saved" && savedView === "history")
      return visible.sort(
        (a, b) =>
          prefs.history.find((h) => h.article.id === b.id)!.at -
          prefs.history.find((h) => h.article.id === a.id)!.at,
      );
    return visible;
  }, [
    base,
    category,
    query,
    effectiveSort,
    prefs,
    tab,
    savedView,
    shelfOrder,
    ranks,
    searchActive,
    fullPopularity,
    discovery.data,
    pastSearch.data,
    searchUnreadOnly,
    homeUnreadOnly,
    searchFrom,
    searchTo,
    searchPeriod,
    invalidSearchPeriod,
  ]);
  const savedTopics = useSavedTopics(listedArticles, tab === "saved" && savedView === "saved");
  const articles = savedTopics.articles;
  const groups = useMemo(
    () => groupArticles(articles, prefs.groupSimilar && sort !== "popular"),
    [articles, prefs.groupSimilar, sort],
  );
  const searchResultPages = Math.max(1, Math.ceil(groups.length / 100));
  const displayedResultPage = Math.min(searchResultPage, searchResultPages);
  const displayedGroups = searchActive
    ? groups.slice((displayedResultPage - 1) * 100, displayedResultPage * 100)
    : groups;
  useEffect(() => setSearchResultPage(1), [
    searchTerm, searchScope, searchFrom, searchTo, category, searchUnreadOnly, sort,
  ]);
  const savedIds = new Set(prefs.saved.map((a) => a.id));
  const selected = selection && selection.resolved?.index === selection.index
    ? selection.resolved.article
    : selection?.articles[selection.index];
  const filteredCount = filterArticles(all, {
    category: "すべて",
    query: "",
    hiddenSources: prefs.hiddenSources,
    ngWords: prefs.ngWords,
    sort: "newest",
    read: prefs.read,
  });

  function navigate(next: Tab) {
    setSelection(null);
    window.dispatchEvent(new Event("romnoa:close-yahoo-reader"));
    scrollPositions.current[viewKey] = window.scrollY;
    setTab(next);
    setShelfQuery("");
    setCategory("すべて");
  }
  function chooseCategory(next: Category) {
    setChannel("roundup");
    scrollPositions.current[viewKey] = window.scrollY;
    setCategory(next);
    setTab("home");
    setQuery("");
  }
  function toggleSaved(article: Article) {
    if (!savedIds.has(article.id) && prefs.saved.length >= 200) {
      setNotice(
        "保存は200件までです。不要な記事の保存を解除してから追加してください。",
      );
      return;
    }
    update((p) => ({
      ...p,
      saved: p.saved.some((a) => a.id === article.id)
        ? p.saved.filter((a) => a.id !== article.id)
        : [article, ...p.saved],
    }));
  }
  function open(article: Article, sequence = articles) {
    setReaderTrail([]);
    update((p) => markRead(p, article));
    setSelection({
      articles: sequence,
      index: sequence.findIndex((a) => a.id === article.id),
      collections: searchActive
        ? Object.fromEntries(
            sequence.flatMap((a) => {
              const context =
                pastSearch.collections[a.id] || savedArticleCollection(a.id);
              return context ? [[a.id, context]] : [];
            }),
          )
        : undefined,
      collection: searchActive
        ? undefined
        : discoveryMode
          ? discovery.data?.collection || (date ? `date:${date}` : "popular")
          : tab === "saved"
            ? savedArticleCollection(article.id) ||
              (article.publishedAt
                ? `date:${japanDay(article.publishedAt)}`
                : "popular")
            : undefined,
    });
  }
  function toggleRead(article: Article) {
    update((p) => {
      if (!p.read[article.id]) return markRead(p, article);
      const read = { ...p.read };
      delete read[article.id];
      return { ...p, read };
    });
  }
  function addNg() {
    const word = ngInput.trim();
    if (!word || prefs.ngWords.includes(word)) return;
    if (prefs.ngWords.length >= 50) {
      setNotice("NGワードは50件まで登録できます。");
      return;
    }
    update((p) => ({ ...p, ngWords: [...p.ngWords, word] }));
    setNgInput("");
  }
  function switchChannel(next: "roundup" | "yahoo") {
    if (next === channel && tab !== "settings") return;
    if (tab === "settings") setTab("home");
    setSelection(null);
    setReaderTrail([]);
    window.dispatchEvent(new Event("romnoa:close-yahoo-reader"));
    setChannel(next);
  }
  const channelSwitch = (
    <div className="channel-switch" role="group" aria-label="配信チャンネル">
      <button
        type="button"
        className={channel === "yahoo" ? "selected" : ""}
        aria-pressed={channel === "yahoo"}
        onClick={() => switchChannel("yahoo")}
      >
        ニュース
      </button>
      <button
        type="button"
        className={channel === "roundup" ? "selected" : ""}
        aria-pressed={channel === "roundup"}
        onClick={() => switchChannel("roundup")}
      >
        まとめ
      </button>
    </div>
  );
  const showList = tab === "home" || tab === "search" || tab === "saved";
  const readerBottomNav = (
    <nav
      className="bottom-nav reader-bottom-nav"
      aria-label="記事内のナビゲーション"
    >
      {tabs.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          className={tab === id ? "active" : ""}
          aria-current={tab === id ? "page" : undefined}
          onClick={() => navigate(id)}
        >
          <Icon size={21} strokeWidth={tab === id ? 2 : 1.6} />
          <span>{label}</span>
          {id === "saved" && prefs.saved.length > 0 && <i />}
        </button>
      ))}
    </nav>
  );
  function startSearch(value: string) {
    const term = normalizeSearch(value);
    if (!validSearch(term)) return;
    pastSearch.reset();
    setSearchQuery(term);
    setSearchTerm(term);
    setDate("");
    setCategory("すべて");
    setTab("search");
  }
  return (
    <>
      <a className="skip-link" href="#main">
        本文へ移動
      </a>
      <div className="app-shell">
        <aside className="sidebar">
          <a className="brand" href="/" aria-label="ROMNOA ホーム">
            <img src="/icon.svg" alt="" />
            <span>
              ROMNOA<small>Read freely.</small>
            </span>
          </a>
          <nav className="desktop-nav" aria-label="メインナビゲーション">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => navigate(id)}
                className={tab === id ? "active" : ""}
                aria-current={tab === id ? "page" : undefined}
                aria-label={label}
                aria-describedby={
                  id === "saved" && prefs.saved.length > 0
                    ? "desktop-saved-count"
                    : undefined
                }
              >
                <Icon size={20} strokeWidth={1.7} />
                {label}
                {id === "saved" && prefs.saved.length > 0 && (
                  <span className="nav-count" id="desktop-saved-count">
                    {prefs.saved.length}
                  </span>
                )}
              </button>
            ))}
          </nav>
          <div className="sidebar-categories">
            <span className="eyebrow">YOUR INTERESTS</span>
            {categories.slice(1).map((c) => (
              <button key={c} onClick={() => chooseCategory(c)}>
                <span className={`category-dot dot-${categories.indexOf(c)}`} />
                {c}
              </button>
            ))}
          </div>
          <div className="sidebar-footer">
            <Leaf size={20} strokeWidth={1.4} />
            <p>
              ひと息ついて、
              <br />
              読みたいものを。
            </p>
            <span>ROMNOA · ロムノア</span>
            <small>ROMNOA · v0.1</small>
          </div>
        </aside>

        <div className="main-shell">
          <header className="topbar">
            <a className="mobile-brand" href="/">
              <img src="/icon.svg" alt="" />
              ROMNOA
            </a>
            <span className="topbar-label">あなたの、読む時間。</span>
            <div className="topbar-tools">
              {channelSwitch}
              <button
                className={`icon-button topbar-refresh ${headerBusy ? "refreshing" : ""}`}
                aria-label={yahooActive ? "Yahooニュースを更新" : "記事を更新"}
                disabled={headerBusy}
                onClick={() =>
                  yahooActive ? setYahooRefresh((n) => n + 1) : void refresh()
                }
              >
                <RefreshCw size={19} />
              </button>
            </div>
          </header>
          <main
            id="main"
            className={tab === "home" ? "main-content is-home" : "main-content"}
          >
            <div
              className={`page-heading ${tab === "home" ? "home-heading" : ""}`}
            >
              {tab === "home" ? (
                // The day bar lives in the title row: ‹ 今日の記事 ›
                <DayTitle
                  date={date || japanDay()}
                  onChange={setDate}
                  min={homeMinDay}
                  headingRef={headingRef}
                  suffix={yahooActive ? "のニュース" : "の記事"}
                />
              ) : (
              <h1 ref={headingRef}>
                {tab === "search"
                    ? "記事を探す"
                    : tab === "categories"
                      ? "カテゴリ"
                      : tab === "saved"
                        ? "あなたの本棚"
                        : "設定"}
              </h1>
              )}
              {tab === "home" && yahooActive && (
                <div className="home-actions">
                  <div
                    className="segmented quick-sort"
                    aria-label="ニュースの表示切替"
                  >
                    <button
                      className={yahooView === "topics" ? "selected" : ""}
                      aria-pressed={yahooView === "topics"}
                      onClick={() => {
                        setYahooView("topics");
                        setYahooCategory("all");
                      }}
                    >
                      トピックス
                    </button>
                    <button
                      className={yahooView === "latest" ? "selected" : ""}
                      aria-pressed={yahooView === "latest"}
                      onClick={() => setYahooView("latest")}
                    >
                      新着
                    </button>
                  </div>
                </div>
              )}
              {tab === "home" && !yahooActive && (
                <div className="home-actions">
                  <div
                    className="segmented quick-sort"
                    aria-label="記事の表示切替"
                  >
                    <button
                      className={sort === "newest" ? "selected" : ""}
                      aria-pressed={sort === "newest"}
                      onClick={() => setHomeSort("newest")}
                    >
                      新着
                    </button>
                    <button
                      className={sort === "popular" ? "selected" : ""}
                      aria-pressed={sort === "popular"}
                      onClick={() => {
                        setHomeSort("popular");
                        if (!date) setDate(japanDay());
                      }}
                    >
                      人気
                    </button>
                  </div>
                </div>
              )}
            </div>

            {(notice || storageError) && (
              <div className="status-banner warning" role="alert">
                <span>
                  {notice ||
                    "記事を端末にキャッシュできませんでした。オフライン表示は利用できない場合があります。"}
                </span>
                <button
                  className="icon-button"
                  onClick={() => setNotice("")}
                  aria-label="通知を閉じる"
                >
                  <X size={17} />
                </button>
              </div>
            )}
            {needRefresh && (
              <div className="status-banner">
                <span>新しいバージョンを利用できます。</span>
                <button
                  className="text-button"
                  onClick={() => void updateServiceWorker(true)}
                >
                  更新する
                </button>
              </div>
            )}
            {offline && (
              <div className="status-banner" role="status">
                <WifiOff size={18} />
                オフラインです。端末に残っている記事と保存内容を表示します。
              </div>
            )}
            {!yahooActive && error && (
              <div className="status-banner warning" role="status">
                <span>{error}</span>
                <button
                  className="text-button"
                  onClick={() => void refresh()}
                  disabled={loading}
                >
                  再試行
                </button>
              </div>
            )}
            {!yahooActive &&
              viewFeed?.sources.some((s) => s.status !== "ok") && (
                <div className="status-banner warning" role="status">
                  {viewFeed.sources
                    .filter((s) => s.status !== "ok")
                    .map(
                      (s) =>
                        `${sourceInfo.find((x) => x.id === s.id)!.name}: ${s.status === "cached" ? "取得に失敗したため、前回の記事を表示中" : "現在取得できません"}`,
                    )
                    .join(" / ")}
                </div>
              )}

            {yahooActive && tab === "home" && (
              <>
                {yahooView === "topics" && date && date < shiftDay(japanDay(), -6) && (
                  <p className="yahoo-note" role="status">
                    トピックスは過去7日分まで表示できます。
                  </p>
                )}
                {yahooView === "latest" && date && date < (newsFirstDay || japanDay()) && (
                  <p className="yahoo-note" role="status">
                    新着はROMNOAが記録を始めた日（{dayLabel(newsFirstDay || japanDay())}）から表示できます。
                  </p>
                )}
              </>
            )}
            <YahooNews
              active={yahooActive}
              homeView={yahooView}
              onHomeView={setYahooView}
              topicDate={date || japanDay()}
              newsDate={date || undefined}
              onFirstDay={setNewsFirstDay}
              mode={
                tab === "search" ? "search" : tab === "saved" ? "saved" : "home"
              }
              onSearch={() => navigate("search")}
              bottomNav={readerBottomNav}
              channelSwitch={channelSwitch}
              ngWords={prefs.ngWords}
              category={yahooCategory}
              onCategory={setYahooCategory}
              refreshSignal={yahooRefresh}
              onBusyChange={setYahooBusy}
            />
            {showList && !yahooActive && (
              <div className="reading-layout">
                <section
                  className="feed-column"
                  aria-label={
                    tab === "saved"
                      ? "保存した記事"
                      : tab === "search"
                        ? "記事の検索結果"
                        : "新着記事"
                  }
                >
                  {tab === "saved" && (
                    <div className="segmented shelf-tabs">
                      <button
                        className={savedView === "saved" ? "selected" : ""}
                        aria-pressed={savedView === "saved"}
                        onClick={() => setSavedView("saved")}
                      >
                        <Bookmark size={16} />
                        保存した記事<span>{prefs.saved.length}</span>
                      </button>
                      <button
                        className={savedView === "history" ? "selected" : ""}
                        aria-pressed={savedView === "history"}
                        onClick={() => setSavedView("history")}
                      >
                        <Clock3 size={16} />
                        閲覧履歴
                      </button>
                    </div>
                  )}
                  {tab === "search" ? (
                    <>
                      <ArticleSearch
                        query={query}
                        active={searchTerm}
                        scope={searchScope}
                        onScope={(scope) => {
                          pastSearch.reset();
                          setSearchScope(scope);
                        }}
                        onQuery={(value) => {
                          setQuery(value);
                          if (!value) {
                            setSearchTerm("");
                          }
                        }}
                        onSubmit={() => startSearch(query)}
                        onClear={() => {
                          setQuery("");
                          setSearchTerm("");
                        }}
                        onLocal={() => {
                          setQuery("");
                          setSearchTerm("");
                        }}
                        extra={
                          <button
                            type="button"
                            className="text-button my-search-toggle"
                            aria-expanded={mySearchOpen}
                            onClick={() => setMySearchOpen(!mySearchOpen)}
                          >
                            マイ検索
                          </button>
                        }
                      />
                      {/* The same period filter as news search. */}
                      <fieldset className="yahoo-period search-period">
                        <legend>期間（未指定は全期間）</legend>
                        <label>
                          開始日{" "}
                          <input
                            type="date"
                            aria-label="期間の開始日"
                            min="2005-01-01"
                            value={searchFrom}
                            max={searchTo || japanDay()}
                            onChange={(e) => setSearchFrom(e.target.value)}
                          />
                        </label>
                        <label>
                          終了日{" "}
                          <input
                            type="date"
                            aria-label="期間の終了日"
                            value={searchTo}
                            min={searchFrom || "2005-01-01"}
                            max={japanDay()}
                            onChange={(e) => setSearchTo(e.target.value)}
                          />
                        </label>
                        {searchPeriod && (
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => {
                              setSearchFrom("");
                              setSearchTo("");
                            }}
                          >
                            全期間に戻す
                          </button>
                        )}
                      </fieldset>
                      {invalidSearchPeriod && (
                        <p role="alert" className="yahoo-note">
                          開始日は終了日以前にしてください。
                        </p>
                      )}
                      {mySearchOpen && (
                        <MySearch
                          onSearch={(term) => startSearch(term)}
                          onClose={() => setMySearchOpen(false)}
                        />
                      )}
                    </>
                  ) : tab === "saved" && savedView === "saved" ? (
                    <SavedTopicFilters topics={savedTopics.topics} selected={savedTopics.selected} onSelect={savedTopics.select} query={savedTopics.query} onQuery={savedTopics.setQuery} />
                  ) : tab === "saved" ? (
                    <div className="search-box">
                      <Search size={18} />
                      <input
                        type="search"
                        placeholder="気になるキーワードを検索"
                        aria-label="記事を検索"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                      {query && (
                        <button
                          className="icon-button"
                          aria-label="検索をクリア"
                          onClick={() => setQuery("")}
                        >
                          <X size={16} />
                        </button>
                      )}
                    </div>
                  ) : null}
                  {tab === "home" ? (
                    <HomeFilters
                      category={category}
                      onCategory={setCategory}
                      date={date}
                      onDate={setDate}
                      sort={sort}
                      onSort={setSort}
                    />
                  ) : (
                    <CategoryChips category={category} onChange={setCategory} />
                  )}
                  {searchActive && (
                    <div className="search-results-note" role="status">
                      {pastSearch.searching && (
                        <p>
                          公開アーカイブも検索中です。見つかった記事を順次追加します。
                        </p>
                      )}
                      {!pastSearch.searching &&
                        pastSearch.data &&
                        !searchArticles.length &&
                        !!pastSearch.data.nextSources.length && (
                          <p>
                            ここまで一致する記事はありません。「検索を続ける」でアーカイブを確認できます。
                          </p>
                        )}
                      {pastSearch.data?.archive && <p>{pastSearch.data.archive.complete ? "アーカイブ検索完了" : `${pastSearch.data.archive.month} ${pastSearch.searching ? "のアーカイブを確認中" : "まで検索・未完了"}`} · 確認済み {pastSearch.data.archive.pages}ページ</p>}
                      <details>
                        <summary>
                          検索期間：
                          {searchPeriod && !invalidSearchPeriod
                            ? `${searchFrom ? dayLabel(searchFrom) : "最初"} 〜 ${searchTo ? dayLabel(searchTo) : "今日"}（指定期間のアーカイブを検索）`
                            : "公開アーカイブ全期間（2005年以降）"}
                        </summary>
                      <p>
                        表示件数は確認済みの記事数です。検索完了までは増える場合があります。初回は過去記事の確認に時間がかかります。
                      </p>
                      {!pastSearch.data?.archive && pastSearch.data?.searchedRange.from && (
                        <p>
                          ここまで確認した記事の日付：
                          {searchDay(
                            pastSearch.data.searchedRange.from,
                          )} 〜 {searchDay(pastSearch.data.searchedRange.to)}
                          （配信元の検索結果 {pastSearch.page}ページ分）
                        </p>
                      )}
                      {!pastSearch.searching &&
                        pastSearch.data &&
                        pastSearch.archiveDone &&
                        !error && (
                          <p>
                            指定期間の公開アーカイブを最後まで確認しました。削除済み・非公開の記事は含みません。
                          </p>
                        )}
                      {!!localSearchCount && (
                        <p>
                          保存・履歴のタイトルに一致した記事 {localSearchCount}
                          件も含めています。日付不明の記事も対象です。
                        </p>
                      )}
                      <p>
                        {searchScope === "title"
                          ? "タイトルに検索語が含まれる記事だけを表示します。"
                          : "タイトルと記事本文で照合しています。おすすめ欄・関連記事・広告・リンクの文字は検索対象から除外します。"}{" "}
                        複数の語はすべて含む記事を探します。
                      </p>
                      {!!pastSearch.data?.excludedCount && (
                        <p>
                          検索語が一致しない候補 {pastSearch.data.excludedCount}
                          件を除外しました。
                        </p>
                      )}
                      {!!pastSearch.data?.unverifiedCount && (
                        <p>
                          本文を確認できなかった{" "}
                          {pastSearch.data.unverifiedCount}
                          件は表示していません。時間をおいて更新すると再確認できます。
                        </p>
                      )}
                      <p>
                        人気順は、ここまで取得した記事のはてなブックマーク数順です。端末の保存・履歴だけにある記事は人気データがないため末尾に表示します。
                      </p>
                      {pastSearch.data?.bookmarks === null && (
                        <p>
                          人気データを取得できませんでした。新着順で表示しています。
                        </p>
                      )}
                      </details>
                    </div>
                  )}
                  {discoveryMode && (
                    <details
                      className="discovery-note"
                      open={
                        cached ||
                        !!error ||
                        (fullPopularity &&
                          discovery.data?.bookmarks === null) ||
                        !!discovery.data?.partialSources.length
                      }
                    >
                      <summary>順位・取得範囲について</summary>
                      <div role="status">
                        {sort === "popular" ? (
                          fullPopularity ? (
                            <>
                              <p>
                                {date
                                  ? `${dayLabel(date)}に掲載された記事を、実際のはてなブックマーク数順で表示しています。日付は上の「前の日・次の日」で変えられます。`
                                  : "新着の全記事と配信元の人気記事を対象に、実際のはてなブックマーク数順で表示しています。"}
                              </p>
                              <p>
                                取得できた記事を全件含めています。配信元サイト独自の閲覧数順位や、過去のその日の順位の再現ではありません。
                              </p>
                              {discovery.data?.bookmarks === null && (
                                <p>
                                  人気データを取得できませんでした。記事を減らさず、新着順で全件表示しています。
                                </p>
                              )}
                              {!!discovery.data?.partialSources.length && (
                                <p>
                                  一部の配信情報を取得できなかったため、確認できた記事を全件表示しています。
                                </p>
                              )}
                            </>
                          ) : (
                            <>
                              <p>
                                配信元の現在の人気順を、サイト別に表示しています。
                              </p>
                              <p>
                                ハムスター速報：直近1週間／アルファルファモザイク：掲載中のTOP6（集計期間非公表）
                              </p>
                              {date && (
                                <p>
                                  {dayLabel(date)}
                                  掲載の記事で絞り込み中。過去の人気順位ではありません。
                                </p>
                              )}
                            </>
                          )
                        ) : (
                          <p>
                            {date && dayLabel(date)}
                            （日本時間）の記事を、配信元の日付別ページから取得しています。
                          </p>
                        )}
                        {discovery.data?.limitedSources.length ? (
                          <p>
                            配信元の一覧の一部を表示しています。全件の取得は保証していません。
                          </p>
                        ) : null}
                        {discovery.data?.unavailableSources.length ? (
                          <p>
                            {discovery.data.unavailableSources
                              .map(
                                (id) =>
                                  sourceInfo.find((s) => s.id === id)!.name,
                              )
                              .join("・")}
                            には、この日付の一覧がありません。検索タブのキーワード検索なら全期間から探せます。
                          </p>
                        ) : null}
                        {cached && <p>前回取得した情報を表示しています。</p>}
                        {error && (
                          <button className="text-button" onClick={refresh}>
                            この一覧を再試行
                          </button>
                        )}
                      </div>
                    </details>
                  )}
                  <div className="list-heading">
                    <h2>
                      {tab === "saved"
                        ? savedView === "history"
                          ? "最近読んだ記事"
                          : "保存した記事"
                        : searchActive
                          ? `「${searchTerm}」の検索結果`
                          : tab === "search"
                            ? "検索結果"
                            : sort === "popular"
                              ? "人気記事"
                              : date
                                ? "この日の記事"
                                : query
                                  ? "検索結果"
                                  : category === "すべて"
                                    ? "新着記事"
                                    : category}
                      <span>{searchActive ? articles.length : groups.length}</span>
                    </h2>
                    {tab === "saved" && savedView === "saved" && (
                      <label className="sort-control">
                        並び順{" "}
                        <select
                          aria-label="保存した記事の並び順"
                          value={shelfOrder}
                          onChange={(e) =>
                            setShelfOrder(e.target.value as "saved" | "date")
                          }
                        >
                          <option value="saved">保存した順</option>
                          <option value="date">記事の日付順</option>
                        </select>
                      </label>
                    )}
                    {(tab === "search" || tab === "home") && (
                      <label className="unread-only">
                        <input
                          type="checkbox"
                          checked={tab === "search" ? searchUnreadOnly : homeUnreadOnly}
                          onChange={(e) =>
                            (tab === "search" ? setSearchUnreadOnly : setHomeUnreadOnly)(
                              e.target.checked,
                            )
                          }
                        />
                        未読のみ
                      </label>
                    )}
                    {tab !== "home" && tab !== "saved" && (
                      <SortControl
                        sort={sort}
                        onChange={setSort}
                        popular={tab === "search" ? "bookmarks" : undefined}
                        popularityUnavailable={
                          searchActive && pastSearch.data?.bookmarks === null
                        }
                      />
                    )}
                  </div>
                  {query && !searchActive && !(tab === "saved" && savedView === "saved") && (
                    <p className="search-note">
                      取得済みの記事から検索しています。
                    </p>
                  )}
                  <div
                    className="article-list"
                    aria-busy={loading && !viewFeed && !articles.length}
                  >
                    {loading && !viewFeed && !articles.length ? (
                      <div
                        className="skeleton-list"
                        role="status"
                        aria-label="記事を読み込み中"
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <div className="skeleton-row" key={n}>
                            <i />
                            <span>
                              <b />
                              <b />
                              <b />
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : groups.length === 0 ? (
                      <div className="empty-state">
                        <BookOpen size={35} strokeWidth={1.2} />
                        <h3>
                          {tab === "saved"
                            ? savedView === "saved"
                              ? prefs.saved.length ? "この条件に一致する保存記事はありません" : "気になる記事を、ここに。"
                              : "読んだ記事がここに並びます"
                            : error
                              ? "記事を取得できませんでした"
                              : tab === "search" && !query
                                ? "キーワードで記事を探す"
                                : "表示する記事がありません"}
                        </h3>
                        <p>
                          {tab === "saved" && savedView === "saved"
                            ? prefs.saved.length ? "名前・キーワードやカテゴリの絞り込みを変更してください。" : "記事のしおりをタップすると、あとで読む記事を保存できます。"
                            : tab === "search" && !query
                              ? "名前やキーワードを入力し、「検索」で全期間の記事を探せます。"
                              : "検索・カテゴリ・配信元・NGワードの設定をご確認ください。"}
                        </p>
                        {(query || category !== "すべて" || date || (tab === "saved" && savedView === "saved" && (savedTopics.selected || savedTopics.query))) && (
                          <button
                            className="button secondary"
                            onClick={() => {
                              setQuery("");
                              savedTopics.select(null);
                              savedTopics.setQuery("");
                              setCategory("すべて");
                              setDate("");
                            }}
                          >
                            絞り込みを解除
                          </button>
                        )}
                        {tab === "home" && (
                          <button
                            className="text-button"
                            onClick={() => navigate("settings")}
                          >
                            配信元とNGワードを確認
                            <ArrowRight size={15} />
                          </button>
                        )}
                      </div>
                    ) : (
                      displayedGroups.map((group) => (
                        <div className="article-group" key={group[0].id}>
                          <ArticleRow
                            article={group[0]}
                            rank={
                              discoveryMode === "popular" && !fullPopularity
                                ? ranks[group[0].id]
                                : undefined
                            }
                            bookmarks={
                              searchActive
                                ? pastSearch.data?.bookmarks?.[group[0].id]
                                : fullPopularity
                                  ? discovery.data?.bookmarks?.[group[0].id]
                                  : undefined
                            }
                            local={
                              searchActive && !remoteSearchIds.has(group[0].id)
                            }
                            saved={savedIds.has(group[0].id)}
                            read={!!prefs.read[group[0].id]}
                            onOpen={() => open(group[0])}
                            onSave={() => toggleSaved(group[0])}
                          />
                          {group.length > 1 && (
                            <>
                              <button
                                className="similar-toggle"
                                aria-expanded={expanded.includes(group[0].id)}
                                onClick={() =>
                                  setExpanded((p) =>
                                    p.includes(group[0].id)
                                      ? p.filter((id) => id !== group[0].id)
                                      : [...p, group[0].id],
                                  )
                                }
                              >
                                似ている記事 {group.length - 1}件
                                <ChevronRight size={13} />
                              </button>
                              {expanded.includes(group[0].id) &&
                                group
                                  .slice(1)
                                  .map((a) => (
                                    <ArticleRow
                                      key={a.id}
                                      article={a}
                                      saved={savedIds.has(a.id)}
                                      read={!!prefs.read[a.id]}
                                      onOpen={() => open(a)}
                                      onSave={() => toggleSaved(a)}
                                    />
                                  ))}
                            </>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                  {searchActive && (
                    <nav
                      className="search-pagination"
                      aria-label="検索結果のページ移動"
                    >
                      {searchResultPages > 1 && <div className="result-pages">
                        <button className="button secondary" disabled={displayedResultPage <= 1} onClick={() => setSearchResultPage(n => Math.max(1,n-1))}>前の100件</button>
                        <span>{displayedResultPage} / {searchResultPages}</span>
                        <button className="button secondary" disabled={displayedResultPage >= searchResultPages} onClick={() => setSearchResultPage(n => n+1)}>次の100件</button>
                      </div>}
                      <span>
                        {pastSearch.searching ? "過去の記事を確認中…" : pastSearch.archiveDone ? "公開アーカイブ検索完了" : "検索は途中です"}
                      </span>
                      <button
                        className="button secondary"
                        onClick={pastSearch.searching ? pastSearch.pause : pastSearch.next}
                        disabled={pastSearch.archiveDone}
                      >
                        {pastSearch.searching ? "一時停止" : "検索を続ける"}
                      </button>
                    </nav>
                  )}
                  {tab === "home" && (
                    <footer className="feed-footer">
                      <span
                        className={`connection-dot ${offline || error ? "disconnected" : ""}`}
                      />
                      {viewFeed
                        ? `${cached ? "端末キャッシュ · " : ""}${articleDate(viewFeed.generatedAt)} 更新情報`
                        : "配信元の新着をお届けします"}
                      <span>
                        {date && date !== japanDay() && sort !== "popular"
                          ? "過去の日付は最大24時間キャッシュ"
                          : "取得間隔 約10分"}
                      </span>
                    </footer>
                  )}
                </section>
                <aside className="reading-aside">
                  <section className="aside-card">
                    <span className="eyebrow">YOUR READING</span>
                    <h3>今日も、自分のペースで。</h3>
                    <div className="reading-stats">
                      <div>
                        <strong>
                          {
                            filteredCount.filter((a) => !prefs.read[a.id])
                              .length
                          }
                        </strong>
                        <span>見つかる未読</span>
                      </div>
                      <div>
                        <strong>{prefs.saved.length}</strong>
                        <span>あとで読む</span>
                      </div>
                    </div>
                    <button
                      className="aside-link"
                      onClick={() => navigate("saved")}
                    >
                      本棚を開く
                      <ArrowRight size={15} />
                    </button>
                  </section>
                  <section className="aside-sources">
                    <span className="eyebrow">SOURCES</span>
                    <h3>新着を届けるサイト</h3>
                    {sourceInfo.map((s) => (
                      <div className="source-status" key={s.id}>
                        <span className={`tiny-monogram source-${s.id}`}>
                          {s.short}
                        </span>
                        <span>{s.name}</span>
                        <span
                          className={`source-indicator ${prefs.hiddenSources.includes(s.id) ? "muted" : feed?.sources.find((x) => x.id === s.id)?.status === "ok" ? "" : "muted"}`}
                        />
                      </div>
                    ))}
                    <button
                      className="text-button"
                      onClick={() => navigate("settings")}
                    >
                      配信元をカスタマイズ
                      <Settings2 size={14} />
                    </button>
                  </section>
                  <section className="small-note">
                    <BookOpen size={20} strokeWidth={1.4} />
                    <h3>気持ちよく、読むために。</h3>
                    <p>
                      記事はアプリ内リーダーで開きます。広告や外部の埋め込みを除き、記事の画像・動画を読みやすく表示します。配信元のページを開く操作は任意です。
                    </p>
                  </section>
                </aside>
              </div>
            )}

            {tab === "categories" && (
              <>
                <div className="category-grid">
                  {channel === "roundup"
                    ? categories.slice(1).map((c, i) => (
                        <button
                          className="category-card"
                          key={c}
                          onClick={() => chooseCategory(c)}
                        >
                          <span className={`category-number dot-${i + 1}`}>
                            0{i + 1}
                          </span>
                          <h2>{c}</h2>
                          <p>{categoryDescriptions[c]}</p>
                          <span className="category-card-footer">
                            {
                              filteredCount.filter((a) => a.category === c)
                                .length
                            }{" "}
                            件の記事
                            <ArrowRight size={18} />
                          </span>
                        </button>
                      ))
                    : yahooCategories.map((c, i) => (
                        <button
                          className="category-card"
                          key={c.id}
                          onClick={() => {
                            setYahooCategory(c.id);
                            setTab("home");
                          }}
                        >
                          <span
                            className={`category-number dot-${(i % 6) + 1}`}
                          >
                            {String(i + 1).padStart(2, "0")}
                          </span>
                          <h2>{c.label}</h2>
                          <span className="category-card-footer">
                            ニュースを見る <ArrowRight size={18} />
                          </span>
                        </button>
                      ))}
                </div>
                {channel === "roundup" && (
                  <p className="muted-note">
                    カテゴリは配信元の分類と記事タイトルから推定しています。
                  </p>
                )}
              </>
            )}

            {tab === "settings" && (
              <div className="settings-layout">
                <div className="settings-column">
                  <section className="settings-card">
                    <div className="settings-title">
                      <Sun size={19} />
                      <h2>読みやすさ</h2>
                    </div>
                    <label className="setting-row">
                      <span>
                        表示モード<small>端末に合わせることもできます</small>
                      </span>
                      <select
                        aria-label="表示モード"
                        value={prefs.theme}
                        onChange={(e) =>
                          update((p) => ({
                            ...p,
                            theme: e.target.value as Preferences["theme"],
                          }))
                        }
                      >
                        <option value="system">端末に合わせる</option>
                        <option value="light">ライト</option>
                        <option value="dark">ダーク</option>
                      </select>
                    </label>
                    <div className="setting-row">
                      <span>文字サイズ</span>
                      <div className="segmented font-options">
                        {(
                          [
                            ["small", "小"],
                            ["medium", "標準"],
                            ["large", "大"],
                          ] as const
                        ).map(([size, label]) => (
                          <button
                            key={size}
                            className={
                              prefs.fontSize === size ? "selected" : ""
                            }
                            aria-pressed={prefs.fontSize === size}
                            onClick={() =>
                              update((p) => ({ ...p, fontSize: size }))
                            }
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="setting-row">
                      <span>
                        似ている記事をまとめる
                        <small>タイトルが近い記事を折りたたみます</small>
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        checked={prefs.groupSimilar}
                        onChange={(e) =>
                          update((p) => ({
                            ...p,
                            groupSimilar: e.target.checked,
                          }))
                        }
                      />
                    </label>
                  </section>
                  <section className="settings-card">
                    <div className="settings-title">
                      <Grid2X2 size={19} />
                      <h2>配信元</h2>
                    </div>
                    <p className="setting-help">
                      表示するサイトを選べます。本文はアプリ内リーダーで開きます。
                    </p>
                    {sourceInfo.map((s) => (
                      <label className="setting-row source-setting" key={s.id}>
                        <span className={`tiny-monogram source-${s.id}`}>
                          {s.short}
                        </span>
                        <span>
                          {s.name}
                          <small>{new URL(s.url).hostname}</small>
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={`${s.name}を表示`}
                          checked={!prefs.hiddenSources.includes(s.id)}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              hiddenSources: e.target.checked
                                ? p.hiddenSources.filter((id) => id !== s.id)
                                : [...p.hiddenSources, s.id],
                            }))
                          }
                        />
                      </label>
                    ))}
                  </section>
                  <section className="settings-card">
                    <div className="settings-title">
                      <ShieldCheck size={19} />
                      <h2>NGワード</h2>
                    </div>
                    <p className="setting-help">
                      タイトルに含まれる記事を非表示にします。最大50件。
                    </p>
                    <form
                      className="ng-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        addNg();
                      }}
                    >
                      <input
                        aria-label="NGワード"
                        placeholder="表示したくないキーワード"
                        maxLength={80}
                        value={ngInput}
                        onChange={(e) => setNgInput(e.target.value)}
                      />
                      <button
                        className="button primary"
                        disabled={!ngInput.trim()}
                      >
                        <Plus size={17} />
                        追加
                      </button>
                    </form>
                    <div className="ng-tags">
                      {prefs.ngWords.length ? (
                        prefs.ngWords.map((word) => (
                          <button
                            key={word}
                            onClick={() =>
                              update((p) => ({
                                ...p,
                                ngWords: p.ngWords.filter((w) => w !== word),
                              }))
                            }
                            aria-label={`NGワードを削除: ${word}`}
                          >
                            {word}
                            <X size={13} />
                          </button>
                        ))
                      ) : (
                        <span>まだ登録されていません</span>
                      )}
                    </div>
                  </section>
                  <ShareRomnoa />
                  <BookmarkTransfer
                    onImported={(next) => {
                      prefsRef.current = next;
                      setPrefs(next);
                      window.dispatchEvent(
                        new Event("romnoa:bookmarks-imported"),
                      );
                    }}
                  />
                  <section className="settings-card">
                    <div className="settings-title">
                      <Clock3 size={19} />
                      <h2>端末のデータ</h2>
                    </div>
                    <p className="setting-help">
                      設定・保存・履歴はこのブラウザだけに保存されます。端末間では同期されません。ブラウザのデータ削除で失われます。
                    </p>
                    <details className="clear-data">
                      <summary>履歴・既読をリセット</summary>
                      <p>
                        閲覧履歴と既読を削除します。保存した記事は残ります。
                      </p>
                      <button
                        className="button danger"
                        onClick={() => {
                          update((p) => ({ ...p, history: [], read: {} }));
                          window.dispatchEvent(new Event("romnoa:clear-read"));
                          setNotice("履歴と既読をリセットしました。");
                        }}
                      >
                        履歴・既読を削除する
                      </button>
                    </details>
                  </section>
                </div>
                <aside className="settings-side">
                  <section className="install-card">
                    <img src="/icon.svg" alt="" />
                    <span className="eyebrow">ALWAYS WITH YOU</span>
                    <h2>
                      ホーム画面に、
                      <br />
                      ロムノアを。
                    </h2>
                    <p>
                      Safariの共有メニューから
                      <br />
                      「ホーム画面に追加」を選択。
                      <br />
                      いつもの読む時間が、すぐそこに。
                    </p>
                    <span className="pill">インストール無料</span>
                  </section>
                  <section className="small-note">
                    <ShieldCheck size={20} />
                    <h3>Read freely.</h3>
                    <p>
                      広告・トラッキングSDKは使いません。記事の収集・本文取得はサーバーで行います。記事画像と関連記事のサムネイルは、選別後に配信元の画像サーバーから読み込みます。広告・誘導画像と判定できるもの、判定保留の画像は読み込みません。
                    </p>
                    <p>記事の文章・画像の権利は各権利者に帰属します。</p>
                  </section>
                </aside>
              </div>
            )}
            <footer className="page-footer">
              <span>
                ROMNOA <span>—</span> Read freely.
              </span>
              <small>読む時間に、余白を。</small>
            </footer>
          </main>
        </div>
      </div>
      <nav className="bottom-nav" aria-label="下部ナビゲーション">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={tab === id ? "active" : ""}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => navigate(id)}
          >
            <Icon size={21} strokeWidth={tab === id ? 2 : 1.6} />
            <span>{label}</span>
            {id === "saved" && prefs.saved.length > 0 && <i />}
          </button>
        ))}
      </nav>
      {selected && selection && (
        <Reader
          article={selected}
          bottomNav={readerBottomNav}
          channelSwitch={channelSwitch}
          from={selection.resolved?.index === selection.index ? selection.resolved.from : selection.from}
          collection={
            selection.collections
              ? selection.collections[selection.articles[selection.index].id]
              : selection.collection
          }
          allowAutoRelated={!selection.resolved}
          onAutoRelated={(article) => {
            update((p) => markRead(p, article));
            setSelection((current) =>
              current && current === selection
                ? { ...current, resolved: { index: current.index, article, from: selected.id } }
                : current,
            );
          }}
          onRelated={(article) => {
            setReaderTrail((trail) => [...trail, selection].slice(-50));
            update((p) => markRead(p, article));
            setSelection({ articles: [article], index: 0, from: selected.id });
          }}
          onBack={
            readerTrail.length
              ? () => {
                  setSelection(readerTrail[readerTrail.length - 1]);
                  setReaderTrail((trail) => trail.slice(0, -1));
                }
              : undefined
          }
          hiddenSources={prefs.hiddenSources}
          ngWords={prefs.ngWords}
          saved={savedIds.has(selected.id)}
          parentSaved={savedIds.has(selection.resolved?.from || selection.from || "")}
          read={!!prefs.read[selected.id]}
          index={selection.index}
          total={selection.articles.length}
          onClose={() => setSelection(null)}
          onSave={() => toggleSaved(selected)}
          onRead={() => toggleRead(selected)}
          onMove={(delta) => {
            const index = selection.index + delta;
            if (index >= 0 && index < selection.articles.length) {
              update((p) => markRead(p, selection.articles[index]));
              setSelection({ ...selection, index, resolved: undefined, from: undefined });
            }
          }}
        />
      )}
    </>
  );
}
