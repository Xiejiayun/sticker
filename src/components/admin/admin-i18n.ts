export type AdminLang = "zh" | "en";

export interface AdminNotice {
  message: string;
  tone: "success" | "error";
}

export function resolveAdminLang(locale: string): AdminLang {
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export interface AdminOverviewData {
  users: {
    total: number;
    new24h: number;
    new7d: number;
    active24h: number;
    active7d: number;
    withPacks: number;
    withCompletedPacks: number;
  };
  sessions: {
    active: number;
    total: number;
    logins24h: number;
    logins7d: number;
  };
  packs: {
    total: number;
    completed: number;
    failed: number;
    inProgress: number;
    stuck: number;
    last24h: number;
    last7d: number;
    grid3x3: number;
    grid4x4: number;
    successRate: number | null;
    avgPerUser: number;
  };
  credits: {
    totalBalance: number;
    totalSignupBonus: number;
    totalPurchased: number;
    totalHeld: number;
    totalRefunded: number;
    netConsumed: number;
    totalAdjustments: number;
    lookbookExplores: number;
    storeAssetGenerations: number;
  };
  billing: {
    totalOrders: number;
    paidOrders: number;
    pendingOrders: number;
    failedOrders: number;
    revenueByCurrency: Array<{
      currency: string;
      amountCents: number;
      orderCount: number;
    }>;
  };
  dailyTrends: Array<{
    day: string;
    newUsers: number;
    logins: number;
    activeUsers: number;
    packsTotal: number;
    packsCompleted: number;
    packsFailed: number;
    creditsNetSpent: number;
  }>;
  topStyles: Array<{ styleId: string; count: number }>;
  topThemes: Array<{ themeId: string; count: number }>;
  topCreators: Array<{
    userId: string;
    userEmail: string;
    userName: string;
    packsTotal: number;
    packsCompleted: number;
    packsFailed: number;
    loginCount: number;
    lastLoginAt: string | null;
    lastPackAt: string | null;
    balance: number | null;
  }>;
  recentLogins: Array<{
    sessionId: string;
    userId: string;
    userEmail: string;
    userName: string;
    createdAt: string | null;
    expiresAt: string | null;
    isActive: boolean;
    ipAddress: string | null;
    userAgent: string | null;
    deviceSummary: string;
  }>;
  stuckPacks: Array<{
    id: string;
    userId: string;
    userEmail: string;
    userName: string;
    status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
    gridSize: "3x3" | "4x4";
    styleId: string;
    themeId: string;
    creditsCost: number;
    createdAt: string | null;
    updatedAt: string | null;
  }>;
  runtimeConfig: {
    adminEmail: string;
    adminCount: number;
    billingPageEnabled: boolean;
    allowlistEnabled: boolean;
    allowlistCount: number | null;
    allowlistEmails: string[];
    vipEmailsCount: number;
    vipSignupBonus: number;
    defaultSignupBonus: number;
    gridCosts: { "3x3": number; "4x4": number };
    lookExploreCost: number;
    r2Configured: boolean;
  };
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  balance: number | null;
  providers: string[];
  activeSessionsCount: number;
  totalSessionsCount: number;
  lastLoginAt: string | null;
  lastIpAddress: string | null;
  lastUserAgent: string | null;
  lastDeviceSummary: string;
  packsTotal: number;
  packsCompleted: number;
  packsFailed: number;
  lastPackAt: string | null;
  lookbookExplores: number;
  storeAssetGenerations: number;
  creditsSpent: number;
  paidOrdersCount: number;
  paidAmountCents: number;
  isAdmin: boolean;
  isVip: boolean;
  isAllowlisted: boolean;
}

export interface AdminUserDetailData {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image: string | null;
    createdAt: string;
    updatedAt: string;
    isAdmin: boolean;
    isVip: boolean;
    isAllowlisted: boolean;
  };
  pendingSignupBonus: number;
  wallet: {
    balance: number;
    updatedAt: string;
  } | null;
  accounts: Array<{
    id: string;
    providerId: string;
    accountId: string;
    createdAt: string;
  }>;
  sessions: Array<{
    id: string;
    createdAt: string;
    updatedAt: string;
    expiresAt: string;
    isActive: boolean;
    ipAddress: string | null;
    userAgent: string | null;
    deviceSummary: string;
  }>;
  ledger: Array<{
    id: string;
    delta: number;
    type: "SIGNUP_BONUS" | "PURCHASE" | "HOLD" | "REFUND" | "ADJUSTMENT";
    refId: string | null;
    note: string | null;
    createdAt: string;
  }>;
  orders: Array<{
    id: string;
    packageId: string;
    provider: string;
    externalId: string | null;
    amountCents: number;
    currency: string;
    creditsGranted: number;
    status: "PENDING" | "PAID" | "FAILED";
    createdAt: string;
    paidAt: string | null;
  }>;
  packs: Array<{
    id: string;
    status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
    gridSize: "3x3" | "4x4";
    styleId: string;
    themeId: string;
    captionMode: string;
    userPrompt: string;
    creditsCost: number;
    errorMessage: string | null;
    masterImageUrl: string | null;
    isStuck: boolean;
    createdAt: string;
    updatedAt: string;
  }>;
  currentAdminSessionId: string | null;
}

export interface AdminPackRow {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";
  gridSize: "3x3" | "4x4";
  styleId: string;
  themeId: string;
  captionMode: string;
  userPrompt: string;
  finalPrompt: string | null;
  masterImageUrl: string | null;
  creditsCost: number;
  errorMessage: string | null;
  isStuck: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminOrderRow {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  packageId: string;
  provider: string;
  externalId: string | null;
  amountCents: number;
  currency: string;
  creditsGranted: number;
  status: "PENDING" | "PAID" | "FAILED";
  createdAt: string | null;
  paidAt: string | null;
}

export interface AdminLedgerRow {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  delta: number;
  type: "SIGNUP_BONUS" | "PURCHASE" | "HOLD" | "REFUND" | "ADJUSTMENT";
  refId: string | null;
  note: string | null;
  createdAt: string | null;
}

export interface PaginationInfo {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function formatDateTime(iso: string | null | undefined, lang: AdminLang): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export function formatMoney(cents: number, currency = "usd"): string {
  const code = currency.toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${code}`;
  }
}

export const ADMIN_TEXT = {
  zh: {
    title: "管理后台",
    subtitle: "用户登录监控、使用统计与运营管理",
    signedInAs: "当前管理员",
    refresh: "刷新",
    loading: "加载中…",
    noData: "暂无数据",
    prevPage: "上一页",
    nextPage: "下一页",
    pageSummary: (page: number, totalPages: number, total: number) =>
      `第 ${page} / ${totalPages} 页 · 共 ${total} 条`,
    tabs: {
      overview: "数据概览",
      users: "用户与登录",
      packs: "贴纸包监控",
      billing: "订单与流水",
    },
    kpi: {
      totalUsers: "总用户数",
      new24h7d: (d1: number, d7: number) => `24h +${d1} · 7天 +${d7}`,
      activeUsers: "登录与活跃 (24h / 7d)",
      activeSessions: (active: number, logins24h: number, logins7d: number) =>
        `在线 ${active} · 登录 24h ${logins24h} / 7d ${logins7d}`,
      totalPacks: "表情包创建次数",
      packBreakdown: (ok: number, fail: number, stuck: number, rate: number | null) =>
        `成功 ${ok} · 失败 ${fail}${rate !== null ? ` (${rate}%)` : ""}${stuck > 0 ? ` · 卡住 ${stuck}` : ""}`,
      packActivity: (d1: number, d7: number, creators: number, avg: number) =>
        `24h ${d1} · 7d ${d7} · ${creators} 人创作 (人均 ${avg})`,
      creditsConsumed: "积分净消耗",
      creditsSub: (bal: number, look: number, assets: number) =>
        `余额 ${bal} · 造型 ${look} · 物料 ${assets}`,
      paidOrders: "已支付订单",
      ordersSub: (pending: number, failed: number) =>
        `待支付 ${pending} · 失败 ${failed}`,
    },
    overview: {
      stuckAlertTitle: "检测到长时间未完成的异常任务（超过 10 分钟）",
      stuckAlertHint: "可以一键标记失败并幂等退还用户积分。",
      dailyTrends: "近 14 天趋势（每日表情包生成量 / 登录次数 / 新用户 / 积分消耗）",
      trendLegend: "柱顶：套数 · 底部：新用户 / 登录 / 净耗积分",
      recentLogins: "最近登录记录（Top 15）",
      topCreators: "表情包创作排行（Top 10）",
      creatorPacks: (total: number, ok: number, fail: number) => `${total} 套 (✓ ${ok} / ✕ ${fail})`,
      creatorLogins: (count: number) => `登录 ${count} 次`,
      topStyles: "热门风格 Top 8",
      topThemes: "热门主题 Top 8",
      runtimeConfig: "当前线上生效配置（只读）",
      adminAccount: "唯一管理员",
      billingPage: "付费页面",
      billingPageOn: "已展示",
      billingPageOff: "已隐藏",
      allowlist: "访问白名单",
      allowlistOn: (n: number) => `已开启（${n} 个邮箱）`,
      allowlistOff: "已放开（所有 Google 账号可登录）",
      vipRule: "VIP 注册赠送",
      defaultBonus: "新账号默认赠送",
      packPricing: "生成定价",
      r2Status: "R2 存储状态",
      r2Ready: "已配置",
      r2NotReady: "未配置",
      gridSplit: "网格规格分布",
    },
    users: {
      searchPlaceholder: "搜索邮箱、昵称或用户 ID…",
      sortNewest: "按注册时间",
      sortLastLogin: "按最近登录",
      sortBalance: "按积分余额",
      sortPacks: "按贴纸包数",
      sortSpent: "按积分消耗",
      colUser: "用户",
      colLogin: "登录情况",
      colUsage: "创作次数与积分",
      colOrders: "付费",
      colAction: "操作",
      details: "详情 / 管理",
      activeSess: (n: number) => `${n} 个活跃会话`,
      noSess: "无活跃会话",
      loginTimes: (n: number) => `累计 ${n} 次登录`,
      lastLogin: "最近登录",
      lastPack: "最近创作",
      balance: "余额",
      spent: "净消耗",
      packs: "表情包",
      extras: (look: number, assets: number) => `造型 ${look} · 物料 ${assets}`,
      verified: "已验证",
      unverified: "未验证",
      notInAllowlist: "不在白名单",
    },
    drawer: {
      title: "用户详情与管理",
      close: "关闭",
      userId: "用户 ID",
      registeredAt: "注册时间",
      providers: "登录方式",
      creditBalance: "当前积分余额",
      adjustCreditsTitle: "积分调整（写入 ADJUSTMENT 流水）",
      pendingSignupBonus: (bonus: number, balance: number) =>
        `调账前将先发放 ${bonus} 积分的注册奖励，余额将变为 ${balance} 积分。`,
      modeDelta: "增减积分 (+/-)",
      modeSet: "设为目标余额",
      amountPlaceholder: "输入整数（如 100 或 -50）",
      reasonPlaceholder: "必填：调账原因（如 活动补偿 / 测试回收）",
      previewBalance: (from: number, to: number) => `预览余额：${from} → ${to}`,
      submitAdjust: "确认调账",
      sessionsTitle: "登录会话列表",
      revokeAll: "踢出其他全部会话",
      revokeOne: "踢下线",
      currentSession: "当前管理会话",
      active: "活跃",
      expired: "已过期",
      ip: "IP",
      device: "设备",
      created: "登录于",
      expires: "过期于",
      packsTitle: "近期贴纸包",
      ledgerTitle: "近期积分流水",
      ordersTitle: "近期支付订单",
      confirmRevokeAll: "确定要吊销该用户的所有其他活跃会话吗？用户需要重新登录。",
      confirmRevokeOne: "确定要吊销这条登录会话吗？",
    },
    packs: {
      searchPlaceholder: "搜索用户邮箱、Prompt、风格、主题或 Pack ID…",
      allStatus: "全部状态",
      stuckOnly: "仅看卡住 (>10m)",
      allGrids: "全部网格",
      colPack: "贴纸包 / 预览",
      colUser: "用户",
      colStatus: "状态",
      colCost: "积分",
      colTime: "时间",
      colActions: "管理操作",
      failAndRefund: "标为失败并退积分",
      deletePack: "删除并清理 R2",
      inspect: "查看详情",
      stuckBadge: "已卡住",
      promptLabel: "用户输入 Prompt",
      finalPromptLabel: "最终生成 Prompt",
      errorLabel: "错误信息",
      confirmFailTitle: "确认标记失败并退还积分？",
      failReasonPlaceholder: "失败/退款备注（可选）",
      confirmDelete: "确定要删除该贴纸包并清理其云端 R2 图片吗？此操作不可撤销。",
    },
    billing: {
      ordersTab: "支付订单",
      ledgerTab: "积分流水",
      searchPlaceholder: "搜索邮箱、套餐 ID、外部单号、备注或 Ref ID…",
      allStatus: "全部状态",
      allTypes: "全部类型",
      colTime: "时间",
      colUser: "用户",
      colDetail: "套餐 / 外部单号",
      colAmount: "金额 / 积分",
      colStatus: "状态",
      colType: "类型",
      colDelta: "变动",
      colNote: "备注 / Ref ID",
    },
    messages: {
      adjustSuccess: (oldB: number, newB: number) => `调账成功：余额 ${oldB} → ${newB}`,
      adjustNoChange: (balance: number) => `本次未追加调账，当前余额为 ${balance}。再次调账前请核对积分流水。`,
      adjustUnconfirmed: "未能确认调账结果。请在当前表单中保持内容不变重试，以免重复调账。",
      adjustBalanceChanged: "余额已变化，本次未调账。请核对更新后的预览，再确认调账。",
      revokeSuccess: (count: number) => `已吊销 ${count} 条会话`,
      failRefundSuccess: (balance: number) => `已标记为失败并退还积分，用户当前余额 ${balance}`,
      refundConflict: "本次请求未退还积分。请核对作品状态和积分流水。",
      refundUnconfirmed: "未能确认退款结果。请先核对作品状态和积分流水。",
      deleteSuccess: "贴纸包及云端图片已清理",
      requestFailed: "操作失败，请稍后重试",
    },
  },
  en: {
    title: "Admin Console",
    subtitle: "User logins, usage analytics, and operational controls",
    signedInAs: "Admin",
    refresh: "Refresh",
    loading: "Loading…",
    noData: "No records found",
    prevPage: "Prev",
    nextPage: "Next",
    pageSummary: (page: number, totalPages: number, total: number) =>
      `Page ${page} / ${totalPages} · ${total} total`,
    tabs: {
      overview: "Overview",
      users: "Users & Logins",
      packs: "Sticker Packs",
      billing: "Orders & Ledger",
    },
    kpi: {
      totalUsers: "Total Users",
      new24h7d: (d1: number, d7: number) => `24h +${d1} · 7d +${d7}`,
      activeUsers: "Logins & Active (24h / 7d)",
      activeSessions: (active: number, logins24h: number, logins7d: number) =>
        `${active} active · logins 24h ${logins24h} / 7d ${logins7d}`,
      totalPacks: "Sticker Packs Created",
      packBreakdown: (ok: number, fail: number, stuck: number, rate: number | null) =>
        `${ok} done · ${fail} failed${rate !== null ? ` (${rate}%)` : ""}${stuck > 0 ? ` · ${stuck} stuck` : ""}`,
      packActivity: (d1: number, d7: number, creators: number, avg: number) =>
        `24h ${d1} · 7d ${d7} · ${creators} creators (avg ${avg})`,
      creditsConsumed: "Net Credits Spent",
      creditsSub: (bal: number, look: number, assets: number) =>
        `Wallet ${bal} · Looks ${look} · Assets ${assets}`,
      paidOrders: "Paid Orders",
      ordersSub: (pending: number, failed: number) =>
        `${pending} pending · ${failed} failed`,
    },
    overview: {
      stuckAlertTitle: "Stuck generation jobs detected (> 10 minutes)",
      stuckAlertHint: "Mark failed and refund credits idempotently with one click.",
      dailyTrends: "Last 14 Days (Packs / Logins / New Users / Net Credits)",
      trendLegend: "Top: packs · Bottom: new users / logins / net credits",
      recentLogins: "Recent Logins (Latest 15)",
      topCreators: "Top Pack Creators (Top 10)",
      creatorPacks: (total: number, ok: number, fail: number) => `${total} packs (✓ ${ok} / ✕ ${fail})`,
      creatorLogins: (count: number) => `${count} logins`,
      topStyles: "Top 8 Styles",
      topThemes: "Top 8 Themes",
      runtimeConfig: "Active Runtime Config (Read-Only)",
      adminAccount: "Single Admin",
      billingPage: "Billing Page",
      billingPageOn: "Visible",
      billingPageOff: "Hidden",
      allowlist: "Access Allowlist",
      allowlistOn: (n: number) => `Enabled (${n} emails)`,
      allowlistOff: "Open (all Google accounts)",
      vipRule: "VIP Signup Bonus",
      defaultBonus: "Default Signup Bonus",
      packPricing: "Credit Pricing",
      r2Status: "R2 Storage",
      r2Ready: "Configured",
      r2NotReady: "Not configured",
      gridSplit: "Grid Distribution",
    },
    users: {
      searchPlaceholder: "Search email, name, or user ID…",
      sortNewest: "Newest",
      sortLastLogin: "Last Login",
      sortBalance: "Credit Balance",
      sortPacks: "Pack Count",
      sortSpent: "Credits Spent",
      colUser: "User",
      colLogin: "Login & Session Info",
      colUsage: "Packs & Credits",
      colOrders: "Billing",
      colAction: "Action",
      details: "Inspect",
      activeSess: (n: number) => `${n} active`,
      noSess: "No active session",
      loginTimes: (n: number) => `${n} total logins`,
      lastLogin: "Last login",
      lastPack: "Last pack",
      balance: "Balance",
      spent: "Spent",
      packs: "Packs",
      extras: (look: number, assets: number) => `Looks ${look} · Assets ${assets}`,
      verified: "Verified",
      unverified: "Unverified",
      notInAllowlist: "Not allowlisted",
    },
    drawer: {
      title: "User Details & Controls",
      close: "Close",
      userId: "User ID",
      registeredAt: "Registered",
      providers: "Providers",
      creditBalance: "Credit Balance",
      adjustCreditsTitle: "Adjust Credits (logged as ADJUSTMENT)",
      pendingSignupBonus: (bonus: number, balance: number) =>
        `The ${bonus}-credit sign-up bonus will bring the balance to ${balance} before this adjustment.`,
      modeDelta: "Delta (+/-)",
      modeSet: "Set Target",
      amountPlaceholder: "Integer (e.g. 100 or -50)",
      reasonPlaceholder: "Required reason (e.g. Support grant)",
      previewBalance: (from: number, to: number) => `Preview: ${from} → ${to}`,
      submitAdjust: "Apply Adjustment",
      sessionsTitle: "Login Sessions",
      revokeAll: "Revoke All Other Sessions",
      revokeOne: "Revoke",
      currentSession: "Current Admin Session",
      active: "Active",
      expired: "Expired",
      ip: "IP",
      device: "Device",
      created: "Signed in",
      expires: "Expires",
      packsTitle: "Recent Sticker Packs",
      ledgerTitle: "Recent Credit Ledger",
      ordersTitle: "Recent Payment Orders",
      confirmRevokeAll: "Revoke all other active sessions for this user? They will need to sign in again.",
      confirmRevokeOne: "Revoke this session?",
    },
    packs: {
      searchPlaceholder: "Search email, prompt, style, theme, or pack UUID…",
      allStatus: "All Statuses",
      stuckOnly: "Stuck (>10m)",
      allGrids: "All Grids",
      colPack: "Pack / Preview",
      colUser: "User",
      colStatus: "Status",
      colCost: "Cost",
      colTime: "Timestamps",
      colActions: "Actions",
      failAndRefund: "Fail & Refund",
      deletePack: "Delete & Clean R2",
      inspect: "Details",
      stuckBadge: "STUCK",
      promptLabel: "User Prompt",
      finalPromptLabel: "Final Prompt",
      errorLabel: "Error Message",
      confirmFailTitle: "Mark pack FAILED and refund credits?",
      failReasonPlaceholder: "Failure / refund note (optional)",
      confirmDelete: "Delete this sticker pack and clean up its cloud R2 images? This cannot be undone.",
    },
    billing: {
      ordersTab: "Payment Orders",
      ledgerTab: "Credit Ledger",
      searchPlaceholder: "Search email, package, external ID, note, or ref ID…",
      allStatus: "All Statuses",
      allTypes: "All Types",
      colTime: "Time",
      colUser: "User",
      colDetail: "Package / External ID",
      colAmount: "Amount / Credits",
      colStatus: "Status",
      colType: "Type",
      colDelta: "Delta",
      colNote: "Note / Ref ID",
    },
    messages: {
      adjustSuccess: (oldB: number, newB: number) => `Adjusted credits: ${oldB} → ${newB}`,
      adjustNoChange: (balance: number) => `No additional adjustment applied. Current balance is ${balance}. Check the ledger before adjusting again.`,
      adjustUnconfirmed: "Adjustment unconfirmed. Retry in this form without changing the details to avoid applying it twice.",
      adjustBalanceChanged: "The balance changed. No adjustment was applied. Review the updated preview before submitting again.",
      revokeSuccess: (count: number) => `Revoked ${count} session(s)`,
      failRefundSuccess: (balance: number) => `Marked failed & refunded. User balance: ${balance}`,
      refundConflict: "No credits were refunded by this request. Check the pack status and credit ledger.",
      refundUnconfirmed: "Refund unconfirmed. Check the pack status and credit ledger before trying again.",
      deleteSuccess: "Pack and R2 objects deleted",
      requestFailed: "Action failed, please try again",
    },
  },
} as const;
