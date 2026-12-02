// Role/company-specific prep templates.
export interface PrepTemplate {
  key: string;
  label: string;
  description: string;
  guidance: string;
  emphasis: Partial<Record<"company" | "project" | "technical" | "coding" | "system_design" | "scenario" | "behavioral" | "followup", number>>;
}

export const PREP_TEMPLATES: PrepTemplate[] = [
  { key: "generic", label: "Generic / balanced", description: "A balanced mix across all question types. Good default when the target company is unknown.", guidance: "Generate a balanced mix of question types. Do not over-weight any single category.", emphasis: {} },
  { key: "amazon-lp", label: "Amazon — Leadership Principles", description: "Heavy behavioral focus using Amazon's 16 Leadership Principles (LPs).", guidance: "This prep targets Amazon. Behavioral questions MUST map to Amazon's 16 Leadership Principles. Each behavioral question should name the LP in the question text. Expect STAR answers with a quantified metric in the 'Result'. Include 2-3 system design questions weighted toward scale and operational excellence. Coding questions should reflect Amazon's bar-raiser style.", emphasis: { behavioral: 2.0, system_design: 1.5, coding: 1.3, followup: 1.5 } },
  { key: "google-sd", label: "Google — System Design heavy", description: "Google-style: rigorous system design, algorithmic coding, and behavioral questions about impact and collaboration.", guidance: "This prep targets Google. System design questions must be rigorous and open-ended. Coding questions are algorithmic with a focus on correctness, edge cases, and complexity. Behavioral questions focus on Googleyness: impact, leadership, handling ambiguity.", emphasis: { system_design: 2.0, coding: 1.7, behavioral: 1.2, technical: 1.3, followup: 1.5 } },
  { key: "sde-1", label: "SDE-1 / Junior (0-2 yrs)", description: "Entry-level software engineer. More coding + fundamentals, lighter system design.", guidance: "This prep targets an SDE-1 / junior role (0-2 years experience). Coding questions should be fundamental DSA at LeetCode easy-to-medium. System design questions should be scoped to component-level design. Behavioral questions focus on learning, mentorship received, first projects.", emphasis: { coding: 2.0, technical: 1.5, behavioral: 1.3, system_design: 0.7 } },
  { key: "staff", label: "Staff / Senior (6+ yrs)", description: "Staff-level: architecture, cross-team influence, technical leadership.", guidance: "This prep targets a Staff / Senior+ role (6+ years experience). System design questions must be multi-system. Behavioral questions MUST probe technical leadership. Technical deep-dives should test architecture judgment. Answers should reflect ownership of outcomes.", emphasis: { system_design: 2.0, behavioral: 1.8, technical: 1.5, followup: 1.5, coding: 0.8 } },
];

export function getTemplate(key: string | null | undefined): PrepTemplate {
  if (!key) return PREP_TEMPLATES[0];
  return PREP_TEMPLATES.find((t) => t.key === key) ?? PREP_TEMPLATES[0];
}
