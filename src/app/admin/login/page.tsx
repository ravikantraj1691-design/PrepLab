import { getSessionUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { AdminLoginForm } from "./admin-login-form";

/// /admin/login — separate, unlinked admin login page.
///
/// Security:
/// - Not linked from the public login page (which only shows expert login).
/// - If already logged in as admin, redirect to the app.
/// - If already logged in as an expert, redirect to the app (they can't use
///   admin features anyway — RBAC blocks them on the backend).
/// - The form POSTs to /api/admin/login (separate from /api/auth/login).
/// - Backend RBAC independently verifies the admin role on every protected
///   API, so this page existing is not a security boundary — it's just the
///   entry point for admin credentials.
export default async function AdminLoginPage() {
  const user = await getSessionUser();
  if (user) redirect("/");

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-900 p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <div className="mx-auto h-12 w-12 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-300 shadow-md">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            </svg>
          </div>
          <h1 className="mt-3 text-xl font-bold text-slate-100">Admin Access</h1>
          <p className="text-sm text-slate-400 mt-1">Restricted area — authorized administrators only.</p>
        </div>
        <AdminLoginForm />
        <p className="text-xs text-slate-600 text-center mt-4">
          All access attempts are logged. Unauthorized access is prohibited.
        </p>
      </div>
    </div>
  );
}
