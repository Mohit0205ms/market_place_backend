import { z } from "zod";
import {
  BUDGET_RANGES,
  LEAD_STATUS_ORDER,
  PROJECT_STAGES,
  PROPERTY_TYPES,
  REPORT_REASONS,
  START_TIMINGS,
} from "./constants.js";

export function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

export const indianPhoneSchema = z
  .string()
  .trim()
  .transform(normalizeIndianPhone)
  .refine((v) => /^[6-9]\d{9}$/.test(v), {
    message: "Enter a valid 10-digit Indian mobile number.",
  });

export const projectRequestSchema = z
  .object({
    categorySlug: z.string().trim().min(1, "Select a service category."),
    citySlug: z.string().trim().min(1, "Enter your city."),
    localityText: z
      .string()
      .trim()
      .min(2, "Enter your city & locality (e.g. Indiranagar, Bengaluru).")
      .max(120, "Locality must be 120 characters or fewer."),
    propertyType: z.string().trim().max(80).optional(),
    projectStage: z
      .string()
      .trim()
      .min(1, "Select your current project stage.")
      .refine((v) => (PROJECT_STAGES as readonly string[]).includes(v) || v.length >= 3, {
        message: "Select a valid project stage.",
      }),
    scopeDescription: z
      .string()
      .trim()
      .min(15, "Please describe your project scope in at least 15 characters.")
      .max(2000, "Scope description must be under 2,000 characters."),
    startTiming: z.string().trim().default(START_TIMINGS[2]),
    budgetRange: z.string().trim().default(BUDGET_RANGES[3]),
    customerName: z
      .string()
      .trim()
      .min(2, "Enter your name.")
      .max(100, "Name must be 100 characters or fewer."),
    customerPhone: z.string().trim().optional().default(""),
    customerEmail: z
      .string()
      .trim()
      .email("Enter a valid email address.")
      .optional()
      .or(z.literal("")),
    preferredContactMethod: z.enum(["PHONE", "WHATSAPP", "EMAIL"]).default("PHONE"),
    preferredProviderSlug: z.string().trim().optional(),
    consentGranted: z.literal(true, {
      errorMap: () => ({ message: "Please confirm consent before submitting your request." }),
    }),
    website: z.string().max(0).optional(),
  })
  .superRefine((data, ctx) => {
    const normalizedPhone = normalizeIndianPhone(data.customerPhone || "");
    const hasValidPhone = /^[6-9]\d{9}$/.test(normalizedPhone);
    const hasEmail = Boolean(data.customerEmail && data.customerEmail.length > 0);

    if (data.preferredContactMethod === "EMAIL" && !hasEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerEmail"],
        message: "Email is required when Email is your preferred contact method.",
      });
    }

    if ((data.preferredContactMethod === "PHONE" || data.preferredContactMethod === "WHATSAPP") && !hasValidPhone) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerPhone"],
        message: "Enter a valid 10-digit Indian mobile number.",
      });
    }

    if (!hasValidPhone && !hasEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerPhone"],
        message: "Provide a valid 10-digit mobile number or email address.",
      });
    }
  });

export const providerApplicationSchema = z.object({
  fullName: z.string().trim().min(2, "Enter your full name.").max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid business email."),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  businessName: z.string().trim().min(2, "Enter your studio or firm name.").max(140),
  tagline: z.string().trim().min(10, "Enter a brief summary (min 10 chars).").max(200),
  overview: z.string().trim().min(30, "Describe your studio and execution process (min 30 chars).").max(2500),
  primaryCitySlug: z.string().trim().min(1, "Select your primary city."),
  primaryLocality: z.string().trim().min(2, "Enter your studio locality.").max(100),
  serviceAreasLabel: z.string().trim().min(3, "Describe the zones you serve.").max(180),
  serviceAreas: z.array(z.string().trim().min(2)).min(1, "Add at least one locality or zone."),
  categorySlugs: z.array(z.string().trim().min(1)).min(1, "Select at least one service category."),
  propertyTypes: z.array(z.enum(PROPERTY_TYPES)).min(1, "Select at least one property type you handle."),
  minBudgetLakhs: z.coerce.number().int().min(1).max(500),
  maxBudgetLakhs: z.coerce.number().int().min(1).max(2000).optional().nullable(),
  establishedYear: z.coerce.number().int().min(1960).max(2026).optional().nullable(),
  gstOrRegistrationRef: z.string().trim().max(40).optional().or(z.literal("")),
  businessPhone: indianPhoneSchema,
  portfolioItems: z
    .array(
      z.object({
        title: z.string().trim().min(3).max(120),
        locality: z.string().trim().min(2).max(100),
        yearLabel: z.string().trim().min(4).max(20),
        summary: z.string().trim().max(500).optional(),
        categorySlug: z.string().trim().optional(),
        imageUrl: z.string().trim().min(1),
        imageAlt: z.string().trim().min(4).max(180),
      })
    )
    .min(1, "Add at least 1 completed project example.")
    .max(8),
  attestationAccepted: z.literal(true, {
    errorMap: () => ({
      message: "You must attest that business details are accurate and you hold rights to submitted photos.",
    }),
  }),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export const leadStatusUpdateSchema = z.object({
  status: z.enum(LEAD_STATUS_ORDER),
  providerNote: z.string().trim().max(1000).optional(),
  lossReason: z.string().trim().max(300).optional(),
  recordContactAttempt: z.boolean().optional(),
});

export const trustReportSchema = z.object({
  targetProviderSlug: z.string().trim().optional(),
  relatedRequestCode: z.string().trim().max(40).optional(),
  reasonCategory: z
    .string()
    .trim()
    .min(3)
    .refine((v) => (REPORT_REASONS as readonly string[]).includes(v) || v.length >= 3),
  details: z.string().trim().min(10, "Please share at least 10 characters of context.").max(1500),
  reporterContact: z.string().trim().max(120).optional(),
});

export const cityWaitlistSchema = z.object({
  cityName: z.string().trim().min(2, "Enter a city name.").max(80),
  categorySlug: z.string().trim().optional(),
  contactEmail: z.string().trim().email("Enter a valid email address."),
  notes: z.string().trim().max(500).optional(),
});

export const moderationDecisionSchema = z.object({
  decision: z.enum(["APPROVE", "REQUEST_CHANGES", "SUSPEND", "REJECT", "REACTIVATE"]),
  reason: z.string().trim().min(5, "Provide an internal reason for the audit log.").max(500),
  entityChecked: z.boolean().optional(),
  portfolioAttested: z.boolean().optional(),
});

export const rerouteSchema = z.object({
  action: z.enum(["ASSIGN", "REMOVE"]),
  providerId: z.string().trim().min(1),
  reason: z.string().trim().min(5, "Provide a routing reason for the audit log.").max(300),
});

export const subscriptionUpdateSchema = z.object({
  planCode: z.enum(["PILOT_FREE", "PRO_MONTHLY", "PRO_QUARTERLY"]),
  status: z.enum(["PILOT_ACTIVE", "ACTIVE", "PAST_DUE", "CANCELLED", "EXPIRED"]),
  priceInr: z.coerce.number().int().min(0).max(500000),
  notes: z.string().trim().max(400).optional(),
});

export const resolveReportSchema = z.object({
  status: z.enum(["INVESTIGATING", "RESOLVED", "DISMISSED"]),
  resolutionNote: z.string().trim().min(5, "Add a resolution note.").max(800),
});

