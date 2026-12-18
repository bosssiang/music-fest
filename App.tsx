import {
useCallback,
useEffect,
useMemo,
useRef,
useState,
type CSSProperties,
type FormEvent,
type TransitionEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
fileToBase64,
SafeAreaTopScrim,
setFailureNoticeText,
} from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
ArrowLeft,
CalendarDays,
ChevronRight,
History,
MapPin,
Music,
Plus,
Radio,
RefreshCw,
Sparkles,
Star,
Store,
Sun,
Trash2,
Upload,
X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import bannerDay from "./assets/festival-pixel-banner-day-round.webp";
import bannerNight from "./assets/festival-pixel-banner-night.webp";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) =>
  /[\u4e00-\u9fff]/.test(message) ? message : `操作失敗，請再試一次。（${message}）`,
);

type State = ApiResponse<typeof api, "getState">;
type Festival = NonNullable<State["festival"]>;
type FestivalSummary = State["festivals"][number];
type Band = State["bands"][number];
type StageColors = Festival["stageColors"];
type ImportJob = State["importJobs"][number];
type NewsItem = Festival["news"][number];
type WeatherDay = Festival["weather"][number];

// In-app pages: the festival list, one festival's own page (its
// timetable, or its vendor page when page is "vendors"), and the
// new-festival page opened by the 新增音樂祭 button.
type View =
  | { kind: "list" }
  | { kind: "new" }
  | { kind: "festival"; id: number; page?: "lineup" | "vendors" };

// 目前頁面存 localStorage：抓最新消息是背景任務、要跑好幾分鐘，
// 期間頁面若被系統重載（切 App 回來、webview 回收），還原回
// 原本看的那一場（連攤商頁與捲動位置），不要跳回總覽；跑馬燈
// 抓完就原地更新。只還原 2 小時內的紀錄，隔天打開照舊先進
// 總覽；「新增音樂祭」表單不還原（未存的輸入不假裝還在）。
const VIEW_STORAGE_KEY = "yin-le-ji:view";
const VIEW_RESTORE_MS = 2 * 3_600_000;

type SavedView = { view: View; scrollY: number; savedAt: number };

function loadSavedView(): SavedView | null {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      view?: { kind?: string; id?: unknown; page?: unknown };
      scrollY?: unknown;
      savedAt?: unknown;
    };
    if (
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > VIEW_RESTORE_MS
    ) {
      return null;
    }
    const scrollY =
      typeof parsed.scrollY === "number" && parsed.scrollY > 0
        ? parsed.scrollY
        : 0;
    if (parsed.view?.kind === "list") {
      return { view: { kind: "list" }, scrollY, savedAt: parsed.savedAt };
    }
    if (
      parsed.view?.kind === "festival" &&
      typeof parsed.view.id === "number"
    ) {
      return {
        view: {
          kind: "festival",
          id: parsed.view.id,
          page: parsed.view.page === "vendors" ? "vendors" : undefined,
        },
        scrollY,
        savedAt: parsed.savedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveView(view: View, scrollY: number): void {
  try {
    window.localStorage.setItem(
      VIEW_STORAGE_KEY,
      JSON.stringify({ view, scrollY, savedAt: Date.now() }),
    );
  } catch {
    // 存不了（隱私模式等）就照舊：重載回總覽，不擋操作。
  }
}

// 回到頁面頂部：外殼裡實際捲動的可能是 window，也可能是
// .hatch-space-root 這層容器，只捲 window 在總覽頁會沒反應
// （切頁時內容重排看起來像有捲）。全部一起捲，保證到頂。
function scrollPageToTop(): void {
  window.scrollTo(0, 0);
  const scroller = document.scrollingElement;
  if (scroller) scroller.scrollTop = 0;
  let el: HTMLElement | null =
    document.querySelector<HTMLElement>("[data-generated-space-root]");
  while (el) {
    if (el.scrollTop > 0) el.scrollTop = 0;
    el = el.parentElement;
  }
}

function todayString(): string {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

function parseDate(value: string): Date {
  return new Date(`${value}T00:00:00`);
}

function calendarDaysUntil(startDate: string, now: Date): number {
  const start = parseDate(startDate);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((start.getTime() - today.getTime()) / 86_400_000);
}

function formatDate(value: string): string {
  const d = parseDate(value);
  const weekday = new Intl.DateTimeFormat("zh-TW", { weekday: "short" }).format(d);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}（${weekday}）`;
}

function formatDayShort(value: string): string {
  const d = parseDate(value);
  const weekday = new Intl.DateTimeFormat("zh-TW", { weekday: "short" }).format(d);
  return `${d.getMonth() + 1}/${d.getDate()}（${weekday}）`;
}

// Header date like the reference page: 2026.12.19-20 (same month
// collapses to the end day; a different month/year spells out more).
function formatRangeDots(
  festival: Pick<FestivalSummary, "startDate" | "endDate">,
): string {
  const start = parseDate(festival.startDate);
  const startLabel = `${start.getFullYear()}.${String(start.getMonth() + 1).padStart(2, "0")}.${String(start.getDate()).padStart(2, "0")}`;
  if (!festival.endDate || festival.endDate === festival.startDate) {
    return startLabel;
  }
  const end = parseDate(festival.endDate);
  if (end.getFullYear() !== start.getFullYear()) {
    return `${startLabel}-${end.getFullYear()}.${String(end.getMonth() + 1).padStart(2, "0")}.${String(end.getDate()).padStart(2, "0")}`;
  }
  if (end.getMonth() !== start.getMonth()) {
    return `${startLabel}-${String(end.getMonth() + 1).padStart(2, "0")}.${String(end.getDate()).padStart(2, "0")}`;
  }
  return `${startLabel}-${String(end.getDate()).padStart(2, "0")}`;
}

// Date tab label like the reference page: 12.19 SAT.
function formatTabDay(value: string): string {
  const d = parseDate(value);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" })
    .format(d)
    .toUpperCase();
  return `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")} ${weekday}`;
}

// Every calendar day of the festival, start through end (just the start
// when no end date is set). Capped so a typo'd end date can't flood the UI.
function festivalDays(festival: Festival): string[] {
  const days: string[] = [];
  const cursor = parseDate(festival.startDate);
  const last = festival.endDate
    ? parseDate(festival.endDate)
    : parseDate(festival.startDate);
  while (cursor <= last && days.length < 31) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, "0");
    const d = String(cursor.getDate()).padStart(2, "0");
    days.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

// 有效日期清單：起訖範圍內每一天，加上範圍外有演出的日子，扣掉
// 被整天刪掉的空日期（有演出的日子永遠顯示，刪掉後又加回演出就
// 自己回來）；有未公布日期的場次再加一個 null。日期下拉與刪除
// 面板共用這份清單，兩邊看到的天數永遠一致，空日期也刪得掉。
function effectiveFestivalDays(
  festival: Festival,
  bands: Band[],
): (string | null)[] {
  const bandDays = new Set<string>();
  for (const band of bands) if (band.day) bandDays.add(band.day);
  const excluded = new Set(festival.excludedDays);
  const dated = new Set<string>();
  for (const day of festivalDays(festival)) {
    if (!excluded.has(day) || bandDays.has(day)) dated.add(day);
  }
  for (const day of bandDays) dated.add(day);
  const days: (string | null)[] = [...dated].sort();
  if (bands.some((b) => !b.day)) days.push(null);
  return days;
}

// 深色模式跟隨系統：安全區色和 banner 跟著換（白天圓太陽／
// 夜晚圓月亮＋開燈，同構圖），其餘配色在 theme.css 的
// prefers-color-scheme 裡整組切換。
function usePrefersDark(): boolean {
  const [dark, setDark] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}

// 現在時間，每分鐘更新。計時器對齊整分鐘（不是從開啟那一秒起算
// 60 秒），不然畫面上的分鐘最多會慢將近一分鐘；切回前景／重新
// 聚焦時立刻刷新，免得背景停住的計時器讓時鐘停在舊時間。
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      const ms = 60_000 - (Date.now() % 60_000) + 50;
      timer = window.setTimeout(tick, ms);
    };
    const tick = () => {
      setNow(new Date());
      schedule();
    };
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      setNow(new Date());
      window.clearTimeout(timer);
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, []);
  return now;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

// 所有垂直跑馬燈共用的無縫輪播：track 尾端複製第一格，捲到複製格
// 後關掉 transition、瞬間跳回真正的第一格（兩格長得一模一樣，
// 眼睛看不出跳），等瀏覽器真的畫過一幀（雙 rAF）才把 transition
// 打開——只等一幀的話，跳回與重開會併在同一幀，瀏覽器就把跳回
// 當成一次反向捲動播出來，就是之前那種中斷感。transitionEnd
// 若沒觸發（切到背景等），還有逾時兜底跳回，不會停在空白格。
// resetKey 換了（名單／訊息變了）同樣無動畫跳回第一格，不反捲。
const VERTICAL_TRANSITION_MS = 600;
const VERTICAL_TRANSITION = `transform ${VERTICAL_TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;

function useSeamlessVerticalCarousel({
  slideCount,
  intervalMs,
  enabled,
  resetKey,
  onWrap,
}: {
  // 捲幾格後到尾端複製格（= 真正的格數；倒數條只有一格＋複製格）。
  slideCount: number;
  intervalMs: number;
  enabled: boolean;
  resetKey: string;
  // 跳回第一格的同一幀呼叫（倒數條在這裡換色，換完的第一格要跟
  // 剛捲到的複製格一模一樣）。
  onWrap?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [animate, setAnimate] = useState(false);
  const onWrapRef = useRef(onWrap);
  onWrapRef.current = onWrap;
  const rafRef = useRef<number[]>([]);

  const snapToStart = useCallback((wrap: boolean) => {
    for (const id of rafRef.current) cancelAnimationFrame(id);
    rafRef.current = [];
    setAnimate(false);
    setIndex(0);
    if (wrap) onWrapRef.current?.();
    rafRef.current.push(
      requestAnimationFrame(() => {
        rafRef.current.push(
          requestAnimationFrame(() => setAnimate(true)),
        );
      }),
    );
  }, []);

  useEffect(
    () => () => {
      for (const id of rafRef.current) cancelAnimationFrame(id);
    },
    [],
  );

  // 名單／訊息換了：無動畫回到第一格，計時也重新起算。
  useEffect(() => {
    snapToStart(false);
  }, [resetKey, snapToStart]);

  useEffect(() => {
    if (!enabled || slideCount < 1) return;
    const timer = setInterval(
      () =>
        setIndex((current) =>
          current >= slideCount ? current : current + 1,
        ),
      intervalMs,
    );
    return () => clearInterval(timer);
  }, [enabled, slideCount, intervalMs, resetKey]);

  // 捲到複製格後若 transitionEnd 沒來，逾時自己跳回。
  useEffect(() => {
    if (!enabled || index < slideCount) return;
    const timer = setTimeout(
      () => snapToStart(true),
      VERTICAL_TRANSITION_MS + 200,
    );
    return () => clearTimeout(timer);
  }, [enabled, index, slideCount, snapToStart]);

  const onTransitionEnd = (event: TransitionEvent<HTMLElement>) => {
    if (
      event.target !== event.currentTarget ||
      event.propertyName !== "transform" ||
      index < slideCount
    ) {
      return;
    }
    snapToStart(true);
  };

  return {
    index,
    onTransitionEnd,
    trackStyle: (itemHeight: number): CSSProperties => ({
      transform: `translate3d(0, ${-(index * itemHeight)}px, 0)`,
      transition: animate ? VERTICAL_TRANSITION : "none",
    }),
  };
}

export function App() {
  const queryClient = useQueryClient();
  // 重載還原：上次離開（或被重載）時看的那一頁，2 小時內有效。
  const [savedView] = useState<SavedView | null>(loadSavedView);
  const [view, setView] = useState<View>(
    () => savedView?.view ?? { kind: "list" },
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  const [editingFestival, setEditingFestival] = useState(false);
  const dark = usePrefersDark();
  const selectedId = view.kind === "festival" ? view.id : null;

  const state = useQuery({
    queryKey: ["state", selectedId],
    queryFn: () =>
      api.getState({ festivalId: selectedId, today: todayString() }),
    placeholderData: (previous) => previous,
    // 海報判讀／最新消息抓取進行中就定期刷新，狀態自己跟上。
    refetchInterval: (query) =>
      query.state.data?.importJobs.some((j) => j.status === "processing") ||
      query.state.data?.festival?.newsFetching ||
      query.state.data?.festival?.lineupFetching ||
      query.state.data?.discovery?.status === "searching"
        ? 5000
        : false,
  });
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });

  const fetchLineup = useMutation({
    mutationFn: (festivalId: number) => {
      // 抓取開始先存好目前頁面：途中頁面被重載也留在這一場，
      // 不跳回總覽，完成後原地更新。
      saveView(viewRef.current, window.scrollY);
      return api.fetchLineup({ festivalId });
    },
    onError: () => {},
    onSettled: invalidate,
  });

  // 底部跑馬燈的最新消息：官方 IG／Threads／FB 貼文摘要，快取在
  // 該場音樂祭上。點跑馬燈重抓；未結束的場次快取超過 12 小時
  // （或還沒抓過）自動抓一次，過去活動不自動抓。活動日期的天氣
  // 預報跟著同一次更新抓取快取，併入跑馬燈輪播；天氣抓失敗不
  // 擋最新消息。
  const fetchNews = useMutation({
    mutationFn: async (festivalId: number) => {
      saveView(viewRef.current, window.scrollY);
      const [news] = await Promise.allSettled([
        api.fetchFestivalNews({ festivalId }),
        api.refreshFestivalWeather({ festivalId }),
      ]);
      if (!news || news.status === "rejected") {
        throw news?.status === "rejected"
          ? news.reason
          : new Error("最新消息更新失敗");
      }
      return news.value;
    },
    onError: () => {},
    onSettled: invalidate,
  });
  const newsAttempted = useRef<Set<number>>(new Set());
  // 天氣比最新消息新鮮期短：活動 10 天內、快取超過 3 小時就單獨
  // 刷新天氣，不必等 12 小時的最新消息更新。
  const fetchWeather = useMutation({
    mutationFn: (festivalId: number) =>
      api.refreshFestivalWeather({ festivalId }),
    onError: () => {},
    onSettled: invalidate,
  });
  const weatherAttempted = useRef<Set<string>>(new Set());

  // 切頁：捲回頂部、關編輯，並把目前頁面存起來供重載還原。
  // 第一次掛載是還原（或冷開），不捲頂、也不覆蓋存好的紀錄
  // （含時間，免得每次打開都續命、永遠不回總覽）。
  const mountedRef = useRef(false);
  useEffect(() => {
    setEditingFestival(false);
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    scrollPageToTop();
    saveView(view, 0);
  }, [view]);

  // 捲動位置跟著存（節流），重載還原回同一處。
  useEffect(() => {
    let timer = 0;
    const onScroll = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        saveView(viewRef.current, window.scrollY);
      }, 250);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const data = state.data;
  const festivals = data?.festivals ?? [];
  // The header shows the festival whose page is open, else the next
  // upcoming one. The summary list lets it render instantly while that
  // festival's full page loads.
  const headerFestival: FestivalSummary | Festival | null =
    view.kind === "new"
      ? null
      : view.kind === "festival"
        ? (festivals.find((f) => f.id === view.id) ??
          (data?.festival?.id === view.id ? data.festival : null))
        : (data?.festival ?? null);
  const festival =
    view.kind === "festival" && data?.festival?.id === view.id
      ? data.festival
      : null;
  // 「編輯音樂祭」只在單場頁出現，編輯的就是打開的那場；總覽
  // header 不放編輯，標「接下來是 NEXT ON」加最接近的音樂祭活動。
  // 完整資料跟上標題時才給表單，免得編到上一場。
  const editableFestival =
    headerFestival && data?.festival?.id === headerFestival.id
      ? data.festival
      : null;
  // 底部跑馬燈跟標題同一場（總覽是最接近的活動）：資料還沒跟上
  // （切頁載入中）先不顯示，免得閃出上一場的最新消息。
  const tickerFestival =
    headerFestival && data?.festival?.id === headerFestival.id
      ? data.festival
      : null;

  // 還原的場次若已被刪除（紀錄還在、場次沒了），退回總覽，
  // 不要卡在「載入這一場音樂祭…」。
  useEffect(() => {
    if (
      view.kind === "festival" &&
      data &&
      !data.festivals.some((f) => f.id === view.id)
    ) {
      setView({ kind: "list" });
    }
  }, [view, data]);

  // 重載還原捲動位置：等資料真的渲染出來才捲回去，只做一次；
  // 使用者先切走就不捲了。
  const scrollRestoredRef = useRef(false);
  useEffect(() => {
    if (scrollRestoredRef.current) return;
    if (!savedView || savedView.scrollY <= 0) {
      scrollRestoredRef.current = true;
      return;
    }
    const samePage =
      view.kind === savedView.view.kind &&
      (view.kind !== "festival" ||
        (savedView.view.kind === "festival" &&
          view.id === savedView.view.id));
    if (!samePage) {
      scrollRestoredRef.current = true;
      return;
    }
    if (view.kind === "festival" ? !festival : !data) return;
    scrollRestoredRef.current = true;
    const y = savedView.scrollY;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [savedView, view, festival, data]);

  useEffect(() => {
    if (!tickerFestival) return;
    // 已經在抓了（例如重載還原回來、背景任務還在跑）就等它
    // 原地更新跑馬燈，不要重複啟動；同時刷新頁面紀錄時間，
    // 抓取途中再被重載也還原得回這一場。
    if (tickerFestival.newsFetching) {
      saveView(viewRef.current, window.scrollY);
      return;
    }
    const ended =
      (tickerFestival.endDate ?? tickerFestival.startDate) < todayString();
    if (ended) return;
    const stale =
      tickerFestival.newsFetchedAt === null ||
      Date.now() - tickerFestival.newsFetchedAt > 12 * 3_600_000;
    if (!stale || newsAttempted.current.has(tickerFestival.id)) return;
    newsAttempted.current.add(tickerFestival.id);
    fetchNews.mutate(tickerFestival.id);
    // fetchNews identity changes each render; the attempted-set guard
    // is what prevents repeat auto-fetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickerFestival]);

  useEffect(() => {
    if (!tickerFestival || !tickerFestival.location) return;
    const today = todayString();
    const end = tickerFestival.endDate ?? tickerFestival.startDate;
    if (end < today) return;
    // 預報只涵蓋近十來天：活動還遠就先不抓，進入 10 天內才開始。
    const daysUntilStart = Math.round(
      (Date.parse(`${tickerFestival.startDate}T00:00:00Z`) -
        Date.parse(`${today}T00:00:00Z`)) /
        86_400_000,
    );
    if (daysUntilStart > 10) return;
    const stale =
      tickerFestival.weatherFetchedAt === null ||
      Date.now() - tickerFestival.weatherFetchedAt > 3 * 3_600_000;
    if (!stale) return;
    const attemptKey = `${tickerFestival.id}:${tickerFestival.weatherFetchedAt ?? 0}`;
    if (weatherAttempted.current.has(attemptKey)) return;
    weatherAttempted.current.add(attemptKey);
    fetchWeather.mutate(tickerFestival.id);
    // fetchWeather identity changes each render; the attempted-set
    // guard prevents repeat auto-fetches after a failure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickerFestival]);

  const openNew = () => setView({ kind: "new" });
  const backToList = () => setView({ kind: "list" });
  // 左下角音樂鈕：回主畫面（總覽）並捲到頂部。已經在總覽時
  // 按下去也要回頂部：直接捲（不等切頁 effect）、存紀錄，
  // 下一幀再捲一次，保證不被還原位置或重排拉回去。
  const goHomeTop = () => {
    setEditingFestival(false);
    setView({ kind: "list" });
    scrollPageToTop();
    saveView({ kind: "list" }, 0);
    requestAnimationFrame(() => {
      scrollPageToTop();
      requestAnimationFrame(scrollPageToTop);
    });
  };
  // 官方市集一覽是音樂祭頁的獨立一頁：時間表下方按鈕列的按鈕
  // 進去，返回回時間表。只有官方公布攤商的場次才有按鈕。
  const vendorsOpen = view.kind === "festival" && view.page === "vendors";
  const windowTitle =
    view.kind === "new"
      ? "新增音樂祭"
      : headerFestival
        ? vendorsOpen
          ? `官方市集一覽 - ${headerFestival.name}`
          : `音樂祭倒數 - ${headerFestival.name}`
        : "音樂祭倒數";

  return (
    <div className="relative min-h-screen text-[var(--text)]">
      {/* 背景：16-bit 抖動天空（淺色藍天／深色星空，theme.css）。 */}
      <div aria-hidden className="pixel-sky fixed inset-0" />
      <SafeAreaTopScrim backgroundColor={dark ? "#07071f" : "#1d6fd1"} />
      <div className="relative mx-auto w-full max-w-3xl px-2 pb-28 pt-3 sm:px-4">
        <div className="px-window">
          <div className="px-titlebar">
            <span
              aria-hidden
              className="px-orb flex h-5 w-5 shrink-0 items-center justify-center"
            >
              <Music className="h-3 w-3" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
              {windowTitle}
            </span>
          </div>
          <div className="px-client">
              {/* 音樂祭 banner：紅黃條紋棚舞台、看台、帳篷、草地；
                  淺色白天版（圓太陽）、深色夜晚版（圓月亮、燈亮）。 */}
              <div className="overflow-hidden border-b-[3px] border-black">
                <img
                  src={dark ? bannerNight : bannerDay}
                  alt="音樂祭舞台與帳篷，背景一座棒球場"
                  className="pixel-img h-32 w-full object-cover object-[center_42%] sm:h-44"
                />
              </div>
              <Header
                festival={headerFestival}
                loading={state.isPending}
                editing={editingFestival}
                overview={view.kind === "list"}
                onToggleEdit={
                  view.kind === "festival"
                    ? () => setEditingFestival((v) => !v)
                    : undefined
                }
                emptyTitle={view.kind === "new" ? "新增音樂祭" : "還沒設定"}
                emptyText={
                  view.kind === "new"
                    ? ""
                    : "按「新增活動」填上名稱和日期，倒數和出演陣容就交給這裡。"
                }
              />
              <main className="px-3 pb-6 sm:px-4">
                {/* 編輯表單只在單場頁就地展開在標題區正下方，
                    按鈕在標題下面；總覽沒有編輯功能。 */}
                {view.kind === "festival" && editableFestival ? (
                  <FestivalPanel
                    festival={editableFestival}
                    bands={data?.bands ?? []}
                    editing={editingFestival}
                    onClose={() => setEditingFestival(false)}
                    onDeleted={() => {
                      setEditingFestival(false);
                      backToList();
                    }}
                  />
                ) : null}
                {state.isPending ? (
                  <p className="py-10 text-center text-[var(--dim)]">載入中…</p>
                ) : state.isError ? (
                  <div className="py-10 text-center">
                    <p className="text-[var(--dim)]">載入失敗，檢查連線後再試。</p>
                    <button
                      type="button"
                      onClick={() => state.refetch()}
                      className="mt-4 px-btn-primary px-5 py-2 font-bold"
                    >
                      重新載入
                    </button>
                  </div>
                ) : view.kind === "new" ? (
                  <>
                    <ImportJobCards
                      jobs={data?.importJobs ?? []}
                      onOpen={(id) => setView({ kind: "festival", id })}
                    />
                    <FestivalForm
                    initial={null}
                    discovery={data?.discovery ?? null}
                    onOpenFestival={(id) => setView({ kind: "festival", id })}
                    onDiscoveredAdded={(id) => {
                      // 好手氣加入後停留在新增頁繼續加，只在背景抓陣容，
                      // 不跳去該場頁面（點「✓ 已加入」才過去）。
                      fetchLineup.mutate(id);
                    }}
                    submitLabel="確認新增"
                    onCancel={backToList}
                    onSaved={(id) => {
                      setView({ kind: "festival", id });
                      fetchLineup.mutate(id);
                    }}
                  />
                  </>
                ) : view.kind === "festival" ? (
                  festival ? (
                    <>
                      {/* 市集頁打開時時間表先藏起來不卸載，返回時
                          日期／舞台下拉與想看篩選都還在原位。 */}
                      <div hidden={vendorsOpen}>
                        <Lineup
                          key={festival.id}
                          bands={data?.bands ?? []}
                          festival={festival}
                          sources={festival.sources}
                          fetchMutation={fetchLineup}
                          onOpenVendors={() =>
                            setView({
                              kind: "festival",
                              id: festival.id,
                              page: "vendors",
                            })
                          }
                        />
                      </div>
                      {vendorsOpen ? (
                        <VendorPage
                          festival={festival}
                          onBack={() =>
                            setView({ kind: "festival", id: festival.id })
                          }
                        />
                      ) : null}
                    </>
                  ) : (
                    <p className="py-10 text-center text-[var(--dim)]">
                      載入這一場音樂祭…
                    </p>
                  )
                ) : (
                  <>
                    <ImportJobCards
                      jobs={data?.importJobs ?? []}
                      onOpen={(id) => setView({ kind: "festival", id })}
                    />
                    <FestivalList
                    festivals={festivals}
                    nextId={data?.festival?.id ?? null}
                    onOpen={(id) => setView({ kind: "festival", id })}
                    onNew={openNew}
                    />
                  </>
                )}
              </main>
          </div>
        </div>
      </div>
      <Taskbar
        onOrb={goHomeTop}
        festival={tickerFestival}
        bands={tickerFestival ? (data?.bands ?? []) : []}
        fetching={fetchNews.isPending || (tickerFestival?.newsFetching ?? false)}
        onRefetch={
          tickerFestival
            ? () => fetchNews.mutate(tickerFestival.id)
            : undefined
        }
      />
    </div>
  );
}

// 底部 HUD 列：開始鈕（回總覽）、中間一條跑馬燈、右下角系統匣
// 時鐘（單擊無動作；藏了彩蛋，雙擊開啟作者 IG）。跑馬燈合併最新消息與演出資訊（現正
// 演出垂直輪播）兩種模式，預設最新消息，點跑馬燈左邊的標籤
// （「最新消息」／「演出中」）切換；最新消息內容點按開啟該則
// 貼文，演出資訊照常垂直輪播。
function Taskbar({
  onOrb,
  festival,
  bands,
  fetching,
  onRefetch,
}: {
  onOrb: () => void;
  festival: Festival | null;
  bands: Band[];
  fetching: boolean;
  onRefetch?: () => void;
}) {
  const now = useNow();
  const [tickerMode, setTickerMode] = useState<"news" | "playing">("news");
  // 彩蛋：右下角時鐘雙擊（400ms 內點兩次）開啟作者 IG，單擊無動作。
  // 手動計時而不是只靠 onDoubleClick，觸控雙擊才也算數。
  const lastClockTapRef = useRef(0);
  const handleClockTap = () => {
    const tappedAt = Date.now();
    if (tappedAt - lastClockTapRef.current <= 400) {
      lastClockTapRef.current = 0;
      window.open(
        "https://www.instagram.com/bosssiang/",
        "_blank",
        "noopener,noreferrer",
      );
    } else {
      lastClockTapRef.current = tappedAt;
    }
  };
  // 系統匣時鐘固定顯示台北時間，不跟著瀏覽器／裝置的時區設定走——
  // 時區不是台北的環境（例如 UTC）之前會差 8 小時。
  const time = new Intl.DateTimeFormat("zh-TW", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Taipei",
  }).format(now);
  const date = new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone: "Asia/Taipei",
  }).format(now);
  return (
    <div className="px-taskbar fixed inset-x-0 bottom-0 z-40 pb-safe">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          onClick={onOrb}
          aria-label="回到主畫面頂部"
          title="回到主畫面頂部"
          className="px-orb flex h-[52px] w-[52px] shrink-0 items-center justify-center"
        >
          <Music className="h-6 w-6" aria-hidden />
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          {tickerMode === "playing" ? (
            <NowPlayingTicker
              festival={festival}
              bands={bands}
              now={now}
              onToggle={() => setTickerMode("news")}
            />
          ) : (
            <NewsTicker
              festival={festival}
              fetching={fetching}
              onRefetch={onRefetch}
              onToggle={() => setTickerMode("playing")}
            />
          )}
        </div>
        <div
          aria-label={`現在時間 ${time}，${date}`}
          onClick={handleClockTap}
          className="px-tray flex h-[52px] shrink-0 touch-manipulation flex-col items-end justify-center text-right leading-tight select-none"
        >
          <span aria-hidden className="block text-[13px]">
            {time}
          </span>
          <span aria-hidden className="block text-[11px]">
            {date}
          </span>
        </div>
      </div>
    </div>
  );
}

// 跑馬燈兩種模式共用同一套格式：同一個黑底 LED 外殼（高度、
// 邊框一致）、同寬置中的左標（「演出中」三字與「最新消息」
// 四字佔一樣寬，內容區起點不跳）、同一種內容文字大小（14px
// 粗體、靠左）。差別只在演出中內容區整格填該舞台的海報色、
// 文字用舞台墨色（原設計）；最新消息維持黑底淺藍。切換模式
// 尺寸與位置不動，只有顏色與文字換。
const TICKER_SHELL =
  "ticker-panel flex h-[52px] w-full min-w-0 items-center overflow-hidden";
const TICKER_LABEL =
  "ticker-next flex h-full w-[72px] shrink-0 cursor-pointer items-center justify-center text-center text-[12px] font-bold hover:bg-[#23235c] active:bg-[#2e2e5c] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#fbd000]";
const TICKER_TEXT =
  "text-[14px] font-bold leading-tight text-[#7fd4ff] [text-shadow:2px_2px_0_rgba(0,0,0,0.85)]";

// 左標籤就是切換鈕：點「最新消息」換演出中、點「演出中」換回
// 最新消息（原本點右下角時鐘切換，時鐘現在單擊無動作）。
function TickerLabel({
  current,
  onToggle,
}: {
  current: "news" | "playing";
  onToggle: () => void;
}) {
  const isNews = current === "news";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={
        isNews
          ? "跑馬燈目前顯示最新消息，點按切換演出資訊"
          : "跑馬燈目前顯示演出中，點按切換最新消息"
      }
      title={isNews ? "切換演出資訊" : "切換最新消息"}
      className={TICKER_LABEL}
    >
      {isNews ? "最新消息" : "演出中"}
    </button>
  );
}

// 現正演出垂直輪播（MusicFest.html 的 NowPlayingTicker）：左側
// 固定「演出中」標籤，右側輪播區縮窄、整條大小不變。正在表演
// 的樂團一團一格、每 2.6 秒往上捲一格（translateY，尾端複製
// 第一格無縫接回），第一行樂團名、第二行舞台名稱；每一格整格
// 填該舞台的海報色（stageColor，含這一場自訂色）、文字用舞台
// 墨色，捲動時顏色跟著格子一起捲。格式尺寸與最新消息同一套
// （52px 高、左標 72px、14px 粗體靠左），切換不跳。沒有舞台
// 色的場次維持黑底淺藍；沒有演出時顯示空狀態字。判斷跟時間表
// 的「演出中」同一套（台北時間、跨夜、無結束時間以 40 分鐘
// 計），見 nowPlayingBands。
function NowPlayingTicker({
  festival,
  bands,
  now,
  onToggle,
}: {
  festival: Festival | null;
  bands: Band[];
  now: Date;
  onToggle: () => void;
}) {
  const reduceMotion = usePrefersReducedMotion();
  // 整場只有單一無命名舞台時，跑馬燈也套節目表那個顏色。
  const allUnnamedStage =
    bands.length > 0 && bands.every((band) => !band.stage);

  const playing = useMemo(() => nowPlayingBands(bands, now), [bands, now]);
  const playingKey = playing.map((band) => band.id).join("|");
  const names =
    playing.length > 0
      ? playing
          .map((band) => band.name + (band.stage ? `@${band.stage}` : ""))
          .join("、")
      : "目前沒有正在演出的樂團";
  const label = `現正演出：${names}`;

  // 正在演出的名單換了就無動畫從第一團重新播；兩團以上才輪播，
  // 尾端複製第一格無縫接回（見 useSeamlessVerticalCarousel）。
  const carousel = useSeamlessVerticalCarousel({
    slideCount: playing.length,
    intervalMs: 2600,
    enabled: !reduceMotion && playing.length > 1,
    resetKey: playingKey,
  });

  if (playing.length === 0) {
    return (
      <div className={TICKER_SHELL}>
        <TickerLabel current="playing" onToggle={onToggle} />
        <span
          role="status"
          aria-label={label}
          className={`min-w-0 flex-1 truncate ${TICKER_TEXT}`}
        >
          <span aria-hidden>目前沒有正在演出的樂團</span>
        </span>
      </div>
    );
  }

  const scrolling = !reduceMotion && playing.length > 1;
  const first = playing[0];
  const carouselBands =
    scrolling && first ? [...playing, first] : playing;

  return (
    <div title={label} className={TICKER_SHELL}>
      <TickerLabel current="playing" onToggle={onToggle} />
      <span role="status" aria-live="polite" aria-atomic={true} className="sr-only">
        {label}
      </span>
      {reduceMotion ? (
        // 不捲動時同時演出的各團並排，每團一段各自的舞台色，
        // 整條高度與最新消息一樣 52px。
        <span
          aria-hidden
          className="flex h-full min-w-0 flex-1 items-stretch overflow-hidden"
        >
          {playing.map((band) => {
            const color = stageColor(
              band.stage,
              festival?.stageColors ?? {},
              band.day,
              allUnnamedStage,
            );
            return (
              <span
                key={band.id}
                className={`flex min-w-0 flex-1 items-center truncate px-2 ${TICKER_TEXT}`}
                style={
                  color
                    ? {
                        backgroundColor: color.bg,
                        color: color.ink,
                        textShadow: "none",
                      }
                    : undefined
                }
              >
                <span className="truncate">
                  {band.name}
                  {band.stage ? `@${band.stage}` : ""}
                </span>
              </span>
            );
          })}
        </span>
      ) : (
        <span aria-hidden className="now-playing-vertical-lane min-w-0 flex-1">
          <span
            className="now-playing-vertical-track"
            onTransitionEnd={carousel.onTransitionEnd}
            style={carousel.trackStyle(52)}
          >
            {carouselBands.map((band, itemIndex) => {
              const color = stageColor(
                band.stage,
                festival?.stageColors ?? {},
                band.day,
                allUnnamedStage,
              );
              return (
                <span
                  key={`${band.id}-${itemIndex}`}
                  className="now-playing-vertical-item"
                >
                  <span
                    className={`flex h-full w-full min-w-0 flex-col justify-center px-2 ${TICKER_TEXT}`}
                    style={
                      color
                        ? {
                            backgroundColor: color.bg,
                            color: color.ink,
                            textShadow: "none",
                          }
                        : undefined
                    }
                  >
                    <span className="max-w-full truncate">{band.name}</span>
                    <span className="max-w-full truncate">
                      {band.stage ?? "舞台未公布"}
                    </span>
                  </span>
                </span>
              );
            })}
          </span>
        </span>
      )}
    </div>
  );
}

// 最新消息跑馬燈：正在觀看的音樂祭（總覽是最接近的活動）官方
// Instagram／Threads／Facebook 最新貼文摘要，逐則捲動播放，
// 附平台標籤與貼文日期；活動日期的天氣預報（地點、溫度、降雨
// 機率）併入同一輪播、排在消息前面。點消息開啟正在播的該則
// 貼文，點天氣更新天氣與最新消息，左標籤切換演出資訊。還沒
// 抓到就顯示狀態字、點內容抓取，不播假消息。
const PLATFORM_LABEL: Record<NewsItem["platform"], string> = {
  instagram: "IG",
  threads: "Threads",
  facebook: "FB",
};

function newsTickerText(item: NewsItem): string {
  const date = item.date
    ? ` ${Number(item.date.slice(5, 7))}/${Number(item.date.slice(8, 10))}`
    : "";
  return `${PLATFORM_LABEL[item.platform]}${date}　${item.summary}`;
}

function weatherTickerText(festival: Festival, day: WeatherDay): string {
  const parts: string[] = [];
  if (festival.location) parts.push(festival.location);
  if (day.summary) parts.push(day.summary);
  if (day.low !== null && day.high !== null) {
    parts.push(`${day.low}–${day.high}°C`);
  } else if (day.high !== null) {
    parts.push(`${day.high}°C`);
  } else if (day.low !== null) {
    parts.push(`${day.low}°C`);
  }
  if (day.precipitationChance !== null) {
    parts.push(`降雨機率 ${day.precipitationChance}%`);
  }
  if (festival.weatherFetchedAt !== null) {
    const updated = new Intl.DateTimeFormat("zh-TW", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Taipei",
    }).format(new Date(festival.weatherFetchedAt));
    parts.push(`（${updated} 更新）`);
  }
  return parts.join("　");
}

type TickerEntry =
  | { kind: "news"; item: NewsItem }
  | { kind: "weather"; day: WeatherDay };

function NewsTicker({
  festival,
  fetching,
  onRefetch,
  onToggle,
}: {
  festival: Festival | null;
  fetching: boolean;
  onRefetch?: () => void;
  onToggle: () => void;
}) {
  const items = festival?.news ?? [];
  // 只播還沒過的活動日天氣：活動結束（或某天已過）就不再顯示
  // 舊預報。
  const today = todayString();
  const weatherDays = festival
    ? festival.weather.filter(
        (day) =>
          day.date >= today &&
          day.date <= (festival.endDate ?? festival.startDate),
      )
    : [];
  const entries: TickerEntry[] = [
    ...weatherDays.map((day): TickerEntry => ({ kind: "weather", day })),
    ...items.map((item): TickerEntry => ({ kind: "news", item })),
  ];
  const [index, setIndex] = useState(0);
  const signature = festival
    ? `${festival.id}:${weatherDays.map((d) => d.date).join("|")}:${festival.weatherFetchedAt ?? 0}:${items.map((i) => i.url).join("|")}`
    : "";

  // 換一場音樂祭（或抓到新消息／新天氣）就從第一則重新播。
  useEffect(() => {
    setIndex(0);
  }, [signature]);

  const entry =
    entries.length > 0 ? entries[index % entries.length] : undefined;
  const text =
    entry && festival
      ? entry.kind === "weather"
        ? `天氣 ${Number(entry.day.date.slice(5, 7))}/${Number(entry.day.date.slice(8, 10))}　${weatherTickerText(festival, entry.day)}`
        : newsTickerText(entry.item)
      : "";
  // 捲動時間跟字數走，速度大致固定；播完換下一則。
  const duration = Math.min(20, Math.max(6, text.length * 0.34));
  useEffect(() => {
    if (!entry) return;
    const t = setTimeout(
      () => setIndex((i) => i + 1),
      duration * 1000,
    );
    return () => clearTimeout(t);
  }, [entry, index, duration]);

  if (!festival)
    return (
      <div className={TICKER_SHELL}>
        <TickerLabel current="news" onToggle={onToggle} />
      </div>
    );

  const statusText = fetching
    ? "最新消息更新中…"
    : festival.newsFetchedAt === null
      ? "按我更新"
      : "官方社群暫無最新貼文，點按重抓";

  return (
    <div className={TICKER_SHELL}>
      <TickerLabel current="news" onToggle={onToggle} />
      {entry?.kind === "news" ? (
        // 點內容開啟正在播的這一則貼文（新分頁）；換下一則時
        // 連結跟著換，點到的就是看到的那則。
        <a
          key={`${signature}-${index}`}
          href={entry.item.url}
          target="_blank"
          rel="noreferrer"
          aria-label={`${festival.name} 最新消息：${newsTickerText(entry.item)}。點按開啟貼文`}
          title="開啟貼文"
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center overflow-hidden hover:bg-[#141438] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#fbd000]"
        >
          <span
            aria-hidden
            className={`ticker-scroll min-w-0 flex-1 overflow-hidden whitespace-nowrap ${TICKER_TEXT}`}
          >
            <span
              className="ticker-scroll-inner"
              style={{ animationDuration: `${duration}s` }}
            >
              <span
                className={`ticker-platform ticker-platform-${entry.item.platform}`}
              >
                {PLATFORM_LABEL[entry.item.platform]}
                {entry.item.date
                  ? ` ${Number(entry.item.date.slice(5, 7))}/${Number(entry.item.date.slice(8, 10))}`
                  : ""}
              </span>{" "}
              {entry.item.summary}
            </span>
          </span>
        </a>
      ) : entry?.kind === "weather" ? (
        // 天氣沒有貼文可開：點按更新天氣與最新消息。
        <button
          key={`${signature}-${index}`}
          type="button"
          onClick={onRefetch}
          disabled={fetching || !onRefetch}
          aria-label={`${festival.name} 活動天氣：${text}。點按更新天氣與最新消息`}
          title="更新天氣與最新消息"
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center overflow-hidden text-left hover:bg-[#141438] disabled:cursor-default disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#fbd000]"
        >
          <span
            aria-hidden
            className={`ticker-scroll min-w-0 flex-1 overflow-hidden whitespace-nowrap ${TICKER_TEXT}`}
          >
            <span
              className="ticker-scroll-inner"
              style={{ animationDuration: `${duration}s` }}
            >
              <span className="ticker-platform ticker-platform-weather">
                天氣{" "}
                {Number(entry.day.date.slice(5, 7))}/
                {Number(entry.day.date.slice(8, 10))}
              </span>{" "}
              {weatherTickerText(festival, entry.day)}
            </span>
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={onRefetch}
          disabled={fetching || !onRefetch}
          aria-label={`${festival.name} 最新消息：${statusText}`}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center text-left hover:bg-[#141438] disabled:cursor-default disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#fbd000]"
        >
          <span
            aria-hidden
            className={`min-w-0 flex-1 truncate ${TICKER_TEXT}`}
          >
            {statusText}
          </span>
        </button>
      )}
    </div>
  );
}

// 視窗內的標題區：標題整行寬完整顯示（長名在詞界換行，不被倒數
// 擠斷）。總覽標題就是最接近的音樂祭活動，上面標「接下來是
// NEXT ON」，不放編輯、也不播樂團；單場頁是 ✏️ 編輯音樂祭。
// 接著日期、地點，倒數牌在最下面整行寬的 HUD 條。官方市集
// 一覽入口不在這裡，在時間表下方的按鈕列。
function Header({
  festival,
  loading,
  emptyTitle,
  emptyText,
  editing,
  overview,
  onToggleEdit,
}: {
  festival: FestivalSummary | Festival | null;
  loading: boolean;
  emptyTitle: string;
  emptyText: string;
  editing: boolean;
  overview?: boolean;
  onToggleEdit?: () => void;
}) {
  const now = useNow();
  const days = festival ? calendarDaysUntil(festival.startDate, now) : null;
  const endDays = festival?.endDate
    ? calendarDaysUntil(festival.endDate, now)
    : days;

  return (
    <header className="px-header px-4 py-4">
      {loading ? (
        <h1 className="text-[26px] font-semibold leading-tight text-[var(--heading)]">
          載入中…
        </h1>
      ) : festival ? (
        <>
          {overview ? (
            <p className="mb-1 text-[13px] font-bold text-[var(--sub)]">
              {endDays !== null && endDays < 0 ? (
                "最近一場"
              ) : (
                <>
                  接下來是 <span className="ticker-next">NEXT ON</span>
                </>
              )}
            </p>
          ) : null}
          <h1 className="break-words text-[26px] font-semibold leading-tight text-[var(--heading)]">
            {festival.name}
          </h1>
          {onToggleEdit ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={editing}
                onClick={onToggleEdit}
                className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap px-3 text-sm font-bold ${
                  editing ? "px-btn-active" : "px-btn"
                }`}
              >
                <span aria-hidden>✏️</span>
                編輯音樂祭
              </button>
            </div>
          ) : null}
          <p className="mt-2.5 flex items-center gap-1.5 text-[13px] text-[var(--sub)]">
            <CalendarDays className="h-4 w-4 shrink-0" aria-hidden />
            <span>{formatRangeDots(festival)}</span>
          </p>
          {festival.location ? (
            <p className="mt-1 flex items-center gap-1.5 text-[13px] text-[var(--sub)]">
              <MapPin className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">{festival.location}</span>
            </p>
          ) : null}
        </>
      ) : (
        <>
          <h1 className="text-[26px] font-semibold leading-tight text-[var(--heading)]">
            {emptyTitle}
          </h1>
          {emptyText ? (
            <p className="mt-1 max-w-md text-[13px] text-[var(--sub)]">
              {emptyText}
            </p>
          ) : null}
        </>
      )}
      {festival && days !== null && endDays !== null ? (
        <CountdownCarousel daysToStart={days} daysFromEnd={endDays} />
      ) : null}
    </header>
  );
}

// web app 倒數條：黑／黃兩色每 3.2 秒往上捲一格換色，只顯示天數。
// 顏色長在每一格自己身上（底色／字色／內框），下一格就是另一色，
// 捲過去就是平順換色；捲完無動畫跳回第一格的同一幀把色相翻面，
// 跳回後的第一格跟剛捲到的那格一模一樣，看不出接縫——之前顏色
// 在外框、跳回時 transition 還開著，會整條反向捲回去，很頓。
function CountdownCarousel({
  daysToStart,
  daysFromEnd,
}: {
  daysToStart: number;
  daysFromEnd: number;
}) {
  const message =
    daysToStart > 0
      ? `還有 ${daysToStart} 天`
      : daysFromEnd >= 0
        ? daysToStart === 0
          ? "今天開演！"
          : "進行中！"
        : `已結束 ${-daysFromEnd} 天`;
  const [colorPhase, setColorPhase] = useState(0);
  const reducedMotion = usePrefersReducedMotion();
  const carousel = useSeamlessVerticalCarousel({
    slideCount: 1,
    intervalMs: 3200,
    enabled: !reducedMotion,
    resetKey: message,
    onWrap: () => setColorPhase((phase) => (phase === 0 ? 1 : 0)),
  });
  const itemStyle = (phase: number): CSSProperties =>
    phase === 0
      ? {
          backgroundColor: "#05050f",
          color: "#fbd000",
          boxShadow: "inset 0 0 0 2px #fbd000",
          textShadow: "2px 2px #000000d9",
        }
      : {
          backgroundColor: "#fbd000",
          color: "#05050f",
          boxShadow: "inset 0 0 0 2px #fbd000",
          textShadow: "none",
        };
  return (
    <div
      role="status"
      aria-label={message}
      aria-live="polite"
      aria-atomic={true}
      className="px-gadget px-gadget-carousel mt-3.5 w-full"
      style={{ borderColor: "#14141f" }}
    >
      <div className="px-gadget-viewport">
        <div
          className="px-gadget-track"
          onTransitionEnd={carousel.onTransitionEnd}
          style={carousel.trackStyle(60)}
        >
          <span className="px-gadget-item" style={itemStyle(colorPhase)}>
            {message}
          </span>
          <span
            className="px-gadget-item"
            aria-hidden={true}
            style={itemStyle(colorPhase === 0 ? 1 : 0)}
          >
            {message}
          </span>
        </div>
      </div>
    </div>
  );
}

function AddFestivalButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap px-btn-primary px-btn-static px-4 text-sm font-bold"
    >
      + 新增活動
    </button>
  );
}

function countdownChip(festival: FestivalSummary, now: Date): string {
  const days = calendarDaysUntil(festival.startDate, now);
  const endDays = festival.endDate
    ? calendarDaysUntil(festival.endDate, now)
    : days;
  if (days > 0) return `還有 ${days} 天`;
  if (endDays >= 0) return days === 0 ? "今天開演！" : "進行中！";
  return "已結束";
}

function FestivalList({
  festivals,
  nextId,
  onOpen,
  onNew,
}: {
  festivals: FestivalSummary[];
  nextId: number | null;
  onOpen: (id: number) => void;
  onNew: () => void;
}) {
  const now = useNow();
  const today = todayString();
  const queryClient = useQueryClient();
  // 刪除活動選取模式（web app 版）：勾選要刪的場次、全選、確認後
  // 一次刪掉，連同各自的時間表與想看標記。
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteMutation = useMutation({
    mutationFn: (ids: number[]) => api.deleteFestivals({ ids }),
    onSuccess: () => {
      setSelectionMode(false);
      setSelected(new Set());
      setConfirming(false);
      setDeleteError("");
    },
    onError: (error) =>
      setDeleteError(
        error instanceof Error ? error.message : "刪除失敗，再試一次。",
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });
  const allSelected =
    festivals.length > 0 && festivals.every((f) => selected.has(f.id));
  const toggleOne = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(festivals.map((f) => f.id)));
  const cancelSelection = () => {
    setSelectionMode(false);
    setSelected(new Set());
    setConfirming(false);
    setDeleteError("");
  };
  // 下面分兩區：即將到來（還沒結束，近的在前）與過去的演出
  // （已結束，新的在前）。
  const upcoming = festivals
    .filter((f) => (f.endDate ?? f.startDate) >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const past = festivals
    .filter((f) => (f.endDate ?? f.startDate) < today)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));

  const renderCard = (festival: FestivalSummary, isPast: boolean) => {
    const isNext = festival.id === nextId;
    const isSelected = selected.has(festival.id);
    const cardButton = (
        <button
          type="button"
          onClick={() =>
            selectionMode ? toggleOne(festival.id) : onOpen(festival.id)
          }
          aria-label={
            selectionMode
              ? `${isSelected ? "取消選取" : "選取"} ${festival.name}`
              : `打開 ${festival.name}${isNext ? "，下一場" : ""}`
          }
          className={`flex h-full w-full flex-col px-3.5 py-3 text-left ${
            isNext
              ? "next-festival-card"
              : isPast
                ? "px-row opacity-75"
                : "px-row"
          }`}
        >
          <span className="flex w-full items-start justify-between gap-2">
            <span className="min-w-0 break-words text-[17px] font-bold leading-snug">
              {festival.name}
            </span>
            <ChevronRight
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--dim)]"
              aria-hidden
            />
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-[var(--dim)]">
            <span className="inline-flex items-center gap-1">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden />
              {formatDate(festival.startDate)}
              {festival.endDate && festival.endDate !== festival.startDate
                ? ` – ${formatDate(festival.endDate)}`
                : ""}
            </span>
            {festival.location ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" aria-hidden />
                {festival.location}
              </span>
            ) : null}
          </span>
          <span className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span
              className={`px-2.5 py-0.5 text-xs font-bold ${
                isPast ? "px-chip-past" : "px-chip"
              }`}
            >
              {countdownChip(festival, now)}
            </span>
            <span className="text-xs font-bold text-[var(--dim)]">
              {festival.bandCount > 0
                ? `${festival.bandCount} 場演出${festival.wantCount > 0 ? ` · 想看 ${festival.wantCount} 場` : ""}`
                : "陣容即將釋出"}
            </span>
          </span>
        </button>
    );
    return (
      <li key={festival.id} className="flex items-stretch gap-2">
        {selectionMode ? (
          <label
            className="flex w-11 shrink-0 cursor-pointer items-center justify-center"
            style={{ border: "3px solid #14141f", background: "var(--panel)" }}
          >
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => toggleOne(festival.id)}
              aria-label={`選取 ${festival.name}`}
              style={{ width: "20px", height: "20px", accentColor: "#0057d9" }}
            />
          </label>
        ) : null}
        <div className="min-w-0 flex-1">{cardButton}</div>
      </li>
    );
  };

  return (
    <section className="mt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-lg font-bold text-[var(--ink-strong)]">
          我的音樂祭
        </h2>
        {festivals.length > 0 ? (
          <span className="text-sm font-bold text-[var(--dim)]">
            {festivals.length} 場
          </span>
        ) : null}
        {/* 新增／刪除活動等寬同排（web app 版，無登入同步）。 */}
        <div className="festival-actions">
          <AddFestivalButton onClick={onNew} />
          <button
            type="button"
            disabled={festivals.length === 0 || deleteMutation.isPending}
            onClick={
              selectionMode
                ? cancelSelection
                : () => {
                    setSelectionMode(true);
                    setDeleteError("");
                  }
            }
            className="inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap px-btn-primary px-btn-static px-4 text-sm font-bold disabled:opacity-50"
          >
            {selectionMode ? "取消選取" : "- 刪除活動"}
          </button>
        </div>
      </div>

      {selectionMode ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 px-card p-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
            <input
              type="checkbox"
              checked={allSelected}
              aria-checked={
                selected.size > 0 && !allSelected ? "mixed" : allSelected
              }
              onChange={toggleAll}
              aria-label="全選音樂祭"
              style={{ width: "20px", height: "20px", accentColor: "#0057d9" }}
            />
            全選
          </label>
          <span className="text-sm font-bold text-[var(--dim)]">
            已選 {selected.size} 場
          </span>
          <button
            type="button"
            disabled={selected.size === 0 || deleteMutation.isPending}
            onClick={() => {
              setConfirming(true);
              setDeleteError("");
            }}
            className="ml-auto px-btn-danger px-4 py-2 text-sm font-bold disabled:opacity-50"
          >
            刪除已選
          </button>
          {confirming ? (
            <div className="w-full">
              <p className="text-sm font-bold">
                確定刪除已選的 {selected.size}{" "}
                場活動？各自的時間表與想看標記會一起刪掉，無法復原。
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate([...selected])}
                  className="px-btn-danger px-4 py-2 text-sm font-bold disabled:opacity-50"
                >
                  {deleteMutation.isPending ? "刪除中…" : "確定刪除"}
                </button>
                <button
                  type="button"
                  disabled={deleteMutation.isPending}
                  onClick={() => setConfirming(false)}
                  className="px-btn px-4 py-2 text-sm font-bold disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            </div>
          ) : null}
          {deleteError ? (
            <p role="alert" className="w-full text-sm font-bold text-[#c81e1e]">
              {deleteError}
            </p>
          ) : null}
        </div>
      ) : null}

      {festivals.length === 0 ? (
        <div className="mt-3 px-card px-5 py-8 text-center">
          <p className="text-lg font-bold">還沒有音樂祭</p>
          <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
            新增第一場，填名稱和日期就會開始倒數，陣容會照名稱自動去抓。
          </p>
          <div className="mt-4 flex justify-center">
            <AddFestivalButton onClick={onNew} />
          </div>
        </div>
      ) : (
        <>
          <h3 className="mt-5 flex items-center gap-1.5 text-base font-bold text-[var(--ink-strong)]">
            <Sun className="h-5 w-5 text-[#e52521]" aria-hidden />
            即將到來
            <span className="text-sm font-bold text-[var(--dim)]">
              {upcoming.length} 場
            </span>
          </h3>
          {upcoming.length === 0 ? (
            <p className="mt-2.5 px-card px-5 py-5 text-center text-sm font-medium text-[var(--dim)]">
              目前沒有即將到來的音樂祭，按「新增活動」加下一場。
            </p>
          ) : (
            <ul className="mt-2.5 grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
              {upcoming.map((festival) => renderCard(festival, false))}
            </ul>
          )}

          <h3 className="mt-6 flex items-center gap-1.5 text-base font-bold text-[var(--ink-strong)]">
            <History className="h-5 w-5 text-[#43b047]" aria-hidden />
            過去的演出
            <span className="text-sm font-bold text-[var(--dim)]">
              {past.length} 場
            </span>
          </h3>
          {past.length === 0 ? (
            <p className="mt-2.5 px-card px-5 py-5 text-center text-sm font-medium text-[var(--dim)]">
              還沒有過去的演出紀錄。
            </p>
          ) : (
            <ul className="mt-2.5 grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-2">
              {past.map((festival) => renderCard(festival, true))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

// 刪除整天／整個舞台：編輯音樂祭表單與「演出資訊更改」模式共用。
// 依天數列出有效日期清單的全部天數——起訖範圍內與範圍外新增的
// 日子都算，沒有演出的空日期也列、也刪得掉（刪除連日期一起
// 移除，起訖自動同步）；依舞台列出目前有演出的舞台。點了先跳
// 確認（顯示影響場數與其中想看幾場），確認才真的刪；該日／該
// 舞台的全部演出連想看標記一起移除。日期未公布／舞台未公布的
// 場次也算一組，照樣刪得掉。
type BulkDeleteTarget =
  | { kind: "day"; day: string | null }
  | { kind: "stage"; stage: string | null };

function BulkDeletePanel({
  festival,
  bands,
  framed = false,
  onDatesSynced,
}: {
  festival: Festival;
  bands: Band[];
  framed?: boolean;
  // 刪整天後起訖可能已同步，編輯表單用這個把日期欄跟上，免得
  // 之後按儲存又把舊日期寫回去、被刪的天數復活。
  onDatesSynced?: (startDate: string, endDate: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<BulkDeleteTarget | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const unit =
    bands.length === 0 || bands.some((b) => b.startTime) ? "場" : "組";

  const dayGroups = useMemo(() => {
    const counts = new Map<string | null, { count: number; want: number }>();
    for (const band of bands) {
      const group = counts.get(band.day) ?? { count: 0, want: 0 };
      group.count += 1;
      if (band.want) group.want += 1;
      counts.set(band.day, group);
    }
    return effectiveFestivalDays(festival, bands).map((day) => ({
      day,
      count: counts.get(day)?.count ?? 0,
      want: counts.get(day)?.want ?? 0,
    }));
  }, [festival, bands]);

  const stageGroups = useMemo(() => {
    const groups = new Map<string | null, { count: number; want: number }>();
    for (const band of bands) {
      const group = groups.get(band.stage) ?? { count: 0, want: 0 };
      group.count += 1;
      if (band.want) group.want += 1;
      groups.set(band.stage, group);
    }
    return [...groups.entries()]
      .map(([stage, group]) => ({ stage, ...group }))
      .sort((a, b) => {
        if (a.stage === null) return 1;
        if (b.stage === null) return -1;
        const rankDiff = stageRank(a.stage) - stageRank(b.stage);
        if (rankDiff !== 0) return rankDiff;
        return a.stage.localeCompare(b.stage, "zh-TW");
      });
  }, [bands]);

  const remove = useMutation({
    mutationFn: async (target: BulkDeleteTarget & { label: string }) =>
      target.kind === "day"
        ? await api.removeDayPerformances({
            festivalId: festival.id,
            day: target.day,
          })
        : await api.removeStagePerformances({
            festivalId: festival.id,
            stage: target.stage,
          }),
    onSuccess: (result, target) => {
      setPending(null);
      setError("");
      if (target.kind === "day" && target.day !== null) {
        onDatesSynced?.(result.startDate, result.endDate);
        setDone(
          result.removed > 0
            ? `已刪除${target.label}全部 ${result.removed} ${unit}演出，日期也移除了；目前日期 ${formatRangeDots(result)}。`
            : `已刪除${target.label}這個日期；目前日期 ${formatRangeDots(result)}。`,
        );
      } else {
        setDone(`已刪除${target.label}全部 ${result.removed} ${unit}演出。`);
      }
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "刪除失敗，再試一次。"),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["state"] }),
  });

  const dayLabel = (day: string | null) =>
    day ? `${formatDayShort(day)} 這一天` : "日期未公布";
  const stageLabel = (stage: string | null) =>
    stage ? `「${stage}」舞台` : "舞台未公布";

  // 確認框的場數照目前資料算，不用點下去當下的舊數字。
  const pendingInfo =
    pending === null
      ? null
      : pending.kind === "day"
        ? (() => {
            const group = dayGroups.find((g) => g.day === pending.day);
            return group
              ? { ...group, label: dayLabel(pending.day) }
              : null;
          })()
        : (() => {
            const group = stageGroups.find((g) => g.stage === pending.stage);
            return group
              ? { ...group, label: stageLabel(pending.stage) }
              : null;
          })();

  const chipClass =
    "inline-flex min-w-0 max-w-full items-center gap-1.5 break-words px-3 py-1.5 text-left text-sm font-bold [overflow-wrap:anywhere] disabled:opacity-50";

  return (
    <div
      className={
        framed
          ? "mt-3 px-card p-3"
          : "mt-4 border-t-[3px] border-black pt-3.5"
      }
    >
      <h3 className="flex items-center gap-1.5 text-[15px] font-bold text-[var(--ink-strong)]">
        <Trash2 className="h-4 w-4 shrink-0" aria-hidden />
        刪除整天／整個舞台
      </h3>
      <p className="mt-1 text-sm font-medium text-[var(--dim)]">
        一次刪掉該日的全部演出並移除該日期（起訖自動同步），或刪掉該舞台的全部演出；想看標記也會一起移除。沒有演出的空日期也可以刪。
      </p>

      <p className="mt-3 text-sm font-bold">依天數刪除</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {dayGroups.map((group) => {
          const active =
            pending?.kind === "day" && pending.day === group.day;
          return (
            <button
              key={group.day ?? "undated"}
              type="button"
              aria-pressed={active}
              aria-label={
                group.count > 0
                  ? `刪除${dayLabel(group.day)}全部 ${group.count} ${unit}演出`
                  : `刪除${dayLabel(group.day)}這個空日期`
              }
              disabled={remove.isPending}
              onClick={() => {
                setDone("");
                setError("");
                setPending(
                  active ? null : { kind: "day", day: group.day },
                );
              }}
              className={`${chipClass} ${active ? "px-btn-active" : "px-btn"}`}
            >
              <Trash2
                className="h-3.5 w-3.5 shrink-0 text-[#c00d0d]"
                aria-hidden
              />
              {group.day ? formatTabDay(group.day) : "日期未公布"}
              <span className="shrink-0 text-xs font-bold opacity-70">
                {group.count > 0 ? `${group.count} ${unit}` : "無演出"}
              </span>
            </button>
          );
        })}
      </div>

      {stageGroups.length > 0 ? (
        <>
          <p className="mt-3 text-sm font-bold">依舞台刪除</p>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {stageGroups.map((group) => {
          const active =
            pending?.kind === "stage" && pending.stage === group.stage;
          return (
            <button
              key={group.stage ?? "no-stage"}
              type="button"
              aria-pressed={active}
              aria-label={`刪除${stageLabel(group.stage)}全部 ${group.count} ${unit}演出`}
              disabled={remove.isPending}
              onClick={() => {
                setDone("");
                setError("");
                setPending(
                  active ? null : { kind: "stage", stage: group.stage },
                );
              }}
              className={`${chipClass} ${active ? "px-btn-active" : "px-btn"}`}
            >
              <Trash2
                className="h-3.5 w-3.5 shrink-0 text-[#c00d0d]"
                aria-hidden
              />
              {group.stage ?? "舞台未公布"}
              <span className="shrink-0 text-xs font-bold opacity-70">
                {group.count} {unit}
              </span>
            </button>
              );
            })}
          </div>
        </>
      ) : null}

      {pending && pendingInfo ? (
        <div className="mt-3 border-[3px] border-black bg-[#ffb3ab] p-3 text-[#6e0a06]">
          <p className="text-sm font-bold">
            {pending.kind === "day" && pendingInfo.count === 0
              ? `確定刪除${pendingInfo.label}這個日期？這一天沒有演出，刪除後日期會移除，起訖自動同步。`
              : pending.kind === "day" && pending.day !== null
                ? `確定刪除${pendingInfo.label}全部 ${pendingInfo.count} ${unit}演出${pendingInfo.want > 0 ? `（含想看 ${pendingInfo.want} ${unit}）` : ""}，連日期一起移除、起訖自動同步？刪除後無法復原。`
                : `確定刪除${pendingInfo.label}全部 ${pendingInfo.count} ${unit}演出${pendingInfo.want > 0 ? `（含想看 ${pendingInfo.want} ${unit}）` : ""}？刪除後無法復原。`}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate({ ...pending, label: pendingInfo.label })
              }
              className="px-btn-danger px-4 py-1.5 text-sm font-bold disabled:opacity-50"
            >
              {remove.isPending
                ? "刪除中…"
                : pending.kind === "day"
                  ? "刪除這一天"
                  : "刪除這個舞台"}
            </button>
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => setPending(null)}
              className="px-btn px-4 py-1.5 text-sm font-bold disabled:opacity-50"
            >
              不要
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2.5 text-sm font-bold text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="mt-2.5 text-sm font-bold">
          {done}
        </p>
      ) : null}
    </div>
  );
}

// ✏️ 編輯音樂祭按鈕在標題正下方，這裡只負責展開時在標題區下方顯示表單。
function FestivalPanel({
  festival,
  bands,
  editing,
  onClose,
  onDeleted,
}: {
  festival: Festival;
  bands: Band[];
  editing: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  if (!editing) return null;
  return (
    <FestivalForm
      key={festival.id}
      initial={festival}
      bands={bands}
      submitLabel="儲存"
      onSaved={() => {
        onClose();
      }}
      onCancel={onClose}
      onDeleted={onDeleted}
    />
  );
}

// 上傳時間表海報的判讀狀態卡：處理中／成功／失敗都顯示在總覽與
// 新增頁上方，成功可直接打開新頁，卡片可手動關閉。
function ImportJobCards({
  jobs,
  onOpen,
}: {
  jobs: ImportJob[];
  onOpen: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const dismiss = useMutation({
    mutationFn: (jobId: number) => api.dismissImportJob({ jobId }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });
  if (jobs.length === 0) return null;
  return (
    <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-2">
      {jobs.map((job) => (
        <div key={job.id} className="px-card px-4 py-3" role="status">
          <p className="flex flex-wrap items-center gap-2 text-[15px] font-bold">
            {job.status === "processing" ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
                時間表判讀中…
              </>
            ) : job.status === "done" ? (
              <>時間表判讀完成</>
            ) : (
              <>時間表判讀失敗</>
            )}
            <span className="text-xs font-bold text-[var(--dim)]">
              {job.imageCount} 張海報
            </span>
          </p>
          <p className="mt-1 text-sm font-medium text-[var(--dim)]">
            {job.status === "processing"
              ? "正在判讀海報上的名稱、日期、地點、舞台與每一場演出，好了會自動建好新的一頁；可以先離開這一頁。"
              : job.message}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {job.status === "done" && job.festivalId !== null ? (
              <button
                type="button"
                onClick={() => onOpen(job.festivalId ?? 0)}
                className="px-btn-primary px-4 py-1.5 text-sm font-bold"
              >
                打開這一場
              </button>
            ) : null}
            {job.status !== "processing" ? (
              <button
                type="button"
                disabled={dismiss.isPending}
                onClick={() => dismiss.mutate(job.id)}
                className="px-btn px-4 py-1.5 text-sm font-bold disabled:opacity-50"
              >
                關閉
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

// 上傳前先在手機上把海報縮到長邊 2200px 的 JPEG：小字還讀得到，
// 上傳量也不會爆。解不開的格式（例如 HEIC）若本身是 JPG/PNG/WebP
// 就原檔送出，否則請使用者換格式。
async function posterToBase64(
  file: File,
): Promise<{ dataBase64: string; mimeType: "image/jpeg" | "image/png" | "image/webp" }> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    const dataBase64 = dataUrl.split(",")[1] ?? "";
    if (!dataBase64) throw new Error("encode");
    return { dataBase64, mimeType: "image/jpeg" };
  } catch {
    if (
      (file.type === "image/jpeg" ||
        file.type === "image/png" ||
        file.type === "image/webp") &&
      file.size <= 4_000_000
    ) {
      const { dataBase64 } = await fileToBase64(file);
      return {
        dataBase64,
        mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
      };
    }
    throw new Error(
      `「${file.name}」讀不開，請改用 JPG 或 PNG 圖片再上傳。`,
    );
  }
}

// 新增音樂祭表單上方的上傳時間表區：選 1-6 張海報，送出後由助理
// 判讀並自動建頁；手動填寫流程在下方原樣保留。
function TimetableUpload() {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ file: File; url: string }[]>([]);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const start = useMutation({
    mutationFn: async () => {
      const images = [];
      for (const { file } of picked) {
        const encoded = await posterToBase64(file);
        images.push({ ...encoded, filename: file.name });
      }
      return api.startTimetableImport({ images });
    },
    onSuccess: () => {
      setSubmitted(true);
      setPicked((prev) => {
        for (const item of prev) URL.revokeObjectURL(item.url);
        return [];
      });
      queryClient.invalidateQueries({ queryKey: ["state"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "上傳失敗，再試一次。"),
  });

  const onPick = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError("");
    setSubmitted(false);
    const next = [...picked];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) {
        setError(`「${file.name}」不是圖片，請選時間表海報圖片。`);
        continue;
      }
      next.push({ file, url: URL.createObjectURL(file) });
    }
    if (next.length > 6) {
      setError("一次最多上傳 6 張海報，多出來的先拿掉。");
    }
    setPicked(next.slice(0, 6));
  };

  const removeAt = (index: number) => {
    setPicked((prev) => {
      const item = prev[index];
      if (item) URL.revokeObjectURL(item.url);
      return prev.filter((_, i) => i !== index);
    });
  };

  return (
    <div className="mt-3 px-card p-4">
      <h2 className="text-lg font-bold text-[var(--ink-strong)]">
        上傳時間表
      </h2>
      <p className="mt-1 text-sm font-medium text-[var(--dim)]">
        建議使用官方圖檔
      </p>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        aria-label="選擇時間表"
        className="sr-only"
        onChange={(e) => {
          onPick(e.target.files);
          e.target.value = "";
        }}
      />
      {picked.length > 0 ? (
        <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {picked.map((item, index) => (
            <li key={item.url} className="relative min-w-0">
              <img
                src={item.url}
                alt={`已選海報 ${index + 1}：${item.file.name}`}
                className="h-24 w-full border-[3px] border-black object-cover"
              />
              <button
                type="button"
                aria-label={`移除海報 ${index + 1}`}
                onClick={() => removeAt(index)}
                className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center border-2 border-black bg-[#e52521] font-bold text-white"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm font-bold text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {submitted ? (
        <p role="status" className="mt-3 text-sm font-bold">
          已送出判讀，進度看上方狀態卡；判讀完成會自動建好新的一頁。
        </p>
      ) : null}
      {/* 兩顆按鈕等寬等高（滿寬、h-12），上下排不因字數不同而大小不一。 */}
      <div className="mt-3.5 flex flex-col gap-2.5">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="inline-flex h-12 w-full items-center justify-center gap-1.5 px-btn px-5 font-bold"
        >
          <Upload className="h-4 w-4" aria-hidden />
          {picked.length > 0 ? "再加時間表" : "選擇時間表"}
        </button>
        <button
          type="button"
          disabled={picked.length === 0 || start.isPending}
          onClick={() => {
            setError("");
            start.mutate();
          }}
          className="inline-flex h-12 w-full items-center justify-center gap-1.5 px-btn-primary px-5 font-bold disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" aria-hidden />
          {start.isPending
            ? "上傳中…"
            : `上傳時間表自動判讀${picked.length > 0 ? `（${picked.length} 張）` : ""}`}
        </button>
      </div>
    </div>
  );
}

// 好手氣：AI 找最近還沒加入的音樂祭，找到的逐場按「加入」就建頁
// 並在背景自動抓陣容；加入後停留在這一頁（不跳走），該場立刻
// 標「已加入」，可以接著加其他場。不放說明文字。
function LuckyFind({
  discovery,
  onAdded,
  onOpen,
}: {
  discovery: State["discovery"];
  onAdded: (id: number) => void;
  onOpen: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  // 剛加入的場次先在本地標記，狀態重抓回來前按鈕就先變「已加入」，
  // 不用等伺服器那份 candidates 更新。
  const [justAdded, setJustAdded] = useState<Record<string, number>>({});
  const searching = discovery?.status === "searching";
  const candidates = discovery?.candidates ?? [];

  const discover = useMutation({
    mutationFn: () => api.discoverFestivals({ today: todayString() }),
    onSuccess: ({ started }) => {
      if (!started) setError("尋找中，等一下再看。");
      queryClient.invalidateQueries({ queryKey: ["state"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "尋找失敗，再試一次。"),
  });

  const add = useMutation({
    mutationFn: (candidate: (typeof candidates)[number]) =>
      api.addDiscoveredFestival({
        name: candidate.name,
        startDate: candidate.startDate,
      }),
    onSuccess: ({ id }, candidate) => {
      setJustAdded((prev) => ({
        ...prev,
        [`${candidate.name}|${candidate.startDate}`]: id,
      }));
      queryClient.invalidateQueries({ queryKey: ["state"] });
      // 只通知上層在背景抓陣容，不切頁，留在這裡繼續加。
      onAdded(id);
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "加入失敗，再試一次。"),
  });

  return (
    <div className="mt-3 px-card p-4">
      <h2 className="text-lg font-bold text-[var(--ink-strong)]">好手氣</h2>
      <button
        type="button"
        disabled={searching || discover.isPending}
        onClick={() => {
          setError("");
          discover.mutate();
        }}
        className="mt-3.5 inline-flex h-12 w-full items-center justify-center gap-1.5 px-btn-vendor px-5 font-bold disabled:opacity-50"
      >
        <Sparkles className="h-4 w-4" aria-hidden />
        {searching || discover.isPending ? "尋找中…" : "AI幫你找"}
      </button>
      {error ? (
        <p role="alert" className="mt-3 text-sm font-bold text-[var(--danger)]">
          {error}
        </p>
      ) : null}
      {candidates.length > 0 ? (
        <ul className="mt-3.5 flex flex-col gap-2.5">
          {candidates.map((candidate) => {
            const candidateKey = `${candidate.name}|${candidate.startDate}`;
            const addedId =
              candidate.addedFestivalId ?? justAdded[candidateKey] ?? null;
            const addingThis =
              add.isPending &&
              add.variables?.name === candidate.name &&
              add.variables?.startDate === candidate.startDate;
            return (
            <li
              key={candidateKey}
              className="flex items-center gap-3 px-row p-3"
            >
              <div className="min-w-0 flex-1">
                {candidate.sourceUrl ? (
                  <a
                    href={candidate.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-bold text-[var(--link)] underline decoration-2 underline-offset-2 [overflow-wrap:anywhere]"
                  >
                    {candidate.name}
                  </a>
                ) : (
                  <span className="font-bold [overflow-wrap:anywhere]">
                    {candidate.name}
                  </span>
                )}
                <p className="mt-0.5 text-sm font-medium text-[var(--dim)]">
                  {formatRangeDots(candidate)}
                  {candidate.location ? `・${candidate.location}` : ""}
                </p>
              </div>
              {addedId ? (
                <button
                  type="button"
                  onClick={() => onOpen(addedId)}
                  className="shrink-0 px-btn px-4 py-2 font-bold"
                >
                  ✓ 已加入
                </button>
              ) : (
                <button
                  type="button"
                  disabled={add.isPending}
                  onClick={() => {
                    setError("");
                    add.mutate(candidate);
                  }}
                  className="shrink-0 px-btn-primary px-4 py-2 font-bold disabled:opacity-50"
                >
                  {addingThis ? "加入中…" : "加入"}
                </button>
              )}
            </li>
            );
          })}
        </ul>
      ) : discovery?.status === "done" ? (
        <p role="status" className="mt-3 text-sm font-bold">
          沒有找到
        </p>
      ) : discovery?.status === "failed" ? (
        <p role="status" className="mt-3 text-sm font-bold text-[var(--danger)]">
          尋找失敗，再按一次
        </p>
      ) : null}
    </div>
  );
}

function FestivalForm({
  initial,
  bands = [],
  discovery = null,
  onOpenFestival,
  onDiscoveredAdded,
  submitLabel,
  onSaved,
  onCancel,
  onDeleted,
}: {
  initial: Festival | null;
  bands?: Band[];
  discovery?: State["discovery"];
  onOpenFestival?: (id: number) => void;
  // 好手氣加入一場後呼叫（背景抓陣容用）；不切頁，留在新增頁繼續加。
  onDiscoveredAdded?: (id: number) => void;
  submitLabel: string;
  onSaved: (id: number) => void;
  onCancel?: () => void;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(initial?.name ?? "");
  const [startDate, setStartDate] = useState(initial?.startDate ?? "");
  const [endDate, setEndDate] = useState(initial?.endDate ?? "");
  const [location, setLocation] = useState(initial?.location ?? "");
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      api.saveFestival({
        id: initial?.id ?? null,
        name: name.trim(),
        startDate,
        endDate: endDate || null,
        location: location.trim(),
      }),
    onSuccess: ({ id }) => {
      queryClient.invalidateQueries({ queryKey: ["state"] });
      onSaved(id);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "儲存失敗"),
  });

  const clear = useMutation({
    mutationFn: () => {
      if (!initial) throw new Error("還沒儲存，不用清除。");
      return api.clearFestival({ id: initial.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["state"] });
      onDeleted?.();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "清除失敗"),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError("先填音樂祭名稱，陣容會照這個名稱去抓。");
      return;
    }
    if (!startDate) {
      setError("選一下開演日期。");
      return;
    }
    if (endDate && endDate < startDate) {
      setError("結束日期不能比開始日期早。");
      return;
    }
    setError("");
    save.mutate();
  };

  const inputClass =
    "w-full min-w-0 max-w-full px-input px-3 py-2.5 text-base";
  const labelClass = "block text-sm font-bold text-[var(--text)]";

  return (
    <>
      {initial ? null : <TimetableUpload />}
      {initial ? null : (
        <LuckyFind
          discovery={discovery}
          onAdded={onDiscoveredAdded ?? (() => {})}
          onOpen={onOpenFestival ?? onSaved}
        />
      )}
      <form onSubmit={submit} className="mt-3 px-card p-4">
      <h2 className="text-lg font-bold text-[var(--ink-strong)]">
        {initial ? "編輯音樂祭" : "新增音樂祭"}
      </h2>
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3.5">
        <div>
          <label htmlFor="fest-name" className={labelClass}>
            音樂祭名稱
          </label>
          <input
            {...FIELDS.saveFestival.name}
            id="fest-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：大港開唱"
            className={inputClass}
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-3 min-[480px]:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="fest-start" className={labelClass}>
              開始日期
            </label>
            <input
              id="fest-start"
              aria-label="開始日期"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="fest-end" className={labelClass}>
              結束日期（可空）
            </label>
            <input
              id="fest-end"
              aria-label="結束日期（可空）"
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>
        <div>
          <label htmlFor="fest-location" className={labelClass}>
            地點（可空）
          </label>
          <input
            {...FIELDS.saveFestival.location}
            id="fest-location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="例如：高雄駁二藝術特區"
            className={inputClass}
          />
        </div>
      </div>

      {initial ? (
        <BulkDeletePanel
          festival={initial}
          bands={bands}
          onDatesSynced={(syncedStart, syncedEnd) => {
            setStartDate(syncedStart);
            setEndDate(syncedEnd ?? "");
          }}
        />
      ) : null}
      {initial && name.trim() !== initial.name ? (
        <p className="mt-3 text-sm font-bold text-[var(--sub)]">
          改名不會清掉時間表和想看標記，這一場的陣容會原樣保留。
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm font-bold text-[var(--danger)]">
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button
          type="submit"
          disabled={save.isPending}
          className="px-btn-primary px-6 py-2 font-bold disabled:opacity-50"
        >
          {save.isPending ? "儲存中…" : submitLabel}
        </button>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="px-btn px-5 py-2 font-bold"
          >
            取消
          </button>
        ) : null}
        {initial ? (
          confirmClear ? (
            <span className="ml-auto inline-flex flex-wrap items-center gap-2 text-sm font-bold">
              只刪這一場，連陣容一起清掉？
              <button
                type="button"
                disabled={clear.isPending}
                onClick={() => clear.mutate()}
                className="px-btn-danger px-4 py-1.5 font-bold disabled:opacity-50"
              >
                清除
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-btn px-4 py-1.5 font-bold"
              >
                不要
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-bold text-[var(--dim)]"
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              清除這一場
            </button>
          )
        ) : null}
      </div>
      </form>
    </>
  );
}

// Stage order follows each poster's stage columns （爛泥發芽 five,
// Summer Sonic 東京 six, JAM JAM ASIA seven + 006 分享場， FIREBALL
// 火球祭 four + strips, 簡單生活節 four, 大港開唱 ten); unknown stages
// follow in name order, stageless performances last.
const STAGE_ORDER = [
  "街頭霸王",
  "地下狂徒",
  "夾縫生存",
  "絕處逢生",
  "爛泥歌廳秀",
  "MARINE STAGE",
  "BEACH STAGE",
  "MOUNTAIN STAGE",
  "SONIC STAGE",
  "Spotify Stage",
  "PACIFIC STAGE",
  "Big Wave Stage",
  "Echo Stage",
  "Groove Stage",
  "Vibe Stage",
  "Flow Stage",
  "北流大道 TMC Blvd.",
  "OPEN UP",
  "006 分享場",
  "火舞台",
  "球舞台",
  "祭舞台",
  "火球村",
  "火舞台／球舞台",
  "天空舞台",
  "微風舞台",
  "Legacy 舞台",
  "街聲舞台",
  "南霸天",
  "海龍王",
  "女神龍",
  "海波浪",
  "卡魔麥",
  "出頭天",
  "大雄丸",
  "藍寶石",
  "青春夢",
  "小港祭",
  "大是非講座",
  "尊嚴",
  "灰姑娘的城堡",
  "黨產",
  "台三線",
  "大巨蛋",
  "22K",
  "球舞台 BALL STAGE",
  "虎舞台 TIGER STAGE",
  "龍舞台 DRAGON STAGE",
  "Legacy",
  "The Wall",
  "PIPE",
  "Revolver",
  "ROXY VIBE",
  "海邊的卡夫卡",
  "小地方",
  "小河岸",
  "樂悠悠之口",
  "射日",
  "煙囪",
  "七虎",
  "澄波",
  "春萌",
  "愛玉子",
  "眠月",
  "電火雞",
  "傲頭厝（另行購票）",
  // Coachella 2026 (poster column order)
  "Coachella Stage",
  "Outdoor Theatre",
  "Sonora",
  "Gobi",
  "Mojave",
  "Sahara",
  "Yuma",
  "Quasar",
  // CHOSEN FESTIVAL 邱聲 (poster column order)
  "邱舞台",
  "聲舞台",
];

// Every festival's stages take their colors from its official
// timetable poster: performance cards are filled with the stage color
// under a pixel bevel, the group header shows the color as a chip, and
// the filter pill is black with the stage color as its text
// (onDark lightens dark stage colors so the pill text stays readable;
// the active pill fills with the stage color itself). Ink follows the
// poster where it stays readable, otherwise black. Sampled from the
// user-uploaded posters: 爛泥發芽 card fills; Summer Sonic block fills
// (Spotify blocks are gray); JAM JAM ASIA header icon colors (its
// blocks are all dark teal/brown) + the 006 分享場 block; FIREBALL
// 火球祭 2025/2026 block fills + the orange 火/球 strips; 簡單生活節
// block fills; 大港開唱 pastel block fills.
const STAGE_COLORS: Record<
  string,
  { bg: string; ink: string; onDark?: string }
> = {
  // 爛泥發芽
  街頭霸王: { bg: "#ffde00", ink: "#1a1a1a" },
  地下狂徒: { bg: "#85c1ff", ink: "#1a1a1a" },
  夾縫生存: { bg: "#ffffff", ink: "#1a1a1a" },
  絕處逢生: { bg: "#ffa628", ink: "#1a1a1a" },
  爛泥歌廳秀: { bg: "#ff5232", ink: "#ffde00", onDark: "#ff8a70" },
  // Summer Sonic 東京
  "MARINE STAGE": { bg: "#1c8fd8", ink: "#ffffff", onDark: "#7cc4ff" },
  "BEACH STAGE": { bg: "#c8b088", ink: "#1a1a1a" },
  "MOUNTAIN STAGE": { bg: "#009444", ink: "#ffffff", onDark: "#5fd68f" },
  "SONIC STAGE": { bg: "#f68a00", ink: "#1a1a1a" },
  "Spotify Stage": { bg: "#767b80", ink: "#ffffff", onDark: "#c9ced4" },
  "PACIFIC STAGE": { bg: "#f2a9be", ink: "#1a1a1a" },
  // JAM JAM ASIA
  "Big Wave Stage": { bg: "#f0643c", ink: "#1a1a1a", onDark: "#ffa07e" },
  "Echo Stage": { bg: "#2b7cd3", ink: "#ffffff", onDark: "#8fc4ff" },
  "Groove Stage": { bg: "#9b7ec8", ink: "#1a1a1a" },
  "Vibe Stage": { bg: "#d9365d", ink: "#ffffff", onDark: "#ff9db8" },
  "Flow Stage": { bg: "#f59a23", ink: "#1a1a1a" },
  "北流大道 TMC Blvd.": { bg: "#1faa6b", ink: "#1a1a1a", onDark: "#6fe0aa" },
  "OPEN UP": { bg: "#12b5b0", ink: "#1a1a1a", onDark: "#5fe0da" },
  "006 分享場": { bg: "#8d84a8", ink: "#1a1a1a" },
  // FIREBALL 火球祭 (2025 / 2026)
  火舞台: { bg: "#e4002b", ink: "#ffffff", onDark: "#ff8a9a" },
  球舞台: { bg: "#1e3fa0", ink: "#ffffff", onDark: "#8fb0ff" },
  祭舞台: { bg: "#00913f", ink: "#ffffff", onDark: "#6fe08f" },
  火球村: { bg: "#e64d00", ink: "#ffffff", onDark: "#ffb27a" },
  "火舞台／球舞台": { bg: "#ffa200", ink: "#1a1a1a" },
  // 簡單生活節
  天空舞台: { bg: "#1f7ef0", ink: "#ffffff", onDark: "#8fc9ff" },
  微風舞台: { bg: "#009e8f", ink: "#ffffff", onDark: "#5fe0d0" },
  "Legacy 舞台": { bg: "#f4837d", ink: "#4a1414" },
  街聲舞台: { bg: "#f5b301", ink: "#1a1a1a" },
  // 大港開唱
  南霸天: { bg: "#c3d69a", ink: "#1a1a1a" },
  海龍王: { bg: "#b6b3d6", ink: "#1a1a1a" },
  女神龍: { bg: "#f2b8cc", ink: "#1a1a1a" },
  海波浪: { bg: "#9fd3f2", ink: "#1a1a1a" },
  卡魔麥: { bg: "#f6c6ba", ink: "#1a1a1a" },
  出頭天: { bg: "#f5d13d", ink: "#1a1a1a" },
  大雄丸: { bg: "#ed7f63", ink: "#1a1a1a" },
  藍寶石: { bg: "#5ea3d6", ink: "#1a1a1a" },
  青春夢: { bg: "#f6c39e", ink: "#1a1a1a" },
  小港祭: { bg: "#c9b18c", ink: "#1a1a1a" },
  大是非講座: { bg: "#8f8f8f", ink: "#fff8dc", onDark: "#c9c9c9" },
  // 巨獸搖滾 6.0 (poster block fills; ink darkened where the poster's
  // white text would not read on the card)
  尊嚴: { bg: "#50b879", ink: "#1a1a1a" },
  灰姑娘的城堡: { bg: "#8ca5b4", ink: "#1a1a1a" },
  黨產: { bg: "#5f90cb", ink: "#ffffff", onDark: "#9cc3ee" },
  台三線: { bg: "#e3525f", ink: "#ffffff", onDark: "#ff9aa5" },
  大巨蛋: { bg: "#b081b7", ink: "#1a1a1a" },
  "22K": { bg: "#ef8436", ink: "#1a1a1a" },
  // FIREBALL 火球祭 2017 (poster block fills; full poster stage names
  // keep them apart from the 2025/2026 火/球/祭舞台 colors)
  "球舞台 BALL STAGE": { bg: "#1ba9e7", ink: "#1a1a1a", onDark: "#7fd4ff" },
  "虎舞台 TIGER STAGE": { bg: "#34ba88", ink: "#1a1a1a", onDark: "#7fe8c0" },
  "龍舞台 DRAGON STAGE": { bg: "#9b6bbf", ink: "#ffffff", onDark: "#cfa8ec" },
  // 大暖祭 2019 Taipei Live House (poster blocks alternate coral red
  // and violet, white text; sampled from the uploaded posters)
  Legacy: { bg: "#ee6b59", ink: "#ffffff", onDark: "#ff9a8a" },
  "The Wall": { bg: "#6d61c0", ink: "#ffffff", onDark: "#b3aaff" },
  PIPE: { bg: "#ee6b59", ink: "#ffffff", onDark: "#ff9a8a" },
  Revolver: { bg: "#6d61c0", ink: "#ffffff", onDark: "#b3aaff" },
  "ROXY VIBE": { bg: "#ee6b59", ink: "#ffffff", onDark: "#ff9a8a" },
  海邊的卡夫卡: { bg: "#6d61c0", ink: "#ffffff", onDark: "#b3aaff" },
  小地方: { bg: "#ee6b59", ink: "#ffffff", onDark: "#ff9a8a" },
  小河岸: { bg: "#6d61c0", ink: "#ffffff", onDark: "#b3aaff" },
  樂悠悠之口: { bg: "#ee6b59", ink: "#ffffff", onDark: "#ff9a8a" },
  // 覺醒音樂祭 2018 (poster block fills sampled from the uploaded
  // posters; ink darkened where the poster's white text would not
  // read on the card)
  射日: { bg: "#c08a3e", ink: "#1a1a1a" },
  煙囪: { bg: "#2b949a", ink: "#ffffff", onDark: "#6fd4da" },
  七虎: { bg: "#d77b88", ink: "#1a1a1a" },
  澄波: { bg: "#555a63", ink: "#ffffff", onDark: "#b8bcc4" },
  春萌: { bg: "#8aa0c7", ink: "#1a1a1a" },
  愛玉子: { bg: "#d9c65a", ink: "#1a1a1a" },
  眠月: { bg: "#79aed6", ink: "#1a1a1a" },
  電火雞: { bg: "#c21847", ink: "#ffffff", onDark: "#ff8fb0" },
  "傲頭厝（另行購票）": { bg: "#2b949a", ink: "#ffffff", onDark: "#6fd4da" },
};

// 這一場節目表抓到的舞台色優先（同名舞台在不同音樂祭顏色不同），
// 沒有才用內建的海報色票。同一舞台不同天顏色不同時，節目表色以
// 「舞台名@日期」逐日存（邱聲邱舞台第一天粉紅、第二天橘黃），
// 查色先看當天那筆。整場只有單一無命名舞台（全部演出 stage 都
// 是 null）時，套節目表看到的那個顏色：存的是
// "__unnamed_stage__"（分日再加「@日期」，如 rockin'on sonic
// 第一天青、第二天粉紅）；舊資料若只存了一筆顏色（不管 key 叫
// 什麼）也直接套那筆。有命名舞台的場次裡，舞台未公布的演出不
// 套無命名色，免得把還沒公布誤認成單一舞台。
const UNNAMED_STAGE_COLOR_KEY = "__unnamed_stage__";

function stageColor(
  stage: string | null,
  custom: StageColors,
  day?: string | null,
  allUnnamedStage = false,
): { bg: string; ink: string; onDark?: string } | undefined {
  if (stage) {
    if (day) {
      const byDay = custom[`${stage}@${day}`];
      if (byDay) return byDay;
    }
    return custom[stage] ?? STAGE_COLORS[stage];
  }
  if (!allUnnamedStage) return undefined;
  if (day) {
    const byDay = custom[`${UNNAMED_STAGE_COLOR_KEY}@${day}`];
    if (byDay) return byDay;
  }
  const unnamed = custom[UNNAMED_STAGE_COLOR_KEY];
  if (unnamed) return unnamed;
  const entries = Object.entries(custom);
  if (day) {
    const dayEntries = entries.filter(([key]) => key.endsWith(`@${day}`));
    if (dayEntries.length === 1) return dayEntries[0]?.[1];
  }
  if (entries.length === 1) return entries[0]?.[1];
  const first = entries[0]?.[1];
  if (
    first &&
    entries.every(
      ([, color]) => color.bg === first.bg && color.ink === first.ink,
    )
  ) {
    return first;
  }
  return undefined;
}

function stageRank(stage: string | null): number {
  if (!stage) return STAGE_ORDER.length + 1;
  const idx = STAGE_ORDER.indexOf(stage);
  return idx === -1 ? STAGE_ORDER.length : idx;
}

function timeToMinutes(value: string | null): number | null {
  if (!value) return null;
  const [h = 0, m = 0] = value.split(":").map(Number);
  return h * 60 + m;
}

// A festival day runs past midnight （跨夜特別企劃）: an early-morning
// clock time belongs to the end of its day, not the start, and an end
// time at or before the start means it finishes after midnight.
function startMinutes(value: string | null): number | null {
  const minutes = timeToMinutes(value);
  if (minutes === null) return null;
  return minutes < 6 * 60 ? minutes + 24 * 60 : minutes;
}

function endMinutes(
  start: string | null,
  end: string | null,
): number | null {
  const startMin = startMinutes(start);
  const rawEnd = timeToMinutes(end);
  if (rawEnd === null) return null;
  let endMin = rawEnd < 6 * 60 ? rawEnd + 24 * 60 : rawEnd;
  if (startMin !== null && endMin <= startMin) endMin += 24 * 60;
  return endMin;
}

// 現在的台北牆上時鐘時間，換算成可直接跟「演出日期＋起訖分鐘」
// 比較的毫秒值（兩邊都用 UTC 拼牆上時間，裝置時區不影響結果）。
// 演出時間表寫的是台灣當地時間，所以「正在演出」一律以台北時間
// 判斷，不用裝置時區。
function taipeiWallClockMs(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
}

// 演出日期（YYYY-MM-DD）當天零點的牆上時鐘毫秒值，跟
// taipeiWallClockMs 同一個基準。
function dayWallClockMs(day: string): number {
  const [y = 1970, m = 1, d = 1] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

// 現在正在演出的場次：台北時間落在演出起訖之內（各舞台同時演的
// 都算），照舞台順序排。跨夜場次（<06:00 開演或結束）由
// startMinutes/endMinutes 滾到隔天凌晨；沒公布結束時間的先以開演
// 後 40 分鐘計，跟撞場判斷同一個慣例。時間表卡片閃爍與底部
// 「現正演出」垂直輪播共用這份名單。
function nowPlayingBands(bands: Band[], now: Date): Band[] {
  const nowMs = taipeiWallClockMs(now);
  return bands
    .filter((band) => {
      if (band.cancelled || !band.day || !band.startTime) return false;
      const startMin = startMinutes(band.startTime);
      if (startMin === null) return false;
      const endMin =
        endMinutes(band.startTime, band.endTime) ?? startMin + 40;
      const base = dayWallClockMs(band.day);
      return (
        nowMs >= base + startMin * 60_000 &&
        nowMs < base + endMin * 60_000
      );
    })
    .sort((a, b) => {
      const rankDiff = stageRank(a.stage) - stageRank(b.stage);
      if (rankDiff !== 0) return rankDiff;
      const stageDiff = (a.stage ?? "").localeCompare(b.stage ?? "", "zh-TW");
      if (stageDiff !== 0) return stageDiff;
      return a.name.localeCompare(b.name, "zh-TW");
    });
}

function isOvernight(band: Band): boolean {
  const start = timeToMinutes(band.startTime);
  const end = timeToMinutes(band.endTime);
  return (
    (start !== null && start < 6 * 60) ||
    (start !== null && end !== null && end <= start)
  );
}

function timeLabel(band: Band): string {
  return band.startTime
    ? `${band.startTime}${band.endTime ? `-${band.endTime}` : ""}`
    : "時間未定";
}

// Chronological order within a day (overnight starts roll to the end);
// performances without a time go last, then by name.
function byStartTime(a: Band, b: Band): number {
  const at = startMinutes(a.startTime);
  const bt = startMinutes(b.startTime);
  if (at !== null && bt !== null && at !== bt) return at - bt;
  if (at === null && bt !== null) return 1;
  if (at !== null && bt === null) return -1;
  return a.name.localeCompare(b.name, "zh-TW");
}

// 海報判讀不確定的欄位清單：標出來讓使用者對照海報修正（名稱／
// 日期／地點按標題下「編輯音樂祭」，每一場按「演出資訊更改」），
// 確認完按「我確認完了」清掉標記。
function ImportNotesBanner({ festival }: { festival: Festival }) {
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => api.confirmImportNotes({ festivalId: festival.id }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["state"] }),
  });
  return (
    <div className="mb-4 border-[3px] border-black bg-[#ffe98a] px-4 py-3 text-[#1a1a2e] shadow-[4px_4px_0_rgba(10,10,30,0.45)]">
      <p className="text-[15px] font-bold">海報判讀待確認</p>
      <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1 text-sm font-medium">
        {festival.importNotes.map((note) => (
          <li key={note} className="break-words">
            ・{note}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm font-medium">
        標「待確認」的場次按「演出資訊更改」可修正團名、舞台與時間；名稱、日期、地點按標題下的「✏️
        編輯音樂祭」修正。
      </p>
      <button
        type="button"
        disabled={confirm.isPending}
        onClick={() => confirm.mutate()}
        className="mt-2.5 px-btn px-4 py-1.5 text-sm font-bold disabled:opacity-50"
      >
        {confirm.isPending ? "處理中…" : "我確認完了"}
      </button>
    </div>
  );
}

// 官方市集一覽獨立一頁：時間表下方按鈕列的按鈕進來
// （只有官方公布 festival.vendors 的場次才有按鈕），返回回
// 時間表。攤位格子照
// 像素風，色點輪用爛泥發芽五舞台的海報色；官方酒水／周邊是
// 黃底列，營業時間黑底黃字標籤。
function VendorPage({
  festival,
  onBack,
}: {
  festival: Festival;
  onBack: () => void;
}) {
  const vendors = festival.vendors;
  const dots = ["#ffde00", "#85c1ff", "#ffffff", "#ffa628", "#ff5232"];
  return (
    <section className="mt-5" aria-label="官方市集一覽">
      <div className="flex flex-col items-start gap-2">
        <h2 className="flex items-center gap-1.5 text-lg font-bold text-[var(--ink-strong)]">
          <Store className="h-5 w-5 text-[#d33682]" aria-hidden />
          官方市集一覽
        </h2>
        {/* 返回靠左放在標題下，不用捲到最下面才回得去時間表。 */}
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap px-btn px-3 text-sm font-bold"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden />
          返回時間表
        </button>
      </div>
      {vendors.note || vendors.source ? (
        <p className="mt-1.5 break-words text-sm font-medium text-[var(--dim)]">
          {vendors.note ? `${vendors.note}。` : null}
          {vendors.source ? (
            <>
              來源：
              <a
                href={vendors.source.url}
                target="_blank"
                rel="noreferrer"
                className="font-bold text-[var(--link)] underline underline-offset-2"
              >
                {vendors.source.title}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {vendors.stalls.length > 0 ? (
        <ul className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {vendors.stalls.map((stall, i) => (
            <li
              key={stall}
              className={`px-row flex min-h-[52px] min-w-0 items-center gap-2 px-3 py-2.5 ${
                i === vendors.stalls.length - 1 &&
                vendors.stalls.length % 2 === 1
                  ? "col-span-2 sm:col-span-1"
                  : ""
              }`}
            >
              <span
                aria-hidden
                style={{ backgroundColor: dots[i % dots.length] }}
                className="h-3 w-3 shrink-0 border-2 border-black"
              />
              <span className="min-w-0 break-words text-[15px] font-bold leading-snug [overflow-wrap:anywhere]">
                {stall}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {vendors.services.length > 0 ? (
        <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1.5">
          {vendors.services.map((service) => (
            <li
              key={service.name}
              className="px-row-want flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-[#1a1a2e]"
            >
              <span className="min-w-0 flex-1 break-words text-[15px] font-bold leading-snug [overflow-wrap:anywhere]">
                {service.name}
              </span>
              <span className="shrink-0 whitespace-nowrap border-2 border-black bg-black px-1.5 py-0.5 text-[13px] font-bold tabular-nums text-[#fbd000]">
                {service.hours}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {vendors.stalls.length === 0 && vendors.services.length === 0 ? (
        <p className="mt-3 px-card px-5 py-6 text-center text-sm font-medium">
          這場還沒有官方市集資訊。
        </p>
      ) : null}
      <button
        type="button"
        onClick={onBack}
        className="mt-5 inline-flex h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap px-btn px-4 text-sm font-bold"
      >
        <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden />
        返回時間表
      </button>
    </section>
  );
}

function Lineup({
  bands,
  festival,
  sources,
  fetchMutation,
  onOpenVendors,
}: {
  bands: Band[];
  festival: Festival;
  sources: Festival["sources"];
  fetchMutation: {
    mutate: (festivalId: number) => void;
    isPending: boolean;
    error: unknown;
  };
  onOpenVendors: () => void;
}) {
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });
  const [managing, setManaging] = useState(false);
  const [wantOnly, setWantOnly] = useState(false);
  const [nowOnly, setNowOnly] = useState(false);
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  // undefined = auto-pick (now-playing day, else today, else first day);
  // null = the 日期未公布 tab.
  const [selectedDay, setSelectedDay] = useState<string | null | undefined>(
    undefined,
  );
  const [newBand, setNewBand] = useState("");
  const [newBandDay, setNewBandDay] = useState("");
  const [newBandStage, setNewBandStage] = useState("");
  const [newBandStart, setNewBandStart] = useState("");
  const [newBandEnd, setNewBandEnd] = useState("");
  const [bandError, setBandError] = useState("");

  const toggleWant = useMutation({
    mutationFn: (id: number) => api.toggleWant({ id }),
    onSettled: invalidate,
  });
  const removeBand = useMutation({
    mutationFn: (id: number) => api.removeBand({ id }),
    onSettled: invalidate,
  });
  const addBand = useMutation({
    mutationFn: (args: {
      name: string;
      day: string | null;
      stage: string | null;
      startTime: string | null;
      endTime: string | null;
    }) => api.addBand({ festivalId: festival.id, ...args }),
    onSuccess: () => {
      setNewBand("");
      setNewBandStart("");
      setNewBandEnd("");
    },
    onError: (e) => setBandError(e instanceof Error ? e.message : "新增失敗"),
    onSettled: invalidate,
  });

  const now = useNow();
  const wantCount = bands.filter((b) => b.want).length;
  const hasTimes = bands.some((b) => b.startTime);
  const hasVendors =
    festival.vendors.stalls.length > 0 ||
    festival.vendors.services.length > 0;
  const days = useMemo(() => festivalDays(festival), [festival]);

  const stagesPresent = useMemo(() => {
    const seen = new Set<string>();
    for (const band of bands) if (band.stage) seen.add(band.stage);
    return [...seen].sort((a, b) => stageRank(a) - stageRank(b));
  }, [bands]);

  // 整場只有單一無命名舞台：卡片與分組標題套節目表那個顏色
  // （分日顏色由 stageColor 依演出日期挑）。
  const allUnnamedStage =
    bands.length > 0 && bands.every((band) => !band.stage);

  // 篩選中的舞台被整批刪掉後，篩選自動失效，不要卡在空清單。
  const effectiveStageFilter =
    stageFilter !== null && stagesPresent.includes(stageFilter)
      ? stageFilter
      : null;

  // 想看 performances that overlap another 想看 performance on the same
  // day — flagged so a clash is visible before the day arrives.
  const clashIds = useMemo(() => {
    const ids = new Set<number>();
    const wanted = bands.filter(
      (b) => b.want && !b.cancelled && b.day && b.startTime,
    );
    for (let i = 0; i < wanted.length; i++) {
      for (let j = i + 1; j < wanted.length; j++) {
        const a = wanted[i];
        const b = wanted[j];
        if (!a || !b || a.day !== b.day) continue;
        const aStart = startMinutes(a.startTime);
        const aEnd = endMinutes(a.startTime, a.endTime) ?? (aStart ?? 0) + 40;
        const bStart = startMinutes(b.startTime);
        const bEnd = endMinutes(b.startTime, b.endTime) ?? (bStart ?? 0) + 40;
        if (
          aStart !== null &&
          bStart !== null &&
          aStart < bEnd &&
          bStart < aEnd
        ) {
          ids.add(a.id);
          ids.add(b.id);
        }
      }
    }
    return ids;
  }, [bands]);

  // 現在正在演出的場次（nowPlayingBands）：卡片閃爍＋「演出中」
  // 標籤。用全部演出算，不受篩選影響。useNow 每分鐘更新，開演／
  // 結束會自動切換閃爍對象。
  const nowPlaying = useMemo(() => nowPlayingBands(bands, now), [bands, now]);
  const nowPlayingIds = useMemo(
    () => new Set(nowPlaying.map((band) => band.id)),
    [nowPlaying],
  );

  // 想看／演出中兩顆快速篩選鈕：沒有想看、也沒有正在演出的場次
  // 時一起隱藏，日期／舞台下拉等寬填滿整排。隱藏期間篩選自動
  // 失效（例如取消最後一場想看、或最後一場演出結束），不要卡在
  // 沒有按鈕可關的空清單。
  const showQuickFilters = wantCount > 0 || nowPlayingIds.size > 0;
  const effectiveWantOnly = wantOnly && showQuickFilters;
  const effectiveNowOnly = nowOnly && showQuickFilters;

  // Date dropdown options: the effective day list (every festival
  // day, plus any band day outside that range, minus whole days the
  // user deleted, plus 日期未公布 when some performances have no
  // date yet). The open day defaults to the now-playing performances'
  // day so the flashing cards are the ones on screen, else today
  // (Taipei) when the festival is running, else the first day that
  // has performances.
  const tabDays = useMemo<(string | null)[]>(
    () => effectiveFestivalDays(festival, bands),
    [festival, bands],
  );

  const defaultDay = useMemo<string | null>(() => {
    const playingBand = bands.find((b) => nowPlayingIds.has(b.id));
    if (playingBand?.day) return playingBand.day;
    // 陣容已公布、演出日期還沒公布的音樂祭（全部場次 day=null，
    // 如浮現祭 2027、大港 2027）：直接開「日期未公布」清單，不要
    // 落在第一天那個空日期上，看起來像還沒有陣容。
    if (bands.length > 0 && bands.every((b) => !b.day)) return null;
    const today = new Date(taipeiWallClockMs(now))
      .toISOString()
      .slice(0, 10);
    if (tabDays.includes(today)) return today;
    const firstWithBands = tabDays.find(
      (day) => day !== null && bands.some((b) => b.day === day),
    );
    return firstWithBands ?? tabDays[0] ?? null;
  }, [bands, now, nowPlayingIds, tabDays]);

  const effectiveDay =
    selectedDay !== undefined && tabDays.includes(selectedDay)
      ? selectedDay
      : defaultDay;

  // The open day's performances grouped by stage (poster stage order),
  // chronological inside each stage, like the reference page.
  const stageGroups = useMemo(() => {
    const visible = bands.filter(
      (b) =>
        (b.day ?? null) === effectiveDay &&
        (effectiveStageFilter === null || b.stage === effectiveStageFilter),
    );
    const byStage = new Map<string | null, Band[]>();
    for (const band of visible) {
      const list = byStage.get(band.stage) ?? [];
      list.push(band);
      byStage.set(band.stage, list);
    }
    return [...byStage.entries()]
      .sort(([a], [b]) => {
        const rankDiff = stageRank(a) - stageRank(b);
        if (rankDiff !== 0) return rankDiff;
        return (a ?? "").localeCompare(b ?? "", "zh-TW");
      })
      .map(([stage, list]) => ({ stage, bands: [...list].sort(byStartTime) }));
  }, [bands, effectiveDay, effectiveStageFilter]);

  // 想看：不分舞台，把當天想看的場次照演出時間排成一串，
  // 一次看完當天的團序（舞台改標在每一場上）。
  const wantDayBands = useMemo(
    () =>
      bands
        .filter((b) => (b.day ?? null) === effectiveDay && b.want)
        .sort(byStartTime),
    [bands, effectiveDay],
  );

  const submitBand = (event: FormEvent) => {
    event.preventDefault();
    if (!newBand.trim()) {
      setBandError("先填樂團名稱。");
      return;
    }
    setBandError("");
    addBand.mutate({
      name: newBand.trim(),
      day: newBandDay || null,
      stage: newBandStage.trim() || null,
      startTime: newBandStart || null,
      endTime: newBandEnd || null,
    });
  };

  const unit = hasTimes ? "場" : "組";

  // One performance row, always two lines: line 1 is the band name
  // followed by 想看 (when marked; the flashing 撞場 badge in the
  // 想看 list) and the 已取消／跨夜 badges, line 2 is just
  // 演出時間 / 舞台名稱.
  const renderBandRow = (band: Band, inWantList: boolean) => {
    const color = stageColor(
      band.stage,
      festival.stageColors,
      band.day,
      allUnnamedStage,
    );
    return (
      <li key={band.id} className="min-w-0">
        <button
          type="button"
          aria-pressed={band.want}
          aria-label={`${band.name}${band.cancelled ? "，已取消" : ""}${band.uncertain ? "，判讀待確認" : ""}${band.stage ? `，${band.stage}` : ""}${band.startTime ? `，${band.startTime} 到 ${band.endTime ?? ""}` : ""}${clashIds.has(band.id) ? "，與想看演出撞場" : ""}${nowPlayingIds.has(band.id) ? "，正在演出" : ""}${band.want ? "，已標記想看" : "，標記想看"}`}
          onClick={() => toggleWant.mutate(band.id)}
          style={
            color
              ? {
                  backgroundColor: color.bg,
                  color: color.ink,
                }
              : undefined
          }
          className={`flex w-full min-w-0 max-w-full flex-col px-3 py-2 text-left ${
            color
              ? "px-gloss border-[3px] border-black"
              : band.want
                ? "px-row-want"
                : "px-row"
          } ${band.cancelled ? "opacity-60" : ""} ${
            nowPlayingIds.has(band.id) ? "now-playing-row" : ""
          }`}
        >
          {/* 第一行：樂團名稱＋想看（若有；想看列表改撞場閃爍標籤），
              已取消／跨夜標籤再跟在後面。 */}
          <span className="flex min-h-[22px] w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              className={`min-w-0 flex-1 break-words text-[15px] font-bold leading-snug [overflow-wrap:anywhere] ${
                band.cancelled ? "line-through decoration-2" : ""
              }`}
            >
              {band.name}
            </span>
            {nowPlayingIds.has(band.id) ? (
              // 演出中篩選啟用時整份清單都在演出，標籤改標舞台名
              // 才有資訊量；未啟用維持紅色「演出中」。
              <span className="max-w-[55%] shrink-0 break-words border-2 border-black bg-[#e52521] px-1.5 py-0.5 text-center text-xs font-bold text-white [overflow-wrap:anywhere]">
                {effectiveNowOnly ? (band.stage ?? "舞台未公布") : "演出中"}
              </span>
            ) : null}
            {inWantList && clashIds.has(band.id) ? (
              <span className="clash-blink shrink-0 whitespace-nowrap border-2 border-black px-1.5 py-0.5 text-xs font-bold text-white">
                撞場
              </span>
            ) : null}
            {!inWantList && band.want ? (
              <span className="shrink-0 whitespace-nowrap border-2 border-black bg-black px-1.5 py-0.5 text-xs font-bold text-[#fbd000]">
                想看
              </span>
            ) : null}
            {band.cancelled ? (
              <span className="shrink-0 whitespace-nowrap border-2 border-black bg-[#e52521] px-1.5 py-0.5 text-xs font-bold text-white">
                已取消
              </span>
            ) : null}
            {band.uncertain ? (
              <span className="shrink-0 whitespace-nowrap border-2 border-black bg-[#ff8a00] px-1.5 py-0.5 text-xs font-bold text-black">
                待確認
              </span>
            ) : null}
            {isOvernight(band) ? (
              <span className="shrink-0 whitespace-nowrap border-2 border-black bg-[#049cd8] px-1.5 py-0.5 text-xs font-bold text-white">
                跨夜
              </span>
            ) : null}
          </span>
          {/* 第二行：演出時間／舞台名稱（想看／撞場已移到第一行）。 */}
          <span className="mt-0.5 flex min-h-[22px] w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-snug">
            <span className="shrink-0 whitespace-nowrap font-medium tabular-nums opacity-80">
              {timeLabel(band)}
            </span>
            <span className="min-w-0 flex-1 break-words font-medium opacity-80 [overflow-wrap:anywhere]">
              {band.stage ?? "舞台未公布"}
            </span>
          </span>
        </button>
        {managing ? (
          <BandScheduleEditor
            band={band}
            days={days}
            onRemove={() => removeBand.mutate(band.id)}
          />
        ) : null}
      </li>
    );
  };

  return (
    <section className="mt-5">
      {festival.importNotes.length > 0 ? (
        <ImportNotesBanner festival={festival} />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="flex items-center gap-1.5 text-lg font-bold text-[var(--ink-strong)]">
          <Music className="h-5 w-5 text-[#d33682]" aria-hidden />
          {hasTimes ? "完整時間表" : "出演陣容"}
        </h2>
        {bands.length > 0 ? (
          <span className="text-sm font-bold text-[var(--dim)]">
            {bands.length} {unit}
            {wantCount > 0 ? ` · 想看 ${wantCount} ${unit}` : ""}
          </span>
        ) : null}
      </div>

      {/* 演出資訊更改／更新陣容／官方市集一覽同一列等高，邊緣跟
          時間表切齊；官方市集一覽只有官方公布攤商的場次才出現，
          字最長所以那欄略寬。演出資訊更改平常也留著：手動加演出
          表單和陣容抓取來源按它才出現，陣容還是空的時候也要進得去。 */}
      <div
        className={`mt-2.5 grid gap-1.5 sm:gap-2 ${
          hasVendors ? "grid-cols-[1fr_1fr_1.3fr]" : "grid-cols-2"
        }`}
      >
        <button
          type="button"
          aria-pressed={managing}
          onClick={() => setManaging((v) => !v)}
          className={`inline-flex h-11 w-full min-w-0 items-center justify-center whitespace-nowrap px-1 text-[13px] font-bold sm:px-4 sm:text-sm ${
            managing
              ? "px-btn-active"
              : "px-btn"
          }`}
        >
          {managing ? "完成" : "演出資訊更改"}
        </button>
        <button
          type="button"
          disabled={fetchMutation.isPending || festival.lineupFetching}
          onClick={() => fetchMutation.mutate(festival.id)}
          className="inline-flex h-11 w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap px-btn-primary px-1 text-[13px] font-bold disabled:opacity-60 sm:gap-1.5 sm:px-4 sm:text-sm"
        >
          <RefreshCw
            className={`h-4 w-4 shrink-0 ${fetchMutation.isPending || festival.lineupFetching ? "animate-spin" : ""}`}
            aria-hidden
          />
          {fetchMutation.isPending || festival.lineupFetching
            ? "更新中…"
            : "AI 更新陣容"}
        </button>
        {hasVendors ? (
          <button
            type="button"
            onClick={onOpenVendors}
            className="inline-flex h-11 w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap px-btn-vendor px-1 text-[13px] font-bold sm:gap-1.5 sm:px-4 sm:text-sm"
          >
            <Store className="h-4 w-4 shrink-0" aria-hidden />
            官方市集一覽
          </button>
        ) : null}
      </div>

      {/* 更新陣容狀態與上次改了什麼（含官方貼文來源連結）。 */}
      {festival.lineupFetching || fetchMutation.isPending ? (
        <p role="status" className="mt-2 text-sm font-bold text-[var(--dim)]">
          正在看官方 Instagram 等社群的最新貼文，對照陣容異動…
        </p>
      ) : festival.lineupUpdate.at ? (
        <div className="mt-2 text-sm font-medium text-[var(--dim)]">
          <p>
            陣容檢查於{" "}
            {new Date(festival.lineupUpdate.at).toLocaleString("zh-TW", {
              timeZone: "Asia/Taipei",
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
              hour12: false,
            })}
            {festival.lineupUpdate.changes.length === 0
              ? "，沒有新的異動。"
              : `，更新了 ${festival.lineupUpdate.changes.length} 項：`}
          </p>
          {festival.lineupUpdate.changes.length > 0 ? (
            <ul className="mt-1 grid gap-0.5">
              {festival.lineupUpdate.changes.map((change, i) => (
                <li key={i} className="min-w-0 break-words font-bold text-[var(--ink-strong)]">
                  ・{change.detail}
                  {change.url ? (
                    <>
                      {" "}
                      <a
                        href={change.url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-[var(--link)] underline underline-offset-2"
                      >
                        來源
                      </a>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* 手動加演出表單平常隱藏，按「演出資訊更改」才出現，放在時間表上方，
          不用捲到最下面才能新增。 */}
      {managing ? (
      <form
        onSubmit={submitBand}
        className="mt-3 flex flex-wrap gap-2 px-card p-3"
      >
        <label htmlFor="new-band" className="sr-only">
          手動加樂團
        </label>
        <input
          {...FIELDS.addBand.name}
          id="new-band"
          value={newBand}
          onChange={(e) => setNewBand(e.target.value)}
          placeholder="手動加一場演出…"
          className="px-input min-w-40 flex-1 px-3 py-2.5"
        />
        <label htmlFor="new-band-day" className="sr-only">
          演出日期
        </label>
        <select
          id="new-band-day"
          value={newBandDay}
          onChange={(e) => setNewBandDay(e.target.value)}
          className="px-input shrink-0 px-2.5 py-2.5"
        >
          <option value="">日期未定</option>
          {days.map((day) => (
            <option key={day} value={day}>
              {formatDayShort(day)}
            </option>
          ))}
        </select>
        <label htmlFor="new-band-stage" className="sr-only">
          舞台
        </label>
        <input
          {...FIELDS.addBand.stage}
          id="new-band-stage"
          value={newBandStage}
          onChange={(e) => setNewBandStage(e.target.value)}
          placeholder="舞台"
          list="stage-options"
          className="px-input w-28 shrink-0 px-3 py-2.5"
        />
        <label htmlFor="new-band-start" className="sr-only">
          開始時間
        </label>
        <input
          id="new-band-start"
          type="time"
          value={newBandStart}
          onChange={(e) => setNewBandStart(e.target.value)}
          className="px-input shrink-0 px-2.5 py-2.5"
        />
        <label htmlFor="new-band-end" className="sr-only">
          結束時間
        </label>
        <input
          id="new-band-end"
          type="time"
          value={newBandEnd}
          onChange={(e) => setNewBandEnd(e.target.value)}
          className="px-input shrink-0 px-2.5 py-2.5"
        />
        {/* 舞台選單只列這一場音樂祭已有的舞台，不匯入其他活動的舞台；
            還沒有的舞台仍可直接打字新增。 */}
        <datalist id="stage-options">
          {stagesPresent.map((stage) => (
            <option key={stage} value={stage} />
          ))}
        </datalist>
        <button
          type="submit"
          disabled={addBand.isPending}
          className="inline-flex shrink-0 items-center gap-1 px-btn-primary px-5 py-2.5 font-bold disabled:opacity-50"
        >
          <Plus className="h-4 w-4" aria-hidden />
          加入
        </button>
      </form>
      ) : null}
      {managing && bandError ? (
        <p
          role="alert"
          className="mt-2 px-card px-3 py-2 text-sm font-bold text-[var(--danger)]"
        >
          {bandError}
        </p>
      ) : null}
      {managing ? (
        <BulkDeletePanel festival={festival} bands={bands} framed />
      ) : null}

      {bands.length === 0 ? (
        <div className="mt-3 px-card px-5 py-8 text-center">
          <p className="text-lg font-bold">陣容還沒進來</p>
          <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
            {fetchMutation.isPending
              ? "正在看官方社群的最新貼文抓陣容…"
              : "按「AI 更新陣容」去官方 Instagram 等社群抓最新陣容與異動，或按「演出資訊更改」手動加。"}
          </p>
        </div>
      ) : (
        <>
          {/* 日期與舞台篩選下拉選單：天數或舞台再多也不會擠爆
              一排按鈕（跟 web 版同步）。想看／演出中鈕留在同一排，
              日期／舞台欄較寬（下拉箭頭要位置）、想看／演出中
              等寬；兩鈕隱藏時日期／舞台兩欄等寬填滿。窄螢幕字級
              與內距縮小、欄位 min-w-0，Safari／Chrome 的原生下拉
              箭頭再寬也不會把整排撐出畫面或截斷日期。 */}
          <div
            className={`mt-3 grid max-w-full items-stretch gap-1.5 sm:gap-2 ${
              showQuickFilters
                ? "grid-cols-[1.2fr_1.2fr_0.8fr_0.8fr]"
                : "grid-cols-2"
            }`}
          >
            <label htmlFor="day-filter" className="sr-only">
              演出日期
            </label>
            <select
              id="day-filter"
              aria-label="演出日期"
              value={effectiveDay ?? "__undated__"}
              onChange={(e) => {
                setSelectedDay(
                  e.target.value === "__undated__" ? null : e.target.value,
                );
                // 演出中清單不分日期；手動換日期就回時間表。
                setNowOnly(false);
              }}
              style={{ backgroundColor: "#fbd000", color: "#1a1a2e" }}
              className={`px-input h-11 w-full min-w-0 px-0.5 text-center font-bold ${showQuickFilters ? "text-xs sm:text-sm" : "text-sm"}`}
            >
              {tabDays.map((day) => (
                <option key={day ?? "undated"} value={day ?? "__undated__"}>
                  {day ? formatTabDay(day) : "日期未公布"}
                </option>
              ))}
            </select>
            <label htmlFor="stage-filter" className="sr-only">
              舞台篩選
            </label>
            <select
              id="stage-filter"
              aria-label="舞台篩選"
              value={effectiveStageFilter ?? ""}
              onChange={(e) => {
                const stage = e.target.value || null;
                setStageFilter(stage);
                // 選了舞台就看該舞台，不再疊想看／演出中清單。
                if (stage) {
                  setWantOnly(false);
                  setNowOnly(false);
                }
              }}
              style={
                effectiveStageFilter
                  ? (() => {
                      const color = stageColor(
                        effectiveStageFilter,
                        festival.stageColors,
                        effectiveDay,
                      );
                      return color
                        ? { backgroundColor: color.bg, color: color.ink }
                        : undefined;
                    })()
                  : undefined
              }
              className={`px-input h-11 w-full min-w-0 px-0.5 text-center font-bold ${showQuickFilters ? "text-xs sm:text-sm" : "text-sm"}`}
            >
              <option value="">全部舞台</option>
              {stagesPresent.map((stage) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>
            {showQuickFilters ? (
              <>
                <button
                  type="button"
                  aria-pressed={effectiveWantOnly}
                  onClick={() => {
                    // 想看團序一次看完當天，不再疊舞台／演出中篩選。
                    if (!wantOnly) {
                      setStageFilter(null);
                      setNowOnly(false);
                    }
                    setWantOnly((v) => !v);
                  }}
                  className={`inline-flex h-11 w-full min-w-0 items-center justify-center gap-0.5 overflow-hidden px-1 text-xs font-bold sm:gap-1 sm:px-2 sm:text-sm ${
                    effectiveWantOnly ? "px-btn-active" : "px-btn"
                  }`}
                >
                  <Star
                    className={`h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4 ${effectiveWantOnly ? "fill-current" : ""}`}
                    aria-hidden
                  />
                  <span className="min-w-0 truncate">想看</span>
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveNowOnly}
                  onClick={() => {
                    // 只看現正演出，不再疊舞台／想看篩選。
                    if (!nowOnly) {
                      setStageFilter(null);
                      setWantOnly(false);
                    }
                    setNowOnly((v) => !v);
                  }}
                  className={`inline-flex h-11 w-full min-w-0 items-center justify-center gap-0.5 overflow-hidden px-1 text-xs font-bold sm:gap-1 sm:px-2 sm:text-sm ${
                    effectiveNowOnly ? "px-btn-active" : "px-btn"
                  }`}
                >
                  <Radio
                    className="hidden h-3.5 w-3.5 shrink-0 min-[480px]:block sm:h-4 sm:w-4"
                    aria-hidden
                  />
                  <span className="min-w-0 truncate">演出中</span>
                </button>
              </>
            ) : null}
          </div>

          {effectiveNowOnly ? (
            nowPlaying.length === 0 ? (
              <p className="mt-3 px-card px-5 py-6 text-center text-sm font-medium">
                目前沒有正在演出的場次。
              </p>
            ) : (
              <div>
                <h3 className="px-group mb-1.5 mt-3.5 flex items-baseline justify-between gap-2 px-2.5 py-2 font-bold">
                  <span className="min-w-0 break-words">現在演出中</span>
                  <span className="shrink-0 text-xs font-bold opacity-75">
                    {nowPlaying.length} {unit}
                  </span>
                </h3>
                <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                  {nowPlaying.map((band) => renderBandRow(band, false))}
                </ul>
              </div>
            )
          ) : effectiveWantOnly ? (
            wantDayBands.length === 0 ? (
              <p className="mt-3 px-card px-5 py-6 text-center text-sm font-medium">
                {wantCount === 0
                  ? "還沒標記想看的場次，關掉「想看」點時間表裡的演出就能標記。"
                  : "這一天還沒標記想看的場次。"}
              </p>
            ) : (
              <div>
                <h3 className="px-group mb-1.5 mt-3.5 flex items-baseline justify-between gap-2 px-2.5 py-2 font-bold">
                  <span className="min-w-0 break-words">當天想看團序</span>
                  <span className="shrink-0 text-xs font-bold opacity-75">
                    {wantDayBands.length} {unit}
                  </span>
                </h3>
                <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                  {wantDayBands.map((band) => renderBandRow(band, true))}
                </ul>
              </div>
            )
          ) : stageGroups.length === 0 ? (
            <p className="mt-3 px-card px-5 py-6 text-center text-sm font-medium">
              這一天在這個篩選下沒有場次。
            </p>
          ) : (
            stageGroups.map((group) => {
              const color = stageColor(
                group.stage,
                festival.stageColors,
                effectiveDay,
                allUnnamedStage,
              );
              return (
                <div key={group.stage ?? "no-stage"}>
                  <h3 className="px-group mb-1.5 mt-3.5 flex items-baseline justify-between gap-2 px-2.5 py-2 font-bold">
                    <span className="min-w-0 break-words">
                      {color ? (
                        <span
                          aria-hidden
                          style={{ backgroundColor: color.bg }}
                          className="mr-2 inline-block h-3 w-3 border-2 border-black align-middle"
                        />
                      ) : null}
                      {group.stage ?? "舞台未公布"}
                    </span>
                    <span className="shrink-0 text-xs font-bold opacity-60">
                      {group.bands.length} {unit}
                    </span>
                  </h3>
                  <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                    {group.bands.map((band) => renderBandRow(band, false))}
                  </ul>
                </div>
              );
            })
          )}
        </>
      )}

      {/* 陣容抓取來源平常隱藏，按「演出資訊更改」才出現。 */}
      {managing && sources.length > 0 ? (
        <div className="mt-6">
          <h3 className="text-sm font-bold text-[var(--ink-strong)]">陣容抓取來源</h3>
          <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1">
            {sources.map((s) => (
              <li key={s.url} className="min-w-0">
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block truncate py-1 text-sm font-medium text-[var(--link)] underline underline-offset-2"
                >
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function BandScheduleEditor({
  band,
  days,
  onRemove,
}: {
  band: Band;
  days: string[];
  onRemove: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(band.name);
  const [day, setDay] = useState(band.day ?? "");
  const [stage, setStage] = useState(band.stage ?? "");
  const [startTime, setStartTime] = useState(band.startTime ?? "");
  const [endTime, setEndTime] = useState(band.endTime ?? "");
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      api.updateBandSchedule({
        id: band.id,
        name: name.trim() || band.name,
        day: day || null,
        stage: stage.trim() || null,
        startTime: startTime || null,
        endTime: endTime || null,
      }),
    onSuccess: () => setSaved(true),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["state"] }),
  });

  const inputClass =
    "px-input px-2.5 py-1.5 text-sm";

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 px-card px-3 py-2.5">
      <label className="sr-only" htmlFor={`band-name-${band.id}`}>
        {band.name} 團名
      </label>
      <input
        {...FIELDS.updateBandSchedule.name}
        id={`band-name-${band.id}`}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setSaved(false);
        }}
        placeholder="團名"
        className={`${inputClass} min-w-32 flex-1`}
      />
      <label className="sr-only" htmlFor={`band-day-${band.id}`}>
        {band.name} 演出日期
      </label>
      <select
        id={`band-day-${band.id}`}
        value={day}
        onChange={(e) => {
          setDay(e.target.value);
          setSaved(false);
        }}
        className={inputClass}
      >
        <option value="">日期未定</option>
        {days.map((d) => (
          <option key={d} value={d}>
            {formatDayShort(d)}
          </option>
        ))}
        {band.day && !days.includes(band.day) ? (
          <option value={band.day}>{formatDayShort(band.day)}</option>
        ) : null}
      </select>
      <label className="sr-only" htmlFor={`band-stage-${band.id}`}>
        {band.name} 舞台
      </label>
      <input
        {...FIELDS.updateBandSchedule.stage}
        id={`band-stage-${band.id}`}
        value={stage}
        onChange={(e) => {
          setStage(e.target.value);
          setSaved(false);
        }}
        placeholder="舞台"
        list="stage-options"
        className={`${inputClass} w-28`}
      />
      <label className="sr-only" htmlFor={`band-start-${band.id}`}>
        {band.name} 開始時間
      </label>
      <input
        id={`band-start-${band.id}`}
        type="time"
        value={startTime}
        onChange={(e) => {
          setStartTime(e.target.value);
          setSaved(false);
        }}
        className={inputClass}
      />
      <span aria-hidden className="font-bold text-[var(--dim)]">
        –
      </span>
      <label className="sr-only" htmlFor={`band-end-${band.id}`}>
        {band.name} 結束時間
      </label>
      <input
        id={`band-end-${band.id}`}
        type="time"
        value={endTime}
        onChange={(e) => {
          setEndTime(e.target.value);
          setSaved(false);
        }}
        className={inputClass}
      />
      <button
        type="button"
        disabled={save.isPending}
        onClick={() => save.mutate()}
        className="px-btn-primary px-4 py-1.5 text-sm font-bold disabled:opacity-50"
      >
        {save.isPending ? "儲存中…" : saved ? "已儲存" : "儲存"}
      </button>
      <button
        type="button"
        aria-label={`移除 ${band.name}`}
        onClick={onRemove}
        className="ml-auto inline-flex items-center gap-1 px-btn-danger px-3.5 py-1.5 text-sm font-bold"
      >
        <X className="h-4 w-4" aria-hidden />
        移除
      </button>
    </div>
  );
}
