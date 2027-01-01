import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import museAvatar from "./assets/muse-avatar.jpg";

// money-tracker 記帳 — the page a person sees.
//
// Everything technical lives outside this page: the machine-readable
// connection spec is returned by the `getSetup` server action (and summarized
// in the Space description) for the reader's own Muse to execute. This UI
// speaks only in user language — what it does, what it looks like, three
// plain steps, safety, FAQ. No ledger UI, no key input, nothing stored.

const COPY_COMMAND = "幫我連 money-tracker 記帳，照這個空間的規格設定就好。";

const EXAMPLES = [
  "記一筆午餐 120",
  "記一筆捷運 30，分類交通",
  "這個月吃多少？",
  "把剛才那筆改成 150",
];

type Page = "home" | "examples" | "setup" | "safety";

const PAGES: { id: Page; label: string }[] = [
  { id: "home", label: "首頁" },
  { id: "examples", label: "範例" },
  { id: "setup", label: "設定" },
  { id: "safety", label: "安全與問題" },
];

// ---- small pieces -----------------------------------------------------------

function CheckIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent)]"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 10.5 8 14.5 16 6" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="7" y="7" width="10" height="10" rx="2" />
      <path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

/** True when the system asks for reduced motion; updates live if it changes. */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** Counts a money figure up on mount; jumps straight to the value when reduced. */
function CountUp({
  value,
  prefix = "NT$",
  delayMs = 200,
  durationMs = 900,
  reduced,
}: {
  value: number;
  prefix?: string;
  delayMs?: number;
  durationMs?: number;
  reduced: boolean;
}) {
  const [display, setDisplay] = useState(reduced ? value : 0);
  useEffect(() => {
    if (reduced) {
      setDisplay(value);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now;
      const elapsed = now - start - delayMs;
      if (elapsed < 0) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const t = Math.min(elapsed / durationMs, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(value * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, delayMs, durationMs, reduced]);
  return (
    <>
      {prefix}
      {display.toLocaleString("en-US")}
    </>
  );
}

function ChatBubble({ from, children }: { from: "user" | "muse"; children: ReactNode }) {
  const isUser = from === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={
          isUser
            ? "max-w-[85%] rounded-2xl rounded-br-md bg-[var(--accent)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--on-accent)]"
            : "max-w-[88%] rounded-2xl rounded-bl-md bg-[var(--surface-alt)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text)]"
        }
      >
        <span className="sr-only">{isUser ? "你說：" : "Muse 回："}</span>
        {children}
      </div>
    </div>
  );
}

/** A rendered confirmation card, like the one Muse shows after recording. */
function RecordCard({
  title,
  amount,
  meta,
  positive = false,
}: {
  title: string;
  amount: string;
  meta: string;
  positive?: boolean;
}) {
  return (
    <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-1.5 font-medium">
          <span
            aria-hidden
            className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--on-accent)]"
          >
            ✓
          </span>
          {title}
        </span>
        <span
          className={`money font-semibold ${positive ? "text-[var(--accent)]" : ""}`}
        >
          {amount}
        </span>
      </div>
      <p className="mt-1 pl-[26px] text-xs text-[var(--dim)]">{meta}</p>
    </div>
  );
}

// ---- example data (illustrative only, labeled as such in the UI) -----------

const SUMMARY_CATEGORIES: { name: string; amount: number; color: string }[] = [
  { name: "居住", amount: 8000, color: "#5b8dd9" },
  { name: "餐飲", amount: 4860, color: "#0e9c7d" },
  { name: "購物", amount: 2350, color: "#c96f9a" },
  { name: "其他", amount: 1980, color: "#9a8f7a" },
  { name: "交通", amount: 1240, color: "#e0a458" },
];
const SUMMARY_MAX = Math.max(...SUMMARY_CATEGORIES.map((c) => c.amount));

function MonthlySummaryCard() {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-semibold text-[var(--text)]">1 月彙總</h3>
        <span className="text-xs text-[var(--dim)]">示意資料</span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">收入</p>
          <p className="money mt-0.5 font-semibold text-[var(--accent)]">NT$52,000</p>
        </div>
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">支出</p>
          <p className="money mt-0.5 font-semibold text-[var(--text)]">NT$18,430</p>
        </div>
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">結餘</p>
          <p className="money mt-0.5 font-semibold text-[var(--accent)]">+NT$33,570</p>
        </div>
      </div>
      <ul className="mt-4 space-y-2.5">
        {SUMMARY_CATEGORIES.map((cat) => (
          <li key={cat.name} className="flex items-center gap-2.5 text-sm">
            <span className="w-10 shrink-0 text-[var(--text)]">{cat.name}</span>
            <span
              aria-hidden
              className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--surface-alt)]"
            >
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${Math.round((cat.amount / SUMMARY_MAX) * 100)}%`,
                  backgroundColor: cat.color,
                }}
              />
            </span>
            <span className="money w-20 shrink-0 text-right text-[var(--text)]">
              NT${cat.amount.toLocaleString("en-US")}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        跟 Muse 說「這個月花多少」，它就會這樣把收入、支出和各分類整理給你看。
      </p>
    </div>
  );
}

const SUMMARY_TOTAL = SUMMARY_CATEGORIES.reduce((sum, c) => sum + c.amount, 0);
const BUDGET_MONTHLY = 25000;

/** Donut chart of category share, drawn with SVG strokes. */
function CategoryDonut({
  animated = false,
  reduced = false,
  delayOffsetMs = 0,
  compact = false,
}: {
  animated?: boolean;
  reduced?: boolean;
  delayOffsetMs?: number;
  compact?: boolean;
} = {}) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  let cumulative = 0;
  const segments = SUMMARY_CATEGORIES.map((cat) => {
    const fraction = cat.amount / SUMMARY_TOTAL;
    const segment = {
      ...cat,
      fraction,
      dash: Math.max(fraction * circumference - 2, 0),
      offset: -cumulative * circumference,
    };
    cumulative += fraction;
    return segment;
  });
  return (
    <div className="flex items-center gap-4">
      <div
        className={`relative shrink-0 ${compact ? "h-24 w-24" : "h-32 w-32"}`}
      >
        <svg
          viewBox="0 0 120 120"
          className="h-full w-full -rotate-90"
          role="img"
          aria-label={`分類支出占比：${segments
            .map((s) => `${s.name} ${(s.fraction * 100).toFixed(1)}%`)
            .join("、")}`}
        >
          <circle
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            stroke="var(--surface-alt)"
            strokeWidth="18"
          />
          {segments.map((seg, i) => (
            <circle
              key={seg.name}
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth="18"
              strokeDasharray={`${seg.dash} ${circumference - seg.dash}`}
              strokeDashoffset={seg.offset}
              className={animated ? "anim-donut-segment" : undefined}
              style={
                animated
                  ? ({
                      "--donut-dash": seg.dash,
                      "--donut-offset": seg.offset,
                      animationDelay: `${delayOffsetMs + i * 140}ms`,
                    } as CSSProperties)
                  : undefined
              }
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xs text-[var(--dim)]">1 月支出</span>
          <span
            className={`money font-semibold text-[var(--text)] ${
              compact ? "text-[13px]" : "text-base"
            }`}
          >
            {animated ? (
              <CountUp
                value={SUMMARY_TOTAL}
                delayMs={delayOffsetMs}
                reduced={reduced}
              />
            ) : (
              <>NT${SUMMARY_TOTAL.toLocaleString("en-US")}</>
            )}
          </span>
        </div>
      </div>
      <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
        {segments.map((seg) => (
          <li key={seg.name} className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: seg.color }}
            />
            <span className="shrink-0 whitespace-nowrap text-[var(--text)]">
              {seg.name}
            </span>
            <span className="money shrink-0 whitespace-nowrap text-xs text-[var(--dim)]">
              {(seg.fraction * 100).toFixed(1)}%
            </span>
            <span className="money ml-auto whitespace-nowrap text-[11px] text-[var(--text)] sm:text-xs">
              NT${seg.amount.toLocaleString("en-US")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const TREND_MONTHS: { label: string; amount: number }[] = [
  { label: "8 月", amount: 21380 },
  { label: "9 月", amount: 19850 },
  { label: "10 月", amount: 22410 },
  { label: "11 月", amount: 20120 },
  { label: "12 月", amount: 24680 },
  { label: "1 月", amount: SUMMARY_TOTAL },
];
const TREND_MAX = Math.max(...TREND_MONTHS.map((m) => m.amount));

/** Six-month spending trend as CSS bars; the current month is highlighted. */
function TrendBars({
  animated = false,
  delayOffsetMs = 0,
  compact = false,
}: {
  animated?: boolean;
  delayOffsetMs?: number;
  compact?: boolean;
} = {}) {
  return (
    <div
      role="img"
      aria-label={`近六個月支出趨勢：${TREND_MONTHS.map(
        (m) => `${m.label} NT$${m.amount.toLocaleString("en-US")}`,
      ).join("、")}`}
      className="flex gap-2"
    >
      {TREND_MONTHS.map((month, i) => {
        const isCurrent = i === TREND_MONTHS.length - 1;
        return (
          <div key={month.label} className="min-w-0 flex-1 text-center">
            <p
              className={`money text-[11px] ${
                isCurrent
                  ? "font-semibold text-[var(--accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              {(month.amount / 10000).toFixed(1)}萬
            </p>
            <div className={`mt-1 flex items-end ${compact ? "h-20" : "h-28"}`}>
              <div
                aria-hidden
                className={`mx-auto w-full max-w-10 rounded-t-md ${
                  animated ? "anim-bar-y" : ""
                }`}
                style={{
                  height: `${Math.round((month.amount / TREND_MAX) * 100)}%`,
                  backgroundColor: "var(--accent)",
                  opacity: isCurrent ? 1 : 0.35,
                  animationDelay: animated
                    ? `${delayOffsetMs + i * 90}ms`
                    : undefined,
                }}
              />
            </div>
            <p
              className={`mt-1.5 text-xs ${
                isCurrent
                  ? "font-semibold text-[var(--text)]"
                  : "text-[var(--dim)]"
              }`}
            >
              {month.label}
            </p>
          </div>
        );
      })}
    </div>
  );
}

/** Monthly budget usage progress bar. */
function BudgetProgress({
  animated = false,
  reduced = false,
  delayOffsetMs = 350,
}: {
  animated?: boolean;
  reduced?: boolean;
  delayOffsetMs?: number;
} = {}) {
  const usedPct = (SUMMARY_TOTAL / BUDGET_MONTHLY) * 100;
  const remaining = BUDGET_MONTHLY - SUMMARY_TOTAL;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-[var(--text)]">
          已用{" "}
          <span className="money font-semibold">
            NT${SUMMARY_TOTAL.toLocaleString("en-US")}
          </span>
          <span className="money ml-1.5 text-[var(--dim)]">
            {Math.round(usedPct)}%
          </span>
        </span>
        <span className="text-[var(--dim)]">
          預算{" "}
          <span className="money">NT${BUDGET_MONTHLY.toLocaleString("en-US")}</span>
        </span>
      </div>
      <div
        role="img"
        aria-label={`本月預算 NT$${BUDGET_MONTHLY.toLocaleString("en-US")}，已用 NT$${SUMMARY_TOTAL.toLocaleString("en-US")}（${Math.round(usedPct)}%），還剩 NT$${remaining.toLocaleString("en-US")}`}
        className="relative mt-2 h-4 overflow-hidden rounded-full bg-[var(--surface-alt)]"
      >
        <div
          aria-hidden
          className={`h-full rounded-full bg-[var(--accent)] ${
            animated ? "anim-bar-x" : ""
          }`}
          style={{
            width: `${usedPct}%`,
            animationDelay: animated ? `${delayOffsetMs}ms` : undefined,
          }}
        />
        <span
          aria-hidden
          className="absolute inset-y-0 left-1/2 w-px bg-[var(--surface)] opacity-70"
        />
      </div>
      <p className="mt-2 text-sm text-[var(--text)]">
        還剩{" "}
        <span className="money font-semibold text-[var(--accent)]">
          {animated ? (
            <CountUp
              value={remaining}
              delayMs={delayOffsetMs}
              reduced={reduced}
            />
          ) : (
            <>NT${remaining.toLocaleString("en-US")}</>
          )}
        </span>
        ，這個月花得比前幾個月省。
      </p>
    </div>
  );
}

// ---- home hero: one continuous Muse conversation --------------------------
//
// The four examples play as a single accumulating chat thread inside a
// mockup of the default Muse app interface: near-black background, round
// hamburger button top-left, round Muse avatar centered on top, round
// "…" button top-right; the user's messages are right-aligned teal bubbles
// with dark text, Muse's replies are plain left-aligned text with a card;
// the composer is a dark pill bar with "+", the placeholder, a microphone
// icon, and the teal round voice button. Each turn plays the real flow: a
// finger taps the microphone, the composer switches to the voice-input
// state (live transcript, waveform, timer, cancel/done), the sentence is
// sent as a user bubble, Muse shows a 1-second thinking animation, then
// the reply card appears and older messages scroll up. The progress
// segments map to the four turns of the one conversation. With
// prefers-reduced-motion there is no autoplay: the whole conversation is
// shown complete and the controls scroll between turns.

type TurnPhase = "idle" | "recording" | "sent" | "thinking" | "reply";

const IDLE_MS = 900;
const CHAR_START_MS = 250;
const CHAR_STEP_MS = 60;
const RECORD_HOLD_MS = 550;
const SENT_MS = 300;
const THINKING_MS = 1000;

interface ConversationTurn {
  id: string;
  title: string;
  description: string;
  voiceText: string;
  replyText: string;
  replyMs: number;
  renderCard: (animated: boolean, reduced: boolean) => ReactNode;
}

function RecordReplyCard({
  animated,
  reduced,
}: {
  animated: boolean;
  reduced: boolean;
}) {
  return (
    <ReplyCard>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-1.5 font-medium">
          <span
            aria-hidden
            className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--on-accent)]"
          >
            ✓
          </span>
          午餐
        </span>
        <span className="money font-semibold">-NT$120</span>
      </div>
      <p className="mt-1 pl-[26px] text-xs text-[var(--dim)]">
        分類：餐飲 · 今天
      </p>
      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span>本月餐飲</span>
          <span className="money font-semibold">
            <CountUp value={4860} delayMs={250} reduced={reduced} />
          </span>
        </div>
        <div
          aria-hidden
          className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
        >
          <div
            className={`h-full rounded-full bg-[var(--accent)] ${
              animated ? "anim-bar-x" : ""
            }`}
            style={{ width: "68%", animationDelay: "400ms" }}
          />
        </div>
      </div>
    </ReplyCard>
  );
}

function SummaryReplyCard({
  animated,
  reduced,
}: {
  animated: boolean;
  reduced: boolean;
}) {
  const metrics: {
    label: string;
    value: number;
    prefix?: string;
    accent?: boolean;
  }[] = [
    { label: "收入", value: 52000, accent: true },
    { label: "支出", value: SUMMARY_TOTAL },
    { label: "結餘", value: 33570, prefix: "+NT$", accent: true },
  ];
  return (
    <ReplyCard>
      <div className="grid grid-cols-3 gap-2 text-center">
        {metrics.map((metric, i) => (
          <div
            key={metric.label}
            className={`rounded-xl bg-[var(--surface-alt)] px-1 py-2.5 ${
              animated ? "anim-rise" : ""
            }`}
            style={{ animationDelay: `${i * 120}ms` }}
          >
            <p className="text-xs text-[var(--dim)]">{metric.label}</p>
            <p
              className={`money mt-0.5 whitespace-nowrap text-xs font-semibold sm:text-base ${
                metric.accent ? "text-[var(--accent)]" : "text-[var(--text)]"
              }`}
            >
              <CountUp
                value={metric.value}
                prefix={metric.prefix}
                delayMs={150 + i * 120}
                reduced={reduced}
              />
            </p>
          </div>
        ))}
      </div>
      <div
        className={`mt-3 ${animated ? "anim-rise" : ""}`}
        style={{ animationDelay: "350ms" }}
      >
        <CategoryDonut
          animated={animated}
          compact
          reduced={reduced}
          delayOffsetMs={400}
        />
      </div>
    </ReplyCard>
  );
}

function LookupReplyCard({
  animated,
  reduced,
}: {
  animated: boolean;
  reduced: boolean;
}) {
  const rows: { name: string; amount: number }[] = [
    { name: "捷運", amount: 30 },
    { name: "公車", amount: 15 },
    { name: "計程車", amount: 235 },
    { name: "捷運", amount: 30 },
  ];
  return (
    <ReplyCard>
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="font-semibold">上週交通</h4>
        <span className="money font-semibold">
          <CountUp value={310} delayMs={200} reduced={reduced} />
        </span>
      </div>
      <ul className="mt-1.5 divide-y divide-[var(--border)]">
        {rows.map((row, i) => (
          <li
            key={i}
            className={`flex items-center justify-between gap-3 py-2 text-sm ${
              animated ? "anim-rise" : ""
            }`}
            style={{ animationDelay: `${400 + i * 170}ms` }}
          >
            <span>{row.name}</span>
            <span className="money text-[var(--dim)]">
              -NT${row.amount.toLocaleString("en-US")}
            </span>
          </li>
        ))}
      </ul>
    </ReplyCard>
  );
}

function BudgetReplyCard({
  animated,
  reduced,
}: {
  animated: boolean;
  reduced: boolean;
}) {
  return (
    <ReplyCard>
      <BudgetProgress animated={animated} reduced={reduced} delayOffsetMs={250} />
      <div
        className={`mt-4 border-t border-[var(--border)] pt-3 ${
          animated ? "anim-rise" : ""
        }`}
        style={{ animationDelay: "600ms" }}
      >
        <h4 className="text-sm font-semibold">近六個月支出</h4>
        <div className="mt-2">
          <TrendBars compact animated={animated} delayOffsetMs={700} />
        </div>
      </div>
    </ReplyCard>
  );
}

const CONVERSATION_TURNS: ConversationTurn[] = [
  {
    id: "voice-record",
    title: "語音記帳",
    description: "點麥克風說一句，Muse 幫你記好",
    voiceText: "記一筆午餐 120",
    replyText: "記好了，已經幫你記進餐飲分類。",
    replyMs: 3000,
    renderCard: (animated, reduced) => (
      <RecordReplyCard animated={animated} reduced={reduced} />
    ),
  },
  {
    id: "monthly-summary",
    title: "月彙總圖表",
    description: "接著問一句，收入、支出、分類一次看懂",
    voiceText: "這個月花多少？",
    replyText: "這個月花得比上個月省，餐飲也少了一點。",
    replyMs: 3800,
    renderCard: (animated, reduced) => (
      <SummaryReplyCard animated={animated} reduced={reduced} />
    ),
  },
  {
    id: "lookup",
    title: "查帳明細",
    description: "想查哪一段，開口問就列出來",
    voiceText: "上週交通花多少？",
    replyText: "上週交通共 4 筆，計程車佔了大半。",
    replyMs: 3400,
    renderCard: (animated, reduced) => (
      <LookupReplyCard animated={animated} reduced={reduced} />
    ),
  },
  {
    id: "budget",
    title: "預算與趨勢",
    description: "預算還剩多少、最近花得兇不兇",
    voiceText: "這個月預算還剩多少？",
    replyText: "還在預算內，這個月花得比前幾個月省。",
    replyMs: 4200,
    renderCard: (animated, reduced) => (
      <BudgetReplyCard animated={animated} reduced={reduced} />
    ),
  },
];

function turnRecordMs(turn: ConversationTurn): number {
  return (
    CHAR_START_MS +
    Array.from(turn.voiceText).length * CHAR_STEP_MS +
    RECORD_HOLD_MS
  );
}

function turnDurationMs(turn: ConversationTurn): number {
  return IDLE_MS + turnRecordMs(turn) + SENT_MS + THINKING_MS + turn.replyMs;
}

const TURN_STARTS_MS: number[] = [];
{
  let acc = 0;
  for (const turn of CONVERSATION_TURNS) {
    TURN_STARTS_MS.push(acc);
    acc += turnDurationMs(turn);
  }
}
const CONVERSATION_TOTAL_MS =
  (TURN_STARTS_MS[TURN_STARTS_MS.length - 1] ?? 0) +
  turnDurationMs(CONVERSATION_TURNS[CONVERSATION_TURNS.length - 1] as ConversationTurn);

// The mockup always renders in the default Muse dark theme, whatever the
// page theme is, so the chart components inside it get dark tokens via
// CSS variables.
const CHAT_VARS = {
  "--bg": "#0b1113",
  "--surface": "#141e23",
  "--surface-alt": "#1e2b31",
  "--text": "#eef3f2",
  "--dim": "#93a5ab",
  "--border": "rgba(255,255,255,0.08)",
  "--accent": "#2ec4a6",
  "--on-accent": "#04231b",
} as CSSProperties;

const CHAT_FONT =
  '-apple-system, BlinkMacSystemFont, "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", system-ui, sans-serif';

function MicIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="h-[22px] w-[22px]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5V21" />
    </svg>
  );
}

/** The white waveform glyph inside Muse's teal voice button. */
function VoiceWaveIcon() {
  const bars = [7, 13, 17, 10];
  return (
    <span aria-hidden className="flex items-center gap-[2.5px]">
      {bars.map((height, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-white"
          style={{ height: `${height}px` }}
        />
      ))}
    </span>
  );
}

/** Simulated fingertip that moves in and taps its target. */
function TapFinger({
  delayMs,
  durationMs = 900,
}: {
  delayMs: number;
  durationMs?: number;
}) {
  return (
    <span
      aria-hidden
      className="voice-finger pointer-events-none absolute -bottom-1.5 -right-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white/90 bg-white/25 shadow"
      style={{ animationDelay: `${delayMs}ms`, animationDuration: `${durationMs}ms` }}
    >
      <span className="h-2 w-2 rounded-full bg-white/90" />
    </span>
  );
}

function HeaderCircle({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/5 bg-[#1d282d] text-[#e6eeee]"
    >
      {children}
    </span>
  );
}

function UserBubble({ text, animate }: { text: string; animate: boolean }) {
  return (
    <div className="flex justify-end">
      <p
        className={`max-w-[82%] rounded-[20px] bg-[var(--accent)] px-4 py-2.5 text-[15px] font-medium leading-snug text-[var(--on-accent)] ${
          animate ? "anim-pop" : ""
        }`}
      >
        <span className="sr-only">你說：</span>
        {text}
      </p>
    </div>
  );
}

/** Muse's thinking indicator: plain animated dots, no bubble, no avatar. */
function ThinkingRow() {
  return (
    <div aria-hidden className="anim-rise flex items-center gap-1.5 px-1 py-1.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="typing-dot h-2 w-2 rounded-full bg-[#9fb3b8]"
          style={{ animationDelay: `${i * 160}ms` }}
        />
      ))}
    </div>
  );
}

/** Muse's reply: plain text on the left, card below it. */
function MuseReply({
  text,
  animate,
  children,
}: {
  text: ReactNode;
  animate: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`max-w-[94%] ${animate ? "anim-rise" : ""}`}>
      <p className="text-[15px] leading-relaxed text-[#eef3f2]">
        <span className="sr-only">Muse 回：</span>
        {text}
      </p>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}

function ReplyCard({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-[18px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
      {children}
    </div>
  );
}

function HeroCarousel() {
  const reduced = usePrefersReducedMotion();
  const [elapsedMs, setElapsedMs] = useState(0);
  const [paused, setPaused] = useState(false);
  const [selectedTurn, setSelectedTurn] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const turnRefs = useRef<(HTMLDivElement | null)[]>([]);
  const pointerXRef = useRef<number | null>(null);

  // One clock drives the whole conversation; pausing freezes every phase.
  useEffect(() => {
    if (paused || reduced) return;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const delta = Math.min(now - last, 100);
      last = now;
      setElapsedMs((e) => {
        const next = e + delta;
        return next >= CONVERSATION_TOTAL_MS ? 0 : next;
      });
    }, 50);
    return () => clearInterval(id);
  }, [paused, reduced]);

  // Derive the current turn and phase from the clock. With reduced motion
  // the conversation is complete: every turn shows its final state.
  let turnIndex = CONVERSATION_TURNS.length - 1;
  let phase: TurnPhase = "reply";
  let localMs = 0;
  if (!reduced) {
    for (let i = CONVERSATION_TURNS.length - 1; i >= 0; i--) {
      if (elapsedMs >= (TURN_STARTS_MS[i] ?? 0)) {
        turnIndex = i;
        break;
      }
    }
    localMs = elapsedMs - (TURN_STARTS_MS[turnIndex] ?? 0);
    const turn = CONVERSATION_TURNS[turnIndex] as ConversationTurn;
    const recordEnd = IDLE_MS + turnRecordMs(turn);
    const sentEnd = recordEnd + SENT_MS;
    const thinkingEnd = sentEnd + THINKING_MS;
    phase =
      localMs < IDLE_MS
        ? "idle"
        : localMs < recordEnd
          ? "recording"
          : localMs < sentEnd
            ? "sent"
            : localMs < thinkingEnd
              ? "thinking"
              : "reply";
  }
  const currentTurn = CONVERSATION_TURNS[turnIndex] as ConversationTurn;
  const displayIndex = reduced ? selectedTurn : turnIndex;
  const displayTurn = CONVERSATION_TURNS[displayIndex] as ConversationTurn;

  const scrollChatToBottom = (smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  };

  // Keep the newest message in view; older ones scroll up as the
  // conversation grows.
  useEffect(() => {
    if (reduced) return;
    const raf = requestAnimationFrame(() => scrollChatToBottom(true));
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnIndex, phase, reduced]);

  const goToTurn = (index: number) => {
    const next =
      ((index % CONVERSATION_TURNS.length) + CONVERSATION_TURNS.length) %
      CONVERSATION_TURNS.length;
    if (reduced) {
      setSelectedTurn(next);
      const container = scrollRef.current;
      const anchor = turnRefs.current[next];
      if (container && anchor) {
        const top =
          anchor.getBoundingClientRect().top -
          container.getBoundingClientRect().top +
          container.scrollTop -
          12;
        container.scrollTo({ top, behavior: "smooth" });
      }
      return;
    }
    // Jump the clock to that turn: earlier turns stay in the thread as
    // completed messages, this turn plays from the voice tap.
    setElapsedMs(TURN_STARTS_MS[next] ?? 0);
  };

  // Composer state for the current turn.
  const recording = !reduced && phase === "recording";
  const recordLocalMs = localMs - IDLE_MS;
  const transcriptChars = recording
    ? Math.max(
        0,
        Math.min(
          Array.from(currentTurn.voiceText).length,
          Math.floor((recordLocalMs - CHAR_START_MS) / CHAR_STEP_MS),
        ),
      )
    : 0;
  const transcript = Array.from(currentTurn.voiceText)
    .slice(0, transcriptChars)
    .join("");
  const recordSecs = recording ? Math.floor(recordLocalMs / 1000) : 0;
  const doneFingerDelayMs = Math.max(turnRecordMs(currentTurn) - 800, 0);
  const waveHeights = [8, 14, 20, 26, 18, 24, 13, 21, 16, 10, 15];

  return (
    <section
      aria-roledescription="輪播"
      aria-label="money-tracker 使用範例：一段連續對話"
      className="mt-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm text-[var(--on-ink-dim)]">
          {displayTurn.description}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-[var(--on-ink-dim)]">
            示意
          </span>
          <span className="money text-xs text-[var(--on-ink-dim)]">
            {displayIndex + 1} / {CONVERSATION_TURNS.length}
          </span>
        </span>
      </div>

      <div
        className="mt-2 h-[490px] touch-pan-y select-none"
        onPointerDown={(event) => {
          pointerXRef.current = event.clientX;
        }}
        onPointerUp={(event) => {
          const startX = pointerXRef.current;
          pointerXRef.current = null;
          if (startX === null) return;
          const delta = event.clientX - startX;
          if (delta <= -48) goToTurn(displayIndex + 1);
          else if (delta >= 48) goToTurn(displayIndex - 1);
        }}
      >
        <div
          className={`carousel-scene flex h-full flex-col overflow-hidden rounded-[26px] border border-white/10 text-[var(--text)] ${
            paused ? "paused-animations" : ""
          }`}
          style={{
            ...CHAT_VARS,
            backgroundColor: "#0b1113",
            fontFamily: CHAT_FONT,
          }}
        >
          {/* Muse header: hamburger, avatar centered, more */}
          <div
            aria-hidden
            className="flex items-center justify-between px-3.5 pt-3.5"
          >
            <HeaderCircle>
              <svg
                viewBox="0 0 20 20"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <path d="M3.5 6.5h13M3.5 13.5h13" />
              </svg>
            </HeaderCircle>
            <img
              src={museAvatar}
              alt=""
              className="h-11 w-11 rounded-full object-cover ring-1 ring-white/15"
            />
            <HeaderCircle>
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor">
                <circle cx="4" cy="10" r="1.6" />
                <circle cx="10" cy="10" r="1.6" />
                <circle cx="16" cy="10" r="1.6" />
              </svg>
            </HeaderCircle>
          </div>

          {/* the one continuous conversation thread */}
          <div
            ref={scrollRef}
            className="chat-scroll min-h-0 flex-1 overflow-y-auto px-3.5"
          >
            <div className="flex min-h-full flex-col py-4">
              {/* spacer anchors short threads to the bottom; it shrinks
                  away once the conversation outgrows the viewport */}
              <div aria-hidden className="flex-1" />
              <div className="space-y-5">
              {CONVERSATION_TURNS.map((turn, i) => {
                const isCurrent = !reduced && i === turnIndex;
                const isPast = reduced || i < turnIndex;
                if (!isPast && !isCurrent) return null;
                const showBubble =
                  isPast ||
                  phase === "sent" ||
                  phase === "thinking" ||
                  phase === "reply";
                const showThinking = isCurrent && phase === "thinking";
                const showReply = isPast || phase === "reply";
                if (!showBubble && !showThinking) return null;
                return (
                  <div
                    key={turn.id}
                    ref={(el) => {
                      turnRefs.current[i] = el;
                    }}
                    className="space-y-3"
                  >
                    {showBubble && (
                      <UserBubble text={turn.voiceText} animate={isCurrent} />
                    )}
                    {showThinking && <ThinkingRow />}
                    {showReply && (
                      <MuseReply text={turn.replyText} animate={isCurrent}>
                        {turn.renderCard(isCurrent, reduced || !isCurrent)}
                      </MuseReply>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          </div>

          {/* composer */}
          <div aria-hidden className="px-3 pb-3.5 pt-1">
            {recording ? (
              <div className="anim-pop rounded-[26px] bg-[#1b252a] px-4 py-3">
                <p className="min-h-6 text-[15px] leading-6 text-[#eef3f2]">
                  {transcript ? (
                    transcript
                  ) : (
                    <span className="text-[var(--dim)]">聆聽中…</span>
                  )}
                </p>
                <div className="mt-2 flex items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-[#d7e0e2]">
                    <svg
                      viewBox="0 0 20 20"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    >
                      <path d="m5 5 10 10M15 5 5 15" />
                    </svg>
                  </span>
                  <span className="flex min-w-0 flex-1 items-center justify-center gap-[3px]">
                    {waveHeights.map((height, i) => (
                      <span
                        key={i}
                        className="voice-wave-bar w-[3px] rounded-full bg-[var(--accent)]"
                        style={{
                          height: `${height}px`,
                          animationDelay: `${i * 80}ms`,
                        }}
                      />
                    ))}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-sm text-[var(--dim)]">
                    <span className="rec-dot h-2 w-2 rounded-full bg-[#e07066]" />
                    <span className="money">
                      0:{String(recordSecs).padStart(2, "0")}
                    </span>
                  </span>
                  <span className="relative shrink-0">
                    <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                      <svg
                        viewBox="0 0 20 20"
                        width="18"
                        height="18"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m4 10.5 4 4L16 6" />
                      </svg>
                    </span>
                    <TapFinger delayMs={doneFingerDelayMs} durationMs={800} />
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-0.5 rounded-full bg-[#1b252a] py-1.5 pl-1.5 pr-1.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#e6eeee]">
                  <svg
                    viewBox="0 0 20 20"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                  >
                    <path d="M10 4v12M4 10h12" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1 truncate pl-1 text-[15px] text-[#93a1a6]">
                  傳訊息給 Muse…
                </span>
                <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#d7e0e2]">
                  <MicIcon />
                  {!reduced && phase === "idle" && (
                    <TapFinger delayMs={150} durationMs={750} />
                  )}
                </span>
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]">
                  <VoiceWaveIcon />
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          aria-label="上一個範例"
          onClick={() => goToTurn(displayIndex - 1)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--on-ink-dim)] text-[var(--on-ink)]"
        >
          <svg
            aria-hidden
            viewBox="0 0 20 20"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12.5 4 6.5 10l6 6" />
          </svg>
        </button>

        <div className="flex min-w-0 flex-1 gap-1.5">
          {CONVERSATION_TURNS.map((turn, i) => {
            const fill = reduced
              ? i <= selectedTurn
                ? 100
                : 0
              : i < turnIndex
                ? 100
                : i === turnIndex
                  ? Math.min(
                      100,
                      Math.round((localMs / turnDurationMs(turn)) * 100),
                    )
                  : 0;
            return (
              <button
                key={turn.id}
                type="button"
                aria-label={`切換到範例：${turn.title}`}
                aria-current={i === displayIndex ? "true" : undefined}
                onClick={() => goToTurn(i)}
                className="min-w-0 flex-1 py-2"
              >
                <span
                  aria-hidden
                  className="block h-1.5 overflow-hidden rounded-full bg-white/20"
                >
                  <span
                    className="carousel-progress-fill block h-full rounded-full bg-[var(--accent)]"
                    style={{ width: `${fill}%` }}
                  />
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-label={
            reduced
              ? "自動播放已依系統設定關閉"
              : paused
                ? "繼續自動播放"
                : "暫停自動播放"
          }
          disabled={reduced}
          onClick={() => setPaused((p) => !p)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--on-ink-dim)] text-[var(--on-ink)] disabled:opacity-50"
        >
          {paused || reduced ? (
            <svg aria-hidden viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor">
              <path d="M6 4.5v11l9-5.5z" />
            </svg>
          ) : (
            <svg aria-hidden viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor">
              <rect x="5" y="4" width="3.5" height="12" rx="1" />
              <rect x="11.5" y="4" width="3.5" height="12" rx="1" />
            </svg>
          )}
        </button>

        <button
          type="button"
          aria-label="下一個範例"
          onClick={() => goToTurn(displayIndex + 1)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--on-ink-dim)] text-[var(--on-ink)]"
        >
          <svg
            aria-hidden
            viewBox="0 0 20 20"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m7.5 4 6 6-6 6" />
          </svg>
        </button>
      </div>

      {reduced && (
        <p className="mt-1 text-center text-xs text-[var(--on-ink-dim)]">
          已依系統設定關閉自動播放，可用左右按鈕捲動查看對話段落。
        </p>
      )}
    </section>
  );
}

// ---- pages ------------------------------------------------------------------

function HomePage({
  goTo,
  copyText,
}: {
  goTo: (page: Page) => void;
  copyText: (text: string, doneMsg: string) => void;
}) {
  return (
    <div className="space-y-4">
      <section className="rounded-[var(--radius)] bg-[var(--ink)] px-4 py-6 text-[var(--on-ink)] sm:px-6 sm:py-8">
        <h1 className="text-2xl font-semibold leading-snug sm:text-3xl">
          說一句話，帳就記好了
        </h1>
        <HeroCarousel />
        <button
          type="button"
          onClick={() => copyText(COPY_COMMAND, "已複製，貼給你自己的 Muse 就好。")}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
        >
          <CopyIcon />
          複製「幫我連 money-tracker 記帳」
        </button>
        <p className="mt-2 text-center text-xs leading-relaxed text-[var(--on-ink-dim)]">
          貼給你自己的 Muse，它會照這個空間的規格幫你設定，你不用懂任何技術細節。
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => goTo("setup")}
            className="rounded-lg bg-[var(--on-ink)] px-4 py-2.5 font-semibold text-[var(--ink)]"
          >
            開始設定
          </button>
          <button
            type="button"
            onClick={() => goTo("examples")}
            className="rounded-lg border border-[var(--on-ink-dim)] px-4 py-2.5 font-semibold text-[var(--on-ink)]"
          >
            先看範例
          </button>
        </div>
      </section>

      <section
        aria-label="可以做什麼"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">連好之後，你可以這樣用</h2>
        <ul className="mt-3 space-y-3 text-sm leading-relaxed text-[var(--text)]">
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              <strong>說話就記帳</strong>——「記一筆午餐
              120」，Muse 會自動分好類、記進你的帳本。
            </span>
          </li>
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              <strong>隨時查帳</strong>——「這個月吃多少？」立刻看到分類彙總，不用自己翻紀錄。
            </span>
          </li>
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              <strong>記錯一句話改</strong>——「把剛才那筆改成
              150」，不用打開任何畫面找那一筆。
            </span>
          </li>
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              <strong>鑰匙只在你手上</strong>——連接用的鑰匙存在你自己的安全憑證空間，分享這個空間不會分享你的帳。
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}

function ExamplesPage({
  copyText,
}: {
  copyText: (text: string, doneMsg: string) => void;
}) {
  return (
    <div className="space-y-4">
      <section
        aria-label="聊天範例"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">就像跟 Muse 聊天一樣</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">以下都是示意畫面，金額為範例。</p>

        {/* phone-like chat mockup */}
        <div className="mx-auto mt-4 max-w-sm rounded-[28px] border border-[var(--border)] bg-[var(--bg)] p-3">
          <div className="space-y-2.5">
            <ChatBubble from="user">記一筆午餐 120</ChatBubble>
            <ChatBubble from="muse">
              記好了
              <RecordCard title="午餐" amount="-NT$120" meta="分類：餐飲 · 今天" />
            </ChatBubble>
            <ChatBubble from="user">這個月吃多少？</ChatBubble>
            <ChatBubble from="muse">
              這個月餐飲共 <span className="money font-semibold">NT$4,860</span>
              ，比上個月少一點。要我列出明細嗎？
            </ChatBubble>
            <ChatBubble from="user">記一筆薪水 52000</ChatBubble>
            <ChatBubble from="muse">
              記好了
              <RecordCard
                title="薪水"
                amount="+NT$52,000"
                meta="分類：收入 · 今天"
                positive
              />
            </ChatBubble>
          </div>
        </div>

        <p className="mt-4 text-xs text-[var(--dim)]">
          點下面的句子可以複製，連好後直接貼給你的 Muse 試。
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              aria-label={`複製範例句子：${example}`}
              onClick={() => copyText(example, `已複製「${example}」`)}
              className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
            >
              「{example}」
            </button>
          ))}
        </div>
      </section>

      <section
        aria-label="月彙總範例"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">問一句，看懂這個月</h2>
        <div className="mt-3 space-y-2.5">
          <ChatBubble from="user">這個月花多少？</ChatBubble>
        </div>
        <div className="mt-3">
          <MonthlySummaryCard />
        </div>
      </section>

      <section
        aria-label="圖表範例"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--text)]">圖表一眼看懂</h2>
          <span className="text-xs text-[var(--dim)]">示意資料</span>
        </div>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          跟 Muse 說「幫我看這個月的圖表」，它就能把分類占比、支出趨勢和預算進度整理成這樣。
        </p>

        <h3 className="mt-5 font-semibold text-[var(--text)]">錢花在哪裡</h3>
        <div className="mt-3">
          <CategoryDonut />
        </div>

        <h3 className="mt-6 font-semibold text-[var(--text)]">近六個月支出趨勢</h3>
        <div className="mt-3">
          <TrendBars />
        </div>

        <h3 className="mt-6 font-semibold text-[var(--text)]">本月預算進度</h3>
        <div className="mt-3">
          <BudgetProgress />
        </div>
      </section>

      <section
        aria-label="查帳與改帳範例"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">查帳、改帳也是一句話</h2>
        <div className="mt-4 space-y-2.5">
          <ChatBubble from="user">上週交通花多少？</ChatBubble>
          <ChatBubble from="muse">
            上週交通共 <span className="money font-semibold">NT$310</span>，共 4 筆：
            <span className="mt-2 block rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
              <span className="flex justify-between gap-3">
                <span>捷運</span>
                <span className="money">-NT$30</span>
              </span>
              <span className="mt-1 flex justify-between gap-3">
                <span>公車</span>
                <span className="money">-NT$15</span>
              </span>
              <span className="mt-1 flex justify-between gap-3">
                <span>計程車</span>
                <span className="money">-NT$235</span>
              </span>
              <span className="mt-1 flex justify-between gap-3">
                <span>捷運</span>
                <span className="money">-NT$30</span>
              </span>
            </span>
          </ChatBubble>
          <ChatBubble from="user">剛才午餐記錯了，是 150</ChatBubble>
          <ChatBubble from="muse">
            改好了
            <RecordCard title="午餐" amount="-NT$150" meta="分類：餐飲 · 今天（已更新）" />
          </ChatBubble>
          <ChatBubble from="user">刪掉昨天那筆購物</ChatBubble>
          <ChatBubble from="muse">
            刪掉了：昨天購物 <span className="money font-semibold">-NT$890</span>
            。需要我再確認一次這個月剩多少嗎？
          </ChatBubble>
        </div>
        <p className="mt-3 text-xs text-[var(--dim)]">以上對話與金額皆為示意。</p>
      </section>
    </div>
  );
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
      >
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="font-semibold text-[var(--text)]">{title}</h3>
        <div className="mt-1 text-sm leading-relaxed text-[var(--text)]">{children}</div>
      </div>
    </li>
  );
}

function SetupPage({
  copyText,
}: {
  copyText: (text: string, doneMsg: string) => void;
}) {
  return (
    <section
      aria-label="設定步驟"
      className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
    >
      <h2 className="text-lg font-semibold text-[var(--text)]">三個步驟，Muse 會帶你完成</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        你只需要建立一把鑰匙、把它存好，剩下的設定 Muse 會照這個空間的規格自己完成。
      </p>
      <ol className="mt-5 list-none space-y-5">
        <Step number={1} title="到網站建立一把鑰匙">
          到{" "}
          <a
            href="https://money-tracker.xyz"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-[var(--accent)] underline underline-offset-4"
          >
            money-tracker.xyz
          </a>{" "}
          用你自己的帳號登入，進「設定」頁，在「API Token」區塊建立一把鑰匙（名稱例如
          Muse）。鑰匙只會顯示一次，先不要關掉那個畫面。
        </Step>
        <Step number={2} title="存進你自己的安全憑證空間">
          把鑰匙存進你自己 Muse
          的安全憑證空間——跟你的 Muse 說一聲，它會引導你完成。不要把鑰匙貼進聊天，也不要存進任何空間（包括這一個）。
        </Step>
        <Step number={3} title="跟 Muse 說「幫我連」">
          複製下面這句貼給你的 Muse，它會完成連接並先確認真的通了，之後你就可以直接說「記一筆午餐
          120」。
        </Step>
      </ol>
      <button
        type="button"
        onClick={() => copyText(COPY_COMMAND, "已複製，貼給你自己的 Muse 就好。")}
        className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
      >
        <CopyIcon />
        複製「幫我連 money-tracker 記帳」
      </button>
      <a
        href="https://money-tracker.xyz"
        target="_blank"
        rel="noreferrer"
        className="mt-2 block rounded-lg border border-[var(--border)] px-4 py-2.5 text-center font-semibold text-[var(--text)]"
      >
        前往 money-tracker.xyz 建立鑰匙
      </a>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        連接功能已開通，現在就可以連。你的 Muse 連好後會先確認真的通了，才會告訴你完成。
      </p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
        第一次連，Muse 會帶你設定分類和預算，用講的就好。
      </p>
    </section>
  );
}

const FAQS: { q: string; a: string }[] = [
  {
    q: "我需要懂任何技術嗎？",
    a: "不用。把首頁那句話複製給你自己的 Muse，它會照這個空間的規格幫你設定；你只需要照它的引導，在網站上建立一把鑰匙並存進你自己的憑證空間。",
  },
  {
    q: "我的鑰匙會被分享者或其他人拿到嗎？",
    a: "不會。鑰匙只存在你自己 Muse 的安全憑證空間，這個空間不接收、不保存任何人的鑰匙。分享這個空間只是分享連接方法，不含任何人的帳號或帳本，每個人連自己的帳號、只看得到自己的帳。",
  },
  {
    q: "不想用了，怎麼停？",
    a: "到 money-tracker.xyz 設定頁撤銷那把鑰匙（立即失效），再把你自己憑證空間裡的 money-tracker 連接移除就好。",
  },
  {
    q: "除了 Muse，其他 AI 也能用嗎？",
    a: "可以。money-tracker 也支援其他常見的 AI 工具連接，連的都是你自己的帳本；想用哪一個，跟你的 Muse 說，它會告訴你怎麼連。",
  },
  {
    q: "記錯了怎麼辦？",
    a: "直接跟你的 Muse 說「把剛才那筆改成 150」或「刪掉昨天那筆午餐」，它會幫你修改或刪除，不需要打開任何記帳畫面。",
  },
];

function SafetyPage() {
  return (
    <div className="space-y-4">
      <section
        aria-label="鑰匙安全說明"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">你的鑰匙只屬於你</h2>
        <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-[var(--text)]">
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              鑰匙只存在你自己的安全憑證空間。不要貼給別人、不要貼進聊天、不要存進任何空間。
            </span>
          </li>
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              分享這個空間只是分享連接方法，不含任何人的帳號、鑰匙或帳本；每個人連自己的帳號、看自己的帳。
            </span>
          </li>
          <li className="flex gap-2">
            <CheckIcon />
            <span>
              隨時可停：到 money-tracker.xyz 設定頁撤銷鑰匙（立即失效），並移除自己憑證空間裡的連接。
            </span>
          </li>
        </ul>
      </section>

      <section
        aria-label="常見問題"
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">常見問題</h2>
        <div className="mt-2 divide-y divide-[var(--border)]">
          {FAQS.map((faq) => (
            <details key={faq.q} className="group py-1">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-2.5 font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
                {faq.q}
                <span
                  aria-hidden
                  className="shrink-0 text-[var(--dim)] transition-transform group-open:rotate-45"
                >
                  +
                </span>
              </summary>
              <p className="pb-3 text-sm leading-relaxed text-[var(--text)]">{faq.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

// ---- app shell ---------------------------------------------------------------

export function App() {
  const [page, setPage] = useState<Page>("home");
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 4000);
  };

  const copyText = async (text: string, doneMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(doneMsg);
    } catch {
      showToast("複製失敗，請手動輸入這句話。");
    }
  };

  const goTo = (next: Page) => {
    setPage(next);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-dvh-safe bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-4 sm:pt-6">
        <nav
          aria-label="頁面切換"
          className="mb-4 grid grid-cols-4 gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {PAGES.map((p) => {
            const active = page === p.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => goTo(p.id)}
                className={
                  active
                    ? "rounded-full bg-[var(--accent)] px-2 py-2 text-sm font-semibold text-[var(--on-accent)]"
                    : "rounded-full px-2 py-2 text-sm font-medium text-[var(--dim)]"
                }
              >
                {p.label}
              </button>
            );
          })}
        </nav>

        {page === "home" && <HomePage goTo={goTo} copyText={copyText} />}
        {page === "examples" && <ExamplesPage copyText={copyText} />}
        {page === "setup" && <SetupPage copyText={copyText} />}
        {page === "safety" && <SafetyPage />}
      </main>

      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-10 pb-safe">
          <p
            role="status"
            className="mx-auto mb-4 w-fit max-w-[calc(100vw-2rem)] rounded-full bg-[var(--ink)] px-4 py-2.5 text-center text-sm font-medium text-[var(--on-ink)] shadow-lg"
          >
            {toast}
          </p>
        </div>
      )}
    </div>
  );
}
