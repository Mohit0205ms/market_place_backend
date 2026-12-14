export const APP_NAME = "Gharsetu";

export const PROJECT_STAGES = [
  "Property possession received / ready for work",
  "Possession expected in 3–6 months",
  "Early planning / comparing options",
] as const;

export const START_TIMINGS = [
  "Within 1 month",
  "In 1–3 months",
  "Not sure yet",
] as const;

export const BUDGET_RANGES = [
  "₹8L – ₹15L",
  "₹15L – ₹30L",
  "₹30L+",
  "Not sure / prefer to discuss",
] as const;

export const PROPERTY_TYPES = [
  "Apartment",
  "Independent House",
  "Villa",
  "Apartment (2BHK–4BHK)",
  "Independent House / Villa",
] as const;

export const PROPERTY_TYPES_DISPLAY = [
  "Apartment",
  "Independent House",
  "Villa",
] as const;

export const BRAND_LEAD_DECISIONS = [
  "PENDING",
  "ACCEPTED",
  "DECLINED",
  "NEGOTIATION",
] as const;

export type BrandLeadDecision = (typeof BRAND_LEAD_DECISIONS)[number];

export const MEMBER_ROLES = [
  "OWNER",
  "ADMIN",
  "MANAGER",
  "VIEWER",
] as const;

export const SITE_VISIT_TYPES = [
  "ONLINE_VIDEO",
  "MANUAL_ONSITE",
] as const;

export const REPORT_REASONS = [
  "Inaccurate service area or business details",
  "Suspected unoriginal portfolio photos",
  "Unwanted contact or communication issue",
  "General homeowner support request",
] as const;

export const LEAD_STATUS_ORDER = [
  "NEW",
  "CONTACTED",
  "CONSULTATION_PLANNED",
  "PROPOSAL_SENT",
  "WON",
  "LOST",
  "CLOSED_UNQUALIFIED",
] as const;

export type LeadStatusKey = (typeof LEAD_STATUS_ORDER)[number];

export const LEAD_STATUS_META: Record<
  LeadStatusKey,
  { label: string; description: string; tone: "neutral" | "accent" | "warning" | "success" | "error" }
> = {
  NEW: {
    label: "New",
    description: "Assigned to your inbox and awaiting initial acknowledgement or outreach.",
    tone: "accent",
  },
  CONTACTED: {
    label: "Contacted",
    description: "First outreach completed via the homeowner's preferred contact method.",
    tone: "neutral",
  },
  CONSULTATION_PLANNED: {
    label: "Consultation planned",
    description: "Discovery call or site visit scheduled with the homeowner.",
    tone: "warning",
  },
  PROPOSAL_SENT: {
    label: "Proposal sent",
    description: "Scope estimate, BOQ, or design fee proposal shared.",
    tone: "warning",
  },
  WON: {
    label: "Won",
    description: "Homeowner confirmed engagement for design or execution.",
    tone: "success",
  },
  LOST: {
    label: "Lost",
    description: "Homeowner chose another firm, deferred project, or budget did not align.",
    tone: "neutral",
  },
  CLOSED_UNQUALIFIED: {
    label: "Closed / Unqualified",
    description: "Out of service area, unreachable after attempts, or outside studio scope.",
    tone: "error",
  },
};

export const VERIFICATION_STATUS_META: Record<
  string,
  { label: string; description: string; tone: "success" | "warning" | "error" | "neutral" }
> = {
  PENDING_REVIEW: {
    label: "Pending review",
    description: "Submitted application awaiting operations check before listing.",
    tone: "warning",
  },
  CHANGES_REQUESTED: {
    label: "Changes requested",
    description: "Operations requested updates to profile details, areas, or portfolio rights.",
    tone: "warning",
  },
  APPROVED: {
    label: "Profile checked",
    description: "Business entity details and portfolio ownership attestation reviewed at onboarding.",
    tone: "success",
  },
  SUSPENDED: {
    label: "Suspended",
    description: "Hidden from public search and excluded from new lead routing.",
    tone: "error",
  },
  REJECTED: {
    label: "Rejected",
    description: "Application did not meet current listing eligibility criteria.",
    tone: "error",
  },
};

export const CONSENT_VERSION = "v1.0-india-pilot";

export function buildCustomerConsentText(providerName?: string | null): string {
  if (providerName) {
    return `I consent to Gharsetu sharing my project scope and contact details with ${providerName} (and up to 2 relevant providers if needed) solely to respond to this enquiry.`;
  }
  return "I consent to Gharsetu sharing my project scope and contact details with up to 3 eligible, service-area-matched providers solely to respond to this enquiry.";
}

export function formatBudgetRangeInr(minLakhs: number, maxLakhs?: number | null): string {
  if (maxLakhs && maxLakhs > minLakhs) {
    return `₹${minLakhs}L – ₹${maxLakhs}L+`;
  }
  return `Projects from ₹${minLakhs}L`;
}

export function formatIndianNumber(value: number): string {
  return new Intl.NumberFormat("en-IN").format(value);
}

