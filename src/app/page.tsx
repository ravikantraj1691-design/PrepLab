import { getSessionUser } from "@/lib/auth";
import { LoginScreen } from "@/components/login-screen";
import { AppShellClientOnly } from "@/components/app-shell-client";
import type { AppUser } from "@/components/app-shell";

/// Server component — reads the session cookie and renders either the login
/// screen or the main app shell. This avoids any flash of unauthenticated
/// content on first paint.
///
/// AppShell is loaded client-only (ssr: false) via AppShellClientOnly because
/// its Radix UI components generate mismatched useId() values under SSR +
/// Turbopack, causing hydration errors. The login screen contains no Radix
/// components and is safe to server-render.
export default async function Home() {
  const user = await getSessionUser();

  if (!user) {
    return <LoginScreen />;
  }

  const appUser: AppUser = {
    id: user.id,
    email: user.email,
    role: user.role,
    expertEmail: user.expertEmail,
  };
  return <AppShellClientOnly user={appUser} />;
}
