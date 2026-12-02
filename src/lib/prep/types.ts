// Type definitions for the AI-generated prep document.
// The full document is stored in DB as JSON.stringify(PrepContent).

export interface ResumeAnalysis {
  candidateName: string;
  contactInfo: { email?: string; phone?: string; location?: string; linkedin?: string };
  summary: string;
  skills: { technical: string[]; tools: string[]; soft: string[] };
  employers: Employer[];
  education: { degree: string; institution: string; year?: string }[];
  certifications: string[];
  totalYearsExperience: number;
}

export interface Employer {
  name: string;
  role: string;
  duration: string;
  location?: string;
  projects: Project[];
}

export interface Project {
  name: string;
  description: string;
  technologies: string[];
  responsibilities: string[];
  achievements: string[];
}

export interface JDAnalysis {
  title: string;
  company?: string;
  location?: string;
  compensation?: string;
  travel?: string;
  responsibilities: string[];
  requiredSkills: { must: string[]; nice: string[] };
  roleType: string;
  keyThemes: string[];
}

export type QuestionType = "technical" | "coding" | "system_design" | "scenario" | "behavioral" | "company" | "project" | "followup";

export interface Question {
  id: string;
  type: QuestionType;
  question: string;
  answer: string;
  keyPoints: string[];
  followUps: FollowUp[];
  scope?: { employer?: string; project?: string };
  difficulty?: number;
  targetTimeSec?: number;
  coding?: {
    title: string;
    problemStatement: string;
    examples: { input: string; output: string; explanation?: string }[];
    constraints: string[];
    starterCode: { language: string; code: string }[];
    solution: string;
    complexity?: { time: string; space: string };
    testCases?: { input: string; expected: string }[];
    topics?: string[];
  };
}

export interface FollowUp {
  question: string;
  answer: string;
  intent: string;
}

export interface SkillGap {
  skill: string;
  level: "strong" | "related" | "gap";
  evidence: string;
}

export interface PrepContent {
  version: number;
  candidateName: string;
  targetRole: string;
  generatedAt: string;
  resumeSource: "text" | "pdf";
  hasJD: boolean;
  executiveSummary: string;
  skillGapMatrix: SkillGap[];
  questions: Question[];
  byEmployer: { employer: string; questionIds: string[] }[];
  quickReference: {
    metrics: { label: string; value: string }[];
    topQuestions: { id: string; title: string }[];
    thirtySecondPitch: string;
    twoMinutePitch: string;
  };
  pipelineStats: {
    resumeAnalysis: ResumeAnalysis;
    jdAnalysis: JDAnalysis | null;
    totalQuestions: number;
    totalFollowUps: number;
    generationTimeMs: number;
  };
}

export interface PipelineStep {
  index: number;
  key: string;
  label: string;
  status: "pending" | "running" | "done" | "failed";
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export const PIPELINE_STEPS: { key: string; label: string }[] = [
  { key: "analyze_resume", label: "Analyzing resume — extracting employers, projects, skills, metrics" },
  { key: "analyze_jd", label: "Analyzing job description — required skills, responsibilities, role context" },
  { key: "exec_summary", label: "Writing executive summary + skill gap matrix" },
  { key: "company_questions", label: "Generating company-wise questions + answers + follow-ups" },
  { key: "project_questions", label: "Generating project-wise questions + answers + follow-ups" },
  { key: "technical_questions", label: "Generating technical deep-dive questions + follow-ups" },
  { key: "coding_questions", label: "Generating coding exercises with solutions" },
  { key: "system_design_questions", label: "Generating system design questions + architectures" },
  { key: "scenario_questions", label: "Generating scenario-based questions" },
  { key: "behavioral_questions", label: "Generating behavioral (STAR) questions" },
  { key: "followups", label: "Generating interviewer follow-ups + cross-questioning prep" },
  { key: "quick_reference", label: "Building quick reference — pitches, metrics, top questions" },
  { key: "assemble", label: "Assembling final document" },
];
