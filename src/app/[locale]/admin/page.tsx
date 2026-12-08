import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getAdminSession } from "@/lib/admin-auth";
import { AdminDashboard } from "@/components/admin/AdminDashboard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin · StickerJam",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await getAdminSession(await headers());
  if (!session) {
    notFound();
  }

  return (
    <AdminDashboard
      locale={locale}
      adminEmail={session.user.email}
      currentSessionId={session.session?.id ?? null}
    />
  );
}
