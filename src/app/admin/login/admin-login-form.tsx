"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldAlert } from "lucide-react";

export function AdminLoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const resp = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      // Handle empty/non-JSON responses gracefully — the serverless function
      // may return an empty body on DB timeout (Neon auto-pause) or crash.
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setError(data?.error || `Login failed (HTTP ${resp.status}). The server may be busy — please try again in a moment.`);
        return;
      }
      if (!data) {
        setError("The server returned an empty response. Please try again.");
        return;
      }
      // Admin logged in — reload so the server component re-renders.
      window.location.href = "/";
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={submit} className="bg-slate-800/50 border border-slate-700 rounded-lg p-6 space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="admin-email" className="text-sm font-medium text-slate-200">Admin email</Label>
        <Input
          id="admin-email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="admin@example.com"
          required
          disabled={loading}
          className="bg-slate-900 border-slate-700 text-slate-100"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="admin-password" className="text-sm font-medium text-slate-200">Password</Label>
        <Input
          id="admin-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
          required
          disabled={loading}
          className="bg-slate-900 border-slate-700 text-slate-100"
        />
      </div>
      {error && (
        <div className="text-sm text-rose-400 bg-rose-950/50 border border-rose-800 rounded p-2 flex items-start gap-2">
          <ShieldAlert className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <Button type="submit" className="w-full" disabled={loading}>
        {loading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
        {loading ? "Authenticating…" : "Sign in as admin"}
      </Button>
    </form>
  );
}
