"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { CandidateRow } from "@/lib/types";
import { PREP_TEMPLATES } from "@/lib/prep/templates";
import {
  Sparkles, Loader2, AlertCircle, CheckCircle2, FileText, ExternalLink, RefreshCw,
  Upload, Share2, Copy, Check, Link2, Link2Off, Download,
} from "lucide-react";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidate: CandidateRow | null;
  onLinked: (prepDocId: string) => void;
}

const PIPELINE_STEPS = [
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

type Phase = "idle" | "submitting" | "polling" | "ready" | "failed";

/// Safely parse a fetch response as JSON. If the response is HTML (e.g. a
/// Vercel 404/500 error page) or the parse fails, return a descriptive error
/// object instead of throwing "Unexpected token '<'".
async function safeJson<T = any>(resp: Response): Promise<T> {
  const text = await resp.text();
  // Detect HTML responses (Vercel error pages start with <!DOCTYPE or <html)
  const trimmed = text.trimStart();
  if (trimmed.startsWith("<!") || trimmed.startsWith("<html") || trimmed.startsWith("<!DOCTYPE")) {
    throw new Error(
      `The server returned an HTML page instead of JSON (status ${resp.status}). ` +
      `This usually means the API route doesn't exist in this deployment — ` +
      `make sure you're testing on the latest production deployment, not an old preview URL.`
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Failed to parse server response as JSON (status ${resp.status}). Response: ${text.slice(0, 200)}`);
  }
}

export function CandidatePrepDialog({ open, onOpenChange, candidate, onLinked }: Props) {
  const [resumeText, setResumeText] = useState("");
  const [jdText, setJdText] = useState("");
  const [passcode, setPasscode] = useState("");
  const [template, setTemplate] = useState("generic");
  const [targetRound, setTargetRound] = useState<string>("0");
  const [useFeedback, setUseFeedback] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ step: number; label: string } | null>(null);
  const [prepDocId, setPrepDocId] = useState<string | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [finalPasscode, setFinalPasscode] = useState<string | null>(null);
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [hideAnswers, setHideAnswers] = useState(true);
  const [shareBusy, setShareBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const pollInFlightRef = useRef(false);
  const pollGenerationRef = useRef(0);
  const pollActiveRef = useRef(false);
  const knownPrepDocIdRef = useRef<string | null>(null);

  const hasPriorFeedback = !!(
    candidate &&
    (candidate.mock1Feedback || candidate.mock2Feedback || candidate.mock3Feedback || candidate.feedback)
  );

  const stopPolling = useCallback(() => {
    pollActiveRef.current = false;
    pollGenerationRef.current++;
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startPolling = useCallback(
    (id: string) => {
      knownPrepDocIdRef.current = id;
      stopPolling();
      pollActiveRef.current = true;
      const myGeneration = pollGenerationRef.current;
      const POLL_INTERVAL_MS = 3000;
      const MAX_CONSECUTIVE_ERRORS = 5;
      const MAX_POLL_DURATION_MS = 12 * 60 * 1000;
      const pollStartedAt = Date.now();
      let consecutiveErrors = 0;

      const pollOnce = async () => {
        if (!pollActiveRef.current) return;
        if (myGeneration !== pollGenerationRef.current) return;
        if (pollInFlightRef.current) return;
        pollInFlightRef.current = true;

        try {
          const resp = await fetch(`/api/candidates/${candidate?.id}/prep`);
          if (myGeneration !== pollGenerationRef.current) return;
          if (!resp.ok) { consecutiveErrors++; return; }
          const data = await safeJson(resp);
          if (myGeneration !== pollGenerationRef.current) return;
          consecutiveErrors = 0;
          const docId = data.prepDocId || knownPrepDocIdRef.current;
          if (docId) { setProgress({ step: data.step ?? 0, label: data.stepLabel || "Working…" }); }
          if (data.status === "ready" && data.prepDocId) {
            stopPolling(); setPhase("ready");
            setViewerUrl(`/prep/${data.prepDocId}?passcode=${encodeURIComponent(data.passcode)}`);
            setFinalPasscode(data.passcode);
            return;
          }
          if (data.status === "failed" && data.prepDocId) {
            stopPolling(); setPhase("failed");
            setError(data.error || "Generation failed");
            return;
          }
        } catch (err) {
          if (myGeneration !== pollGenerationRef.current) return;
          consecutiveErrors++;
        } finally {
          if (myGeneration === pollGenerationRef.current) { pollInFlightRef.current = false; }
        }

        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          stopPolling(); setPhase("failed");
          setError("Lost connection to the server. Please close and try again.");
          return;
        }
        if (Date.now() - pollStartedAt >= MAX_POLL_DURATION_MS) {
          stopPolling(); setPhase("polling");
          setError("Generation is taking longer than usual. It's still running in the background — close this dialog and reopen it in a few minutes to check progress.");
          return;
        }
        if (pollActiveRef.current && myGeneration === pollGenerationRef.current) {
          pollRef.current = setTimeout(pollOnce, POLL_INTERVAL_MS);
        }
      };
      void pollOnce();
    },
    [candidate?.id, stopPolling]
  );

  const onLinkedRef = useRef(onLinked);
  onLinkedRef.current = onLinked;
  const startPollingRef = useRef(startPolling);
  startPollingRef.current = startPolling;

  useEffect(() => {
    if (open && candidate) {
      setResumeText(candidate.resumeText ?? "");
      setJdText(""); setPasscode(""); setTemplate("generic");
      setTargetRound("0"); setUseFeedback(true); setPhase("idle");
      setError(null); setProgress(null); setPrepDocId(null);
      knownPrepDocIdRef.current = null; setViewerUrl(null);
      setFinalPasscode(null); setShareToken(null);
      setHideAnswers(true); setCopied(false);
      if (candidate.prepDocId) {
        fetch(`/api/candidates/${candidate.id}/prep`)
          .then((r) => (r.ok ? safeJson(r) : null))
          .then((data) => {
            if (!data) return;
            if (data.shareToken) { setShareToken(data.shareToken); setHideAnswers(data.hideAnswers ?? true); }
            if (data.prepDocId && (data.status === "pending" || data.status === "generating")) {
              knownPrepDocIdRef.current = data.prepDocId;
              setPrepDocId(data.prepDocId); setFinalPasscode(data.passcode);
              setViewerUrl(`/prep/${data.prepDocId}?passcode=${encodeURIComponent(data.passcode)}`);
              setProgress({ step: data.step ?? 0, label: data.stepLabel || "Working…" });
              setPhase("polling");
              onLinkedRef.current(data.prepDocId);
              startPollingRef.current(data.prepDocId);
            } else if (data.prepDocId && data.status === "ready") {
              setPrepDocId(data.prepDocId); setFinalPasscode(data.passcode);
              setViewerUrl(`/prep/${data.prepDocId}?passcode=${encodeURIComponent(data.passcode)}`);
              setPhase("ready");
              onLinkedRef.current(data.prepDocId);
            }
          })
          .catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidate?.id]);

  useEffect(() => {
    if (!open) { stopPolling(); }
    return () => { stopPolling(); };
  }, [open, stopPolling]);

  const cancelGeneration = async () => {
    stopPolling(); setPhase("idle"); setError(null); setProgress(null);
    if (candidate?.id) {
      try { await fetch(`/api/candidates/${candidate.id}/prep`, { method: "DELETE" }); } catch {}
    }
  };

  const generate = async () => {
    setError(null);
    if (resumeText.trim().length < 100) { setError("Please paste the candidate's resume (at least 100 characters)."); return; }
    setPhase("submitting"); setProgress({ step: 0, label: "Starting…" });
    try {
      const resp = await fetch(`/api/candidates/${candidate?.id}/prep`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resumeText: resumeText.trim(),
          jobDescription: jdText.trim() || undefined,
          passcode: passcode.trim() || undefined,
          template,
          targetRound: targetRound !== "0" ? parseInt(targetRound, 10) : undefined,
          priorFeedback: useFeedback && hasPriorFeedback ? "" : undefined,
        }),
      });
      const data = await safeJson(resp);
      if (!resp.ok) {
        if (resp.status === 409 && data.prepDocId) {
          setPrepDocId(data.prepDocId); setViewerUrl(data.viewerUrl);
          setFinalPasscode(data.passcode);
          onLinkedRef.current(data.prepDocId);
          setProgress({ step: data.step ?? 0, label: data.stepLabel || "Working…" });
          setPhase("polling");
          startPollingRef.current(data.prepDocId);
          return;
        }
        setError(data.error || "Failed to start generation");
        setPhase("failed");
        return;
      }
      setPrepDocId(data.prepDocId); setViewerUrl(data.viewerUrl);
      setFinalPasscode(data.passcode);
      onLinkedRef.current(data.prepDocId);
      setPhase("polling");
      startPollingRef.current(data.prepDocId);
    } catch (err) {
      setError((err as Error)?.message || "Generation failed");
      setPhase("failed");
    }
  };

  const handlePdfUpload = async (file: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setError("PDF too large (max 5 MB)."); return; }
    setUploading(true); setError(null);
    try {
      const form = new FormData(); form.append("resume", file);
      const resp = await fetch("/api/prep/upload-pdf", { method: "POST", body: form });
      const data = await safeJson(resp);
      if (!resp.ok) { setError(data.error || "PDF extraction failed"); return; }
      if (!data.text || data.text.trim().length < 100) { setError("Couldn't extract enough text from this PDF. Try pasting the resume manually."); return; }
      setResumeText(data.text);
    } catch (err) { setError((err as Error)?.message || "PDF upload failed"); }
    finally { setUploading(false); }
  };

  const share = async (action: "enable" | "disable" | "rotate" | "update") => {
    if (!candidate?.prepDocId && !prepDocId) return;
    setShareBusy(true);
    try {
      const resp = await fetch(`/api/candidates/${candidate?.id}/prep/share`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, hideAnswers }),
      });
      const data = await safeJson(resp);
      if (!resp.ok) { setError(data.error || "Share update failed"); return; }
      setShareToken(data.shareToken); setHideAnswers(data.hideAnswers);
    } catch (err) { setError((err as Error)?.message || "Share update failed"); }
    finally { setShareBusy(false); }
  };

  const shareUrl = shareToken && (candidate?.prepDocId || prepDocId)
    ? `${window.location.origin}/prep/${candidate?.prepDocId || prepDocId}/shared?token=${encodeURIComponent(shareToken)}`
    : null;

  const copyShareUrl = async () => {
    if (!shareUrl) return;
    try { await navigator.clipboard.writeText(shareUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
  };

  if (!candidate) return null;
  const isGenerating = phase === "submitting" || phase === "polling";
  const showForm = phase === "idle" || phase === "failed";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <Sparkles className="w-5 h-5 text-blue-600" />
            Prep document — {candidate.candidateName}
          </DialogTitle>
          <DialogDescription>
            Generate an AI interview prep document for this candidate. The expert who owns the candidate (and admins) can view the result via the link. Takes ~3-5 minutes.
          </DialogDescription>
        </DialogHeader>

        {showForm && (
          <div className="space-y-4 py-2">
            {error && (
              <div className="flex items-start gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {error}
              </div>
            )}
            <div>
              <div className="flex items-center justify-between mb-1">
                <Label htmlFor="resume">Resume text</Label>
                <label className="cursor-pointer">
                  <span className="inline-flex items-center gap-1 text-xs text-blue-700 hover:text-blue-800">
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    {uploading ? "Extracting…" : "Upload PDF"}
                  </span>
                  <input type="file" accept="application/pdf,.pdf" className="hidden" disabled={uploading}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handlePdfUpload(f); e.target.value = ""; }}
                  />
                </label>
              </div>
              <Textarea id="resume" value={resumeText} onChange={(e) => setResumeText(e.target.value)}
                placeholder="Paste the candidate's full resume text, or upload a PDF above…"
                className="min-h-[180px] font-mono text-xs"
              />
              <div className="text-xs text-muted-foreground mt-1">
                {resumeText.length.toLocaleString()} characters · saved on the candidate for reuse
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="template">Interview style template</Label>
                <Select value={template} onValueChange={setTemplate}>
                  <SelectTrigger id="template"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PREP_TEMPLATES.map((t) => (<SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>))}
                  </SelectContent>
                </Select>
                <div className="text-xs text-muted-foreground mt-1">
                  {PREP_TEMPLATES.find((t) => t.key === template)?.description}
                </div>
              </div>
              <div>
                <Label htmlFor="round">Target mock round</Label>
                <Select value={targetRound} onValueChange={setTargetRound}>
                  <SelectTrigger id="round"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">Any / first mock</SelectItem>
                    <SelectItem value="1">Mock 1</SelectItem>
                    <SelectItem value="2">Mock 2</SelectItem>
                    <SelectItem value="3">Mock 3</SelectItem>
                  </SelectContent>
                </Select>
                <div className="text-xs text-muted-foreground mt-1">
                  Picking round 2/3 + feedback loop tunes the prep to prior weak areas.
                </div>
              </div>
            </div>
            {hasPriorFeedback && (
              <div className="flex items-start gap-3 p-3 rounded-md bg-blue-50 border border-blue-200">
                <Switch checked={useFeedback} onCheckedChange={setUseFeedback} id="feedback-loop" className="mt-0.5" />
                <div className="flex-1">
                  <Label htmlFor="feedback-loop" className="text-sm font-medium text-blue-900 cursor-pointer">
                    Feedback loop — emphasize prior weak areas
                  </Label>
                  <p className="text-xs text-blue-700 mt-0.5">
                    Feeds this candidate's mock 1/2/3 feedback back into the regeneration so the new prep doubles down on the gaps flagged last time.
                  </p>
                </div>
              </div>
            )}
            <div>
              <Label htmlFor="jd">Target job description <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Textarea id="jd" value={jdText} onChange={(e) => setJdText(e.target.value)}
                placeholder="Paste a job description to customize the prep for that role…"
                className="min-h-[100px] font-mono text-xs"
              />
            </div>
            <div>
              <Label htmlFor="passcode">Access passcode <span className="text-muted-foreground font-normal">(optional — auto-generated)</span></Label>
              <Input id="passcode" value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="Leave blank to auto-generate" />
            </div>
          </div>
        )}

        {isGenerating && progress && (
          <div className="py-4 space-y-4">
            <div className="text-center">
              <Loader2 className="w-10 h-10 text-blue-600 animate-spin mx-auto mb-3" />
              <h3 className="font-semibold text-lg">Generating prep document…</h3>
              <p className="text-sm text-muted-foreground">
                Step {progress.step + 1} of {PIPELINE_STEPS.length}: {progress.label}
              </p>
            </div>
            {error && (
              <div className="flex items-start gap-2 p-3 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" /> {error}
              </div>
            )}
            <Progress value={((progress.step + 1) / PIPELINE_STEPS.length) * 100} />
            <div className="max-h-48 overflow-y-auto space-y-1 text-xs">
              {PIPELINE_STEPS.map((label, i) => {
                const done = progress.step > i;
                const current = progress.step === i;
                return (
                  <div key={i} className={`flex items-center gap-2 p-1.5 rounded ${current ? "bg-blue-50" : ""}`}>
                    <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0 ${done ? "bg-green-500 text-white" : current ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-400"}`}>
                      {done ? "✓" : i + 1}
                    </span>
                    <span className={done || current ? "text-slate-700" : "text-slate-400"}>{label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {phase === "ready" && (
          <div className="py-6 space-y-4">
            <div className="text-center space-y-3">
              <CheckCircle2 className="w-12 h-12 text-green-600 mx-auto" />
              <h3 className="font-semibold text-lg">Prep document is ready!</h3>
              <p className="text-sm text-muted-foreground">
                The document has been generated and linked to {candidate.candidateName}. You can open it now or regenerate it later.
              </p>
              {finalPasscode && (
                <div className="text-xs text-muted-foreground bg-slate-50 rounded p-2 inline-block">
                  Passcode: <code className="font-mono font-semibold">{finalPasscode}</code>
                </div>
              )}
            </div>
            <div className="border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Share2 className="w-4 h-4 text-blue-600" />
                <h4 className="font-semibold text-sm">Share with candidate</h4>
              </div>
              <p className="text-xs text-muted-foreground">
                Generate a read-only link the candidate can open without logging in. Separate from your expert passcode, so you can revoke it anytime.
              </p>
              <div className="flex items-center justify-between gap-3 py-1">
                <div>
                  <div className="text-sm font-medium">Spoiler-free mode</div>
                  <div className="text-xs text-muted-foreground">Hide model answers &amp; pitches so the candidate can practice.</div>
                </div>
                <Switch checked={hideAnswers} onCheckedChange={(v) => { setHideAnswers(v); if (shareToken) share("update"); }} disabled={shareBusy} />
              </div>
              {shareToken && shareUrl ? (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <Input readOnly value={shareUrl} className="text-xs font-mono" />
                    <Button size="sm" variant="outline" onClick={copyShareUrl} disabled={shareBusy}>
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? "Copied" : "Copy"}
                    </Button>
                  </div>
                  <div className="flex gap-2">
                    <Button asChild size="sm" variant="outline">
                      <a href={shareUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="w-3.5 h-3.5 mr-1" /> Preview</a>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => share("rotate")} disabled={shareBusy}>
                      <RefreshCw className="w-3.5 h-3.5 mr-1" /> Rotate link
                    </Button>
                    <Button size="sm" variant="outline" className="text-rose-600" onClick={() => share("disable")} disabled={shareBusy}>
                      <Link2Off className="w-3.5 h-3.5 mr-1" /> Revoke
                    </Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" onClick={() => share("enable")} disabled={shareBusy}>
                  <Link2 className="w-3.5 h-3.5 mr-1" /> Create share link
                </Button>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 flex-wrap">
          {phase === "ready" && viewerUrl && (
            <Button asChild>
              <a href={viewerUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="w-4 h-4 mr-1.5" /> Open prep document
              </a>
            </Button>
          )}
          {phase === "ready" && finalPasscode && prepDocId && (
            <>
              <Button asChild variant="outline">
                <a href={`/api/prep/${prepDocId}/docx?passcode=${encodeURIComponent(finalPasscode)}`} target="_blank" rel="noopener noreferrer">
                  <Download className="w-4 h-4 mr-1.5" /> Word
                </a>
              </Button>
              <Button asChild variant="outline">
                <a href={`/api/prep/${prepDocId}/pdf?passcode=${encodeURIComponent(finalPasscode)}`} target="_blank" rel="noopener noreferrer">
                  <Download className="w-4 h-4 mr-1.5" /> PDF
                </a>
              </Button>
            </>
          )}
          {showForm && (
            <Button onClick={generate} disabled={resumeText.trim().length < 100}
              className="bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700">
              <Sparkles className="w-4 h-4 mr-1.5" /> Generate prep document
            </Button>
          )}
          {phase === "ready" && (
            <Button variant="outline" onClick={() => { setPhase("idle"); setError(null); setProgress(null); }}>
              <RefreshCw className="w-4 h-4 mr-1.5" /> Regenerate
            </Button>
          )}
          <Button variant="outline" onClick={() => {
            if (isGenerating) { void cancelGeneration(); } else { stopPolling(); onOpenChange(false); }
          }}>
            {phase === "ready" ? "Close" : "Cancel"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
