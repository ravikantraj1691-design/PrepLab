"use client";

import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { FileText, Upload, Sparkles, Loader2, FileUp, ArrowRight, CheckCircle2, AlertCircle } from "lucide-react";

export default function PrepLandingPage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"idle" | "generating" | "done" | "error">("idle");
  const [uploading, setUploading] = useState(false);
  const [resumeText, setResumeText] = useState("");
  const [jdText, setJdText] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ step: number; label: string } | null>(null);
  const pollTimer = null as NodeJS.Timeout | null; // legacy; polling now uses timerRef + stopPollingRef
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const stopPollingRef = useRef<(() => void) | null>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploading(true);
    setFileName(file.name);
    try {
      const formData = new FormData();
      formData.append("resume", file);
      const resp = await fetch("/api/prep/upload-pdf", { method: "POST", body: formData });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || "Failed to parse PDF");
        setUploading(false);
        setFileName(null);
        return;
      }
      setResumeText(data.text);
      setUploading(false);
    } catch (err) {
      setError((err as Error)?.message || "Upload failed");
      setUploading(false);
      setFileName(null);
    }
  };

  const generate = async () => {
    setError(null);
    if (resumeText.trim().length < 100) {
      setError("Please provide your resume (paste text or upload a PDF). Need at least 100 characters.");
      return;
    }
    if (passcode.trim().length < 3) {
      setError("Please choose a passcode (at least 3 characters) to protect your prep doc.");
      return;
    }
    setMode("generating");
    setProgress({ step: 0, label: "Starting…" });
    try {
      // Kick off generation. The server awaits the full pipeline (up to 250s).
      // We show a progress UI immediately; if the request is still pending
      // after 25s, we start polling the status endpoint as a fallback.
      const createResp = await fetch("/api/prep/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resumeText,
          jobDescription: jdText.trim() || undefined,
          passcode: passcode.trim(),
          resumeSource: fileName ? "pdf" : "text",
        }),
      });
      const data = await createResp.json();
      if (!createResp.ok) {
        setError(data.error || "Failed to start generation");
        setMode("error");
        return;
      }
      // data has { id, status, step, stepLabel }
      if (data.status === "ready") {
        setMode("done");
        setTimeout(() => router.push(`/prep/${data.id}?passcode=${encodeURIComponent(passcode.trim())}`), 800);
        return;
      }
      if (data.status === "failed") {
        setError(data.error || "Generation failed");
        setMode("error");
        return;
      }
      // Still generating — poll status.
      pollStatus(data.id);
    } catch (err) {
      setError((err as Error)?.message || "Generation failed");
      setMode("error");
    }
  };

  const pollStatus = (id: string) => {
    // Recursive setTimeout (NOT setInterval) so a new poll only fires AFTER
    // the previous one completes — no overlapping requests even on slow
    // networks. Cleanup happens via stopPolling() on unmount / success / failure.
    //
    // Generation counter replaces AbortController: when stop() is called, we
    // increment the generation. In-flight fetches complete naturally and their
    // results are discarded via the generation check. This avoids the
    // AbortError that Chrome DevTools "Pause on uncaught exceptions" would
    // intercept, freezing the JS event loop and causing requests to pile up.
    const POLL_MS = 3000;
    let active = true;
    let inFlight = false;
    let generation = 0;

    const stop = () => {
      active = false;
      generation++;
    };

    // Expose stop for the unmount cleanup below.
    stopPollingRef.current = stop;

    const pollOnce = async () => {
      if (!active) return;
      const myGen = generation;
      if (inFlight) return;
      inFlight = true;
      try {
        const resp = await fetch(`/api/prep/${id}?passcode=${encodeURIComponent(passcode.trim())}`);
        if (myGen !== generation) return; // stale — stop() was called
        const data = await resp.json();
        if (myGen !== generation) return; // stale after json parse
        if (resp.status === 401) {
          stop();
          setError("Passcode verification failed");
          setMode("error");
          return;
        }
        setProgress({ step: data.step, label: data.stepLabel || "Working…" });
        if (data.status === "ready") {
          stop();
          setMode("done");
          setTimeout(() => router.push(`/prep/${id}?passcode=${encodeURIComponent(passcode.trim())}`), 800);
          return;
        }
        if (data.status === "failed") {
          stop();
          setError(data.error || "Generation failed");
          setMode("error");
          return;
        }
      } catch (err) {
        if (myGen !== generation) return; // stale
        // Network blip — keep polling.
      } finally {
        if (myGen === generation) {
          inFlight = false;
        }
      }
      if (active && myGen === generation) {
        timerRef.current = setTimeout(pollOnce, POLL_MS);
      }
    };

    void pollOnce();
    // No setPollTimer — timerRef + stopPollingRef handle cleanup now.
  };

  // Cleanup on unmount — cancel any pending timer + in-flight fetch.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (stopPollingRef.current) stopPollingRef.current();
    };
  }, []);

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

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50">
      {/* Header */}
      <header className="border-b bg-white/80 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 grid place-items-center">
              <Sparkles className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="font-bold text-lg leading-none">Prep Studio</div>
              <div className="text-xs text-muted-foreground">AI Interview Preparation</div>
            </div>
          </div>
          <a href="/" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
            ← Back to Mock Tracker
          </a>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-12">
        {/* Hero */}
        {mode === "idle" && (
          <div className="text-center mb-10">
            <h1 className="text-4xl font-bold tracking-tight mb-3 bg-gradient-to-r from-slate-900 to-slate-600 bg-clip-text text-transparent">
              Generate your personalized interview prep doc
            </h1>
            <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
              Upload your resume — our AI analyzes every company, role, project, and skill, then generates
              company-wise and project-wise questions, model answers, technical deep-dives, coding exercises,
              system design, behavioral STAR stories, and the interviewer follow-ups you&apos;ll actually face.
            </p>
            <div className="flex flex-wrap justify-center gap-2 mt-6">
              {["8 question types", "Per-project depth", "Follow-up prep", "Skill gap matrix", "PDF + DOCX export"].map((tag) => (
                <span key={tag} className="px-3 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-medium border border-blue-100">
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Form */}
        {mode === "idle" && (
          <Card className="shadow-lg border-slate-200">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-blue-600" />
                Step 1 — Provide your resume
              </CardTitle>
              <CardDescription>Upload a PDF or paste your resume text. Everything stays private — only you can access the result with your passcode.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Upload zone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 rounded-lg p-6 text-center cursor-pointer hover:border-blue-400 hover:bg-blue-50/50 transition-colors"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={handleFileUpload}
                />
                {uploading ? (
                  <div className="flex items-center justify-center gap-2 text-blue-600">
                    <Loader2 className="w-5 h-5 animate-spin" /> Parsing PDF…
                  </div>
                ) : fileName ? (
                  <div className="flex items-center justify-center gap-2 text-green-600">
                    <CheckCircle2 className="w-5 h-5" /> {fileName} parsed ({resumeText.length.toLocaleString()} chars)
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 text-slate-500">
                    <FileUp className="w-8 h-8" />
                    <div className="font-medium">Click to upload a PDF resume</div>
                    <div className="text-xs">Max 5 MB · text-based PDFs work best</div>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <div className="flex-1 h-px bg-slate-200" />OR<div className="flex-1 h-px bg-slate-200" />
              </div>

              <div>
                <Label htmlFor="resume">Paste resume text</Label>
                <Textarea
                  id="resume"
                  value={resumeText}
                  onChange={(e) => setResumeText(e.target.value)}
                  placeholder="Paste your full resume text here…"
                  className="min-h-[160px] font-mono text-xs"
                />
                <div className="text-xs text-muted-foreground mt-1">{resumeText.length.toLocaleString()} characters</div>
              </div>

              {/* JD (optional) */}
              <div>
                <Label htmlFor="jd">Target job description <span className="text-muted-foreground font-normal">(optional — customize the prep)</span></Label>
                <Textarea
                  id="jd"
                  value={jdText}
                  onChange={(e) => setJdText(e.target.value)}
                  placeholder="Paste a job description to customize the prep for that specific role…"
                  className="min-h-[100px] font-mono text-xs"
                />
                <div className="text-xs text-muted-foreground mt-1">Without a JD, the prep is generated from your resume alone — covering every role, project, and skill.</div>
              </div>

              {/* Passcode */}
              <div>
                <Label htmlFor="passcode">Access passcode</Label>
                <Input
                  id="passcode"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Choose a passcode to protect your prep doc"
                />
                <div className="text-xs text-muted-foreground mt-1">Anyone with the link + passcode can view. Keep it private.</div>
              </div>

              {error && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {error}
                </div>
              )}

              <Button
                onClick={generate}
                size="lg"
                className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700"
                disabled={resumeText.trim().length < 100 || passcode.trim().length < 3}
              >
                <Sparkles className="w-4 h-4 mr-2" /> Generate my prep document
                <ArrowRight className="w-4 h-4 ml-2" />
              </Button>
              <div className="text-xs text-center text-muted-foreground">Takes ~3-5 minutes. Keep this tab open.</div>
            </CardContent>
          </Card>
        )}

        {/* Progress */}
        {mode === "generating" && progress && (
          <Card className="shadow-lg border-slate-200">
            <CardContent className="py-10">
              <div className="text-center mb-8">
                <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-blue-100 mb-4">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                </div>
                <h2 className="text-2xl font-bold mb-2">Generating your prep document</h2>
                <p className="text-muted-foreground">This usually takes 3-5 minutes. Keep this tab open.</p>
              </div>
              <div className="max-w-md mx-auto space-y-2">
                {STEPS.map((label, i) => {
                  const stepNum = i;
                  const isDone = progress.step > stepNum;
                  const isCurrent = progress.step === stepNum;
                  const isPending = progress.step < stepNum;
                  return (
                    <div
                      key={i}
                      className={`flex items-center gap-3 p-2 rounded-md transition-colors ${
                        isCurrent ? "bg-blue-50" : ""
                      }`}
                    >
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 ${
                          isDone
                            ? "bg-green-500 text-white"
                            : isCurrent
                            ? "bg-blue-600 text-white"
                            : "bg-slate-200 text-slate-400"
                        }`}
                      >
                        {isDone ? "✓" : isCurrent ? <Loader2 className="w-3 h-3 animate-spin" /> : i + 1}
                      </div>
                      <div className={`text-sm ${isPending ? "text-slate-400" : "text-slate-700"}`}>{label}</div>
                    </div>
                  );
                })}
              </div>
              <div className="text-center text-xs text-muted-foreground mt-6">
                Step {progress.step + 1} of {STEPS.length}: {progress.label}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Done */}
        {mode === "done" && (
          <Card className="shadow-lg border-slate-200">
            <CardContent className="py-16 text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-green-100 mb-4">
                <CheckCircle2 className="w-8 h-8 text-green-600" />
              </div>
              <h2 className="text-2xl font-bold mb-2">Your prep document is ready!</h2>
              <p className="text-muted-foreground mb-6">Redirecting you to the document…</p>
              <Loader2 className="w-5 h-5 text-blue-600 animate-spin mx-auto" />
            </CardContent>
          </Card>
        )}

        {/* Error */}
        {mode === "error" && (
          <Card className="shadow-lg border-red-200">
            <CardContent className="py-10 text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-red-100 mb-4">
                <AlertCircle className="w-8 h-8 text-red-600" />
              </div>
              <h2 className="text-2xl font-bold mb-2">Generation failed</h2>
              <p className="text-muted-foreground mb-6">{error}</p>
              <Button onClick={() => { setMode("idle"); setError(null); }}>Try again</Button>
            </CardContent>
          </Card>
        )}
      </main>

      <footer className="border-t mt-20 py-6 text-center text-xs text-muted-foreground">
        Prep Studio · Powered by Mock Tracker
      </footer>
    </div>
  );
}
