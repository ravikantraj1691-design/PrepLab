"use client";

import { useState, useEffect, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import {
  Sparkles, Lock, Loader2, AlertCircle, Download, FileText, ArrowLeft,
  ChevronRight, Clock, Layers, Target, Code, Server, GitBranch, Users, MessageCircle,
  CheckCircle2, X, Menu,
} from "lucide-react";
import type { PrepContent, Question, QuestionType } from "@/lib/prep/types";

const TYPE_META: Record<QuestionType, { label: string; icon: React.ComponentType<{ className?: string }>; color: string }> = {
  company: { label: "Company Questions", icon: Users, color: "text-blue-600" },
  project: { label: "Project Questions", icon: Layers, color: "text-indigo-600" },
  technical: { label: "Technical Deep-Dive", icon: Target, color: "text-purple-600" },
  coding: { label: "Coding Exercises", icon: Code, color: "text-emerald-600" },
  system_design: { label: "System Design", icon: Server, color: "text-amber-600" },
  scenario: { label: "Scenario Questions", icon: GitBranch, color: "text-cyan-600" },
  behavioral: { label: "Behavioral (STAR)", icon: MessageCircle, color: "text-pink-600" },
  followup: { label: "Interviewer Follow-ups", icon: AlertCircle, color: "text-red-600" },
};

const TYPE_ORDER: QuestionType[] = ["company", "project", "technical", "coding", "system_design", "scenario", "behavioral", "followup"];

/** Normalize a follow-up that might be a plain string instead of an object. */
function normalizeFollowUp(fu: any): { question: string; answer?: string; intent?: string } {
  if (typeof fu === "string") return { question: fu };
  if (fu && typeof fu === "object") {
    return {
      question: fu.question || fu.question_text || "",
      answer: fu.answer || fu.response || undefined,
      intent: fu.intent || fu.why || fu.rationale || undefined,
    };
  }
  return { question: "" };
}

const LEVEL_STYLES = {
  strong: { bg: "bg-green-50", text: "text-green-700", border: "border-green-200", label: "Strong" },
  related: { bg: "bg-amber-50", text: "text-amber-700", border: "border-amber-200", label: "Related" },
  gap: { bg: "bg-red-50", text: "text-red-700", border: "border-red-200", label: "Gap" },
} as const;

const STEPS = [
  "Analyzing resume",
  "Analyzing job description",
  "Executive summary + skill gaps",
  "Company-wise questions",
  "Project-wise questions",
  "Technical deep-dives",
  "Coding exercises",
  "System design questions",
  "Scenario questions",
  "Behavioral (STAR) questions",
  "Interviewer follow-ups",
  "Quick reference + pitches",
  "Assembling document",
];

export default function PrepViewerPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [storedPasscode, setStoredPasscode] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [stepInfo, setStepInfo] = useState<{ step: number; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState<PrepContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const stopPollingRef = useRef<(() => void) | null>(null);

  // On mount: check URL for passcode param.
  useEffect(() => {
    const url = new URL(window.location.href);
    const pc = url.searchParams.get("passcode");
    if (pc) {
      setPasscode(pc);
      setStoredPasscode(pc);
      checkStatus(pc);
    }
  }, []);

  // Cleanup poller on unmount — cancel pending timer + abort in-flight fetch.
  useEffect(() => {
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
      if (stopPollingRef.current) stopPollingRef.current();
    };
  }, []);

  const checkStatus = async (pc: string) => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`/api/prep/${params.id}?passcode=${encodeURIComponent(pc)}`);
      const data = await resp.json();
      if (resp.status === 401) {
        setError("Incorrect passcode. Please try again.");
        setStoredPasscode(null);
        setLoading(false);
        return;
      }
      if (resp.status === 404) {
        setError("This prep document doesn't exist. It may have been deleted.");
        setLoading(false);
        return;
      }
      if (!resp.ok) {
        setError(data.error || "Failed to load document");
        setLoading(false);
        return;
      }
      setStoredPasscode(pc);
      setStatus(data.status);
      setStepInfo({ step: data.step, label: data.stepLabel || "" });
      if (data.status === "ready") {
        await loadContent(pc);
      } else if (data.status === "failed") {
        setError(data.error || "Generation failed");
        setLoading(false);
      } else {
        // Still generating — poll.
        setLoading(false);
        startPolling(pc);
      }
    } catch (err) {
      setError((err as Error)?.message || "Network error");
      setLoading(false);
    }
  };

  const startPolling = (pc: string) => {
    // Recursive setTimeout (NOT setInterval) — a new poll fires only AFTER the
    // previous one completes, so requests never overlap on slow networks.
    if (pollRef.current) clearTimeout(pollRef.current);
    let active = true;
    let inFlight = false;
    let abort: AbortController | null = null;
    const POLL_MS = 3000;

    const stop = () => {
      active = false;
      if (abort) abort.abort();
      pollRef.current = null;
    };
    stopPollingRef.current = stop;

    const pollOnce = async () => {
      if (!active || inFlight) return;
      inFlight = true;
      abort = new AbortController();
      try {
        const resp = await fetch(`/api/prep/${params.id}?passcode=${encodeURIComponent(pc)}`, {
          signal: abort.signal,
        });
        const data = await resp.json();
        if (!resp.ok) return;
        setStatus(data.status);
        setStepInfo({ step: data.step, label: data.stepLabel || "" });
        if (data.status === "ready") {
          stop();
          await loadContent(pc);
          return;
        }
        if (data.status === "failed") {
          stop();
          setError(data.error || "Generation failed");
          return;
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        // Network blip — keep polling.
      } finally {
        inFlight = false;
        abort = null;
      }
      if (active) {
        pollRef.current = setTimeout(pollOnce, POLL_MS);
      }
    };

    void pollOnce();
  };

  const loadContent = async (pc: string) => {
    try {
      const resp = await fetch(`/api/prep/${params.id}/content?passcode=${encodeURIComponent(pc)}`);
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || "Failed to load content");
        setLoading(false);
        return;
      }
      setContent(data);
      setLoading(false);
    } catch (err) {
      setError((err as Error)?.message || "Network error");
      setLoading(false);
    }
  };

  const submitPasscode = (e: React.FormEvent) => {
    e.preventDefault();
    if (passcode.trim().length < 3) return;
    checkStatus(passcode.trim());
  };

  const exportDoc = async (format: "pdf" | "docx") => {
    if (!storedPasscode) return;
    const url = `/api/prep/${params.id}/${format}?passcode=${encodeURIComponent(storedPasscode)}`;
    window.location.href = url;
  };

  // ============ PASSCODE GATE ============
  if (!storedPasscode && !loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50 grid place-items-center px-6">
        <Card className="max-w-md w-full shadow-lg">
          <CardContent className="pt-8 pb-8">
            <div className="text-center mb-6">
              <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-blue-100 mb-3">
                <Lock className="w-7 h-7 text-blue-600" />
              </div>
              <h1 className="text-xl font-bold mb-1">Enter passcode</h1>
              <p className="text-sm text-muted-foreground">This prep document is passcode-protected.</p>
            </div>
            <form onSubmit={submitPasscode} className="space-y-3">
              <Input
                type="text"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Passcode"
                autoFocus
                className="text-center text-lg"
              />
              {error && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {error}
                </div>
              )}
              <Button type="submit" className="w-full" disabled={passcode.trim().length < 3}>
                Unlock document
              </Button>
            </form>
            <div className="mt-6 pt-4 border-t text-center">
              <button onClick={() => router.push("/prep")} className="text-sm text-muted-foreground hover:text-foreground">
                ← Generate a new prep document
              </button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ============ LOADING / GENERATING ============
  if (loading || (status && status !== "ready" && status !== "failed")) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50">
        <header className="border-b bg-white/80 backdrop-blur-sm sticky top-0 z-10">
          <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 grid place-items-center">
                <Sparkles className="w-4 h-4 text-white" />
              </div>
              <span className="font-bold">Prep Studio</span>
            </div>
            <button onClick={() => router.push("/prep")} className="text-sm text-muted-foreground hover:text-foreground">
              ← Back
            </button>
          </div>
        </header>
        <main className="max-w-2xl mx-auto px-6 py-12">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-blue-100 mb-4">
              <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
            </div>
            <h1 className="text-2xl font-bold mb-2">
              {status === "pending" ? "Starting generation…" : "Generating your prep document"}
            </h1>
            <p className="text-muted-foreground">This usually takes 3-5 minutes. Keep this tab open.</p>
          </div>
          {stepInfo && (
            <Card className="shadow">
              <CardContent className="py-6">
                <div className="space-y-2">
                  {STEPS.map((label, i) => {
                    const isDone = stepInfo.step > i;
                    const isCurrent = stepInfo.step === i;
                    const isPending = stepInfo.step < i;
                    return (
                      <div key={i} className={`flex items-center gap-3 p-2 rounded-md ${isCurrent ? "bg-blue-50" : ""}`}>
                        <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                          isDone ? "bg-green-500 text-white" : isCurrent ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-400"
                        }`}>
                          {isDone ? "✓" : isCurrent ? <Loader2 className="w-3 h-3 animate-spin" /> : i + 1}
                        </div>
                        <div className={`text-sm ${isPending ? "text-slate-400" : "text-slate-700"}`}>{label}</div>
                      </div>
                    );
                  })}
                </div>
                <div className="text-center text-xs text-muted-foreground mt-4 pt-4 border-t">
                  Step {stepInfo.step + 1} of {STEPS.length}: {stepInfo.label}
                </div>
              </CardContent>
            </Card>
          )}
        </main>
      </div>
    );
  }

  // ============ ERROR ============
  if (error && !content) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-red-50 grid place-items-center px-6">
        <Card className="max-w-md w-full shadow-lg border-red-200">
          <CardContent className="pt-8 pb-8 text-center">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-red-100 mb-3">
              <AlertCircle className="w-7 h-7 text-red-600" />
            </div>
            <h1 className="text-xl font-bold mb-2">Something went wrong</h1>
            <p className="text-sm text-muted-foreground mb-6">{error}</p>
            <Button onClick={() => router.push("/prep")}>Generate a new document</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ============ DOCUMENT VIEW ============
  if (!content) return null;

  const allQuestions = content.questions || [];
  const questionsByType = TYPE_ORDER.map((t) => ({
    type: t,
    questions: allQuestions.filter((q) => q.type === t),
  })).filter((g) => g.questions.length > 0);

  let questionCounter = 0;

  return (
    <div className="min-h-screen bg-white">
      {/* Top bar */}
      <header className="border-b bg-white sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-md hover:bg-slate-100"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 grid place-items-center flex-shrink-0">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="font-bold text-sm truncate">{content.candidateName}</div>
              <div className="text-xs text-muted-foreground truncate">{content.targetRole}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button variant="outline" size="sm" onClick={() => exportDoc("pdf")}>
              <Download className="w-3.5 h-3.5 mr-1.5" /> PDF
            </Button>
            <Button variant="outline" size="sm" onClick={() => exportDoc("docx")}>
              <FileText className="w-3.5 h-3.5 mr-1.5" /> DOCX
            </Button>
            <button onClick={() => router.push("/prep")} className="text-sm text-muted-foreground hover:text-foreground hidden sm:block ml-2">
              ← New
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto flex">
        {/* Sidebar */}
        {sidebarOpen && (
          <div className="fixed inset-0 bg-black/40 z-30 lg:hidden" onClick={() => setSidebarOpen(false)} />
        )}
        <aside className={`fixed lg:sticky top-[57px] lg:top-[57px] left-0 z-40 lg:z-0 w-64 h-[calc(100vh-57px)] overflow-y-auto bg-slate-50 border-r p-4 transform transition-transform lg:transform-none ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}>
          <div className="lg:hidden flex justify-end mb-2">
            <button onClick={() => setSidebarOpen(false)} className="p-1 rounded hover:bg-slate-200">
              <X className="w-4 h-4" />
            </button>
          </div>
          <nav className="space-y-4 text-sm">
            <div>
              <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 px-2">Overview</div>
              <a href="#summary" className="block px-2 py-1.5 rounded hover:bg-slate-200 text-slate-700" onClick={() => setSidebarOpen(false)}>Executive Summary</a>
              <a href="#gaps" className="block px-2 py-1.5 rounded hover:bg-slate-200 text-slate-700" onClick={() => setSidebarOpen(false)}>Skill Gap Matrix</a>
              <a href="#quickref" className="block px-2 py-1.5 rounded hover:bg-slate-200 text-slate-700" onClick={() => setSidebarOpen(false)}>Quick Reference</a>
            </div>
            <div>
              <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 px-2">Questions ({allQuestions.length})</div>
              {questionsByType.map((g) => {
                const meta = TYPE_META[g.type];
                const Icon = meta.icon;
                return (
                  <a
                    key={g.type}
                    href={`#${g.type}`}
                    className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-200 text-slate-700"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <Icon className={`w-3.5 h-3.5 ${meta.color}`} />
                    <span className="flex-1 truncate">{meta.label}</span>
                    <span className="text-xs text-slate-400">{g.questions.length}</span>
                  </a>
                );
              })}
            </div>
          </nav>
        </aside>

        {/* Main content */}
        <main className="flex-1 min-w-0 px-4 sm:px-8 py-8 max-w-4xl">
          {/* Hero */}
          <div className="mb-10 pb-6 border-b">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-2">{content.candidateName}</h1>
            <p className="text-lg text-muted-foreground">{content.targetRole}</p>
            <div className="flex flex-wrap gap-2 mt-3 text-xs text-muted-foreground">
              <span className="px-2 py-1 rounded bg-slate-100">{allQuestions.length} questions</span>
              <span className="px-2 py-1 rounded bg-slate-100">
                {allQuestions.reduce((s, q) => s + (q.followUps?.length ?? 0), 0)} follow-ups
              </span>
              <span className="px-2 py-1 rounded bg-slate-100">{content.hasJD ? "Customized to JD" : "Resume-only"}</span>
              <span className="px-2 py-1 rounded bg-slate-100">Source: {content.resumeSource === "pdf" ? "PDF upload" : "Pasted text"}</span>
            </div>
          </div>

          {/* Executive Summary */}
          <Section id="summary" title="Executive Summary">
            {(content.executiveSummary || "").split("\n\n").filter(Boolean).map((para, i) => (
              <p key={i} className="mb-4 text-slate-700 leading-relaxed">{para}</p>
            ))}
          </Section>

          {/* Skill Gap Matrix */}
          {(content.skillGapMatrix?.length ?? 0) > 0 && (
            <Section id="gaps" title="Skill Gap Matrix">
              <p className="text-sm text-muted-foreground mb-4">
                Required skills (from JD or top resume skills) mapped to evidence. <strong>Strong</strong> = direct resume evidence; <strong>Related</strong> = adjacent experience; <strong>Gap</strong> = not on resume — prepare a defensive answer.
              </p>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Skill</th>
                      <th className="text-left px-3 py-2 font-semibold">Level</th>
                      <th className="text-left px-3 py-2 font-semibold">Evidence</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(content.skillGapMatrix || []).map((g: any, i: number) => {
                      const s = LEVEL_STYLES[g.level as keyof typeof LEVEL_STYLES] ?? LEVEL_STYLES.related;
                      return (
                        <tr key={i} className="border-t">
                          <td className="px-3 py-2 font-medium align-top">{g.skill}</td>
                          <td className="px-3 py-2 align-top">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold border ${s.bg} ${s.text} ${s.border}`}>{s.label}</span>
                          </td>
                          <td className="px-3 py-2 text-slate-600 align-top">{g.evidence}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          {/* Quick Reference */}
          <Section id="quickref" title="Quick Reference">
            {content.quickReference.thirtySecondPitch && (
              <div className="mb-5 p-4 rounded-lg bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-100">
                <div className="text-xs font-bold text-blue-700 uppercase tracking-wider mb-2">30-Second Pitch</div>
                <p className="text-slate-800 leading-relaxed">{content.quickReference.thirtySecondPitch}</p>
              </div>
            )}
            {content.quickReference.twoMinutePitch && (
              <div className="mb-5 p-4 rounded-lg bg-gradient-to-br from-purple-50 to-pink-50 border border-purple-100">
                <div className="text-xs font-bold text-purple-700 uppercase tracking-wider mb-2">2-Minute Pitch</div>
                <p className="text-slate-800 leading-relaxed">{content.quickReference.twoMinutePitch}</p>
              </div>
            )}
            {(content.quickReference?.metrics?.length ?? 0) > 0 && (
              <div>
                <div className="text-sm font-semibold text-slate-700 mb-2">Metrics to Memorize</div>
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="text-left px-3 py-2 font-semibold">Context</th>
                        <th className="text-left px-3 py-2 font-semibold">Metric</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(content.quickReference?.metrics || []).map((m: any, i: number) => (
                        <tr key={i} className="border-t">
                          <td className="px-3 py-2 text-slate-600">{m?.label ?? m?.context ?? ""}</td>
                          <td className="px-3 py-2 font-semibold text-emerald-700">{m?.value ?? m?.metric ?? ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Section>

          {/* Questions by type */}
          {questionsByType.map((group) => {
            const meta = TYPE_META[group.type];
            const Icon = meta.icon;
            return (
              <Section key={group.type} id={group.type} title={meta.label} icon={<Icon className={`w-5 h-5 ${meta.color}`} />} count={group.questions.length}>
                <div className="space-y-4">
                  {group.questions.map((q) => {
                    questionCounter++;
                    return <QuestionCard key={q.id} q={q} idx={questionCounter} />;
                  })}
                </div>
              </Section>
            );
          })}

          <div className="mt-16 pt-8 border-t text-center text-xs text-muted-foreground">
            Generated by Prep Studio · {content.candidateName} · {new Date(content.generatedAt).toLocaleDateString()}
          </div>
        </main>
      </div>
    </div>
  );
}

function Section({ id, title, icon, count, children }: { id: string; title: string; icon?: React.ReactNode; count?: number; children: React.ReactNode }) {
  return (
    <section id={id} className="mb-12 scroll-mt-20">
      <div className="flex items-center gap-2 mb-5 pb-2 border-b">
        {icon}
        <h2 className="text-2xl font-bold">{title}</h2>
        {count !== undefined && <span className="text-sm text-muted-foreground">({count})</span>}
      </div>
      {children}
    </section>
  );
}

function QuestionCard({ q, idx }: { q: Question; idx: number }) {
  const [showFollowUps, setShowFollowUps] = useState(true);
  const meta = TYPE_META[q.type];
  const Icon = meta.icon;
  const scope = q.scope;
  return (
    <div className="border rounded-lg p-5 hover:shadow-md transition-shadow bg-white">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-slate-900 text-white text-xs font-bold flex-shrink-0">
          Q{idx}
        </span>
        <Icon className={`w-4 h-4 ${meta.color}`} />
        <span className={`text-xs font-semibold ${meta.color}`}>{meta.label}</span>
        {scope?.employer && (
          <span className="text-xs text-muted-foreground">· {scope.employer}{scope.project ? ` / ${scope.project}` : ""}</span>
        )}
        {q.difficulty && (
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            <span className="flex">
              {[1, 2, 3, 4, 5].map((n) => (
                <span key={n} className={n <= (q.difficulty ?? 3) ? "text-amber-400" : "text-slate-200"}>★</span>
              ))}
            </span>
          </span>
        )}
      </div>
      <div className="font-semibold text-slate-900 mb-3 leading-relaxed">{q.question}</div>
      <div className="text-xs font-bold text-blue-600 uppercase tracking-wider mb-1">Model Answer</div>
      <div className="text-slate-700 leading-relaxed space-y-3 mb-4">
        {(q.answer || "").split("\n\n").filter(Boolean).map((para, i) => (
          <p key={i}>{para}</p>
        ))}
      </div>
      {q.keyPoints && q.keyPoints.length > 0 && (
        <div className="mb-4 p-3 rounded-md bg-purple-50 border border-purple-100">
          <div className="text-xs font-bold text-purple-700 uppercase tracking-wider mb-2">Key takeaways to memorize</div>
          <ul className="space-y-1">
            {q.keyPoints.map((kp, i) => (
              <li key={i} className="text-sm text-slate-700 flex gap-2">
                <span className="text-purple-500 flex-shrink-0">▸</span>
                <span>{kp}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {q.followUps && q.followUps.length > 0 && (
        <div className="border-t pt-3">
          <button
            onClick={() => setShowFollowUps(!showFollowUps)}
            className="flex items-center gap-2 text-sm font-semibold text-emerald-700 hover:text-emerald-800"
          >
            <ChevronRight className={`w-4 h-4 transition-transform ${showFollowUps ? "rotate-90" : ""}`} />
            Likely interviewer follow-ups ({q.followUps.length})
          </button>
          {showFollowUps && (
            <div className="mt-3 space-y-3 pl-4">
              {q.followUps.map((rawFu, i) => {
                const fu = normalizeFollowUp(rawFu);
                return (
                <div key={i} className="border-l-2 border-emerald-200 pl-3">
                  <div className="font-medium text-emerald-800 text-sm">{fu.question}</div>
                  {fu.intent && (
                    <div className="text-xs text-muted-foreground italic mt-1">Why they ask: {fu.intent}</div>
                  )}
                  {fu.answer && (
                    <div className="text-sm text-slate-700 mt-2 leading-relaxed">{fu.answer}</div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
