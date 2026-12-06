import { getSessionUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { AppShellClientOnly } from "@/components/app-shell-client";
import type { AppUser } from "@/components/app-shell";

/// Home route — serves two purposes:
///   1. If the visitor is a logged-in admin/expert, show the dashboard.
///   2. If not logged in, redirect to /prep (the standalone document
///      generator site). This makes the public-facing site a document
///      generation tool, not an admin login screen.
///
/// Admins can still log in via /admin/login.
export default async function Home() {
  const user = await getSessionUser();

  if (!user) {
    redirect("/prep");
  }

  const appUser: AppUser = {
    id: user.id,
    email: user.email,
    role: user.role,
    expertEmail: user.expertEmail,
  };
  return <AppShellClientOnly user={appUser} />;
}
