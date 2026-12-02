"use client";

import { useState, useEffect } from "react";
import { Badge } from "@/components/ui/badge";
import { Loader2, TrendingUp, Users, FileText, Database, BarChart3, Target, Sparkles, Activity } from "lucide-react";

interface Analytics {
  scope: string;
  adoption: { totalCandidates: number; withPrep: number; withoutPrep: number; adoptionRate: number };
  scoreDistribution: { withPrep: { Good: number; Avg: number; Bad: number; none: number }; withoutPrep: { Good: number; Avg: number; Bad: number; none: number } };
  ratings: { withPrep: { communication: number | null; technical: number | null; coding: number | null }; withoutPrep: { communication: number | null; technical: number | null; coding: number | null } };
  roundProgression: { mock1Done: number; mock2Done: number; mock3Done: number };
  bank: { composition: Record<string, number>; total: number; starred: number };
  prepDocs: { status: { ready: number; generating: number; pending: number; failed: number }; templateUsage: Record<string, number>; total: number };
  mockSessions: { total: number; completed: number };
}

function StatCard({ icon: Icon, label, value, sub, color }: { icon: React.ComponentType<{ className?: string }>; label: string; value: string | number; sub?: string; color: string }) {
  return (
    <div className={`rounded-lg border p-4 ${color}`}>
      <div className="flex items-center gap-2 mb-2">
        <Icon className="h-5 w-5" />
        <span className="text-sm font-medium text-slate-600">{label}</span>
      </div>
      <div className="text-2xl font-bold text-slate-900">{value}</div>
      {sub && <div className="text-xs text-slate-500 mt-1">{sub}</div>}
    </div>
  );
}

export function AnalyticsTab() {
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/analytics")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setData(d); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>;
  if (!data) return <div className="text-center py-12 text-slate-400">No analytics data available.</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard icon={Users} label="Total Candidates" value={data.adoption.totalCandidates} color="border-blue-200 bg-blue-50" />
        <StatCard icon={FileText} label="Prep Docs Generated" value={data.prepDocs.total} sub={`${data.adoption.adoptionRate}% adoption`} color="border-emerald-200 bg-emerald-50" />
        <StatCard icon={Database} label="Question Bank" value={data.bank.total} sub={`${data.bank.starred} starred`} color="border-purple-200 bg-purple-50" />
        <StatCard icon={Activity} label="Mock Sessions" value={data.mockSessions.total} sub={`${data.mockSessions.completed} completed`} color="border-amber-200 bg-amber-50" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border p-6">
          <h3 className="font-semibold text-lg mb-4 flex items-center gap-2"><TrendingUp className="h-5 w-5" /> Prep Doc Adoption</h3>
          <div className="space-y-3">
            <div className="flex justify-between text-sm"><span>With Prep Doc</span><Badge className="bg-emerald-100 text-emerald-700">{data.adoption.withPrep}</Badge></div>
            <div className="flex justify-between text-sm"><span>Without Prep Doc</span><Badge className="bg-slate-100 text-slate-600">{data.adoption.withoutPrep}</Badge></div>
            <div className="flex justify-between text-sm"><span>Adoption Rate</span><Badge className="bg-blue-100 text-blue-700">{data.adoption.adoptionRate}%</Badge></div>
          </div>
        </div>
        <div className="rounded-lg border p-6">
          <h3 className="font-semibold text-lg mb-4 flex items-center gap-2"><BarChart3 className="h-5 w-5" /> Score Distribution</h3>
          <div className="space-y-2">
            {(["Good", "Avg", "Bad"] as const).map((s) => (
              <div key={s} className="flex items-center justify-between text-sm">
                <span>{s}</span>
                <div className="flex gap-4">
                  <span>Prep: {data.scoreDistribution.withPrep[s]}</span>
                  <span>No Prep: {data.scoreDistribution.withoutPrep[s]}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="rounded-lg border p-6">
        <h3 className="font-semibold text-lg mb-4 flex items-center gap-2"><Target className="h-5 w-5" /> Mock Round Progression</h3>
        <div className="grid grid-cols-3 gap-4">
          <div className="text-center"><div className="text-2xl font-bold">{data.roundProgression.mock1Done}</div><div className="text-xs text-slate-500">Mock 1 Done</div></div>
          <div className="text-center"><div className="text-2xl font-bold">{data.roundProgression.mock2Done}</div><div className="text-xs text-slate-500">Mock 2 Done</div></div>
          <div className="text-center"><div className="text-2xl font-bold">{data.roundProgression.mock3Done}</div><div className="text-xs text-slate-500">Mock 3 Done</div></div>
        </div>
      </div>
      {data.bank.total > 0 && (
        <div className="rounded-lg border p-6">
          <h3 className="font-semibold text-lg mb-4 flex items-center gap-2"><Database className="h-5 w-5" /> Question Bank Composition</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Object.entries(data.bank.composition).map(([type, count]) => (
              <div key={type} className="text-center p-3 rounded-lg bg-slate-50">
                <div className="text-xl font-bold">{count}</div>
                <div className="text-xs text-slate-500 capitalize">{type}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
