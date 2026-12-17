import { z } from "zod";
import {
  ACCOUNT_TYPES,
  BRAND_LEAD_DECISIONS,
  BUDGET_RANGES,
  BUDGET_CATEGORIES,
  CRM_LEAD_STAGES,
  DMS_CATEGORIES,
  DMS_VISIBILITIES,
  LEAD_STATUS_ORDER,
  MEMBER_ROLES,
  PROJECT_STAGES,
  PROJECT_STATUSES,
  PROJECT_VERTICALS,
  PROPERTY_TYPES,
  REPORT_REASONS,
  SITE_VISIT_TYPES,
  START_TIMINGS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  UPDATE_TYPES,
  UPDATE_VISIBILITIES,
  MILESTONE_STATUSES,
} from "./constants.js";
import { getCountryConfig, isValidGlobalPhone, normalizeGlobalPhone } from "./regions.js";

export function normalizeIndianPhone(raw: string): string {
  return normalizeGlobalPhone(raw, "IN");
}

export const indianPhoneSchema = z
  .string()
  .trim()
  .transform((v) => normalizeGlobalPhone(v, "IN"))
  .refine((v) => isValidGlobalPhone(v, "IN"), {
    message: "Enter a valid mobile number (include country code for international numbers).",
  });

export const mediaAttachmentSchema = z.object({
  url: z.string().trim().min(1).max(500),
  mediaType: z.enum(["IMAGE", "VIDEO", "DOCUMENT"]).default("IMAGE"),
  name: z.string().trim().min(1).max(160),
});

export const projectRequestSchema = z
  .object({
    categorySlug: z.string().trim().min(1, "Select a service category."),
    countryCode: z.string().trim().min(2).max(4).default("IN"),
    currencyCode: z.string().trim().min(3).max(4).optional(),
    citySlug: z.string().trim().min(1, "Enter your city."),
    localityText: z
      .string()
      .trim()
      .min(2, "Enter your city & locality.")
      .max(120, "Locality must be 120 characters or fewer."),
    siteAddress: z.string().trim().max(300).optional().or(z.literal("")),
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
    mediaAttachments: z.array(mediaAttachmentSchema).max(10).optional().default([]),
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
    const cc = (data.countryCode || "IN").toUpperCase();
    const hasValidPhone = isValidGlobalPhone(data.customerPhone || "", cc);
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
        message: cc === "IN"
          ? "Enter a valid 10-digit mobile number or +country code."
          : "Enter a valid phone number (7–15 digits).",
      });
    }

    if (!hasValidPhone && !hasEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["customerPhone"],
        message: "Provide a valid phone number or email address.",
      });
    }
  });

export const portfolioItemInputSchema = z.object({
  title: z.string().trim().min(3).max(120),
  locality: z.string().trim().min(2).max(100),
  yearLabel: z.string().trim().min(4).max(20),
  budgetLabel: z.string().trim().max(60).optional().or(z.literal("")),
  summary: z.string().trim().max(1000).optional().or(z.literal("")),
  categorySlug: z.string().trim().optional(),
  imageUrl: z.string().trim().min(1),
  imageAlt: z.string().trim().min(3).max(180),
  images: z.array(z.string().trim().min(1)).max(12).optional().default([]),
  proposalDocUrl: z.string().trim().max(500).optional().or(z.literal("")),
  estimationDocUrl: z.string().trim().max(500).optional().or(z.literal("")),
  agreementDocUrl: z.string().trim().max(500).optional().or(z.literal("")),
  completionDocUrl: z.string().trim().max(500).optional().or(z.literal("")),
  clientTestimonial: z.string().trim().max(800).optional().or(z.literal("")),
  clientName: z.string().trim().max(100).optional().or(z.literal("")),
});

export const providerApplicationSchema = z
  .object({
    accountType: z.enum(ACCOUNT_TYPES).default("BUSINESS"),
    countryCode: z.string().trim().min(2).max(4).default("IN"),
    currencyCode: z.string().trim().min(3).max(4).optional(),
    fullName: z.string().trim().min(2, "Enter founder or practitioner name.").max(100),
    email: z.string().trim().toLowerCase().email("Enter a valid primary email."),
    password: z.string().min(8, "Password must be at least 8 characters.").max(128),
    coFounderName: z.string().trim().max(100).optional().or(z.literal("")),
    coFounderPhone: z.string().trim().max(24).optional().or(z.literal("")),
    coFounderEmail: z.string().trim().toLowerCase().email("Enter a valid co-founder email.").optional().or(z.literal("")),
    businessName: z.string().trim().min(2, "Enter your practice or business name.").max(140),
    websiteUrl: z.string().trim().url("Enter a valid website URL (https://...)").optional().or(z.literal("")),
    tagline: z.string().trim().min(10, "Enter a one-line capability summary (min 10 chars).").max(200),
    overview: z.string().trim().min(30, "Describe your practice and execution process (min 30 chars).").max(2500),
    primaryCitySlug: z.string().trim().min(1, "Select your primary city."),
    primaryLocality: z.string().trim().min(2, "Enter your locality or neighborhood.").max(100),
    serviceAreasLabel: z.string().trim().min(3, "Describe the zones you serve.").max(180),
    serviceAreas: z.array(z.string().trim().min(2)).min(1, "Add at least one locality or zone."),
    categorySlugs: z.array(z.string().trim().min(1)).min(1, "Select at least one service category."),
    propertyTypes: z.array(z.enum(PROPERTY_TYPES)).min(1, "Select at least one property type you handle."),
    minBudgetLakhs: z.coerce.number().int().min(1).max(10000),
    maxBudgetLakhs: z.coerce.number().int().min(1).max(50000).optional().nullable(),
    establishedYear: z.coerce.number().int().min(1960).max(new Date().getFullYear() + 1).optional().nullable(),
    gstOrRegistrationRef: z.string().trim().max(60).optional().or(z.literal("")),
    businessPhone: z.string().trim().min(7, "Enter a valid contact phone number.").max(24),
    portfolioItems: z.array(portfolioItemInputSchema).max(12).optional().default([]),
    attestationAccepted: z.literal(true, {
      errorMap: () => ({
        message: "You must attest that details are accurate and you hold rights to submitted photos.",
      }),
    }),
  })
  .superRefine((data, ctx) => {
    const cc = getCountryConfig(data.countryCode).code;
    if (!isValidGlobalPhone(data.businessPhone, cc)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["businessPhone"],
        message: cc === "IN" ? "Enter a valid 10-digit mobile number or +country code." : "Enter a valid phone number.",
      });
    }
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
  previousWorksReviewed: z.boolean().optional(),
  contentSafetyChecked: z.boolean().optional(),
});

export const providerMemberInviteSchema = z.object({
  name: z.string().trim().min(2, "Enter member name.").max(100),
  email: z.string().trim().toLowerCase().email("Enter member email."),
  phone: z.string().trim().max(20).optional().or(z.literal("")),
  role: z.enum(MEMBER_ROLES).default("MANAGER"),
});

export const providerMemberRoleUpdateSchema = z.object({
  role: z.enum(MEMBER_ROLES),
});

export const leadDecisionSchema = z.object({
  decision: z.enum(BRAND_LEAD_DECISIONS),
  note: z.string().trim().max(500).optional(),
});

export const leadStarSchema = z.object({
  isStarred: z.boolean(),
});

export const leadMessageSchema = z.object({
  message: z.string().trim().min(1, "Enter a message.").max(2000),
  attachments: z.array(mediaAttachmentSchema).max(5).optional().default([]),
});

export const siteVisitSchema = z.object({
  siteVisitType: z.enum(SITE_VISIT_TYPES),
  scheduledAt: z.string().trim().min(4, "Select date/time."),
  meetingLink: z.string().trim().max(400).optional().or(z.literal("")),
  notes: z.string().trim().max(600).optional().or(z.literal("")),
});

export const estimateCreateSchema = z.object({
  title: z.string().trim().min(3, "Enter estimate title.").max(140),
  currencyCode: z.string().trim().min(3).max(4).optional(),
  amountInr: z.coerce.number().int().min(100, "Enter valid estimate subtotal or total amount."),
  taxRatePercent: z.coerce.number().min(0).max(50).optional().default(0),
  taxLabel: z.string().trim().max(24).optional(),
  summary: z.string().trim().min(10, "Enter scope summary for this estimate.").max(2000),
  lineItems: z
    .array(
      z.object({
        label: z.string().trim().min(2).max(120),
        amountInr: z.coerce.number().int().min(0),
      })
    )
    .max(20)
    .optional()
    .default([]),
  documentUrl: z.string().trim().max(500).optional().or(z.literal("")),
  brandSignName: z.string().trim().min(2, "Enter authorized signatory name for e-sign.").max(100),
});

export const clientEstimateActionSchema = z.object({
  action: z.enum(["APPROVE", "REVISION", "REJECT"]),
  token: z.string().trim().optional(),
  clientSignName: z.string().trim().max(100).optional(),
  revisionReason: z.string().trim().max(800).optional(),
});

export const accountDeletionQuerySchema = z.object({
  reason: z.string().trim().min(5, "Please let our team know why you want to close or delete this account.").max(800),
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

export const customerRegisterSchema = z
  .object({
    fullName: z.string().trim().min(2, "Enter your full name.").max(100),
    email: z.string().trim().toLowerCase().email("Enter a valid email address."),
    password: z.string().min(8, "Password must be at least 8 characters.").max(128),
    phone: z.string().trim().max(24).optional().or(z.literal("")),
    countryCode: z.string().trim().min(2).max(4).default("IN"),
  })
  .superRefine((data, ctx) => {
    if (data.phone && data.phone.trim().length > 0 && !isValidGlobalPhone(data.phone, data.countryCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["phone"],
        message: "Enter a valid phone number.",
      });
    }
  });

export const acceptInviteSchema = z.object({
  token: z.string().trim().min(12),
  fullName: z.string().trim().min(2).max(100).optional(),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
});

export const leadAssignMemberSchema = z.object({
  memberId: z.string().trim().nullable(),
});

export const agreementCreateSchema = z.object({
  estimateId: z.string().trim().optional(),
  title: z.string().trim().min(3, "Enter agreement title.").max(160),
  customTerms: z.string().trim().max(4000).optional().or(z.literal("")),
  termsText: z.string().trim().max(6000).optional().or(z.literal("")),
  taxRatePercent: z.coerce.number().min(0).max(50).optional(),
  signatureProvider: z
    .enum(["GHARSETU_AUDIT_CONSENT", "DIGISIGNER", "DOCUSIGN", "AADHAAR_ESIGN"])
    .default("GHARSETU_AUDIT_CONSENT"),
  brandSignName: z.string().trim().min(2, "Enter signatory name.").max(100),
  sendForReview: z.boolean().default(true),
});

export const clientAgreementActionSchema = z.object({
  action: z.enum(["SIGN", "REQUEST_CHANGES"]),
  token: z.string().trim().optional(),
  clientSignName: z.string().trim().max(100).optional(),
  feedback: z.string().trim().max(1000).optional(),
});

export const changeOrderCreateSchema = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().min(10).max(2000),
  amountDelta: z.coerce.number().int().min(-100000000).max(100000000),
  timelineDeltaDays: z.coerce.number().int().min(-365).max(730).default(0),
  brandSignName: z.string().trim().min(2).max(100),
});

export const clientChangeOrderActionSchema = z.object({
  action: z.enum(["APPROVE", "REJECT"]),
  token: z.string().trim().optional(),
  clientSignName: z.string().trim().max(100).optional(),
  feedback: z.string().trim().max(800).optional(),
});

export const milestoneCreateSchema = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  dueDate: z.string().trim().optional().or(z.literal("")),
  amount: z.coerce.number().int().min(0).default(0),
});

export const milestoneUpdateSchema = z.object({
  status: z.enum(MILESTONE_STATUSES),
  deliverableUrl: z.string().trim().max(500).optional().or(z.literal("")),
});

export const clientMilestoneReviewSchema = z.object({
  action: z.enum(["APPROVE", "REQUEST_CHANGES"]),
  token: z.string().trim().optional(),
  note: z.string().trim().max(800).optional(),
});

export const taskCreateSchema = z.object({
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional().or(z.literal("")),
  milestoneId: z.string().trim().optional().nullable(),
  assignedMemberId: z.string().trim().optional().nullable(),
  dependsOnTaskId: z.string().trim().optional().nullable(),
  stageName: z.string().trim().max(80).optional().nullable(),
  checklist: z
    .array(z.object({ id: z.string().trim().min(1), text: z.string().trim().min(1).max(200), done: z.boolean().default(false) }))
    .max(30)
    .optional()
    .default([]),
  priority: z.enum(TASK_PRIORITIES).default("MEDIUM"),
  dueDate: z.string().trim().optional().or(z.literal("")),
});

export const taskUpdateSchema = z.object({
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  assignedMemberId: z.string().trim().optional().nullable(),
  dependsOnTaskId: z.string().trim().optional().nullable(),
  stageName: z.string().trim().max(80).optional().nullable(),
  checklist: z
    .array(z.object({ id: z.string().trim().min(1), text: z.string().trim().min(1).max(200), done: z.boolean() }))
    .max(30)
    .optional(),
});

export const projectUpdateCreateSchema = z.object({
  updateType: z.enum(UPDATE_TYPES).default("PROGRESS"),
  visibility: z.enum(UPDATE_VISIBILITIES).default("SHARED_WITH_CLIENT"),
  title: z.string().trim().min(3).max(140),
  notes: z.string().trim().min(5).max(3000),
  attachments: z.array(mediaAttachmentSchema).max(10).optional().default([]),
  snagStatus: z.enum(["OPEN", "RESOLVED"]).optional(),
});

export const snagToggleSchema = z.object({
  snagStatus: z.enum(["OPEN", "RESOLVED"]),
});

export const projectStatusUpdateSchema = z.object({
  status: z.enum(PROJECT_STATUSES),
  targetEndDate: z.string().trim().optional().or(z.literal("")),
});

export const projectHandoverSchema = z.object({
  handoverNotes: z.string().trim().min(10).max(3000),
  handoverCertUrl: z.string().trim().max(500).optional().or(z.literal("")),
});

export const clientHandoverConfirmSchema = z.object({
  token: z.string().trim().optional(),
  confirm: z.literal(true),
});

export const projectReviewCreateSchema = z.object({
  token: z.string().trim().optional(),
  overallRating: z.coerce.number().int().min(1).max(5),
  qualityRating: z.coerce.number().int().min(1).max(5),
  timelinessRating: z.coerce.number().int().min(1).max(5),
  communicationRating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().min(10, "Share at least 10 characters about your experience.").max(1500),
});

export const reviewReplySchema = z.object({
  reply: z.string().trim().min(3).max(1000),
});

export const adminCategorySchema = z.object({
  slug: z.string().trim().min(2).max(64).regex(/^[a-z0-9-]+$/, "Slug must be lowercase alphanumeric with hyphens."),
  name: z.string().trim().min(2).max(100),
  shortDescription: z.string().trim().min(10).max(300),
  ctaLabel: z.string().trim().min(2).max(60).default("Find specialists"),
  imageUrl: z.string().trim().min(1).max(300).default("/images/cat-interiors.jpg"),
  imageAlt: z.string().trim().min(2).max(180).default("Service category showcase"),
  displayOrder: z.coerce.number().int().min(0).max(1000).default(10),
  isActive: z.boolean().default(true),
});

export const adminCitySchema = z.object({
  slug: z.string().trim().min(2).max(64).regex(/^[a-z0-9-]+$/, "Slug must be lowercase alphanumeric with hyphens."),
  name: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  countryCode: z.string().trim().min(2).max(4).default("IN"),
  currencyCode: z.string().trim().min(3).max(4).default("INR"),
  localities: z.array(z.string().trim().min(1)).min(1),
  isLaunchActive: z.boolean().default(true),
  displayOrder: z.coerce.number().int().min(0).max(1000).default(10),
});

// --- Constructor Business & Project Operating System Schemas ---

export const customerCreateSchema = z.object({
  customerType: z.enum(["INDIVIDUAL", "BUSINESS"]).default("INDIVIDUAL"),
  name: z.string().trim().min(2, "Enter customer name.").max(120),
  email: z.string().trim().toLowerCase().email("Enter valid email.").optional().or(z.literal("")),
  phone: z.string().trim().max(24).optional().or(z.literal("")),
  companyName: z.string().trim().max(140).optional().or(z.literal("")),
  taxRef: z.string().trim().max(40).optional().or(z.literal("")),
  billingAddress: z.string().trim().max(300).optional().or(z.literal("")),
  city: z.string().trim().max(80).optional().or(z.literal("")),
  notes: z.string().trim().max(1500).optional().or(z.literal("")),
});

export const customerContactSchema = z.object({
  name: z.string().trim().min(2).max(100),
  designation: z.string().trim().max(80).optional().or(z.literal("")),
  email: z.string().trim().toLowerCase().email().optional().or(z.literal("")),
  phone: z.string().trim().max(24).optional().or(z.literal("")),
  isPrimary: z.boolean().default(false),
});

export const crmLeadCreateSchema = z.object({
  customerId: z.string().trim().optional().nullable(),
  ownerMemberId: z.string().trim().optional().nullable(),
  source: z.enum(["MANUAL", "REFERRAL", "WEBSITE", "PHONE"]).default("MANUAL"),
  contactName: z.string().trim().min(2, "Enter lead contact name.").max(120),
  contactPhone: z.string().trim().max(24).optional().or(z.literal("")),
  contactEmail: z.string().trim().toLowerCase().email().optional().or(z.literal("")),
  location: z.string().trim().min(2, "Enter project location.").max(140),
  siteAddress: z.string().trim().max(300).optional().or(z.literal("")),
  projectType: z.enum(PROJECT_VERTICALS).default("CONSTRUCTION"),
  scopeSummary: z.string().trim().min(5, "Enter project scope summary.").max(2500),
  budgetLabel: z.string().trim().max(80).optional().or(z.literal("")),
  expectedTimeline: z.string().trim().max(80).optional().or(z.literal("")),
});

export const crmLeadUpdateSchema = z.object({
  stage: z.enum(CRM_LEAD_STAGES).optional(),
  ownerMemberId: z.string().trim().optional().nullable(),
  quotationAmount: z.coerce.number().int().min(0).optional().nullable(),
  quotationNotes: z.string().trim().max(1500).optional().or(z.literal("")),
  noteText: z.string().trim().max(1000).optional(),
  reminderDate: z.string().trim().max(40).optional(),
});

export const crmLeadConvertSchema = z.object({
  templateId: z.string().trim().optional().nullable(),
  projectTitle: z.string().trim().min(3).max(160),
  contractValue: z.coerce.number().int().min(0).default(0),
  ownerMemberId: z.string().trim().optional().nullable(),
  targetEndDate: z.string().trim().optional().or(z.literal("")),
});

export const projectTemplateCreateSchema = z.object({
  name: z.string().trim().min(3).max(120),
  vertical: z.enum(PROJECT_VERTICALS).default("CONSTRUCTION"),
  description: z.string().trim().min(5).max(800),
  stages: z.array(z.string().trim().min(2).max(80)).min(2).max(15),
  enabledModules: z
    .array(z.enum(["tasks", "milestones", "dms", "site_logs", "inspections", "financials", "client_portal"]))
    .min(1),
  defaultMilestones: z
    .array(z.object({ title: z.string().trim().min(2), description: z.string().trim().optional().default("") }))
    .max(20)
    .optional()
    .default([]),
  defaultTasks: z
    .array(
      z.object({
        title: z.string().trim().min(2),
        stageName: z.string().trim().optional().default(""),
        priority: z.enum(TASK_PRIORITIES).default("MEDIUM"),
      })
    )
    .max(30)
    .optional()
    .default([]),
  docCategories: z.array(z.enum(DMS_CATEGORIES)).min(1).optional().default([...DMS_CATEGORIES]),
});

export const standaloneProjectCreateSchema = z.object({
  title: z.string().trim().min(3, "Enter project title.").max(160),
  customerId: z.string().trim().optional().nullable(),
  templateId: z.string().trim().optional().nullable(),
  ownerMemberId: z.string().trim().optional().nullable(),
  vertical: z.enum(PROJECT_VERTICALS).default("CONSTRUCTION"),
  locationText: z.string().trim().max(160).optional().or(z.literal("")),
  description: z.string().trim().max(2500).optional().or(z.literal("")),
  contractValue: z.coerce.number().int().min(0).default(0),
  targetEndDate: z.string().trim().optional().or(z.literal("")),
});

export const projectLifecycleUpdateSchema = z.object({
  currentStage: z.string().trim().min(2).max(80).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  ownerMemberId: z.string().trim().optional().nullable(),
  isArchived: z.boolean().optional(),
  closureExceptionsNote: z.string().trim().max(1000).optional(),
  targetEndDate: z.string().trim().optional().or(z.literal("")),
});

export const dmsFolderSchema = z.object({
  projectId: z.string().trim().optional().nullable(),
  parentId: z.string().trim().optional().nullable(),
  name: z.string().trim().min(1, "Enter folder name.").max(100),
});

export const dmsFolderUpdateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  parentId: z.string().trim().optional().nullable(),
  isArchived: z.boolean().optional(),
});

export const dmsDocumentCreateSchema = z.object({
  projectId: z.string().trim().optional().nullable(),
  folderId: z.string().trim().optional().nullable(),
  documentNumber: z.string().trim().min(2).max(40).optional(),
  title: z.string().trim().min(2, "Enter document title.").max(160),
  category: z.enum(DMS_CATEGORIES).default("CONSTRUCTION"),
  discipline: z.string().trim().max(60).optional().or(z.literal("")),
  locationArea: z.string().trim().max(100).optional().or(z.literal("")),
  visibility: z.enum(DMS_VISIBILITIES).default("INTERNAL_ONLY"),
  revisionNote: z.string().trim().max(500).optional().or(z.literal("")),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional().default([]),
});

export const dmsDocumentUpdateSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  folderId: z.string().trim().optional().nullable(),
  category: z.enum(DMS_CATEGORIES).optional(),
  discipline: z.string().trim().max(60).optional().nullable(),
  locationArea: z.string().trim().max(100).optional().nullable(),
  visibility: z.enum(DMS_VISIBILITIES).optional(),
  isArchived: z.boolean().optional(),
});

export const dmsApprovalRequestSchema = z.object({
  versionId: z.string().trim().min(1),
  workflowMode: z.enum(["SEQUENTIAL", "PARALLEL"]).default("SEQUENTIAL"),
  dueDate: z.string().trim().optional().or(z.literal("")),
  approvers: z
    .array(
      z.object({
        memberId: z.string().trim().optional().nullable(),
        name: z.string().trim().min(2).max(100),
      })
    )
    .min(1, "Select at least one approver.")
    .max(10),
});

export const dmsApprovalActionSchema = z.object({
  stepId: z.string().trim().optional(),
  decision: z.enum(["APPROVED", "REJECTED", "CHANGES_REQUESTED"]),
  comment: z.string().trim().max(1000).optional().default(""),
});

export const dmsShareCreateSchema = z.object({
  versionId: z.string().trim().optional().nullable(),
  recipientEmail: z.string().trim().email().optional().or(z.literal("")),
  allowDownload: z.boolean().default(true),
  expiresInHours: z.coerce.number().int().min(1).max(24 * 180).optional().default(72),
});

export const siteInspectionCreateSchema = z.object({
  title: z.string().trim().min(3).max(140),
  templateName: z.string().trim().min(2).max(100).default("General Site QC"),
  locationArea: z.string().trim().max(120).optional().or(z.literal("")),
  status: z.enum(["OPEN", "PASSED", "FAILED_ACTION_REQUIRED"]).default("OPEN"),
  checklist: z
    .array(
      z.object({
        item: z.string().trim().min(2).max(240),
        status: z.enum(["PASS", "FAIL", "NA"]).default("NA"),
        note: z.string().trim().max(300).optional().default(""),
      })
    )
    .min(1)
    .max(40),
  findings: z.string().trim().max(1500).optional().or(z.literal("")),
  correctiveAction: z.string().trim().max(1500).optional().or(z.literal("")),
  linkedDocumentId: z.string().trim().optional().nullable(),
});

export const budgetItemCreateSchema = z.object({
  costCode: z.string().trim().min(2).max(32),
  category: z.enum(BUDGET_CATEGORIES).default("CIVIL_STRUCTURAL"),
  title: z.string().trim().min(2).max(140),
  estimatedAmount: z.coerce.number().int().min(0),
  committedAmount: z.coerce.number().int().min(0).default(0),
});

export const expenseCreateSchema = z.object({
  budgetItemId: z.string().trim().optional().nullable(),
  category: z.enum(BUDGET_CATEGORIES).default("CIVIL_STRUCTURAL"),
  vendorName: z.string().trim().max(140).optional().or(z.literal("")),
  title: z.string().trim().min(2).max(160),
  amount: z.coerce.number().int().min(1, "Expense amount must be positive."),
  expenseDate: z.string().trim().optional().or(z.literal("")),
  linkedDocumentId: z.string().trim().optional().nullable(),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
});

export const paymentCreateSchema = z.object({
  title: z.string().trim().min(2).max(140),
  type: z.enum(["INVOICE", "RECEIPT"]).default("INVOICE"),
  amount: z.coerce.number().int().min(1),
  status: z.enum(["SCHEDULED", "INVOICED", "RECEIVED"]).default("SCHEDULED"),
  dueDate: z.string().trim().optional().or(z.literal("")),
  referenceNo: z.string().trim().max(80).optional().or(z.literal("")),
  clientVisible: z.boolean().default(true),
});

