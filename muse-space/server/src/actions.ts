// money-tracker 記帳 — server actions.
//
// Two audiences, one rule: this Space never receives or stores anyone's PAT
// and has no ledger UI.
//
// 1. For a calling Muse (the machine-readable layer): `getSetup` returns the
//    complete, structured connection spec — MCP endpoint, transport, tools,
//    both auth paths with steps, PAT handling principles, post-connect
//    verification, docs pointer, and a one-line explanation template for the
//    user. A Muse that receives this shared Space reads `getSetup` and can
//    set its own user up without the user relaying any technical detail.
// 2. For everyone else: the page is a human guide (see client/src/App.tsx).
//
// The remaining actions are signposts kept for older callers: they accept no
// PAT (`connectPat` takes a strict empty object, so a token argument is
// rejected outright), store nothing, call no upstream API, and return
// guidance pointing at `getSetup` and the MCP connection.
//
// Deployment note: the MCP endpoint is implemented in the money-tracker repo
// and goes live once the owner merges/deploys that PR. Until then the
// endpoint may not answer — `getSetup` tells the calling Muse to verify
// reachability first and never claim "connected" before tools/list succeeds.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";

const MCP_ENDPOINT = "https://money-tracker.xyz/mcp";
const SITE_URL = "https://money-tracker.xyz";

const GUIDANCE =
  "這個 Space 只是說明與連接規格，不保管任何人的 money-tracker API Token（PAT），也無法代為讀寫帳本。請先呼叫 getSetup 取得完整連接規格：透過 remote MCP（https://money-tracker.xyz/mcp）連接，PAT 只存使用者自己 Muse 的安全憑證儲存空間，絕不貼進聊天或存進任何 Space。";

const toolSpecSchema = z.object({
  name: z.string(),
  purpose: z.string(),
});

const authMethodSchema = z.object({
  id: z.enum(["pat_bearer", "oauth_2_1"]),
  title: z.string(),
  forWhom: z.string(),
  steps: z.array(z.string()),
});

const setupSchema = z.object({
  specVersion: z.number(),
  audience: z.string(),
  summaryForUser: z.string(),
  copyCommandForUser: z.string(),
  deploymentNote: z.string(),
  mcp: z.object({
    endpoint: z.string(),
    transport: z.string(),
    protocol: z.string(),
    tools: z.array(toolSpecSchema),
  }),
  authMethods: z.array(authMethodSchema),
  patPrinciples: z.array(z.string()),
  verificationSteps: z.array(z.string()),
  usageNotes: z.array(z.string()),
  docs: z.object({
    siteUrl: z.string(),
    repoDocPath: z.string(),
    oauthDiscovery: z.array(z.string()),
  }),
});
type Setup = z.infer<typeof setupSchema>;

const SETUP: Setup = {
  specVersion: 1,
  audience:
    "這份規格是給 Muse（或任何 agent）執行的 setup，不是給 user 讀的技術文件。收到分享的 Space 後，讀這份規格就能幫自己的 user 完成連接；user 不需要理解 MCP、PAT 或 OAuth 細節。",
  summaryForUser:
    "連好之後，你只要跟我說「記一筆午餐 120」，我就會幫你記進 money-tracker；想查帳也直接問我，不用開 App、不用填表單。你的 token 只存在你自己的安全憑證儲存空間，隨時可以撤銷。",
  copyCommandForUser:
    "幫我連 money-tracker MCP，照記帳空間 getSetup 的規格設定，token 存我自己的憑證空間。",
  deploymentNote:
    "MCP endpoint 已在 money-tracker repo 實作，待 owner merge 部署後才會通。連接前先驗證 endpoint 是否已上線（initialize / tools/list 是否正常回應）；若回 404 或連不上，代表尚未部署，請如實告訴 user「還沒上線、上線後再連」，不要宣稱已連接，也不要改走把 PAT 貼進聊天或 Space 的捷徑。",
  mcp: {
    endpoint: MCP_ENDPOINT,
    transport: "Streamable HTTP（無狀態）",
    protocol: "MCP over JSON-RPC：initialize → notifications/initialized → tools/list → tools/call",
    tools: [
      { name: "get_month_summary", purpose: "查詢某個月份的收入、支出與分類彙總" },
      { name: "list_expenses", purpose: "依月份／分類列出收支紀錄" },
      { name: "add_expense", purpose: "新增一筆收入或支出" },
      { name: "update_expense", purpose: "修改既有的一筆紀錄" },
      { name: "delete_expense", purpose: "刪除一筆紀錄" },
      { name: "list_categories", purpose: "列出使用者帳本的分類" },
    ],
  },
  authMethods: [
    {
      id: "pat_bearer",
      title: "PAT Bearer（Muse 主要路徑）",
      forWhom: "Muse 使用者；也適用於 Claude Code、Cursor 等可自帶 Bearer token 的 MCP client。",
      steps: [
        `請 user 到 ${SITE_URL} 用自己的帳號登入，進「設定」頁的「API Token」區塊建立一個 token（名稱例如 Muse）；明文（mt_pat_ 開頭）只顯示一次。`,
        "引導 user 把 token 存進他自己 Muse 的安全憑證儲存空間，做成 money-tracker 自訂連接器：provider 為 money-tracker、host 為 money-tracker.xyz、認證方式為 Bearer header（api_key）。",
        `連接器指向 MCP endpoint ${MCP_ENDPOINT}，以 Authorization: Bearer <PAT> 認證。`,
        "完成後依 verificationSteps 驗證，不要只憑 user 說「存好了」就宣稱連通。",
      ],
    },
    {
      id: "oauth_2_1",
      title: "OAuth 2.1（網頁版 client）",
      forWhom: "Claude.ai、ChatGPT 等不接受貼 PAT、只走 OAuth 的網頁 MCP client。",
      steps: [
        `在該 client 新增 remote MCP connector，URL 填 ${MCP_ENDPOINT}。`,
        "client 會透過 /.well-known/oauth-protected-resource 與 /.well-known/oauth-authorization-server 做 discovery（dynamic client registration、PKCE）。",
        "user 在授權頁以 money-tracker 帳號（Google 登入）同意授權後即可使用；不需要建立或貼上 PAT。",
        "不想再用了：到 money-tracker.xyz 設定頁的「已連接的 OAuth 應用」撤銷該授權。",
      ],
    },
  ],
  patPrinciples: [
    "PAT 只存在 user 自己的安全憑證儲存空間；絕不貼進聊天、絕不存進任何 Space（包括這一個）、絕不交給分享者或任何第三方保管。",
    "這個 Space 永遠不接收、不保存、不轉發任何人的 PAT，也沒有記帳 UI；分享 Space 只是分享連接方法，不含任何人的帳號、token 或帳本。",
    "每個人連自己的帳號、只碰得到自己的帳本；撤銷方式：money-tracker.xyz 設定頁撤銷該 token（立即失效），並移除自己憑證空間裡的連接器。",
  ],
  verificationSteps: [
    "呼叫 tools/list，確認回傳 get_month_summary、list_expenses、add_expense、update_expense、delete_expense、list_categories 六個 tools。",
    "呼叫 get_month_summary 讀一次當月彙總，確認能讀到 user 自己的帳本（金額可為 0，但不能是 auth 錯誤）。",
    "兩步都成功才告訴 user 已連通，並用 summaryForUser 的說法示範一句「記一筆午餐 120」。",
    "若 401：多半是 PAT 無效／已撤銷，請 user 重新建立 token 並更新自己憑證空間裡的連接器；不要請 user 把 token 貼到聊天裡檢查。",
  ],
  usageNotes: [
    "記帳、查帳、改帳都直接用 MCP tools，不要把整個帳本倒出來；查帳優先用 get_month_summary，需要明細再用 list_expenses 依月份／分類縮小範圍。",
    "新增或修改前若金額、分類、日期不明確，先問 user，不要猜；寫入後把結果（日期、分類、金額）唸回給 user 確認。",
    "刪除前先確認是哪一筆；刪錯無法復原時要先講清楚。",
  ],
  docs: {
    siteUrl: SITE_URL,
    repoDocPath: "money-tracker repo 的 docs/mcp.md（endpoint、建 PAT 步驟、各 client 連接範例）",
    oauthDiscovery: [
      "https://money-tracker.xyz/.well-known/oauth-protected-resource",
      "https://money-tracker.xyz/.well-known/oauth-authorization-server",
    ],
  },
};

const statusSchema = z.object({
  connected: z.boolean(),
  needsReconnect: z.boolean(),
  tokenPrefix: z.string().nullable(),
  connectedAt: z.string().nullable(),
  canWrite: z.boolean(),
  writeNote: z.string().nullable(),
  message: z.string(),
});
type Status = z.infer<typeof statusSchema>;

const SERVER_STATUS: Status = {
  connected: false,
  needsReconnect: false,
  tokenPrefix: null,
  connectedAt: null,
  canWrite: false,
  writeNote: GUIDANCE,
  message: GUIDANCE,
};

const expenseSchema = z.object({
  id: z.number(),
  date: z.string(),
  category: z.string(),
  amount: z.number(),
  type: z.enum(["expense", "income"]),
  note: z.string(),
});

const writeResultSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  needsReconnect: z.boolean(),
  expense: expenseSchema.nullable(),
});
type WriteResult = z.infer<typeof writeResultSchema>;

const GUIDANCE_RESULT: WriteResult = {
  ok: false,
  error: GUIDANCE,
  needsReconnect: false,
  expense: null,
};

// Kept only so a calling agent that still tries the old write shape gets the
// MCP guidance back instead of a bare validation error. The fields are never
// stored or forwarded anywhere.
const expenseInput = {
  date: z.string().max(10).optional(),
  category: z.string().max(60).optional(),
  amount: z.number().finite().optional(),
  type: z.enum(["expense", "income"]).optional(),
  note: z.string().max(200).optional(),
};

export const Actions = {
  getSetup: defineAction({
    description:
      "給 Muse 執行的 setup 規格：回傳 money-tracker MCP 連接的完整結構化規格（endpoint、transport、tool 清單、PAT 與 OAuth 兩種認證步驟、PAT 存放原則、連接後驗證方法、文件連結、給 user 的一句話說明）。收到分享的記帳 Space 時先讀這個，就能幫自己的 user 連接，user 不需要懂技術細節。",
    request: z.object({}).strict(),
    response: setupSchema,
    async handler(): Promise<Setup> {
      return SETUP;
    },
  }),

  getStatus: defineAction({
    description:
      "說明這個 Space 的 server 不保管任何人的 PAT、無法回報連接狀態；要幫 user 連接 money-tracker MCP 請呼叫 getSetup 取得完整規格。",
    request: z.object({}).strict(),
    response: statusSchema,
    async handler(): Promise<Status> {
      return SERVER_STATUS;
    },
  }),

  connectPat: defineAction({
    description:
      "已停用：不要把任何人的 money-tracker PAT 傳給這個 Space（不接收、不保存 token）。PAT 只存 user 自己的安全憑證儲存空間；連接規格請呼叫 getSetup。",
    // Strict empty object: a token passed here is rejected outright, never
    // accepted, logged, or stored.
    request: z.object({}).strict(),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      status: statusSchema,
    }),
    async handler() {
      return { ok: false, error: GUIDANCE, status: SERVER_STATUS };
    },
  }),

  disconnect: defineAction({
    description:
      "說明這個 Space 沒有任何保存的 PAT 可中斷；連接器的 token 請在自己的安全憑證儲存空間移除、並到 money-tracker.xyz 設定頁撤銷，OAuth 授權也在設定頁撤銷。",
    request: z.object({}).strict(),
    response: z.object({ ok: z.boolean(), status: statusSchema }),
    async handler() {
      return { ok: false, status: SERVER_STATUS };
    },
  }),

  getData: defineAction({
    description:
      "已停用：server 不保管 PAT、無法代讀帳本。請依 getSetup 的規格連上 money-tracker MCP，用 get_month_summary / list_expenses 讀 user 自己的帳本。",
    request: z.object({}).strict(),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      needsReconnect: z.boolean(),
      expenses: z.array(expenseSchema),
      categories: z.array(z.string()),
      budgetMonthly: z.number().nullable(),
      budgetYearly: z.number().nullable(),
      userPlan: z.string().nullable(),
      planExpiresAt: z.string().nullable(),
    }),
    async handler() {
      return {
        ok: false,
        error: GUIDANCE,
        needsReconnect: false,
        expenses: [],
        categories: [],
        budgetMonthly: null,
        budgetYearly: null,
        userPlan: null,
        planExpiresAt: null,
      };
    },
  }),

  addExpense: defineAction({
    description:
      "已停用：server 不保管 PAT、無法代為記帳（這筆不會被存入）。請依 getSetup 連上 money-tracker MCP 後用 add_expense tool 新增。",
    request: z.object(expenseInput),
    response: writeResultSchema,
    async handler(): Promise<WriteResult> {
      return GUIDANCE_RESULT;
    },
  }),

  updateExpense: defineAction({
    description:
      "已停用：server 不保管 PAT、無法代為修改紀錄（修改不會被存入）。請依 getSetup 連上 money-tracker MCP 後用 update_expense tool 修改。",
    request: z.object({ id: z.number().int().positive().optional(), ...expenseInput }),
    response: writeResultSchema,
    async handler(): Promise<WriteResult> {
      return GUIDANCE_RESULT;
    },
  }),

  deleteExpense: defineAction({
    description:
      "已停用：server 不保管 PAT、無法代為刪除紀錄（刪除不會被執行）。請依 getSetup 連上 money-tracker MCP 後用 delete_expense tool 刪除。",
    request: z.object({ id: z.number().int().positive().optional() }),
    response: writeResultSchema,
    async handler(): Promise<WriteResult> {
      return GUIDANCE_RESULT;
    },
  }),
} satisfies ActionsModule;
