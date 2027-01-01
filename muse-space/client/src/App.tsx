import { useRef, useState, type ReactNode } from "react";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";

// money-tracker 記帳 — two layers, one page.
//
// For the user (this page): value first, a chat example, three steps, one
// copyable command for their own Muse, safety, FAQ. No ledger UI, no PAT
// input, nothing stored in the browser.
//
// For the user's Muse (server/src/actions.ts): the `getSetup` action returns
// the full machine-readable MCP connection spec, so a Muse receiving this
// shared Space knows how to connect its own user without the user relaying
// any technical detail.

const COPY_COMMAND =
  "幫我連 money-tracker MCP，照記帳空間 getSetup 的規格設定，token 存我自己的憑證空間。";

const EXAMPLES = [
  "記一筆午餐 120",
  "記一筆捷運 30，分類交通",
  "這個月吃多少？",
  "把剛才那筆改成 150",
];

const CONNECTOR_FIELDS: { label: string; value: string }[] = [
  { label: "Provider", value: "money-tracker" },
  { label: "Host", value: "money-tracker.xyz" },
  { label: "認證方式", value: "Bearer header（api_key）" },
  { label: "MCP endpoint", value: "money-tracker.xyz/mcp" },
];

const FAQS: { q: string; a: ReactNode }[] = [
  {
    q: "我需要懂 MCP 或 token 是什麼嗎？",
    a: "不用。把上面那句指令複製給你自己的 Muse，它會照這個 Space 的規格幫你設定；你只需要照它的引導，在 money-tracker.xyz 建立 token 並存進你自己的憑證空間。",
  },
  {
    q: "我的 token 會被分享者或其他人拿到嗎？",
    a: "不會。token 只存在你自己 Muse 的安全憑證儲存空間，這個 Space 不接收、不保存任何人的 token。分享這個 Space 只是分享連接方法，不含任何人的帳號或帳本，每個人連自己的帳號、只看得到自己的帳。",
  },
  {
    q: "不想用了，怎麼停？",
    a: "到 money-tracker.xyz 設定頁撤銷那個 API Token（立即失效），再把你自己憑證空間裡的 money-tracker 連接器移除就好。如果是 OAuth 連接的，在設定頁「已連接的 OAuth 應用」撤銷授權。",
  },
  {
    q: "除了 Muse，其他 AI 也能用嗎？",
    a: "可以。money-tracker 提供標準 remote MCP：Claude Code、Cursor 等工具用 PAT 連接，Claude.ai、ChatGPT 等網頁版用 OAuth 登入授權，連的都是你自己的帳本。細節在 money-tracker repo 的 docs/mcp.md，你的 Muse 也讀得到。",
  },
  {
    q: "記錯了怎麼辦？",
    a: "直接跟你的 Muse 說「把剛才那筆改成 150」或「刪掉昨天那筆午餐」，它會幫你修改或刪除，不需要打開任何記帳畫面。",
  },
];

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

function ChatBubble({ from, children }: { from: "user" | "muse"; children: ReactNode }) {
  const isUser = from === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={
          isUser
            ? "max-w-[85%] rounded-2xl rounded-br-md bg-[var(--accent)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--on-accent)]"
            : "max-w-[85%] rounded-2xl rounded-bl-md bg-[var(--surface-alt)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--text)]"
        }
      >
        <span className="sr-only">{isUser ? "你說：" : "Muse 回："}</span>
        {children}
      </div>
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

export function App() {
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

  return (
    <div className="min-h-dvh-safe bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-24 pt-4 sm:pt-6">
        <div className="space-y-4">
          {/* hero: value first */}
          <section className="rounded-[var(--radius)] bg-[var(--ink)] px-4 py-6 text-[var(--on-ink)] sm:px-6 sm:py-8">
            <h1 className="text-2xl font-semibold leading-snug sm:text-3xl">
              說一句話，帳就記好了
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[var(--on-ink-dim)] sm:text-base">
              不用開 App、不用填表單。把 money-tracker 連上你自己的
              Muse，之後記帳、查帳、改帳，開口說就好。
            </p>
            <button
              type="button"
              onClick={() =>
                copyText(COPY_COMMAND, "已複製，貼給你自己的 Muse 就好。")
              }
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--on-accent)]"
            >
              <CopyIcon />
              複製「幫我連 money-tracker MCP」
            </button>
            <p className="mt-2 text-center text-xs leading-relaxed text-[var(--on-ink-dim)]">
              貼給你自己的 Muse，它會照這個 Space 的規格幫你設定，你不用懂任何技術細節。
            </p>
          </section>

          {/* chat example */}
          <section
            aria-label="對話範例"
            className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
          >
            <h2 className="text-lg font-semibold text-[var(--text)]">連好之後，就像這樣</h2>
            <div className="mt-4 space-y-2.5">
              <ChatBubble from="user">記一筆午餐 120</ChatBubble>
              <ChatBubble from="muse">
                記好了：今天午餐 <span className="money font-semibold">NT$120</span>
                ，分類餐飲。
              </ChatBubble>
              <ChatBubble from="user">這個月吃多少？</ChatBubble>
              <ChatBubble from="muse">
                這個月餐飲共 <span className="money font-semibold">NT$4,860</span>
                ，比上個月少一點。要我列出明細嗎？
              </ChatBubble>
            </div>
            <p className="mt-3 text-xs text-[var(--dim)]">
              範例對話，金額為示意。點下面的句子可以複製，連好後直接貼給你的 Muse 試。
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

          {/* steps */}
          <section
            aria-label="設定步驟"
            className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
          >
            <h2 className="text-lg font-semibold text-[var(--text)]">三個步驟完成設定</h2>
            <ol className="mt-4 list-none space-y-5">
              <Step number={1} title="建立你自己的 API Token">
                到{" "}
                <a
                  href="https://money-tracker.xyz"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-[var(--accent)] underline underline-offset-4"
                >
                  money-tracker.xyz
                </a>{" "}
                用你自己的帳號登入，進「設定」頁，在「API Token」區塊建立一個 token（名稱例如
                Muse）。明文（mt_pat_ 開頭）只會顯示一次。
              </Step>
              <Step number={2} title="存進你自己的安全憑證儲存空間">
                把 token 存進你自己 Muse
                的安全憑證儲存空間，做成 money-tracker 自訂連接器。不要貼進聊天，也不要存進任何
                Space（包括這一個）。連接器設定：
                <dl className="mt-2 space-y-1.5">
                  {CONNECTOR_FIELDS.map((field) => (
                    <div
                      key={field.label}
                      className="flex flex-wrap items-baseline gap-x-3 rounded-lg bg-[var(--surface-alt)] px-3 py-2"
                    >
                      <dt className="text-[var(--dim)]">{field.label}</dt>
                      <dd className="money font-medium">{field.value}</dd>
                    </div>
                  ))}
                </dl>
              </Step>
              <Step number={3} title="直接跟你的 Muse 說">
                設定完成後，你的 Muse 會先驗證連通，再用你自己憑證空間裡的 token
                讀寫你自己的帳本。記帳、查這個月花多少、改一筆紀錄，都直接跟它說就好。
              </Step>
            </ol>
            <a
              href="https://money-tracker.xyz"
              target="_blank"
              rel="noreferrer"
              className="mt-5 block rounded-lg bg-[var(--accent)] px-4 py-2.5 text-center font-semibold text-[var(--on-accent)]"
            >
              前往 money-tracker.xyz 建立 Token
            </a>
            <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
              MCP 連接（money-tracker.xyz/mcp）部署完成後即可使用；你的 Muse
              連接前會先驗證是否已上線，還沒通會如實告訴你，不會假裝連好。
            </p>
          </section>

          {/* safety */}
          <section
            aria-label="Token 安全說明"
            className="rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5"
          >
            <h2 className="text-lg font-semibold text-[var(--text)]">你的 token 只屬於你</h2>
            <ul className="mt-3 space-y-2.5 text-sm leading-relaxed text-[var(--text)]">
              <li className="flex gap-2">
                <CheckIcon />
                <span>
                  token 只存在你自己的安全憑證儲存空間。不要貼給別人、不要貼進聊天、不要存進任何
                  Space。
                </span>
              </li>
              <li className="flex gap-2">
                <CheckIcon />
                <span>
                  分享這個 Space 只是分享連接方法，不含任何人的帳號、token
                  或帳本；每個人連自己的帳號、看自己的帳。
                </span>
              </li>
              <li className="flex gap-2">
                <CheckIcon />
                <span>
                  隨時可停：到 money-tracker.xyz 設定頁撤銷 token（立即失效），並移除自己憑證空間裡的連接器。
                </span>
              </li>
            </ul>
          </section>

          {/* FAQ */}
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
