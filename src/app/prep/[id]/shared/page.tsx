"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { Loader2, AlertCircle, Lock, ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { PrepContent, Question, QuestionType } from "@/lib/prep/types";

const TYPE_LABELS: Record<QuestionType, string> = {
  company: "Company Questions",
  project: "Project Questions",
  technical: "Technical Deep-Dive",
  coding: "Coding Exercises",
  system_design: "System Design",
  scenario: "Scenario Questions",
  behavioral: "Behavioral (STAR)",
  followup: "Interviewer Follow-ups",
};

const TYPE_ORDER: QuestionType[] = ["company", "project", "technical", "coding", "system_design", "scenario", "behavioral", "followup"];

export default function SharedPrepPage() {
  const params = useParams<{ id: string }>();
  const [content, setContent] = useState<(PrepContent & { candidateMode?: boolean; hideAnswers?: boolean }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token") || "";
    if (!token) {
      setError("Missing share token.");
      setLoading(false);
      return;
    }
    fetch(`/api/prep/${params.id}/shared?token=${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (!r.ok) {
          const data = await r.json().catch(() => ({}));
          throw new Error(data.error || "Failed to load");
        }
        return r.json();
      })
      .then((data) => setContent(data))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [params.id]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md text-center bg-white rounded-xl border border-slate-200 p-8 shadow-sm">
          <Lock className="w-10 h-10 text-slate-400 mx-auto mb-3" />
          <h1 className="text-xl font-bold text-slate-800 mb-2">Can't open this prep document</h1>
          <p className="text-sm text-slate-500">{error}</p>
          <p className="text-xs text-slate-400 mt-4">Ask the expert who shared it for a fresh link.</p>
        </div>
      </div>
    );
  }

  if (!content) return null;

  const hideAnswers = !!content.hideAnswers;
  const questionsByType = TYPE_ORDER.map((t) => ({
    type: t,
    items: content.questions.filter((q) => q.type === t),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Candidate-facing banner */}
      <div className="bg-gradient-to-r from-blue-600 to-indigo-600 text-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6">
          <div className="flex items-center gap-2 text-sm opacity-90 mb-1">
            <Sparkles className="w-4 h-4" /> Interview prep document
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold">{content.candidateName}</h1>
          {content.targetRole && <p className="text-blue-100 text-sm mt-1">Target role: {content.targetRole}</p>}
          {hideAnswers && (
            <div className="mt-3 inline-flex items-center gap-1.5 bg-white/20 rounded-full px-3 py-1 text-xs">
              <AlertCircle className="w-3.5 h-3.5" /> Self-prep mode — answers are hidden so you can practice.
            </div>
          )}
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Executive summary + skill gaps */}
        {!hideAnswers && content.executiveSummary && (
          <section className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-lg font-bold text-slate-800 mb-3">Executive summary</h2>
            <p className="text-slate-600 leading-relaxed whitespace-pre-wrap">{content.executiveSummary}</p>
            {content.skillGapMatrix?.length > 0 && (
              <div className="mt-4">
                <h3 className="text-sm font-semibold text-slate-700 mb-2">Skill gaps to address</h3>
                <div className="flex flex-wrap gap-2">
                  {content.skillGapMatrix.map((s, i) => (
                    <span
                      key={i}
                      className={`text-xs px-2 py-1 rounded-full border ${
                        s.level === "strong"
                          ? "bg-green-50 text-green-700 border-green-200"
                          : s.level === "related"
                          ? "bg-amber-50 text-amber-700 border-amber-200"
                          : "bg-red-50 text-red-700 border-red-200"
                      }`}
                    >
                      {s.skill}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Quick reference (pitches hidden in spoiler mode) */}
        {!hideAnswers && (content.quickReference?.thirtySecondPitch || content.quickReference?.twoMinutePitch) && (
          <section className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-lg font-bold text-slate-800 mb-3">Quick pitches</h2>
            {content.quickReference.thirtySecondPitch && (
              <div className="mb-3">
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">30-second pitch</h3>
                <p className="text-slate-600 text-sm leading-relaxed">{content.quickReference.thirtySecondPitch}</p>
              </div>
            )}
            {content.quickReference.twoMinutePitch && (
              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">2-minute pitch</h3>
                <p className="text-slate-600 text-sm leading-relaxed">{content.quickReference.twoMinutePitch}</p>
              </div>
            )}
          </section>
        )}

        {/* Questions grouped by type */}
        {questionsByType.map((group) => (
          <section key={group.type} className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
            <h2 className="text-lg font-bold text-slate-800 mb-1">{TYPE_LABELS[group.type]}</h2>
            <p className="text-xs text-slate-400 mb-4">{group.items.length} questions</p>
            <div className="space-y-4">
              {group.items.map((q, i) => (
                <SharedQuestion key={q.id} q={q} idx={i} hideAnswers={hideAnswers} />
              ))}
            </div>
          </section>
        ))}

        <footer className="text-center text-xs text-slate-400 py-6">
          Generated by Prep Studio · Shared with {content.candidateName} · {new Date(content.generatedAt).toLocaleDateString()}
        </footer>
      </div>
    </div>
  );
}

function SharedQuestion({ q, idx, hideAnswers }: { q: Question; idx: number; hideAnswers: boolean }) {
  const [open, setOpen] = useState(!hideAnswers);
  return (
    <div className="border border-slate-200 rounded-lg p-4">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-start gap-2 text-left w-full"
      >
        {hideAnswers ? (
          open ? <ChevronDown className="w-4 h-4 mt-0.5 text-slate-400 flex-shrink-0" /> : <ChevronRight className="w-4 h-4 mt-0.5 text-slate-400 flex-shrink-0" />
        ) : null}
        <div className="flex-1">
          <div className="text-xs text-slate-400 mb-1">Q{idx + 1}{q.scope?.employer ? ` · ${q.scope.employer}` : ""}</div>
          <p className="font-medium text-slate-800">{q.question}</p>
        </div>
      </button>
      {!hideAnswers && q.answer && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{q.answer}</p>
          {q.keyPoints?.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {q.keyPoints.map((k, i) => (
                <span key={i} className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded">{k}</span>
              ))}
            </div>
          )}
        </div>
      )}
      {hideAnswers && open && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <p className="text-xs text-slate-400 italic">Practice answering this out loud, then ask your expert to review.</p>
        </div>
      )}
      {q.followUps?.length > 0 && !hideAnswers && (
        <div className="mt-3 pl-3 border-l-2 border-slate-200">
          <div className="text-xs font-semibold text-slate-500 mb-1">Likely follow-ups</div>
          {q.followUps.map((fu, i) => (
            <div key={i} className="mb-2">
              <p className="text-sm text-slate-700">{fu.question}</p>
              {fu.answer && <p className="text-xs text-slate-500 mt-0.5">{fu.answer}</p>}
            </div>
          ))}
        </div>
      )}
      {q.followUps?.length > 0 && hideAnswers && (
        <div className="mt-2 pl-3 border-l-2 border-slate-200">
          <div className="text-xs font-semibold text-slate-500 mb-1">Practice these follow-ups too</div>
          {q.followUps.map((fu, i) => (
            <p key={i} className="text-sm text-slate-600 mb-1">{fu.question}</p>
          ))}
        </div>
      )}
    </div>
  );
}
