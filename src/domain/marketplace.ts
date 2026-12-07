import crypto from "node:crypto";
import type { LeadStatusKey } from "./constants.js";

export interface CompletenessInput {
  businessName: string;
  tagline: string;
  overview: string;
  primaryLocality: string;
  serviceAreas: string[];
  propertyTypes: string[];
  gstOrRegistrationRef: string | null;
  establishedYear: number | null;
  categoriesCount: number;
  approvedPortfolioCount: number;
  attestationAccepted: boolean;
}

export interface CompletenessResult {
  score: number;
  missingRequired: string[];
  missingRecommended: string[];
}

export function computeProfileCompleteness(input: CompletenessInput): CompletenessResult {
  const missingRequired: string[] = [];
  const missingRecommended: string[] = [];
  let score = 0;

  if (input.businessName.trim().length >= 2) score += 10;
  else missingRequired.push("Business name");

  if (input.overview.trim().length >= 30 && input.tagline.trim().length >= 10) score += 15;
  else missingRequired.push("Business overview & tagline");

  if (input.categoriesCount >= 1) score += 15;
  else missingRequired.push("At least one service category");

  if (input.serviceAreas.length >= 1 && input.primaryLocality.trim().length >= 2) score += 15;
  else missingRequired.push("Primary locality and service areas");

  if (input.propertyTypes.length >= 1) score += 10;
  else missingRequired.push("Supported property types");

  if (input.attestationAccepted) score += 10;
  else missingRequired.push("Information & image rights attestation");

  if (input.approvedPortfolioCount >= 1) score += 10;
  else missingRecommended.push("At least 1 approved portfolio project");

  if (input.approvedPortfolioCount >= 3) score += 5;
  else if (input.approvedPortfolioCount >= 1) missingRecommended.push("3+ portfolio projects for stronger fit");

  if (input.gstOrRegistrationRef && input.gstOrRegistrationRef.trim().length > 0) score += 5;
  else missingRecommended.push("GST / Business registration reference");

  if (input.establishedYear) score += 5;
  else missingRecommended.push("Year established");

  return {
    score: Math.min(100, score),
    missingRequired,
    missingRecommended,
  };
}

export interface RankableProvider {
  id: string;
  businessName: string;
  primaryLocality: string;
  serviceAreas: string[];
  propertyTypes: string[];
  categorySlugs: string[];
  profileCompletenessScore: number;
  approvedPortfolioCount: number;
}

export interface RankingCriteria {
  categorySlugs?: string[];
  localityQuery?: string;
  propertyTypes?: string[];
}

export interface RankedProvider<T extends RankableProvider> {
  provider: T;
  relevanceScore: number;
  matchReasons: string[];
}

export function rankProviders<T extends RankableProvider>(
  providers: T[],
  criteria: RankingCriteria
): RankedProvider<T>[] {
  const localityNeedle = criteria.localityQuery?.trim().toLowerCase() ?? "";
  const wantedCategories = new Set(criteria.categorySlugs ?? []);
  const wantedProperties = new Set(criteria.propertyTypes ?? []);

  return providers
    .map((provider) => {
      let score = 0;
      const matchReasons: string[] = [];

      if (wantedCategories.size > 0) {
        const catMatches = provider.categorySlugs.filter((c) => wantedCategories.has(c)).length;
        if (catMatches > 0) {
          score += catMatches * 40;
          matchReasons.push("Category fit");
        }
      }

      if (localityNeedle.length > 0) {
        const areaHaystack = [provider.primaryLocality, ...provider.serviceAreas]
          .join(" ")
          .toLowerCase();
        if (areaHaystack.includes(localityNeedle)) {
          score += 35;
          matchReasons.push("Service-area match");
        }
      }

      if (wantedProperties.size > 0) {
        const propMatches = provider.propertyTypes.filter((p) => wantedProperties.has(p)).length;
        if (propMatches > 0) {
          score += propMatches * 15;
          matchReasons.push("Property type fit");
        }
      }

      score += Math.round(provider.profileCompletenessScore * 0.2);
      score += Math.min(provider.approvedPortfolioCount, 10);

      if (matchReasons.length === 0) {
        matchReasons.push("Active city profile");
      }

      return { provider, relevanceScore: score, matchReasons };
    })
    .sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) {
        return b.relevanceScore - a.relevanceScore;
      }
      return a.provider.businessName.localeCompare(b.provider.businessName);
    });
}

const VALID_TRANSITIONS: Record<LeadStatusKey, LeadStatusKey[]> = {
  NEW: ["CONTACTED", "CONSULTATION_PLANNED", "PROPOSAL_SENT", "WON", "LOST", "CLOSED_UNQUALIFIED"],
  CONTACTED: ["CONSULTATION_PLANNED", "PROPOSAL_SENT", "WON", "LOST", "CLOSED_UNQUALIFIED"],
  CONSULTATION_PLANNED: ["CONTACTED", "PROPOSAL_SENT", "WON", "LOST", "CLOSED_UNQUALIFIED"],
  PROPOSAL_SENT: ["CONSULTATION_PLANNED", "WON", "LOST", "CLOSED_UNQUALIFIED"],
  WON: ["WON"],
  LOST: ["CONTACTED", "CONSULTATION_PLANNED", "LOST"],
  CLOSED_UNQUALIFIED: ["CONTACTED", "CLOSED_UNQUALIFIED"],
};

export function isValidLeadTransition(from: LeadStatusKey, to: LeadStatusKey): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function computeRequestContentHash(params: {
  phoneOrEmail: string;
  citySlug: string;
  categoryId: string;
  scopeDescription: string;
}): string {
  const normalizedScope = params.scopeDescription
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const raw = `${params.phoneOrEmail.toLowerCase().trim()}|${params.citySlug.toLowerCase()}|${params.categoryId}|${normalizedScope}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function generateReferenceCode(prefix: "GS" | "TR"): string {
  const year = new Date().getFullYear();
  const num = crypto.randomInt(1000, 9999);
  const suffix = crypto.randomBytes(1).toString("hex").toUpperCase();
  return `${prefix}-${year}-${num}${suffix}`;
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
