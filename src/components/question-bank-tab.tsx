"use client";

import { useState, useEffect, useCallback } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Search, Star, Loader2, Database, ChevronDown, ChevronRight, FileText } from "lucide-react";

interface BankEntry {
  id: string;
  prepDocId: string | null;
  candidateName: string | null;
  type: string;
  question: string;
  answer: string | null;
  keyPoints: string[];
  difficulty: number | null;
  tags: string | null;
  notes: string | null;
  starred: boolean;
}

const TYPE_LABELS: Record<string, string> = {
  company: "Company", project: "Project", technical: "Technical", coding: "Coding",
  system_design: "System Design", scenario: "Scenario", behavioral: "Behavioral", followup: "Follow-up",
};

export function QuestionBankTab() {
  const [entries, setEntries] = useState<BankEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [starredOnly, setStarredOnly] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editNotes, setEditNotes] = useState<BankEntry | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set("q", search);
      if (typeFilter !== "all") params.set("type", typeFilter);
      if (starredOnly) params.set("starred", "1");
      const resp = await fetch(`/api/question-bank?${params}`);
      if (resp.ok) {
        const data = await resp.json();
        setEntries(data.entries || []);
      }
    } catch {} finally { setLoading(false); }
  }, [search, typeFilter, starredOnly]);

  useEffect(() => { load(); }, [load]);

  const toggleStar = async (id: string, starred: boolean) => {
    try {
      await fetch(`/api/question-bank`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, starred: !starred }),
      });
      setEntries((cur) => cur.map((e) => e.id === id ? { ...e, starred: !starred } : e));
    } catch {}
  };

  const saveNotes = async () => {
    if (!editNotes) return;
    try {
      await fetch(`/api/question-bank`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editNotes.id, notes: editNotes.notes }),
      });
      setEntries((cur) => cur.map((e) => e.id === editNotes.id ? editNotes : e));
    } catch {} finally { setEditNotes(null); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search questions..." className="pl-8" />
        </div>
        <Button variant={typeFilter === "all" ? "default" : "outline"} size="sm" onClick={() => setTypeFilter("all")}>All Types</Button>
        <Button variant={starredOnly ? "default" : "outline"} size="sm" onClick={() => setStarredOnly(!starredOnly)}><Star className="h-4 w-4 mr-1" /> Starred</Button>
      </div>
      <div className="text-sm text-slate-500">{entries.length} questions</div>
      {loading ? (
        <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
      ) : entries.length === 0 ? (
        <div className="text-center py-12 text-slate-400">
          <Database className="h-12 w-12 mx-auto mb-3 opacity-30" />
          No questions found. Generate prep documents to populate the question bank.
        </div>
      ) : (
        <div className="space-y-2">
          {entries.map((e) => (
            <div key={e.id} className="rounded-lg border bg-white">
              <div className="flex items-start gap-3 p-3">
                <button onClick={() => toggleStar(e.id, e.starred)} className="mt-0.5">
                  <Star className={`h-4 w-4 ${e.starred ? "fill-amber-400 text-amber-400" : "text-slate-300"}`} />
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <Badge variant="outline" className="text-xs">{TYPE_LABELS[e.type] || e.type}</Badge>
                    {e.difficulty && <Badge variant="outline" className="text-xs">Diff: {e.difficulty}</Badge>}
                    {e.candidateName && <span className="text-xs text-slate-500">{e.candidateName}</span>}
                  </div>
                  <p className="text-sm text-slate-700 line-clamp-2">{e.question}</p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                  {expanded === e.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </Button>
              </div>
              {expanded === e.id && (
                <div className="border-t px-3 py-3 space-y-3 bg-slate-50">
                  {e.answer && (
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">Answer</div>
                      <p className="text-sm text-slate-700 whitespace-pre-wrap">{e.answer}</p>
                    </div>
                  )}
                  {e.keyPoints && e.keyPoints.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">Key Points</div>
                      <ul className="text-sm text-slate-700 list-disc pl-5 space-y-0.5">
                        {e.keyPoints.map((p, i) => <li key={i}>{p}</li>)}
                      </ul>
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setEditNotes(e)}>Edit Notes</Button>
                    {e.notes && <span className="text-xs text-slate-500">Notes: {e.notes}</span>}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {editNotes && (
        <Dialog open={!!editNotes} onOpenChange={(o) => !o && setEditNotes(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Edit Notes</DialogTitle></DialogHeader>
            <Textarea value={editNotes.notes || ""} onChange={(e) => setEditNotes({ ...editNotes, notes: e.target.value })} className="min-h-[100px]" />
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditNotes(null)}>Cancel</Button>
              <Button onClick={saveNotes}>Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
