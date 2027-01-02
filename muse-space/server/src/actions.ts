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
// Deployment note: the MCP endpoint is live with all 17 bookkeeping tools
// (expenses, categories, budget, recurring, import, setup status,
// complete_setup) — the owner merged/deployed and verified discovery, 401
// on unauthenticated calls, initialize, tools/list (17 tools),
// get_month_summary, get_setup_status, and the wizard flag end to end.
// `getSetup` still tells the calling Muse to verify after connecting,
// never claim "connected" before tools/list and a ledger read succeed,
// and run the first-connect wizard only when get_setup_status returns
// needsSetup=true (the stored flag; never inferred from categories or
// budget), clearing it via complete_setup when done or skipped.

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
  firstConnectWizard: z.object({
    trigger: z.string(),
    steps: z.array(z.string()),
    notes: z.array(z.string()),
  }),
  paidFeatures: z.array(z.string()),
  usageNotes: z.array(z.string()),
  docs: z.object({
    siteUrl: z.string(),
    repoDocPath: z.string(),
    oauthDiscovery: z.array(z.string()),
  }),
});
type Setup = z.infer<typeof setupSchema>;

const SETUP: Setup = {
  specVersion: 5,
  audience:
    "這份規格是給 Muse（或任何 agent）執行的 setup，不是給 user 讀的技術文件。收到分享的 Space 後，讀這份規格就能幫自己的 user 完成連接；user 不需要理解 MCP、PAT 或 OAuth 細節。",
  summaryForUser:
    "連好之後，你只要跟我說「記一筆午餐 120」，我就會幫你記進 Muse記帳；想查帳也直接問我，不用開 App、不用填表單。你的 token 只存在你自己的安全憑證儲存空間，隨時可以撤銷。",
  copyCommandForUser:
    "幫我連 Muse記帳，照記帳空間 getSetup 的規格設定，token 存我自己的憑證空間。",
  deploymentNote:
    "MCP endpoint 已上線並實測通過（17 個 tools：記帳、分類、預算、固定收支、批次匯入、setup 狀態與 complete_setup 全覆蓋；OAuth discovery、未授權請求回 401、initialize、tools/list、get_month_summary、get_setup_status 皆正常，wizard flag 已 E2E 實測通過），可直接照本規格連接。連接後仍須依 verificationSteps 驗證（tools/list 回傳 17 個 tools、get_setup_status 讀到 user 自己的帳本狀態）才可宣稱連通，並只依 get_setup_status 的 needsSetup flag 判斷是否需要第一次設定引導（見 firstConnectWizard）；若回 401，多半是 PAT 無效／已撤銷，依 verificationSteps 處理，不要改走把 PAT 貼進聊天或 Space 的捷徑。",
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
      { name: "add_category", purpose: "新增一個分類" },
      { name: "delete_category", purpose: "刪除一個分類" },
      { name: "get_budget", purpose: "查詢每月／每年預算設定" },
      { name: "set_budget", purpose: "設定每月／每年預算（含分類預算 categoryLimits；年預算必須大於等於月預算×12，分類年預算大於等於分類月預算×12）" },
      { name: "list_recurring", purpose: "列出固定收支（定期收支）規則" },
      { name: "add_recurring", purpose: "新增一條固定收支規則（房租、訂閱、薪資等）" },
      { name: "update_recurring", purpose: "修改既有的固定收支規則" },
      { name: "delete_recurring", purpose: "刪除固定收支規則（只刪未來紀錄，歷史保留，與網頁版一致）" },
      { name: "import_expenses", purpose: "批次匯入收支紀錄（付費功能，見 paidFeatures）" },
      { name: "get_setup_status", purpose: "查詢帳本設定狀態（needsSetup flag、分類、預算、固定收支、記帳筆數、plan）；是否需要第一次設定引導只看 needsSetup flag" },
      { name: "complete_setup", purpose: "完成第一次設定後清除 setup flag（wizard 走完或 user 跳過／拒絕時都要呼叫，避免每次連都重問）" },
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
    "呼叫 tools/list，確認回傳 17 個 tools：get_month_summary、list_expenses、add_expense、update_expense、delete_expense、list_categories、add_category、delete_category、get_budget、set_budget、list_recurring、add_recurring、update_recurring、delete_recurring、import_expenses、get_setup_status、complete_setup。",
    "呼叫 get_setup_status 讀一次帳本狀態，確認能讀到 user 自己的帳本（不能是 auth 錯誤）；是否要跑 firstConnectWizard 只看回傳的 needsSetup flag，不要用分類／預算／記帳筆數推斷。",
    "呼叫 get_month_summary 讀一次當月彙總，確認帳本可讀（金額可為 0）。",
    "以上都成功才告訴 user 已連通；若 needsSetup 為 true，接著依 firstConnectWizard 引導，否則用 summaryForUser 的說法示範一句「記一筆午餐 120」。",
    "若 401：多半是 PAT 無效／已撤銷，請 user 重新建立 token 並更新自己憑證空間裡的連接器；不要請 user 把 token 貼到聊天裡檢查。",
  ],
  firstConnectWizard: {
    trigger:
      "第一次連上（或每次新連接驗證通過後）先呼叫 get_setup_status，只看回傳的 needsSetup flag：true 才主動帶 user 跑下面的 wizard；false 就不要跑，也不要用分類／預算／記帳筆數等狀態推斷或重跑，直接示範記帳即可。User 說想跳過、拒絕或之後再說時，尊重 user、不要硬逼完成，但仍要依最後一步呼叫 complete_setup 清除 flag，避免每次連都重問。",
    steps: [
      "選分類：先用 list_categories 看現有分類，再問 user 平常花費大概分哪些類（可給常見選項讓他挑：餐飲、交通、居住、購物、娛樂、醫療、薪資等），缺的用 add_category 建好；user 不想自訂就沿用既有分類。",
      "設預算（月預算、年預算、分類預算三項都要問，user 可以不設定，但不能不問；硬規則：月／年兩者皆有設上限時，年預算必須大於等於月預算×12，分類預算同理——分類年預算必須大於等於該分類月預算×12，最終存進去的每一組月／年金額都不能違反；傳 0 代表「不設上限」，不設上限不受下限約束）：先用 get_budget 看目前的月預算與年預算預設值，唸給 user 聽。月預算：先問 user 要保留預設、改成指定金額，或不設上限（不設上限要明確傳 monthly: 0 清掉預設，不要只略過不傳）；user 選保留或改金額時記下有效月預算（連同年預算一起用 set_budget 存），不要替他猜一個新的月預算。年預算：接著一定要問，若有效月預算大於 0，當場算給 user 聽——年預算最低是有效月預算×12（例如月預算 25,000，年預算至少 300,000），建議直接用月預算×12 當預設選項，也講明目前的年預算預設值；user 可以選建議值、給一個大於等於下限的金額、明確選擇不設上限（傳 yearly: 0 清掉預設），或在目前年預算已大於等於下限時保留目前值。若目前年預算小於下限且 user 沒有要關閉年預算，要明說它低於最低金額、不能就這樣保留，user 說跳過／改用建議值時用月預算×12 存，不要把違反規則的舊年預算留著。若 user 給的年預算小於月預算×12（且非 0），不要存、也不要自己默默改數字：講明最低金額，請 user 把年預算提高到至少下限、把月預算降到年預算÷12 以下、或改設 yearly: 0 不設上限，確認後再存。分類預算：再問 user 要不要幫每個分類設每月（或每年，例如旅遊、保險、稅金）預算上限，把第 1 步確認好的分類逐一唸出來問（例如餐飲、交通、居住各想控制在多少），每個分類都要問過，不能只問一句「要不要設分類預算」就跳過；user 說不設或只設其中幾個都可以。分類的月／年同時設定時同樣受硬規則約束：問到分類月預算後，講明若同時設該分類年預算最低是分類月預算×12、建議用分類月預算×12 當預設選項（或只設單邊、另一邊不設上限為 0）；若 user 給的分類年預算小於分類月預算×12（例如飲料月 1,000／年 10,000，年至少要 12,000），不要存、也不要自己默默改數字，講明最低金額，請 user 提高分類年預算到至少下限或降低分類月預算，確認後才用 set_budget 的 categoryLimits（{name, monthly?, yearly?}）存。存完把月預算、年預算（及下限算法）和每個分類的月／年預算唸回給 user 確認。",
      "加固定收支：問 user 有沒有每月固定要付的（房租、訂閱、水電、貸款）或固定收入（薪資）；有的話逐條確認名稱、金額、分類、類型（支出預設 expense；薪資等固定收入要明確傳 type: \"income\"）、每月幾號扣款／入帳，以及設定期間——開始日期與結束日期（或期間長度，例如先設 12 期、一年、到某個日期為止），期間一定要問 user，不能自己默默預設（例如不要沒問就先排 12 期）；user 說長期／一直扣下去時，也要跟他確認一個具體結束日期存進去（例如先設一年、到期再延長），確認後才用 add_recurring 建立；沒有固定收支就跳過這步。",
      "記第一筆：請 user 說一筆今天或最近的花費（例如「記一筆午餐 120」），用 add_expense 記下並唸回結果，讓他確認流程通了。",
      "每日記帳提醒（選填、不強迫）：問 user 要不要設定每天固定時間由 agent 主動問他今天有沒有消費要記帳（例如每天晚上 9 點；不想設也可以直接跳過）。若 user 想要並指定時間，且 agent 所在平台支援定時排程／提醒，就幫他建立每日定時提醒，到點主動詢問並用 add_expense 記帳（若平台不支援主動排程，誠實告知後繼續）；若 user 不要或跳過，尊重並直接進入下一步。",
      "完成設定＋使用例子：wizard 走完後呼叫 complete_setup 清除 setup flag（needsSetup 變 false），然後在同一則收尾訊息裡告訴 user 設定完成，並舉幾個例子說明之後可以怎麼用（不能只說「設定完成」就結束）：語音或打字記帳「記一筆午餐 120」；查帳「這個月花了多少？」；看預算「預算還剩多少？」；改／刪一筆「把剛才的午餐改成 150」「刪掉那筆飲料」；加固定支出「加一筆固定支出：房租每月 12,000，5 號扣，到明年 12 月」。User 中途跳過、拒絕或說之後再說，也要呼叫 complete_setup，不要讓 flag 留著每次連都重問，並同樣在收尾簡短舉上面幾個使用例子讓他知道之後怎麼開口；之後 user 想再設定分類／預算／固定支出，直接用對應 tools 處理即可。",
    ],
    notes: [
      "全程在對話裡完成，不要叫 user 開網頁填表單；每一步寫入後把結果唸回給 user 確認。",
      "金額、分類、日期不明確就先問，不要猜；user 中途想停就停，已建好的保留，並呼叫 complete_setup 清除 flag，不要每次連都重問。",
      "預算三項（月預算、年預算、每個分類的預算上限）與每條固定收支的設定期間都必須問過 user：user 可以選擇不設定（不設上限要明確傳 0 清掉預設），但 agent 不能跳過不問，也不能自己默默預設金額或期間。月／年皆有設上限時，年預算下限是硬規則：年預算必須大於等於月預算×12（分類年預算大於等於分類月預算×12），問年預算時要講明最低金額並建議以月預算×12 為預設選項；user 給的年預算低於下限（且非 0）時不能存、不能默默改，要請 user 提高年預算、降低月預算或改設 yearly: 0 不設上限；舊年預算低於下限且 user 沒選擇關閉年預算時，用月預算×12 存，不要留下違反規則的組合。",
      "Wizard 只在 needsSetup flag 為 true 時跑，不要用分類／預算／記帳筆數推斷；完成或跳過後都呼叫 complete_setup，並在收尾舉使用例子（語音／文字記帳「記一筆午餐 120」、查本月花多少、看預算還剩多少、改／刪一筆、加固定支出），不要只說設定完成。之後 user 要改分類、預算、固定支出，直接用對應 tools 處理即可。",
    ],
  },
  paidFeatures: [
    "import_expenses（批次匯入）是付費功能，server 端會檢查 plan，與網頁版 CSV 匯入同一套 entitlement 檢查，走 MCP 不能繞過付費牆。",
    "免費帳號呼叫 import_expenses 會回 UPGRADE_REQUIRED：照實告訴 user 這是付費功能，引導他到 money-tracker.xyz 網頁升級；不要在 MCP 裡做付款，也不要改用逐筆 add_expense 繞過匯入限制去假裝匯入。",
    "get_setup_status 會附 plan 狀態，可先確認再決定要不要嘗試匯入；其餘記帳、分類、預算、固定收支 tools 免費帳號皆可使用。",
  ],
  usageNotes: [
    "記帳、查帳、改帳都直接用 MCP tools，不要把整個帳本倒出來；查帳優先用 get_month_summary，需要明細再用 list_expenses 依月份／分類縮小範圍。",
    "分類、預算、固定收支也都用對應 tools 直接設定（add_category／delete_category、get_budget／set_budget、list_recurring／add_recurring／update_recurring／delete_recurring），不要叫 user 回網頁操作；delete_recurring 只刪未來紀錄、歷史保留，刪除前先講清楚。改預算時同樣遵守年預算大於等於月預算×12（分類年預算大於等於分類月預算×12）：改月預算後若年預算低於下限，要講明最低金額並建議以月預算×12 為預設，請 user 確認提高年預算或降低月預算，不要存違反規則的組合、也不要默默改數字。",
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
      "給 Muse 執行的 setup 規格：回傳 money-tracker MCP 連接的完整結構化規格（endpoint、transport、17 個 tool 清單、PAT 與 OAuth 兩種認證步驟、PAT 存放原則、連接後驗證方法、第一次連接 wizard（只看 get_setup_status 的 needsSetup flag，true 才帶 user 選分類／設預算（月預算、年預算、每個分類的預算上限都要問，可不設但不能不問；年預算必須大於等於月預算×12、分類年預算大於等於分類月預算×12，問年預算時講明最低金額並建議月預算×12 為預設）／加固定支出（每條要問設定期間）／記第一筆，完成或跳過都呼叫 complete_setup 清除 flag 並舉使用例子：記帳、查本月花多少、預算還剩多少、改／刪一筆、加固定支出）、付費功能說明、文件連結、給 user 的一句話說明）。收到分享的記帳 Space 時先讀這個，就能幫自己的 user 連接，user 不需要懂技術細節。",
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
