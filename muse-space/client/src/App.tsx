import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import museAvatar from "./assets/muse-avatar.jpg";
import { LOCALE_OPTIONS, STRINGS, type Locale, type Strings } from "./i18n";

// money-tracker 記帳 — the page a person sees.
//
// Everything technical lives outside this page: the machine-readable
// connection spec is returned by the `getSetup` server action (and summarized
// in the Space description) for the reader's own Muse to execute. This UI
// speaks only in user language — what it does, what it looks like, three
// plain steps, safety, FAQ. No ledger UI, no key input, nothing stored.

type Page = "home" | "examples" | "setup" | "safety";

const PAGE_IDS: Page[] = ["home", "examples", "setup", "safety"];

// Language: Traditional Chinese by default; the switcher in the shell sets
// this context and every visible string (pages, animation, charts) follows.
const LocaleContext = createContext<{ locale: Locale; t: Strings }>({
  locale: "zh",
  t: STRINGS.zh,
});

function useT(): Strings {
  return useContext(LocaleContext).t;
}

function useLocale(): Locale {
  return useContext(LocaleContext).locale;
}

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
  const t = useT();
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
        <span className="sr-only">{isUser ? t.youSaid : t.museReplied}</span>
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

const SUMMARY_DATA: { amount: number; color: string }[] = [
  { amount: 8000, color: "#5b8dd9" },
  { amount: 4860, color: "#0e9c7d" },
  { amount: 2350, color: "#c96f9a" },
  { amount: 1980, color: "#9a8f7a" },
  { amount: 1240, color: "#e0a458" },
];
const SUMMARY_MAX = Math.max(...SUMMARY_DATA.map((c) => c.amount));

function useSummaryCategories() {
  const t = useT();
  return SUMMARY_DATA.map((c, i) => ({ ...c, name: t.categories[i] ?? "" }));
}

function MonthlySummaryCard() {
  const t = useT();
  const categories = useSummaryCategories();
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-semibold text-[var(--text)]">{t.januarySummary}</h3>
        <span className="text-xs text-[var(--dim)]">{t.demoData}</span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">{t.income}</p>
          <p className="money mt-0.5 font-semibold text-[var(--accent)]">NT$52,000</p>
        </div>
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">{t.expense}</p>
          <p className="money mt-0.5 font-semibold text-[var(--text)]">NT$18,430</p>
        </div>
        <div className="rounded-xl bg-[var(--surface-alt)] px-2 py-2.5">
          <p className="text-xs text-[var(--dim)]">{t.balance}</p>
          <p className="money mt-0.5 font-semibold text-[var(--accent)]">+NT$33,570</p>
        </div>
      </div>
      <ul className="mt-4 space-y-2.5">
        {categories.map((cat) => (
          <li key={cat.name} className="flex items-center gap-2.5 text-sm">
            <span className="w-[4.75rem] shrink-0 text-[13px] text-[var(--text)] sm:text-sm">{cat.name}</span>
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
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">{t.summaryCaption}</p>
    </div>
  );
}

const SUMMARY_TOTAL = SUMMARY_DATA.reduce((sum, c) => sum + c.amount, 0);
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
  const t = useT();
  const categories = useSummaryCategories();
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  let cumulative = 0;
  const segments = categories.map((cat) => {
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
          aria-label={t.donutAria(
            segments
              .map((s) => `${s.name} ${(s.fraction * 100).toFixed(1)}%`)
              .join(", "),
          )}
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
          <span className="text-xs text-[var(--dim)]">{t.januarySpending}</span>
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
      <ul className="min-w-0 flex-1 space-y-1.5 text-[13px] sm:text-sm">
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

const TREND_AMOUNTS = [21380, 19850, 22410, 20120, 24680, SUMMARY_TOTAL];
const TREND_MAX = Math.max(...TREND_AMOUNTS);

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
  const t = useT();
  const locale = useLocale();
  const months = TREND_AMOUNTS.map((amount, i) => ({
    label: t.trendMonths[i] ?? "",
    amount,
  }));
  const formatValue = (amount: number) =>
    locale === "en"
      ? `${(amount / 1000).toFixed(1)}k`
      : `${(amount / 10000).toFixed(1)}${t.trendUnit}`;
  return (
    <div
      role="img"
      aria-label={t.trendAria(
        months
          .map((m) => `${m.label} NT$${m.amount.toLocaleString("en-US")}`)
          .join(", "),
      )}
      className="flex gap-2"
    >
      {months.map((month, i) => {
        const isCurrent = i === months.length - 1;
        return (
          <div key={month.label} className="min-w-0 flex-1 text-center">
            <p
              className={`money text-[11px] ${
                isCurrent
                  ? "font-semibold text-[var(--accent)]"
                  : "text-[var(--dim)]"
              }`}
            >
              {formatValue(month.amount)}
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
  const t = useT();
  const usedPct = (SUMMARY_TOTAL / BUDGET_MONTHLY) * 100;
  const remaining = BUDGET_MONTHLY - SUMMARY_TOTAL;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-[var(--text)]">
          {t.budgetUsed}{" "}
          <span className="money font-semibold">
            NT${SUMMARY_TOTAL.toLocaleString("en-US")}
          </span>
          <span className="money ml-1.5 text-[var(--dim)]">
            {Math.round(usedPct)}%
          </span>
        </span>
        <span className="text-[var(--dim)]">
          {t.budgetLabel}{" "}
          <span className="money">NT${BUDGET_MONTHLY.toLocaleString("en-US")}</span>
        </span>
      </div>
      <div
        role="img"
        aria-label={t.budgetAria(
          `NT$${BUDGET_MONTHLY.toLocaleString("en-US")}`,
          `NT$${SUMMARY_TOTAL.toLocaleString("en-US")}`,
          Math.round(usedPct),
          `NT$${remaining.toLocaleString("en-US")}`,
        )}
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
        {t.budgetLeft}{" "}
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
        {t.budgetLeftSuffix}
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
  const t = useT();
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
          {t.lunch}
        </span>
        <span className="money font-semibold">-NT$120</span>
      </div>
      <p className="mt-1 pl-[26px] text-xs text-[var(--dim)]">{t.lunchMeta}</p>
      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span>{t.monthlyFood}</span>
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
  const t = useT();
  const metrics: {
    label: string;
    value: number;
    prefix?: string;
    accent?: boolean;
  }[] = [
    { label: t.income, value: 52000, accent: true },
    { label: t.expense, value: SUMMARY_TOTAL },
    { label: t.balance, value: 33570, prefix: "+NT$", accent: true },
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
  const t = useT();
  const rowAmounts = [30, 15, 235, 30];
  const rows = rowAmounts.map((amount, i) => ({
    name: t.transportRows[i] ?? "",
    amount,
  }));
  return (
    <ReplyCard>
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="font-semibold">{t.lastWeekTransport}</h4>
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
  const t = useT();
  return (
    <ReplyCard>
      <BudgetProgress animated={animated} reduced={reduced} delayOffsetMs={250} />
      <div
        className={`mt-4 border-t border-[var(--border)] pt-3 ${
          animated ? "anim-rise" : ""
        }`}
        style={{ animationDelay: "600ms" }}
      >
        <h4 className="text-sm font-semibold">{t.lastSixMonths}</h4>
        <div className="mt-2">
          <TrendBars compact animated={animated} delayOffsetMs={700} />
        </div>
      </div>
    </ReplyCard>
  );
}

const TURN_IDS = ["voice-record", "monthly-summary", "lookup", "budget"];
const TURN_REPLY_MS = [3000, 3800, 3400, 4200];
const TURN_CARD_RENDERERS: ConversationTurn["renderCard"][] = [
  (animated, reduced) => <RecordReplyCard animated={animated} reduced={reduced} />,
  (animated, reduced) => <SummaryReplyCard animated={animated} reduced={reduced} />,
  (animated, reduced) => <LookupReplyCard animated={animated} reduced={reduced} />,
  (animated, reduced) => <BudgetReplyCard animated={animated} reduced={reduced} />,
];

function buildTurns(t: Strings): ConversationTurn[] {
  return t.turns.map((turn, i) => ({
    id: TURN_IDS[i] ?? `turn-${i}`,
    title: turn.title,
    description: turn.description,
    voiceText: turn.voiceText,
    replyText: turn.replyText,
    replyMs: TURN_REPLY_MS[i] ?? 3200,
    renderCard: TURN_CARD_RENDERERS[i] as ConversationTurn["renderCard"],
  }));
}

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
  '-apple-system, BlinkMacSystemFont, "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", "Hiragino Sans", "Yu Gothic", "Noto Sans JP", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif';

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
  const t = useT();
  return (
    <div className="flex justify-end">
      <p
        className={`max-w-[82%] rounded-[20px] bg-[var(--accent)] px-4 py-2.5 text-[15px] font-medium leading-snug text-[var(--on-accent)] ${
          animate ? "anim-pop" : ""
        }`}
      >
        <span className="sr-only">{t.youSaid}</span>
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
  const t = useT();
  return (
    <div className={`max-w-[94%] ${animate ? "anim-rise" : ""}`}>
      <p className="text-[15px] leading-relaxed text-[#eef3f2]">
        <span className="sr-only">{t.museReplied}</span>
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
  const t = useT();
  const turns = buildTurns(t);
  const turnStartsMs: number[] = [];
  {
    let acc = 0;
    for (const turn of turns) {
      turnStartsMs.push(acc);
      acc += turnDurationMs(turn);
    }
  }
  const conversationTotalMs =
    (turnStartsMs[turnStartsMs.length - 1] ?? 0) +
    turnDurationMs(turns[turns.length - 1] as ConversationTurn);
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
        return next >= conversationTotalMs ? 0 : next;
      });
    }, 50);
    return () => clearInterval(id);
  }, [paused, reduced, conversationTotalMs]);

  // Derive the current turn and phase from the clock. With reduced motion
  // the conversation is complete: every turn shows its final state.
  let turnIndex = turns.length - 1;
  let phase: TurnPhase = "reply";
  let localMs = 0;
  if (!reduced) {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (elapsedMs >= (turnStartsMs[i] ?? 0)) {
        turnIndex = i;
        break;
      }
    }
    localMs = elapsedMs - (turnStartsMs[turnIndex] ?? 0);
    const turn = turns[turnIndex] as ConversationTurn;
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
  const currentTurn = turns[turnIndex] as ConversationTurn;
  const displayIndex = reduced ? selectedTurn : turnIndex;
  const displayTurn = turns[displayIndex] as ConversationTurn;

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
      ((index % turns.length) + turns.length) %
      turns.length;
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
    setElapsedMs(turnStartsMs[next] ?? 0);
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
      aria-roledescription="carousel"
      aria-label={t.carouselAria}
      className="mt-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm text-[var(--on-ink-dim)]">
          {displayTurn.description}
        </p>
        <span className="flex shrink-0 items-center gap-2">
          <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-[var(--on-ink-dim)]">
            {t.demo}
          </span>
          <span className="money text-xs text-[var(--on-ink-dim)]">
            {displayIndex + 1} / {turns.length}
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
              {turns.map((turn, i) => {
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
                    <span className="text-[var(--dim)]">{t.listening}</span>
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
                  {t.composerPlaceholder}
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
          aria-label={t.prevExample}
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
          {turns.map((turn, i) => {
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
                aria-label={t.switchToExample(turn.title)}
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
            reduced ? t.autoplayOff : paused ? t.resumeAutoplay : t.pauseAutoplay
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
          aria-label={t.nextExample}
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
          {t.reducedNote}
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
  const t = useT();
  const locale = useLocale();
  return (
    <div className="space-y-4">
      <section className="rounded-[var(--radius)] bg-[var(--ink)] px-4 py-6 text-[var(--on-ink)] sm:px-6 sm:py-8">
        <h1 className="text-2xl font-semibold leading-snug sm:text-3xl">
          {t.headline}
        </h1>
        {/* key remounts the conversation so it replays in the new language */}
        <HeroCarousel key={locale} />
        <button
          type="button"
          onClick={() => copyText(t.copyCommand, t.copiedPaste)}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
        >
          <CopyIcon />
          {t.copyButton}
        </button>
        <p className="mt-2 text-center text-xs leading-relaxed text-[var(--on-ink-dim)]">
          {t.copyHint}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => goTo("setup")}
            className="rounded-lg bg-[var(--on-ink)] px-4 py-2.5 font-semibold text-[var(--ink)]"
          >
            {t.startSetup}
          </button>
          <button
            type="button"
            onClick={() => goTo("examples")}
            className="rounded-lg border border-[var(--on-ink-dim)] px-4 py-2.5 font-semibold text-[var(--on-ink)]"
          >
            {t.seeExamples}
          </button>
        </div>
      </section>

      <section
        aria-label={t.benefitsAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.benefitsTitle}</h2>
        <ul className="mt-3 space-y-3 text-sm leading-relaxed text-[var(--text)]">
          {t.benefits.map((benefit) => (
            <li key={benefit.strong} className="flex gap-2">
              <CheckIcon />
              <span>
                <strong>{benefit.strong}</strong>
                {benefit.rest}
              </span>
            </li>
          ))}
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
  const t = useT();
  return (
    <div className="space-y-4">
      <section
        aria-label={t.examplesChatAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.examplesChatTitle}</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">{t.examplesChatNote}</p>

        {/* phone-like chat mockup */}
        <div className="mx-auto mt-4 max-w-sm rounded-[28px] border border-[var(--border)] bg-[var(--bg)] p-3">
          <div className="space-y-2.5">
            <ChatBubble from="user">{t.turns[0]?.voiceText}</ChatBubble>
            <ChatBubble from="muse">
              {t.recorded}
              <RecordCard title={t.lunch} amount="-NT$120" meta={t.lunchMeta} />
            </ChatBubble>
            <ChatBubble from="user">{t.foodThisMonthQ}</ChatBubble>
            <ChatBubble from="muse">
              {t.foodThisMonthA1}
              <span className="money font-semibold">NT$4,860</span>
              {t.foodThisMonthA2}
            </ChatBubble>
            <ChatBubble from="user">{t.salaryEntry}</ChatBubble>
            <ChatBubble from="muse">
              {t.recorded}
              <RecordCard
                title={t.salary}
                amount="+NT$52,000"
                meta={t.salaryMeta}
                positive
              />
            </ChatBubble>
          </div>
        </div>

        <p className="mt-4 text-xs text-[var(--dim)]">{t.copyChipsHint}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {t.examples.map((example) => (
            <button
              key={example}
              type="button"
              aria-label={t.copyExampleAria(example)}
              onClick={() => copyText(example, t.copiedExample(example))}
              className="rounded-full border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
            >
              {example}
            </button>
          ))}
        </div>
      </section>

      <section
        aria-label={t.monthlyAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.monthlyTitle}</h2>
        <div className="mt-3 space-y-2.5">
          <ChatBubble from="user">{t.spentThisMonthQ}</ChatBubble>
        </div>
        <div className="mt-3">
          <MonthlySummaryCard />
        </div>
      </section>

      <section
        aria-label={t.chartsAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--text)]">{t.chartsTitle}</h2>
          <span className="text-xs text-[var(--dim)]">{t.demoData}</span>
        </div>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.chartsNote}</p>

        <h3 className="mt-5 font-semibold text-[var(--text)]">{t.whereMoneyGoes}</h3>
        <div className="mt-3">
          <CategoryDonut />
        </div>

        <h3 className="mt-6 font-semibold text-[var(--text)]">{t.trendTitle}</h3>
        <div className="mt-3">
          <TrendBars />
        </div>

        <h3 className="mt-6 font-semibold text-[var(--text)]">{t.budgetProgressTitle}</h3>
        <div className="mt-3">
          <BudgetProgress />
        </div>
      </section>

      <section
        aria-label={t.lookupAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.lookupTitle}</h2>
        <div className="mt-4 space-y-2.5">
          <ChatBubble from="user">{t.lookupQ}</ChatBubble>
          <ChatBubble from="muse">
            {t.lookupA1}
            <span className="money font-semibold">NT$310</span>
            {t.lookupA2}
            <span className="mt-2 block rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
              {[30, 15, 235, 30].map((amount, i) => (
                <span
                  key={i}
                  className={`flex justify-between gap-3 ${i > 0 ? "mt-1" : ""}`}
                >
                  <span>{t.transportRows[i]}</span>
                  <span className="money">-NT${amount}</span>
                </span>
              ))}
            </span>
          </ChatBubble>
          <ChatBubble from="user">{t.fixLunchQ}</ChatBubble>
          <ChatBubble from="muse">
            {t.fixed}
            <RecordCard title={t.lunch} amount="-NT$150" meta={t.lunchMetaUpdated} />
          </ChatBubble>
          <ChatBubble from="user">{t.deleteShoppingQ}</ChatBubble>
          <ChatBubble from="muse">
            {t.deletedA1}
            <span className="money font-semibold">-NT$890</span>
            {t.deletedA2}
          </ChatBubble>
        </div>
        <p className="mt-3 text-xs text-[var(--dim)]">{t.examplesFootnote}</p>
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
  const t = useT();
  return (
    <section
      aria-label={t.setupAria}
      className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
    >
      <h2 className="text-lg font-semibold text-[var(--text)]">{t.setupTitle}</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.setupNote}</p>
      <ol className="mt-5 list-none space-y-5">
        <Step number={1} title={t.step1Title}>
          {t.step1Before}
          <a
            href="https://money-tracker.xyz"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-[var(--accent)] underline underline-offset-4"
          >
            money-tracker.xyz
          </a>
          {t.step1After}
        </Step>
        <Step number={2} title={t.step2Title}>
          {t.step2Body}
        </Step>
        <Step number={3} title={t.step3Title}>
          {t.step3Body}
        </Step>
      </ol>
      <button
        type="button"
        onClick={() => copyText(t.copyCommand, t.copiedPaste)}
        className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
      >
        <CopyIcon />
        {t.copyButton}
      </button>
      <a
        href="https://money-tracker.xyz"
        target="_blank"
        rel="noreferrer"
        className="mt-2 block rounded-lg border border-[var(--border)] px-4 py-2.5 text-center font-semibold text-[var(--text)]"
      >
        {t.goCreateKey}
      </a>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">{t.setupLiveNote}</p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
        {t.setupWizardNote}
      </p>
    </section>
  );
}

function SafetyPage() {
  const t = useT();
  return (
    <div className="space-y-4">
      <section
        aria-label={t.safetyAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.safetyTitle}</h2>
        <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-[var(--text)]">
          {t.safetyPoints.map((point) => (
            <li key={point} className="flex gap-2">
              <CheckIcon />
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-label={t.faqAria}
        className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h2 className="text-lg font-semibold text-[var(--text)]">{t.faqTitle}</h2>
        <div className="mt-2 divide-y divide-[var(--border)]">
          {t.faqs.map((faq) => (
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

const LOCALE_STORAGE_KEY = "money-tracker-locale";

function initialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === "zh" || saved === "en" || saved === "ja" || saved === "ko") {
      return saved;
    }
  } catch {
    // storage unavailable; fall through to the default
  }
  return "zh";
}

export function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t = STRINGS[locale];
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
      showToast(t.copyFailed);
    }
  };

  const changeLocale = (next: Locale) => {
    setLocale(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // storage unavailable; the choice still applies for this visit
    }
  };

  useEffect(() => {
    const option = LOCALE_OPTIONS.find((o) => o.id === locale);
    if (option) document.documentElement.lang = option.htmlLang;
  }, [locale]);

  const goTo = (next: Page) => {
    setPage(next);
    window.scrollTo({ top: 0 });
  };

  return (
    <LocaleContext.Provider value={{ locale, t }}>
    <div className="min-h-dvh-safe bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-4 sm:pt-6">
        <div className="mb-3 flex justify-end">
          <div
            role="group"
            aria-label={t.languageAria}
            className="flex gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)] p-0.5"
          >
            {LOCALE_OPTIONS.map((option) => {
              const active = locale === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  lang={option.htmlLang}
                  onClick={() => changeLocale(option.id)}
                  className={
                    active
                      ? "rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-semibold text-[var(--on-accent)]"
                      : "rounded-full px-3 py-1 text-[13px] font-medium text-[var(--dim)]"
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <nav
          aria-label={t.navAria}
          className="mb-4 grid grid-cols-4 gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
        >
          {PAGE_IDS.map((id) => {
            const active = page === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => goTo(id)}
                className={
                  active
                    ? "rounded-full bg-[var(--accent)] px-2 py-2 text-sm font-semibold text-[var(--on-accent)]"
                    : "rounded-full px-2 py-2 text-sm font-medium text-[var(--dim)]"
                }
              >
                {t.pages[id]}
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
    </LocaleContext.Provider>
  );
}
