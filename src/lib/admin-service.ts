import { and, desc, eq, ne, sql } from "drizzle-orm";
import {
  getDb,
  user,
  session,
  account,
  creditWallets,
  creditLedger,
  paymentOrders,
  stickerPacks,
  type CreditLedgerType,
  type GridSize,
  type PaymentOrderStatus,
  type StickerPackStatus,
} from "@/db";
import {
  getAccessAllowlist,
  getAdminEmail,
  getAdminEmails,
  getSignupBonusCreditsForEmail,
  getVipCreditEmails,
  getVipSignupBonusCredits,
  isAccessAllowlistEnabled,
  isAdminEmail,
  isEmailAllowed,
  isVipCreditEmail,
} from "@/lib/access-control";
import {
  getGridCreditCost,
  getLookExploreCreditCost,
  getSignupBonusCredits,
  isBillingPageEnabled,
} from "@/config/pricing";
import { adjustUserCredits, failPackAndRefundCredits, signupBonusClaimedSql } from "@/lib/credits";
import {
  deletePackStoreAssets,
  deletePackThumb,
  deleteR2Object,
  getObjectReadUrl,
  isOwnedReferenceUrl,
  isR2Configured,
} from "@/lib/r2";
import { packErrorMessage } from "@/lib/pack-errors";
import { UUID_RE } from "@/lib/pack-request-id";

export const STUCK_PACK_MINUTES = 10;

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

export function parseUserAgentSummary(ua: string | null | undefined): string {
  if (!ua) return "—";
  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";
  else if (/curl\//i.test(ua)) browser = "curl";

  let os = "";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Windows NT/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  return os ? `${browser} · ${os}` : browser;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

function clampPage(raw: number, fallback = 1): number {
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : fallback;
}

function clampPageSize(raw: number, fallback = 20, max = 50): number {
  if (!Number.isFinite(raw) || raw < 1) return fallback;
  return Math.min(Math.floor(raw), max);
}

async function safeReadUrl(keyOrUrl: string | null | undefined): Promise<string | null> {
  if (!keyOrUrl) return null;
  try {
    return await getObjectReadUrl(keyOrUrl);
  } catch {
    return null;
  }
}

// ============================================================================
// 1. Overview Metrics
// ============================================================================

export async function getAdminOverview() {
  const db = getDb();

  const [
    userStatsRes,
    sessionStatsRes,
    packStatsRes,
    creditStatsRes,
    orderStatsRes,
    revenueRes,
    dailyTrendRes,
    topStylesRes,
    topThemesRes,
    topCreatorsRes,
    recentLoginsRes,
    stuckPacksRes,
  ] = await Promise.all([
    db.execute<{
      total_users: number;
      new_users_24h: number;
      new_users_7d: number;
    }>(sql`
      select
        count(*)::int as total_users,
        count(*) filter (where created_at >= now() - interval '24 hours')::int as new_users_24h,
        count(*) filter (where created_at >= now() - interval '7 days')::int as new_users_7d
      from ${user}
    `),
    db.execute<{
      active_sessions: number;
      total_sessions: number;
      logins_24h: number;
      logins_7d: number;
      active_users_24h: number;
      active_users_7d: number;
    }>(sql`
      select
        count(*) filter (where expires_at > now())::int as active_sessions,
        count(*)::int as total_sessions,
        count(*) filter (where created_at >= now() - interval '24 hours')::int as logins_24h,
        count(*) filter (where created_at >= now() - interval '7 days')::int as logins_7d,
        count(distinct user_id) filter (where greatest(created_at, updated_at) >= now() - interval '24 hours')::int as active_users_24h,
        count(distinct user_id) filter (where greatest(created_at, updated_at) >= now() - interval '7 days')::int as active_users_7d
      from ${session}
    `),
    db.execute<{
      total_packs: number;
      completed_packs: number;
      failed_packs: number;
      in_progress_packs: number;
      stuck_packs: number;
      packs_24h: number;
      packs_7d: number;
      grid_3x3: number;
      grid_4x4: number;
      users_with_packs: number;
      users_with_completed_packs: number;
    }>(sql`
      select
        count(*)::int as total_packs,
        count(*) filter (where status = 'COMPLETED')::int as completed_packs,
        count(*) filter (where status = 'FAILED')::int as failed_packs,
        count(*) filter (where status in ('PENDING', 'PROCESSING'))::int as in_progress_packs,
        count(*) filter (
          where status in ('PENDING', 'PROCESSING')
            and updated_at < now() - interval '10 minutes'
        )::int as stuck_packs,
        count(*) filter (where created_at >= now() - interval '24 hours')::int as packs_24h,
        count(*) filter (where created_at >= now() - interval '7 days')::int as packs_7d,
        count(*) filter (where grid_size = '3x3')::int as grid_3x3,
        count(*) filter (where grid_size = '4x4')::int as grid_4x4,
        count(distinct user_id)::int as users_with_packs,
        count(distinct user_id) filter (where status = 'COMPLETED')::int as users_with_completed_packs
      from ${stickerPacks}
    `),
    db.execute<{
      total_balance: number;
      total_signup_bonus: number;
      total_purchased: number;
      total_held: number;
      total_refunded: number;
      total_adjustments: number;
      lookbook_explores: number;
      store_asset_generations: number;
    }>(sql`
      select
        coalesce((select sum(balance)::int from ${creditWallets}), 0)::int as total_balance,
        coalesce(sum(delta) filter (where type = 'SIGNUP_BONUS'), 0)::int as total_signup_bonus,
        coalesce(sum(delta) filter (where type = 'PURCHASE'), 0)::int as total_purchased,
        coalesce(abs(sum(delta) filter (where type = 'HOLD')), 0)::int as total_held,
        coalesce(sum(delta) filter (where type = 'REFUND'), 0)::int as total_refunded,
        coalesce(sum(delta) filter (where type = 'ADJUSTMENT'), 0)::int as total_adjustments,
        count(*) filter (where type = 'HOLD' and ref_id like 'look:%')::int as lookbook_explores,
        count(*) filter (where type = 'HOLD' and ref_id like '%:asset:%')::int as store_asset_generations
      from ${creditLedger}
    `),
    db.execute<{
      total_orders: number;
      paid_orders: number;
      pending_orders: number;
      failed_orders: number;
    }>(sql`
      select
        count(*)::int as total_orders,
        count(*) filter (where status = 'PAID')::int as paid_orders,
        count(*) filter (where status = 'PENDING')::int as pending_orders,
        count(*) filter (where status = 'FAILED')::int as failed_orders
      from ${paymentOrders}
    `),
    db.execute<{
      currency: string;
      amount_cents: number;
      order_count: number;
    }>(sql`
      select
        lower(currency) as currency,
        coalesce(sum(amount_cents), 0)::int as amount_cents,
        count(*)::int as order_count
      from ${paymentOrders}
      where status = 'PAID'
      group by lower(currency)
      order by amount_cents desc
    `),
    db.execute<{
      day: string;
      new_users: number;
      logins: number;
      active_users: number;
      packs_total: number;
      packs_completed: number;
      packs_failed: number;
      credits_net_spent: number;
    }>(sql`
      with days as (
        select generate_series(
          date_trunc('day', now() - interval '13 days'),
          date_trunc('day', now()),
          interval '1 day'
        ) as day_start
      ),
      u as (
        select date_trunc('day', created_at) as d, count(*)::int as cnt
        from ${user}
        where created_at >= date_trunc('day', now() - interval '13 days')
        group by 1
      ),
      s as (
        select
          date_trunc('day', created_at) as d,
          count(*)::int as logins,
          count(distinct user_id)::int as active_users
        from ${session}
        where created_at >= date_trunc('day', now() - interval '13 days')
        group by 1
      ),
      p as (
        select
          date_trunc('day', created_at) as d,
          count(*)::int as total,
          count(*) filter (where status = 'COMPLETED')::int as completed,
          count(*) filter (where status = 'FAILED')::int as failed
        from ${stickerPacks}
        where created_at >= date_trunc('day', now() - interval '13 days')
        group by 1
      ),
      l as (
        select
          date_trunc('day', created_at) as d,
          coalesce(abs(sum(delta) filter (where type = 'HOLD')), 0)::int
            - coalesce(sum(delta) filter (where type = 'REFUND'), 0)::int as net_spent
        from ${creditLedger}
        where created_at >= date_trunc('day', now() - interval '13 days')
          and type in ('HOLD', 'REFUND')
        group by 1
      )
      select
        to_char(days.day_start, 'YYYY-MM-DD') as day,
        coalesce(u.cnt, 0)::int as new_users,
        coalesce(s.logins, 0)::int as logins,
        coalesce(s.active_users, 0)::int as active_users,
        coalesce(p.total, 0)::int as packs_total,
        coalesce(p.completed, 0)::int as packs_completed,
        coalesce(p.failed, 0)::int as packs_failed,
        greatest(coalesce(l.net_spent, 0), 0)::int as credits_net_spent
      from days
      left join u on u.d = days.day_start
      left join s on s.d = days.day_start
      left join p on p.d = days.day_start
      left join l on l.d = days.day_start
      order by days.day_start asc
    `),
    db.execute<{ style_id: string; count: number }>(sql`
      select style_id, count(*)::int as count
      from ${stickerPacks}
      group by style_id
      order by count desc, style_id asc
      limit 8
    `),
    db.execute<{ theme_id: string; count: number }>(sql`
      select theme_id, count(*)::int as count
      from ${stickerPacks}
      group by theme_id
      order by count desc, theme_id asc
      limit 8
    `),
    db.execute<{
      user_id: string;
      user_email: string;
      user_name: string;
      packs_total: number;
      packs_completed: number;
      packs_failed: number;
      login_count: number;
      last_login_at: Date | string | null;
      last_pack_at: Date | string | null;
      balance: number | null;
    }>(sql`
      with pack_agg as (
        select
          user_id,
          count(*)::int as packs_total,
          count(*) filter (where status = 'COMPLETED')::int as packs_completed,
          count(*) filter (where status = 'FAILED')::int as packs_failed,
          max(created_at) as last_pack_at
        from ${stickerPacks}
        group by user_id
      ),
      sess_agg as (
        select
          user_id,
          count(*)::int as login_count,
          max(created_at) as last_login_at
        from ${session}
        group by user_id
      )
      select
        u.id as user_id,
        u.email as user_email,
        u.name as user_name,
        pa.packs_total,
        pa.packs_completed,
        pa.packs_failed,
        coalesce(sa.login_count, 0)::int as login_count,
        sa.last_login_at,
        pa.last_pack_at,
        cw.balance
      from pack_agg pa
      join ${user} u on u.id = pa.user_id
      left join sess_agg sa on sa.user_id = u.id
      left join ${creditWallets} cw on cw.user_id = u.id
      order by pa.packs_total desc, pa.packs_completed desc, pa.last_pack_at desc
      limit 10
    `),
    db.execute<{
      session_id: string;
      user_id: string;
      user_email: string;
      user_name: string;
      created_at: Date | string;
      expires_at: Date | string;
      ip_address: string | null;
      user_agent: string | null;
    }>(sql`
      select
        s.id as session_id,
        s.user_id,
        u.email as user_email,
        u.name as user_name,
        s.created_at,
        s.expires_at,
        s.ip_address,
        s.user_agent
      from ${session} s
      join ${user} u on u.id = s.user_id
      order by s.created_at desc
      limit 15
    `),
    db.execute<{
      id: string;
      user_id: string;
      user_email: string;
      user_name: string;
      status: StickerPackStatus;
      grid_size: GridSize;
      style_id: string;
      theme_id: string;
      credits_cost: number;
      created_at: Date | string;
      updated_at: Date | string;
    }>(sql`
      select
        sp.id,
        sp.user_id,
        u.email as user_email,
        u.name as user_name,
        sp.status,
        sp.grid_size,
        sp.style_id,
        sp.theme_id,
        sp.credits_cost,
        sp.created_at,
        sp.updated_at
      from ${stickerPacks} sp
      join ${user} u on u.id = sp.user_id
      where sp.status in ('PENDING', 'PROCESSING')
        and sp.updated_at < now() - interval '10 minutes'
      order by sp.updated_at asc
      limit 20
    `),
  ]);

  const uRow = userStatsRes.rows[0];
  const sRow = sessionStatsRes.rows[0];
  const pRow = packStatsRes.rows[0];
  const cRow = creditStatsRes.rows[0];
  const oRow = orderStatsRes.rows[0];

  const totalHeld = Number(cRow?.total_held ?? 0);
  const totalRefunded = Number(cRow?.total_refunded ?? 0);
  const allowlist = getAccessAllowlist();
  const vipEmails = getVipCreditEmails();
  const nowMs = Date.now();
  const totalUsers = Number(uRow?.total_users ?? 0);
  const totalPacks = Number(pRow?.total_packs ?? 0);
  const completedPacks = Number(pRow?.completed_packs ?? 0);
  const failedPacks = Number(pRow?.failed_packs ?? 0);
  const finishedPacks = completedPacks + failedPacks;

  return {
    users: {
      total: totalUsers,
      new24h: Number(uRow?.new_users_24h ?? 0),
      new7d: Number(uRow?.new_users_7d ?? 0),
      active24h: Number(sRow?.active_users_24h ?? 0),
      active7d: Number(sRow?.active_users_7d ?? 0),
      withPacks: Number(pRow?.users_with_packs ?? 0),
      withCompletedPacks: Number(pRow?.users_with_completed_packs ?? 0),
    },
    sessions: {
      active: Number(sRow?.active_sessions ?? 0),
      total: Number(sRow?.total_sessions ?? 0),
      logins24h: Number(sRow?.logins_24h ?? 0),
      logins7d: Number(sRow?.logins_7d ?? 0),
    },
    packs: {
      total: totalPacks,
      completed: completedPacks,
      failed: failedPacks,
      inProgress: Number(pRow?.in_progress_packs ?? 0),
      stuck: Number(pRow?.stuck_packs ?? 0),
      last24h: Number(pRow?.packs_24h ?? 0),
      last7d: Number(pRow?.packs_7d ?? 0),
      grid3x3: Number(pRow?.grid_3x3 ?? 0),
      grid4x4: Number(pRow?.grid_4x4 ?? 0),
      successRate: finishedPacks > 0 ? Math.round((completedPacks / finishedPacks) * 100) : null,
      avgPerUser: totalUsers > 0 ? Number((totalPacks / totalUsers).toFixed(2)) : 0,
    },
    credits: {
      totalBalance: Number(cRow?.total_balance ?? 0),
      totalSignupBonus: Number(cRow?.total_signup_bonus ?? 0),
      totalPurchased: Number(cRow?.total_purchased ?? 0),
      totalHeld,
      totalRefunded,
      netConsumed: Math.max(totalHeld - totalRefunded, 0),
      totalAdjustments: Number(cRow?.total_adjustments ?? 0),
      lookbookExplores: Number(cRow?.lookbook_explores ?? 0),
      storeAssetGenerations: Number(cRow?.store_asset_generations ?? 0),
    },
    billing: {
      totalOrders: Number(oRow?.total_orders ?? 0),
      paidOrders: Number(oRow?.paid_orders ?? 0),
      pendingOrders: Number(oRow?.pending_orders ?? 0),
      failedOrders: Number(oRow?.failed_orders ?? 0),
      revenueByCurrency: revenueRes.rows.map((r) => ({
        currency: r.currency,
        amountCents: Number(r.amount_cents),
        orderCount: Number(r.order_count),
      })),
    },
    dailyTrends: dailyTrendRes.rows.map((r) => ({
      day: r.day,
      newUsers: Number(r.new_users),
      logins: Number(r.logins),
      activeUsers: Number(r.active_users),
      packsTotal: Number(r.packs_total),
      packsCompleted: Number(r.packs_completed),
      packsFailed: Number(r.packs_failed),
      creditsNetSpent: Number(r.credits_net_spent),
    })),
    topStyles: topStylesRes.rows.map((r) => ({
      styleId: r.style_id,
      count: Number(r.count),
    })),
    topThemes: topThemesRes.rows.map((r) => ({
      themeId: r.theme_id,
      count: Number(r.count),
    })),
    topCreators: topCreatorsRes.rows.map((r) => ({
      userId: r.user_id,
      userEmail: r.user_email,
      userName: r.user_name,
      packsTotal: Number(r.packs_total),
      packsCompleted: Number(r.packs_completed),
      packsFailed: Number(r.packs_failed),
      loginCount: Number(r.login_count),
      lastLoginAt: toIso(r.last_login_at),
      lastPackAt: toIso(r.last_pack_at),
      balance: r.balance === null ? null : Number(r.balance),
    })),
    recentLogins: recentLoginsRes.rows.map((r) => {
      const expiresAtIso = toIso(r.expires_at);
      const expiresMs = expiresAtIso ? new Date(expiresAtIso).getTime() : 0;
      return {
        sessionId: r.session_id,
        userId: r.user_id,
        userEmail: r.user_email,
        userName: r.user_name,
        createdAt: toIso(r.created_at),
        expiresAt: expiresAtIso,
        isActive: expiresMs > nowMs,
        ipAddress: r.ip_address,
        userAgent: r.user_agent,
        deviceSummary: parseUserAgentSummary(r.user_agent),
      };
    }),
    stuckPacks: stuckPacksRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userEmail: r.user_email,
      userName: r.user_name,
      status: r.status,
      gridSize: r.grid_size,
      styleId: r.style_id,
      themeId: r.theme_id,
      creditsCost: Number(r.credits_cost),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    })),
    runtimeConfig: {
      adminEmail: getAdminEmail(),
      adminCount: getAdminEmails().size,
      billingPageEnabled: isBillingPageEnabled(),
      allowlistEnabled: isAccessAllowlistEnabled(),
      allowlistCount: allowlist ? allowlist.size : null,
      allowlistEmails: allowlist ? Array.from(allowlist) : [],
      vipEmailsCount: vipEmails.size,
      vipSignupBonus: getVipSignupBonusCredits(),
      defaultSignupBonus: getSignupBonusCredits(),
      gridCosts: {
        "3x3": getGridCreditCost("3x3"),
        "4x4": getGridCreditCost("4x4"),
      },
      lookExploreCost: getLookExploreCreditCost(),
      r2Configured: isR2Configured(),
    },
  };
}

// ============================================================================
// 2. Users & Sessions
// ============================================================================

export type AdminUserSort = "newest" | "lastLogin" | "balance" | "packs" | "spent";

export async function listAdminUsers(params: {
  search?: string;
  sort?: AdminUserSort;
  page?: number;
  pageSize?: number;
}) {
  const db = getDb();
  const page = clampPage(params.page ?? 1);
  const pageSize = clampPageSize(params.pageSize ?? 20, 20, 50);
  const offset = (page - 1) * pageSize;
  const search = params.search?.trim() ?? "";
  const searchPattern = search ? `%${escapeLikePattern(search)}%` : null;

  const whereClause = searchPattern
    ? sql`where (u.email ilike ${searchPattern} escape '\\' or u.name ilike ${searchPattern} escape '\\' or u.id = ${search})`
    : sql``;

  const orderClause = (() => {
    const newestFirst = sql`u.created_at desc, u.id desc`;
    switch (params.sort) {
      case "lastLogin":
        return sql`last_login_at desc nulls last, ${newestFirst}`;
      case "balance":
        return sql`coalesce(cw.balance, 0) desc, ${newestFirst}`;
      case "packs":
        return sql`packs_total desc, ${newestFirst}`;
      case "spent":
        return sql`credits_spent desc, ${newestFirst}`;
      default:
        return newestFirst;
    }
  })();

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from ${user} u
      ${whereClause}
    `),
    db.execute<{
      id: string;
      name: string;
      email: string;
      email_verified: boolean;
      image: string | null;
      created_at: Date | string;
      updated_at: Date | string;
      balance: number | null;
      providers: string[] | null;
      active_sessions_count: number;
      total_sessions_count: number;
      last_login_at: Date | string | null;
      last_ip_address: string | null;
      last_user_agent: string | null;
      packs_total: number;
      packs_completed: number;
      packs_failed: number;
      last_pack_at: Date | string | null;
      lookbook_explores: number;
      store_asset_generations: number;
      credits_spent: number;
      paid_orders_count: number;
      paid_amount_cents: number;
    }>(sql`
      with latest_session as (
        select distinct on (user_id)
          user_id,
          created_at as last_login_at,
          ip_address as last_ip_address,
          user_agent as last_user_agent
        from ${session}
        order by user_id, created_at desc
      ),
      session_counts as (
        select
          user_id,
          count(*)::int as total_sessions_count,
          count(*) filter (where expires_at > now())::int as active_sessions_count
        from ${session}
        group by user_id
      ),
      user_providers as (
        select
          user_id,
          array_agg(distinct provider_id order by provider_id) as providers
        from ${account}
        group by user_id
      ),
      pack_stats as (
        select
          user_id,
          count(*)::int as packs_total,
          count(*) filter (where status = 'COMPLETED')::int as packs_completed,
          count(*) filter (where status = 'FAILED')::int as packs_failed,
          max(created_at) as last_pack_at
        from ${stickerPacks}
        group by user_id
      ),
      ledger_stats as (
        select
          user_id,
          greatest(
            coalesce(abs(sum(delta) filter (where type = 'HOLD')), 0)::int
              - coalesce(sum(delta) filter (where type = 'REFUND'), 0)::int,
            0
          )::int as credits_spent,
          count(*) filter (where type = 'HOLD' and ref_id like 'look:%')::int as lookbook_explores,
          count(*) filter (where type = 'HOLD' and ref_id like '%:asset:%')::int as store_asset_generations
        from ${creditLedger}
        where type in ('HOLD', 'REFUND')
        group by user_id
      ),
      order_stats as (
        select
          user_id,
          count(*) filter (where status = 'PAID')::int as paid_orders_count,
          coalesce(sum(amount_cents) filter (where status = 'PAID'), 0)::int as paid_amount_cents
        from ${paymentOrders}
        group by user_id
      )
      select
        u.id,
        u.name,
        u.email,
        u.email_verified,
        u.image,
        u.created_at,
        u.updated_at,
        cw.balance,
        up.providers,
        coalesce(sc.active_sessions_count, 0)::int as active_sessions_count,
        coalesce(sc.total_sessions_count, 0)::int as total_sessions_count,
        ls.last_login_at,
        ls.last_ip_address,
        ls.last_user_agent,
        coalesce(ps.packs_total, 0)::int as packs_total,
        coalesce(ps.packs_completed, 0)::int as packs_completed,
        coalesce(ps.packs_failed, 0)::int as packs_failed,
        ps.last_pack_at,
        coalesce(lgs.lookbook_explores, 0)::int as lookbook_explores,
        coalesce(lgs.store_asset_generations, 0)::int as store_asset_generations,
        coalesce(lgs.credits_spent, 0)::int as credits_spent,
        coalesce(os.paid_orders_count, 0)::int as paid_orders_count,
        coalesce(os.paid_amount_cents, 0)::int as paid_amount_cents
      from ${user} u
      left join ${creditWallets} cw on cw.user_id = u.id
      left join latest_session ls on ls.user_id = u.id
      left join session_counts sc on sc.user_id = u.id
      left join user_providers up on up.user_id = u.id
      left join pack_stats ps on ps.user_id = u.id
      left join ledger_stats lgs on lgs.user_id = u.id
      left join order_stats os on os.user_id = u.id
      ${whereClause}
      order by ${orderClause}
      limit ${pageSize}
      offset ${offset}
    `),
  ]);

  const total = Number(countRes.rows[0]?.total ?? 0);

  return {
    users: rowsRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      emailVerified: Boolean(r.email_verified),
      image: r.image,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      balance: r.balance === null ? null : Number(r.balance),
      providers: Array.isArray(r.providers) ? r.providers : [],
      activeSessionsCount: Number(r.active_sessions_count),
      totalSessionsCount: Number(r.total_sessions_count),
      lastLoginAt: toIso(r.last_login_at),
      lastIpAddress: r.last_ip_address,
      lastUserAgent: r.last_user_agent,
      lastDeviceSummary: parseUserAgentSummary(r.last_user_agent),
      packsTotal: Number(r.packs_total),
      packsCompleted: Number(r.packs_completed),
      packsFailed: Number(r.packs_failed),
      lastPackAt: toIso(r.last_pack_at),
      lookbookExplores: Number(r.lookbook_explores),
      storeAssetGenerations: Number(r.store_asset_generations),
      creditsSpent: Number(r.credits_spent),
      paidOrdersCount: Number(r.paid_orders_count),
      paidAmountCents: Number(r.paid_amount_cents),
      isAdmin: isAdminEmail(r.email),
      isVip: isVipCreditEmail(r.email),
      isAllowlisted: isEmailAllowed(r.email),
    })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

export async function getAdminUserDetail(userId: string) {
  const db = getDb();
  const userRows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      image: user.image,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);

  const u = userRows[0];
  if (!u) return null;

  const [walletRows, accountRows, sessionRows, ledgerRows, orderRows, packRows] =
    await Promise.all([
      db
        .select({
          balance: creditWallets.balance,
          claimed: signupBonusClaimedSql,
          updatedAt: creditWallets.updatedAt,
        })
        .from(creditWallets)
        .where(eq(creditWallets.userId, userId))
        .limit(1),
      // Explicitly omit accessToken, refreshToken, idToken, password.
      db
        .select({
          id: account.id,
          providerId: account.providerId,
          accountId: account.accountId,
          createdAt: account.createdAt,
        })
        .from(account)
        .where(eq(account.userId, userId))
        .orderBy(desc(account.createdAt)),
      // Explicitly omit session.token.
      db
        .select({
          id: session.id,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          expiresAt: session.expiresAt,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
        })
        .from(session)
        .where(eq(session.userId, userId))
        .orderBy(desc(session.createdAt))
        .limit(50),
      db
        .select()
        .from(creditLedger)
        .where(eq(creditLedger.userId, userId))
        .orderBy(desc(creditLedger.createdAt))
        .limit(50),
      db
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.userId, userId))
        .orderBy(desc(paymentOrders.createdAt))
        .limit(30),
      db
        .select({
          id: stickerPacks.id,
          status: stickerPacks.status,
          gridSize: stickerPacks.gridSize,
          styleId: stickerPacks.styleId,
          themeId: stickerPacks.themeId,
          captionMode: stickerPacks.captionMode,
          userPrompt: stickerPacks.userPrompt,
          creditsCost: stickerPacks.creditsCost,
          errorMessage: stickerPacks.errorMessage,
          masterImageUrl: stickerPacks.masterImageUrl,
          createdAt: stickerPacks.createdAt,
          updatedAt: stickerPacks.updatedAt,
        })
        .from(stickerPacks)
        .where(eq(stickerPacks.userId, userId))
        .orderBy(desc(stickerPacks.createdAt))
        .limit(30),
    ]);

  const nowMs = Date.now();
  const stuckCutoffMs = nowMs - STUCK_PACK_MINUTES * 60_000;

  const packsWithUrls = await Promise.all(
    packRows.map(async (p) => ({
      id: p.id,
      status: p.status,
      gridSize: p.gridSize,
      styleId: p.styleId,
      themeId: p.themeId,
      captionMode: p.captionMode,
      userPrompt: p.userPrompt,
      creditsCost: p.creditsCost,
      errorMessage: packErrorMessage(p.errorMessage),
      masterImageUrl: await safeReadUrl(p.masterImageUrl),
      isStuck:
        (p.status === "PENDING" || p.status === "PROCESSING") &&
        p.updatedAt.getTime() < stuckCutoffMs,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }))
  );

  return {
    user: {
      id: u.id,
      name: u.name,
      email: u.email,
      emailVerified: u.emailVerified,
      image: u.image,
      createdAt: u.createdAt.toISOString(),
      updatedAt: u.updatedAt.toISOString(),
      isAdmin: isAdminEmail(u.email),
      isVip: isVipCreditEmail(u.email),
      isAllowlisted: isEmailAllowed(u.email),
    },
    // Adjustments initialize the wallet first. Preview that grant without claiming it on a read.
    pendingSignupBonus: walletRows[0]?.claimed ? 0 : getSignupBonusCreditsForEmail(u.email, getSignupBonusCredits()),
    wallet: walletRows[0]
      ? {
          balance: walletRows[0].balance,
          updatedAt: walletRows[0].updatedAt.toISOString(),
        }
      : null,
    accounts: accountRows.map((a) => ({
      id: a.id,
      providerId: a.providerId,
      accountId: a.accountId,
      createdAt: a.createdAt.toISOString(),
    })),
    sessions: sessionRows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      isActive: s.expiresAt.getTime() > nowMs,
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      deviceSummary: parseUserAgentSummary(s.userAgent),
    })),
    ledger: ledgerRows.map((l) => ({
      id: l.id,
      delta: l.delta,
      type: l.type,
      refId: l.refId,
      note: l.note,
      createdAt: l.createdAt.toISOString(),
    })),
    orders: orderRows.map((o) => ({
      id: o.id,
      packageId: o.packageId,
      provider: o.provider,
      externalId: o.externalId,
      amountCents: o.amountCents,
      currency: o.currency,
      creditsGranted: o.creditsGranted,
      status: o.status,
      createdAt: o.createdAt.toISOString(),
      paidAt: toIso(o.paidAt),
    })),
    packs: packsWithUrls,
  };
}

export async function adminAdjustUserCredits(params: {
  userId: string;
  mode: "delta" | "set";
  amount: number;
  expectedBalance?: number;
  reason: string;
  adminEmail: string;
  requestId?: string;
}) {
  const refId = `admin:${params.requestId || crypto.randomUUID()}`;
  const note = `[admin:${params.adminEmail}] ${params.reason.trim()}`;
  return adjustUserCredits({
    userId: params.userId,
    mode: params.mode,
    amount: params.amount,
    expectedBalance: params.expectedBalance,
    refId,
    note,
  });
}

export async function revokeAdminUserSessions(params: {
  userId: string;
  sessionId?: string;
  currentAdminSessionId?: string | null;
}): Promise<
  | { ok: true; revokedCount: number; skippedCurrentSession: boolean }
  | { ok: false; error: "USER_NOT_FOUND" | "CANNOT_REVOKE_CURRENT_SESSION" }
> {
  const db = getDb();
  const exists = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, params.userId))
    .limit(1);
  if (exists.length === 0) {
    return { ok: false, error: "USER_NOT_FOUND" };
  }

  if (params.sessionId) {
    if (params.currentAdminSessionId && params.sessionId === params.currentAdminSessionId) {
      return { ok: false, error: "CANNOT_REVOKE_CURRENT_SESSION" };
    }
    const deleted = await db
      .delete(session)
      .where(and(eq(session.userId, params.userId), eq(session.id, params.sessionId)))
      .returning({ id: session.id });
    return {
      ok: true,
      revokedCount: deleted.length,
      skippedCurrentSession: false,
    };
  }

  if (params.currentAdminSessionId) {
    const ownCurrent = await db
      .select({ id: session.id })
      .from(session)
      .where(
        and(
          eq(session.userId, params.userId),
          eq(session.id, params.currentAdminSessionId)
        )
      )
      .limit(1);

    const deleted = await db
      .delete(session)
      .where(
        and(
          eq(session.userId, params.userId),
          ne(session.id, params.currentAdminSessionId)
        )
      )
      .returning({ id: session.id });

    return {
      ok: true,
      revokedCount: deleted.length,
      skippedCurrentSession: ownCurrent.length > 0,
    };
  }

  const deleted = await db
    .delete(session)
    .where(eq(session.userId, params.userId))
    .returning({ id: session.id });

  return {
    ok: true,
    revokedCount: deleted.length,
    skippedCurrentSession: false,
  };
}

// ============================================================================
// 3. Sticker Packs Monitoring & Management
// ============================================================================

export async function listAdminPacks(params: {
  status?: StickerPackStatus | "STUCK" | "";
  gridSize?: GridSize | "";
  search?: string;
  page?: number;
  pageSize?: number;
}) {
  const db = getDb();
  const page = clampPage(params.page ?? 1);
  const pageSize = clampPageSize(params.pageSize ?? 20, 20, 50);
  const offset = (page - 1) * pageSize;

  const conditions = [];
  if (params.status === "STUCK") {
    conditions.push(
      sql`sp.status in ('PENDING', 'PROCESSING') and sp.updated_at < now() - interval '10 minutes'`
    );
  } else if (
    params.status === "PENDING" ||
    params.status === "PROCESSING" ||
    params.status === "COMPLETED" ||
    params.status === "FAILED"
  ) {
    conditions.push(sql`sp.status = ${params.status}`);
  }

  if (params.gridSize === "3x3" || params.gridSize === "4x4") {
    conditions.push(sql`sp.grid_size = ${params.gridSize}`);
  }

  const search = params.search?.trim() ?? "";
  if (search) {
    const pattern = `%${escapeLikePattern(search)}%`;
    if (UUID_RE.test(search)) {
      conditions.push(
        sql`(sp.id = ${search}::uuid or u.email ilike ${pattern} escape '\\' or sp.user_prompt ilike ${pattern} escape '\\')`
      );
    } else {
      conditions.push(
        sql`(u.email ilike ${pattern} escape '\\' or u.name ilike ${pattern} escape '\\' or sp.style_id ilike ${pattern} escape '\\' or sp.theme_id ilike ${pattern} escape '\\' or sp.user_prompt ilike ${pattern} escape '\\')`
      );
    }
  }

  const whereClause =
    conditions.length > 0 ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from ${stickerPacks} sp
      join ${user} u on u.id = sp.user_id
      ${whereClause}
    `),
    db.execute<{
      id: string;
      user_id: string;
      user_email: string;
      user_name: string;
      status: StickerPackStatus;
      grid_size: GridSize;
      style_id: string;
      theme_id: string;
      caption_mode: string;
      user_prompt: string;
      final_prompt: string | null;
      master_image_key: string | null;
      credits_cost: number;
      error_message: string | null;
      created_at: Date | string;
      updated_at: Date | string;
      is_stuck: boolean;
    }>(sql`
      select
        sp.id,
        sp.user_id,
        u.email as user_email,
        u.name as user_name,
        sp.status,
        sp.grid_size,
        sp.style_id,
        sp.theme_id,
        sp.caption_mode,
        sp.user_prompt,
        sp.final_prompt,
        sp.master_image_key,
        sp.credits_cost,
        sp.error_message,
        sp.created_at,
        sp.updated_at,
        (
          sp.status in ('PENDING', 'PROCESSING')
          and sp.updated_at < now() - interval '10 minutes'
        ) as is_stuck
      from ${stickerPacks} sp
      join ${user} u on u.id = sp.user_id
      ${whereClause}
      order by sp.created_at desc, sp.id desc
      limit ${pageSize}
      offset ${offset}
    `),
  ]);

  const packs = await Promise.all(
    rowsRes.rows.map(async (r) => ({
      id: r.id,
      userId: r.user_id,
      userEmail: r.user_email,
      userName: r.user_name,
      status: r.status,
      gridSize: r.grid_size,
      styleId: r.style_id,
      themeId: r.theme_id,
      captionMode: r.caption_mode,
      userPrompt: r.user_prompt,
      finalPrompt: r.final_prompt,
      masterImageUrl: await safeReadUrl(r.master_image_key),
      creditsCost: Number(r.credits_cost),
      errorMessage: packErrorMessage(r.error_message),
      isStuck: Boolean(r.is_stuck),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }))
  );

  const total = Number(countRes.rows[0]?.total ?? 0);
  return {
    packs,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

export async function adminFailAndRefundPack(params: {
  packId: string;
  adminEmail: string;
  reason?: string;
}): Promise<
  | { ok: true; refunded: true; balance: number; packId: string }
  | { ok: false; error: "NOT_FOUND" | "NOT_ACTIVE" }
> {
  if (!UUID_RE.test(params.packId)) {
    return { ok: false, error: "NOT_FOUND" };
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      userId: stickerPacks.userId,
      status: stickerPacks.status,
      creditsCost: stickerPacks.creditsCost,
    })
    .from(stickerPacks)
    .where(eq(stickerPacks.id, params.packId))
    .limit(1);

  const pack = rows[0];
  if (!pack) {
    return { ok: false, error: "NOT_FOUND" };
  }
  if (pack.status !== "PENDING" && pack.status !== "PROCESSING") {
    return { ok: false, error: "NOT_ACTIVE" };
  }

  const cleanReason =
    params.reason?.trim() || "Marked failed and refunded by administrator";
  const result = await failPackAndRefundCredits({
    packId: pack.id,
    userId: pack.userId,
    creditsCost: pack.creditsCost,
    errorMessage: cleanReason,
    refundNote: `[admin:${params.adminEmail}] Manual fail & refund: ${cleanReason}`,
  });

  // Completion and another refund can both win between the read and the conditional update.
  if (!result.refunded) return { ok: false, error: "NOT_ACTIVE" };

  return {
    ok: true,
    refunded: true,
    balance: result.balance,
    packId: pack.id,
  };
}

export async function adminDeletePack(packId: string): Promise<
  | { ok: true; storageCleaned: boolean; retainedSharedReferences: number }
  | { ok: false; error: "NOT_FOUND" | "IN_PROGRESS" | "STORAGE_FAILED" }
> {
  if (!UUID_RE.test(packId)) {
    return { ok: false, error: "NOT_FOUND" };
  }

  const db = getDb();
  const rows = await db
    .select({
      id: stickerPacks.id,
      userId: stickerPacks.userId,
      status: stickerPacks.status,
      masterImageUrl: stickerPacks.masterImageUrl,
      referenceImages: stickerPacks.referenceImages,
    })
    .from(stickerPacks)
    .where(eq(stickerPacks.id, packId))
    .limit(1);

  const pack = rows[0];
  if (!pack) {
    return { ok: false, error: "NOT_FOUND" };
  }
  if (pack.status === "PENDING" || pack.status === "PROCESSING") {
    return { ok: false, error: "IN_PROGRESS" };
  }

  const r2Ready = isR2Configured();
  const ownRefUrls = Array.from(
    new Set(
      (pack.referenceImages ?? [])
        .map((ref) => ref?.url)
        .filter(
          (url): url is string =>
            typeof url === "string" && r2Ready && isOwnedReferenceUrl(url, pack.userId)
        )
    )
  );

  let unreferencedRefUrls: string[] = [];
  let retainedSharedReferences = 0;
  if (ownRefUrls.length > 0) {
    let sharedUrls: Set<string>;
    if (typeof db.execute === "function" && typeof sql === "function") {
      const urlList = sql.join(
        ownRefUrls.map((url) => sql`${url}`),
        sql`, `
      );
      const sharedResult = await db.execute<{ url: string }>(sql`
        select distinct elem->>'url' as url
        from ${stickerPacks} sp,
             jsonb_array_elements(sp.reference_keys) as elem
        where sp.user_id = ${pack.userId}
          and sp.id <> ${packId}::uuid
          and elem->>'url' in (${urlList})
      `);
      sharedUrls = new Set(
        sharedResult.rows
          .map((row) => row.url)
          .filter((url): url is string => typeof url === "string")
      );
    } else {
      const otherPacks = await db
        .select({ referenceImages: stickerPacks.referenceImages })
        .from(stickerPacks)
        .where(and(eq(stickerPacks.userId, pack.userId), ne(stickerPacks.id, packId)));

      sharedUrls = new Set<string>();
      for (const other of otherPacks) {
        for (const ref of other.referenceImages ?? []) {
          if (typeof ref?.url === "string") sharedUrls.add(ref.url);
        }
      }
    }

    unreferencedRefUrls = ownRefUrls.filter((url) => !sharedUrls.has(url));
    retainedSharedReferences = ownRefUrls.length - unreferencedRefUrls.length;
  }

  if (pack.masterImageUrl || unreferencedRefUrls.length > 0 || r2Ready) {
    try {
      // Match owner deletion so late store uploads see the missing master and refund.
      if (pack.masterImageUrl) await deleteR2Object(pack.masterImageUrl);
      await Promise.all([
        r2Ready ? deletePackStoreAssets(pack.userId, pack.id) : Promise.resolve(),
        r2Ready && typeof deletePackThumb === "function"
          ? deletePackThumb(pack.userId, pack.id)
          : Promise.resolve(),
        ...unreferencedRefUrls.map((refUrl) => deleteR2Object(refUrl)),
      ]);
    } catch (err) {
      console.error(`[admin-pack:${packId}] Failed to clean up R2 objects:`, err);
      return { ok: false, error: "STORAGE_FAILED" };
    }
  }

  await db.delete(stickerPacks).where(eq(stickerPacks.id, packId));

  return {
    ok: true,
    storageCleaned: true,
    retainedSharedReferences,
  };
}

// ============================================================================
// 4. Billing Orders & Credit Ledger Audit
// ============================================================================

export async function listAdminOrders(params: {
  status?: PaymentOrderStatus | "";
  search?: string;
  page?: number;
  pageSize?: number;
}) {
  const db = getDb();
  const page = clampPage(params.page ?? 1);
  const pageSize = clampPageSize(params.pageSize ?? 20, 20, 50);
  const offset = (page - 1) * pageSize;

  const conditions = [];
  if (
    params.status === "PENDING" ||
    params.status === "PAID" ||
    params.status === "FAILED"
  ) {
    conditions.push(sql`po.status = ${params.status}`);
  }
  const search = params.search?.trim() ?? "";
  if (search) {
    const pattern = `%${escapeLikePattern(search)}%`;
    conditions.push(
      sql`(u.email ilike ${pattern} escape '\\' or u.name ilike ${pattern} escape '\\' or po.package_id ilike ${pattern} escape '\\' or coalesce(po.external_id, '') ilike ${pattern} escape '\\')`
    );
  }
  const whereClause =
    conditions.length > 0 ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from ${paymentOrders} po
      join ${user} u on u.id = po.user_id
      ${whereClause}
    `),
    db.execute<{
      id: string;
      user_id: string;
      user_email: string;
      user_name: string;
      package_id: string;
      provider: string;
      external_id: string | null;
      amount_cents: number;
      currency: string;
      credits_granted: number;
      status: PaymentOrderStatus;
      created_at: Date | string;
      paid_at: Date | string | null;
    }>(sql`
      select
        po.id,
        po.user_id,
        u.email as user_email,
        u.name as user_name,
        po.package_id,
        po.provider,
        po.external_id,
        po.amount_cents,
        po.currency,
        po.credits_granted,
        po.status,
        po.created_at,
        po.paid_at
      from ${paymentOrders} po
      join ${user} u on u.id = po.user_id
      ${whereClause}
      order by po.created_at desc, po.id desc
      limit ${pageSize}
      offset ${offset}
    `),
  ]);

  const total = Number(countRes.rows[0]?.total ?? 0);
  return {
    orders: rowsRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userEmail: r.user_email,
      userName: r.user_name,
      packageId: r.package_id,
      provider: r.provider,
      externalId: r.external_id,
      amountCents: Number(r.amount_cents),
      currency: r.currency,
      creditsGranted: Number(r.credits_granted),
      status: r.status,
      createdAt: toIso(r.created_at),
      paidAt: toIso(r.paid_at),
    })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

export async function listAdminLedger(params: {
  type?: CreditLedgerType | "";
  search?: string;
  page?: number;
  pageSize?: number;
}) {
  const db = getDb();
  const page = clampPage(params.page ?? 1);
  const pageSize = clampPageSize(params.pageSize ?? 30, 30, 50);
  const offset = (page - 1) * pageSize;

  const conditions = [];
  if (
    params.type === "SIGNUP_BONUS" ||
    params.type === "PURCHASE" ||
    params.type === "HOLD" ||
    params.type === "REFUND" ||
    params.type === "ADJUSTMENT"
  ) {
    conditions.push(sql`cl.type = ${params.type}`);
  }
  const search = params.search?.trim() ?? "";
  if (search) {
    const pattern = `%${escapeLikePattern(search)}%`;
    conditions.push(
      sql`(u.email ilike ${pattern} escape '\\' or u.name ilike ${pattern} escape '\\' or coalesce(cl.note, '') ilike ${pattern} escape '\\' or coalesce(cl.ref_id, '') ilike ${pattern} escape '\\')`
    );
  }
  const whereClause =
    conditions.length > 0 ? sql`where ${sql.join(conditions, sql` and `)}` : sql``;

  const [countRes, rowsRes] = await Promise.all([
    db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from ${creditLedger} cl
      join ${user} u on u.id = cl.user_id
      ${whereClause}
    `),
    db.execute<{
      id: string;
      user_id: string;
      user_email: string;
      user_name: string;
      delta: number;
      type: CreditLedgerType;
      ref_id: string | null;
      note: string | null;
      created_at: Date | string;
    }>(sql`
      select
        cl.id,
        cl.user_id,
        u.email as user_email,
        u.name as user_name,
        cl.delta,
        cl.type,
        cl.ref_id,
        cl.note,
        cl.created_at
      from ${creditLedger} cl
      join ${user} u on u.id = cl.user_id
      ${whereClause}
      order by cl.created_at desc, cl.id desc
      limit ${pageSize}
      offset ${offset}
    `),
  ]);

  const total = Number(countRes.rows[0]?.total ?? 0);
  return {
    entries: rowsRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userEmail: r.user_email,
      userName: r.user_name,
      delta: Number(r.delta),
      type: r.type,
      refId: r.ref_id,
      note: r.note,
      createdAt: toIso(r.created_at),
    })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}
