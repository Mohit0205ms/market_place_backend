-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'PROVIDER', 'ADMIN');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'SUSPENDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PortfolioModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "SubscriptionPlanCode" AS ENUM ('PILOT_FREE', 'PRO_MONTHLY', 'PRO_QUARTERLY');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('PILOT_ACTIVE', 'ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ContactMethod" AS ENUM ('PHONE', 'WHATSAPP', 'EMAIL');

-- CreateEnum
CREATE TYPE "RequestRoutingStatus" AS ENUM ('NEW', 'FLAGGED_DUPLICATE', 'ROUTED', 'CLOSED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "RoutingType" AS ENUM ('AUTO', 'MANUAL', 'DIRECT_REQUEST');

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACTED', 'CONSULTATION_PLANNED', 'PROPOSAL_SENT', 'WON', 'LOST', 'CLOSED_UNQUALIFIED');

-- CreateEnum
CREATE TYPE "ConsentSubjectType" AS ENUM ('CUSTOMER_REQUEST', 'PROVIDER_APPLICATION');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT,
    "countryCode" TEXT NOT NULL DEFAULT 'IN',
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "userAgent" TEXT,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceCategory" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "ctaLabel" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "imageAlt" TEXT NOT NULL,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceCity" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL DEFAULT 'IN',
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "localities" TEXT[],
    "isLaunchActive" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceCity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderBusiness" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "accountType" TEXT NOT NULL DEFAULT 'BUSINESS',
    "businessName" TEXT NOT NULL,
    "tagline" TEXT NOT NULL,
    "overview" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL DEFAULT 'IN',
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "primaryCitySlug" TEXT NOT NULL,
    "primaryLocality" TEXT NOT NULL,
    "serviceAreasLabel" TEXT NOT NULL,
    "serviceAreas" TEXT[],
    "propertyTypes" TEXT[],
    "minBudgetLakhs" INTEGER NOT NULL,
    "maxBudgetLakhs" INTEGER,
    "establishedYear" INTEGER,
    "websiteUrl" TEXT,
    "gstOrRegistrationRef" TEXT,
    "businessPhone" TEXT NOT NULL,
    "businessEmail" TEXT NOT NULL,
    "coFounderName" TEXT,
    "coFounderPhone" TEXT,
    "coFounderEmail" TEXT,
    "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "verificationChecksJson" JSONB NOT NULL DEFAULT '{}',
    "moderationNotes" TEXT,
    "attestationAcceptedAt" TIMESTAMP(3),
    "isAcceptingLeads" BOOLEAN NOT NULL DEFAULT true,
    "profileCompletenessScore" INTEGER NOT NULL DEFAULT 0,
    "averageRating" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reviewsCount" INTEGER NOT NULL DEFAULT 0,
    "deletionRequestedAt" TIMESTAMP(3),
    "deletionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderBusiness_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderMember" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MANAGER',
    "status" TEXT NOT NULL DEFAULT 'INVITED',
    "inviteTokenHash" TEXT,
    "inviteExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderCategory" (
    "providerId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,

    CONSTRAINT "ProviderCategory_pkey" PRIMARY KEY ("providerId","categoryId")
);

-- CreateTable
CREATE TABLE "PortfolioItem" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "categoryId" TEXT,
    "title" TEXT NOT NULL,
    "locality" TEXT NOT NULL,
    "yearLabel" TEXT NOT NULL,
    "budgetLabel" TEXT,
    "summary" TEXT,
    "imageUrl" TEXT NOT NULL,
    "imageAlt" TEXT NOT NULL,
    "imagesJson" JSONB NOT NULL DEFAULT '[]',
    "proposalDocUrl" TEXT,
    "estimationDocUrl" TEXT,
    "agreementDocUrl" TEXT,
    "completionDocUrl" TEXT,
    "clientTestimonial" TEXT,
    "clientName" TEXT,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "moderationStatus" "PortfolioModerationStatus" NOT NULL DEFAULT 'PENDING',
    "moderationReason" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderSubscription" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "planCode" "SubscriptionPlanCode" NOT NULL DEFAULT 'PILOT_FREE',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'PILOT_ACTIVE',
    "priceInr" INTEGER NOT NULL DEFAULT 0,
    "billingCycleDays" INTEGER NOT NULL DEFAULT 30,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "termsAcceptedAt" TIMESTAMP(3),
    "notes" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectRequest" (
    "id" TEXT NOT NULL,
    "referenceCode" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "contentHash" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "customerUserId" TEXT,
    "countryCode" TEXT NOT NULL DEFAULT 'IN',
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "citySlug" TEXT NOT NULL,
    "localityText" TEXT NOT NULL,
    "siteAddress" TEXT,
    "propertyType" TEXT,
    "projectStage" TEXT NOT NULL,
    "scopeDescription" TEXT NOT NULL,
    "mediaAttachmentsJson" JSONB NOT NULL DEFAULT '[]',
    "startTiming" TEXT NOT NULL,
    "budgetRange" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerPhone" TEXT NOT NULL,
    "customerEmail" TEXT,
    "preferredContactMethod" "ContactMethod" NOT NULL DEFAULT 'PHONE',
    "preferredProviderId" TEXT,
    "routingStatus" "RequestRoutingStatus" NOT NULL DEFAULT 'NEW',
    "duplicateOfRequestId" TEXT,
    "flagReason" TEXT,
    "customerConfirmationTokenHash" TEXT,
    "customerConfirmedAt" TIMESTAMP(3),
    "customerConfirmationMethod" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderLeadAssignment" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "assignedMemberId" TEXT,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "brandDecision" TEXT NOT NULL DEFAULT 'PENDING',
    "isStarred" BOOLEAN NOT NULL DEFAULT false,
    "chatStartedAt" TIMESTAMP(3),
    "siteVisitType" TEXT,
    "siteVisitScheduledAt" TIMESTAMP(3),
    "siteVisitMeetingLink" TEXT,
    "siteVisitNotes" TEXT,
    "siteVisitCompletedAt" TIMESTAMP(3),
    "routingType" "RoutingType" NOT NULL DEFAULT 'AUTO',
    "routingReason" TEXT,
    "assignedByUserId" TEXT,
    "contactAttemptsCount" INTEGER NOT NULL DEFAULT 0,
    "lastContactedAt" TIMESTAMP(3),
    "lossReason" TEXT,
    "providerNote" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderLeadAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadMessage" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "senderRole" TEXT NOT NULL,
    "senderName" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "attachmentsJson" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EstimateProposal" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "subtotalAmount" INTEGER NOT NULL DEFAULT 0,
    "taxRatePercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "taxAmount" INTEGER NOT NULL DEFAULT 0,
    "taxLabel" TEXT NOT NULL DEFAULT 'GST',
    "amountInr" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "lineItemsJson" JSONB NOT NULL DEFAULT '[]',
    "documentUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "revisionReason" TEXT,
    "brandSignedAt" TIMESTAMP(3),
    "brandSignName" TEXT,
    "clientSignedAt" TIMESTAMP(3),
    "clientSignName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EstimateProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectAgreement" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "estimateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "agreementCode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "termsText" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "subtotalAmount" INTEGER NOT NULL DEFAULT 0,
    "taxRatePercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "taxAmount" INTEGER NOT NULL DEFAULT 0,
    "amountInr" INTEGER NOT NULL,
    "signatureProvider" TEXT NOT NULL DEFAULT 'GHARSETU_AUDIT_CONSENT',
    "brandSignedAt" TIMESTAMP(3),
    "brandSignName" TEXT,
    "clientSignedAt" TIMESTAMP(3),
    "clientSignName" TEXT,
    "clientFeedback" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE_SIGNED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "projectCode" TEXT NOT NULL,
    "assignmentId" TEXT,
    "providerId" TEXT NOT NULL,
    "customerUserId" TEXT,
    "customerId" TEXT,
    "ownerMemberId" TEXT,
    "templateId" TEXT,
    "templateSnapshotJson" JSONB NOT NULL DEFAULT '{}',
    "vertical" TEXT NOT NULL DEFAULT 'CONSTRUCTION',
    "currentStage" TEXT NOT NULL DEFAULT 'Site Execution',
    "locationText" TEXT,
    "description" TEXT,
    "activeAgreementId" TEXT,
    "title" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL DEFAULT 'IN',
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "contractValue" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "clientAccessTokenHash" TEXT,
    "clientRevokedAt" TIMESTAMP(3),
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "closureExceptionsNote" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "targetEndDate" TIMESTAMP(3),
    "handoverRequestedAt" TIMESTAMP(3),
    "handoverNotes" TEXT,
    "handoverCertUrl" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChangeOrder" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "agreementId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "currencyCode" TEXT NOT NULL DEFAULT 'INR',
    "amountDelta" INTEGER NOT NULL DEFAULT 0,
    "timelineDeltaDays" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "brandSignName" TEXT,
    "brandSignedAt" TIMESTAMP(3),
    "clientSignName" TEXT,
    "clientSignedAt" TIMESTAMP(3),
    "clientFeedback" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChangeOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectMilestone" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 1,
    "dueDate" TIMESTAMP(3),
    "amount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "deliverableUrl" TEXT,
    "clientReviewNote" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectMilestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectTask" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "milestoneId" TEXT,
    "assignedMemberId" TEXT,
    "dependsOnTaskId" TEXT,
    "stageName" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "checklistJson" JSONB NOT NULL DEFAULT '[]',
    "dueDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerRecord" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "customerType" TEXT NOT NULL DEFAULT 'INDIVIDUAL',
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "companyName" TEXT,
    "taxRef" TEXT,
    "billingAddress" TEXT,
    "city" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerContact" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "designation" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmLead" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "customerId" TEXT,
    "ownerMemberId" TEXT,
    "leadCode" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "contactName" TEXT NOT NULL,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "location" TEXT NOT NULL,
    "siteAddress" TEXT,
    "projectType" TEXT NOT NULL DEFAULT 'CONSTRUCTION',
    "scopeSummary" TEXT NOT NULL,
    "budgetLabel" TEXT,
    "expectedTimeline" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'NEW',
    "quotationAmount" INTEGER,
    "quotationNotes" TEXT,
    "notesJson" JSONB NOT NULL DEFAULT '[]',
    "convertedProjectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectTemplate" (
    "id" TEXT NOT NULL,
    "providerId" TEXT,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vertical" TEXT NOT NULL DEFAULT 'CONSTRUCTION',
    "description" TEXT NOT NULL,
    "stagesJson" JSONB NOT NULL DEFAULT '[]',
    "enabledModulesJson" JSONB NOT NULL DEFAULT '[]',
    "defaultMilestonesJson" JSONB NOT NULL DEFAULT '[]',
    "defaultTasksJson" JSONB NOT NULL DEFAULT '[]',
    "docCategoriesJson" JSONB NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsFolder" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "projectId" TEXT,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DmsFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsDocument" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "projectId" TEXT,
    "folderId" TEXT,
    "documentNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'CONSTRUCTION',
    "discipline" TEXT,
    "locationArea" TEXT,
    "visibility" TEXT NOT NULL DEFAULT 'INTERNAL_ONLY',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currentVersionId" TEXT,
    "tags" TEXT[],
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DmsDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsDocumentVersion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL DEFAULT 1,
    "versionLabel" TEXT NOT NULL DEFAULT 'R01',
    "storageKey" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "revisionNote" TEXT,
    "uploadedByUserId" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DmsDocumentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsApprovalRequest" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "requesterUserId" TEXT,
    "requesterName" TEXT NOT NULL,
    "workflowMode" TEXT NOT NULL DEFAULT 'SEQUENTIAL',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "dueDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DmsApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsApprovalStep" (
    "id" TEXT NOT NULL,
    "approvalRequestId" TEXT NOT NULL,
    "sequenceOrder" INTEGER NOT NULL DEFAULT 1,
    "approverMemberId" TEXT,
    "approverName" TEXT NOT NULL,
    "decision" TEXT NOT NULL DEFAULT 'PENDING',
    "comment" TEXT,
    "actedAt" TIMESTAMP(3),
    "actedByUserId" TEXT,

    CONSTRAINT "DmsApprovalStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsDocumentShare" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "recipientEmail" TEXT,
    "allowDownload" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DmsDocumentShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DmsActivityLog" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "documentId" TEXT,
    "versionId" TEXT,
    "actorUserId" TEXT,
    "actorName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "detailsJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DmsActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiteInspection" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "templateName" TEXT NOT NULL DEFAULT 'General Site QC',
    "locationArea" TEXT,
    "inspectorName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "checklistJson" JSONB NOT NULL DEFAULT '[]',
    "findings" TEXT,
    "correctiveAction" TEXT,
    "linkedDocumentId" TEXT,
    "inspectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectBudgetItem" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "costCode" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'CIVIL_STRUCTURAL',
    "title" TEXT NOT NULL,
    "estimatedAmount" INTEGER NOT NULL DEFAULT 0,
    "committedAmount" INTEGER NOT NULL DEFAULT 0,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectBudgetItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectExpense" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "budgetItemId" TEXT,
    "category" TEXT NOT NULL DEFAULT 'CIVIL_STRUCTURAL',
    "vendorName" TEXT,
    "title" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "expenseDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkedDocumentId" TEXT,
    "notes" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "recordedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectPayment" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'INVOICE',
    "amount" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "dueDate" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "referenceNo" TEXT,
    "clientVisible" BOOLEAN NOT NULL DEFAULT true,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectUpdate" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorRole" TEXT NOT NULL,
    "updateType" TEXT NOT NULL DEFAULT 'PROGRESS',
    "visibility" TEXT NOT NULL DEFAULT 'SHARED_WITH_CLIENT',
    "title" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "attachmentsJson" JSONB NOT NULL DEFAULT '[]',
    "snagStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectReview" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "reviewerName" TEXT NOT NULL,
    "overallRating" INTEGER NOT NULL,
    "qualityRating" INTEGER NOT NULL,
    "timelinessRating" INTEGER NOT NULL,
    "communicationRating" INTEGER NOT NULL,
    "comment" TEXT NOT NULL,
    "providerReply" TEXT,
    "providerRepliedAt" TIMESTAMP(3),
    "isVerified" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppNotification" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "referenceCode" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "linkPath" TEXT,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadStatusHistory" (
    "id" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "fromStatus" "LeadStatus",
    "toStatus" "LeadStatus" NOT NULL,
    "changedByUserId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "subjectType" "ConsentSubjectType" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "consentVersion" TEXT NOT NULL,
    "consentText" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrustReport" (
    "id" TEXT NOT NULL,
    "referenceCode" TEXT NOT NULL,
    "reporterRole" TEXT NOT NULL,
    "reporterContact" TEXT,
    "targetProviderId" TEXT,
    "relatedRequestCode" TEXT,
    "reasonCategory" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolutionNote" TEXT,
    "resolvedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrustReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CityInterestWaitlist" (
    "id" TEXT NOT NULL,
    "cityName" TEXT NOT NULL,
    "categorySlug" TEXT,
    "contactEmail" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CityInterestWaitlist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationOutbox" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'EMAIL',
    "recipientType" TEXT NOT NULL,
    "recipientAddress" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "reason" TEXT,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsEvent" (
    "id" TEXT NOT NULL,
    "eventName" TEXT NOT NULL,
    "source" TEXT,
    "deviceClass" TEXT,
    "citySlug" TEXT,
    "categorySlug" TEXT,
    "providerId" TEXT,
    "requestId" TEXT,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_role_isActive_idx" ON "User"("role", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_expiresAt_idx" ON "Session"("userId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_slug_key" ON "ServiceCategory"("slug");

-- CreateIndex
CREATE INDEX "ServiceCategory_isActive_displayOrder_idx" ON "ServiceCategory"("isActive", "displayOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCity_slug_key" ON "ServiceCity"("slug");

-- CreateIndex
CREATE INDEX "ServiceCity_isLaunchActive_displayOrder_idx" ON "ServiceCity"("isLaunchActive", "displayOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderBusiness_slug_key" ON "ProviderBusiness"("slug");

-- CreateIndex
CREATE INDEX "ProviderBusiness_primaryCitySlug_verificationStatus_isAccep_idx" ON "ProviderBusiness"("primaryCitySlug", "verificationStatus", "isAcceptingLeads");

-- CreateIndex
CREATE INDEX "ProviderBusiness_ownerUserId_idx" ON "ProviderBusiness"("ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderMember_inviteTokenHash_key" ON "ProviderMember"("inviteTokenHash");

-- CreateIndex
CREATE INDEX "ProviderMember_providerId_idx" ON "ProviderMember"("providerId");

-- CreateIndex
CREATE INDEX "ProviderMember_userId_idx" ON "ProviderMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderMember_providerId_email_key" ON "ProviderMember"("providerId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderMember_providerId_userId_key" ON "ProviderMember"("providerId", "userId");

-- CreateIndex
CREATE INDEX "ProviderCategory_categoryId_providerId_idx" ON "ProviderCategory"("categoryId", "providerId");

-- CreateIndex
CREATE INDEX "PortfolioItem_providerId_moderationStatus_displayOrder_idx" ON "PortfolioItem"("providerId", "moderationStatus", "displayOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSubscription_providerId_key" ON "ProviderSubscription"("providerId");

-- CreateIndex
CREATE INDEX "ProviderSubscription_status_endsAt_idx" ON "ProviderSubscription"("status", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectRequest_referenceCode_key" ON "ProjectRequest"("referenceCode");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectRequest_idempotencyKey_key" ON "ProjectRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ProjectRequest_citySlug_routingStatus_createdAt_idx" ON "ProjectRequest"("citySlug", "routingStatus", "createdAt");

-- CreateIndex
CREATE INDEX "ProjectRequest_contentHash_createdAt_idx" ON "ProjectRequest"("contentHash", "createdAt");

-- CreateIndex
CREATE INDEX "ProjectRequest_categoryId_idx" ON "ProjectRequest"("categoryId");

-- CreateIndex
CREATE INDEX "ProjectRequest_customerUserId_idx" ON "ProjectRequest"("customerUserId");

-- CreateIndex
CREATE INDEX "ProviderLeadAssignment_providerId_status_createdAt_idx" ON "ProviderLeadAssignment"("providerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ProviderLeadAssignment_requestId_idx" ON "ProviderLeadAssignment"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderLeadAssignment_requestId_providerId_key" ON "ProviderLeadAssignment"("requestId", "providerId");

-- CreateIndex
CREATE INDEX "LeadMessage_assignmentId_createdAt_idx" ON "LeadMessage"("assignmentId", "createdAt");

-- CreateIndex
CREATE INDEX "EstimateProposal_assignmentId_version_idx" ON "EstimateProposal"("assignmentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectAgreement_agreementCode_key" ON "ProjectAgreement"("agreementCode");

-- CreateIndex
CREATE INDEX "ProjectAgreement_assignmentId_version_idx" ON "ProjectAgreement"("assignmentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Project_projectCode_key" ON "Project"("projectCode");

-- CreateIndex
CREATE UNIQUE INDEX "Project_assignmentId_key" ON "Project"("assignmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Project_clientAccessTokenHash_key" ON "Project"("clientAccessTokenHash");

-- CreateIndex
CREATE INDEX "Project_providerId_status_isArchived_idx" ON "Project"("providerId", "status", "isArchived");

-- CreateIndex
CREATE INDEX "Project_customerUserId_status_idx" ON "Project"("customerUserId", "status");

-- CreateIndex
CREATE INDEX "Project_customerId_idx" ON "Project"("customerId");

-- CreateIndex
CREATE INDEX "ChangeOrder_projectId_version_idx" ON "ChangeOrder"("projectId", "version");

-- CreateIndex
CREATE INDEX "ProjectMilestone_projectId_displayOrder_idx" ON "ProjectMilestone"("projectId", "displayOrder");

-- CreateIndex
CREATE INDEX "ProjectTask_projectId_status_idx" ON "ProjectTask"("projectId", "status");

-- CreateIndex
CREATE INDEX "ProjectTask_assignedMemberId_idx" ON "ProjectTask"("assignedMemberId");

-- CreateIndex
CREATE INDEX "CustomerRecord_providerId_name_idx" ON "CustomerRecord"("providerId", "name");

-- CreateIndex
CREATE INDEX "CustomerRecord_providerId_email_idx" ON "CustomerRecord"("providerId", "email");

-- CreateIndex
CREATE INDEX "CustomerRecord_providerId_phone_idx" ON "CustomerRecord"("providerId", "phone");

-- CreateIndex
CREATE INDEX "CustomerContact_customerId_idx" ON "CustomerContact"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CrmLead_leadCode_key" ON "CrmLead"("leadCode");

-- CreateIndex
CREATE INDEX "CrmLead_providerId_stage_createdAt_idx" ON "CrmLead"("providerId", "stage", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectTemplate_slug_key" ON "ProjectTemplate"("slug");

-- CreateIndex
CREATE INDEX "ProjectTemplate_vertical_isActive_idx" ON "ProjectTemplate"("vertical", "isActive");

-- CreateIndex
CREATE INDEX "ProjectTemplate_providerId_idx" ON "ProjectTemplate"("providerId");

-- CreateIndex
CREATE INDEX "DmsFolder_providerId_projectId_isArchived_idx" ON "DmsFolder"("providerId", "projectId", "isArchived");

-- CreateIndex
CREATE INDEX "DmsDocument_providerId_projectId_visibility_isArchived_idx" ON "DmsDocument"("providerId", "projectId", "visibility", "isArchived");

-- CreateIndex
CREATE INDEX "DmsDocument_providerId_category_status_idx" ON "DmsDocument"("providerId", "category", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DmsDocument_providerId_documentNumber_key" ON "DmsDocument"("providerId", "documentNumber");

-- CreateIndex
CREATE INDEX "DmsDocumentVersion_documentId_createdAt_idx" ON "DmsDocumentVersion"("documentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DmsDocumentVersion_documentId_versionNumber_key" ON "DmsDocumentVersion"("documentId", "versionNumber");

-- CreateIndex
CREATE INDEX "DmsApprovalRequest_documentId_versionId_status_idx" ON "DmsApprovalRequest"("documentId", "versionId", "status");

-- CreateIndex
CREATE INDEX "DmsApprovalStep_approvalRequestId_sequenceOrder_idx" ON "DmsApprovalStep"("approvalRequestId", "sequenceOrder");

-- CreateIndex
CREATE UNIQUE INDEX "DmsDocumentShare_tokenHash_key" ON "DmsDocumentShare"("tokenHash");

-- CreateIndex
CREATE INDEX "DmsDocumentShare_documentId_revokedAt_idx" ON "DmsDocumentShare"("documentId", "revokedAt");

-- CreateIndex
CREATE INDEX "DmsActivityLog_providerId_createdAt_idx" ON "DmsActivityLog"("providerId", "createdAt");

-- CreateIndex
CREATE INDEX "DmsActivityLog_documentId_createdAt_idx" ON "DmsActivityLog"("documentId", "createdAt");

-- CreateIndex
CREATE INDEX "SiteInspection_projectId_status_idx" ON "SiteInspection"("projectId", "status");

-- CreateIndex
CREATE INDEX "SiteInspection_providerId_idx" ON "SiteInspection"("providerId");

-- CreateIndex
CREATE INDEX "ProjectBudgetItem_projectId_isArchived_idx" ON "ProjectBudgetItem"("projectId", "isArchived");

-- CreateIndex
CREATE INDEX "ProjectExpense_projectId_isArchived_expenseDate_idx" ON "ProjectExpense"("projectId", "isArchived", "expenseDate");

-- CreateIndex
CREATE INDEX "ProjectPayment_projectId_isArchived_status_idx" ON "ProjectPayment"("projectId", "isArchived", "status");

-- CreateIndex
CREATE INDEX "ProjectUpdate_projectId_createdAt_idx" ON "ProjectUpdate"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectReview_projectId_key" ON "ProjectReview"("projectId");

-- CreateIndex
CREATE INDEX "ProjectReview_providerId_createdAt_idx" ON "ProjectReview"("providerId", "createdAt");

-- CreateIndex
CREATE INDEX "AppNotification_userId_isRead_createdAt_idx" ON "AppNotification"("userId", "isRead", "createdAt");

-- CreateIndex
CREATE INDEX "AppNotification_referenceCode_createdAt_idx" ON "AppNotification"("referenceCode", "createdAt");

-- CreateIndex
CREATE INDEX "LeadStatusHistory_assignmentId_createdAt_idx" ON "LeadStatusHistory"("assignmentId", "createdAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_subjectType_subjectId_idx" ON "ConsentRecord"("subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "TrustReport_referenceCode_key" ON "TrustReport"("referenceCode");

-- CreateIndex
CREATE INDEX "TrustReport_status_createdAt_idx" ON "TrustReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "TrustReport_targetProviderId_idx" ON "TrustReport"("targetProviderId");

-- CreateIndex
CREATE INDEX "CityInterestWaitlist_cityName_createdAt_idx" ON "CityInterestWaitlist"("cityName", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationOutbox_status_nextAttemptAt_idx" ON "NotificationOutbox"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "AuditEvent_entityType_entityId_createdAt_idx" ON "AuditEvent"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_eventName_createdAt_idx" ON "AnalyticsEvent"("eventName", "createdAt");

-- CreateIndex
CREATE INDEX "AnalyticsEvent_citySlug_categorySlug_createdAt_idx" ON "AnalyticsEvent"("citySlug", "categorySlug", "createdAt");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderBusiness" ADD CONSTRAINT "ProviderBusiness_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderMember" ADD CONSTRAINT "ProviderMember_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderMember" ADD CONSTRAINT "ProviderMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderCategory" ADD CONSTRAINT "ProviderCategory_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderCategory" ADD CONSTRAINT "ProviderCategory_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioItem" ADD CONSTRAINT "PortfolioItem_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioItem" ADD CONSTRAINT "PortfolioItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderSubscription" ADD CONSTRAINT "ProviderSubscription_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderSubscription" ADD CONSTRAINT "ProviderSubscription_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectRequest" ADD CONSTRAINT "ProjectRequest_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectRequest" ADD CONSTRAINT "ProjectRequest_customerUserId_fkey" FOREIGN KEY ("customerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectRequest" ADD CONSTRAINT "ProjectRequest_preferredProviderId_fkey" FOREIGN KEY ("preferredProviderId") REFERENCES "ProviderBusiness"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderLeadAssignment" ADD CONSTRAINT "ProviderLeadAssignment_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ProjectRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderLeadAssignment" ADD CONSTRAINT "ProviderLeadAssignment_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderLeadAssignment" ADD CONSTRAINT "ProviderLeadAssignment_assignedByUserId_fkey" FOREIGN KEY ("assignedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderLeadAssignment" ADD CONSTRAINT "ProviderLeadAssignment_assignedMemberId_fkey" FOREIGN KEY ("assignedMemberId") REFERENCES "ProviderMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadMessage" ADD CONSTRAINT "LeadMessage_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "ProviderLeadAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EstimateProposal" ADD CONSTRAINT "EstimateProposal_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "ProviderLeadAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectAgreement" ADD CONSTRAINT "ProjectAgreement_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "ProviderLeadAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "ProviderLeadAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_customerUserId_fkey" FOREIGN KEY ("customerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CustomerRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_ownerMemberId_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "ProviderMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ProjectTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeOrder" ADD CONSTRAINT "ChangeOrder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeOrder" ADD CONSTRAINT "ChangeOrder_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "ProjectAgreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMilestone" ADD CONSTRAINT "ProjectMilestone_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "ProjectMilestone"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_assignedMemberId_fkey" FOREIGN KEY ("assignedMemberId") REFERENCES "ProviderMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectTask" ADD CONSTRAINT "ProjectTask_dependsOnTaskId_fkey" FOREIGN KEY ("dependsOnTaskId") REFERENCES "ProjectTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerRecord" ADD CONSTRAINT "CustomerRecord_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerContact" ADD CONSTRAINT "CustomerContact_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CustomerRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CustomerRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmLead" ADD CONSTRAINT "CrmLead_ownerMemberId_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "ProviderMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectTemplate" ADD CONSTRAINT "ProjectTemplate_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsFolder" ADD CONSTRAINT "DmsFolder_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsFolder" ADD CONSTRAINT "DmsFolder_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsFolder" ADD CONSTRAINT "DmsFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "DmsFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsDocument" ADD CONSTRAINT "DmsDocument_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsDocument" ADD CONSTRAINT "DmsDocument_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsDocument" ADD CONSTRAINT "DmsDocument_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "DmsFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsDocumentVersion" ADD CONSTRAINT "DmsDocumentVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "DmsDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsApprovalRequest" ADD CONSTRAINT "DmsApprovalRequest_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "DmsDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsApprovalRequest" ADD CONSTRAINT "DmsApprovalRequest_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DmsDocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsApprovalStep" ADD CONSTRAINT "DmsApprovalStep_approvalRequestId_fkey" FOREIGN KEY ("approvalRequestId") REFERENCES "DmsApprovalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsApprovalStep" ADD CONSTRAINT "DmsApprovalStep_approverMemberId_fkey" FOREIGN KEY ("approverMemberId") REFERENCES "ProviderMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsDocumentShare" ADD CONSTRAINT "DmsDocumentShare_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "DmsDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsActivityLog" ADD CONSTRAINT "DmsActivityLog_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DmsActivityLog" ADD CONSTRAINT "DmsActivityLog_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "DmsDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteInspection" ADD CONSTRAINT "SiteInspection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiteInspection" ADD CONSTRAINT "SiteInspection_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectBudgetItem" ADD CONSTRAINT "ProjectBudgetItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectBudgetItem" ADD CONSTRAINT "ProjectBudgetItem_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectExpense" ADD CONSTRAINT "ProjectExpense_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectExpense" ADD CONSTRAINT "ProjectExpense_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectExpense" ADD CONSTRAINT "ProjectExpense_budgetItemId_fkey" FOREIGN KEY ("budgetItemId") REFERENCES "ProjectBudgetItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectUpdate" ADD CONSTRAINT "ProjectUpdate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectReview" ADD CONSTRAINT "ProjectReview_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectReview" ADD CONSTRAINT "ProjectReview_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderBusiness"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectReview" ADD CONSTRAINT "ProjectReview_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppNotification" ADD CONSTRAINT "AppNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStatusHistory" ADD CONSTRAINT "LeadStatusHistory_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "ProviderLeadAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStatusHistory" ADD CONSTRAINT "LeadStatusHistory_changedByUserId_fkey" FOREIGN KEY ("changedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustReport" ADD CONSTRAINT "TrustReport_targetProviderId_fkey" FOREIGN KEY ("targetProviderId") REFERENCES "ProviderBusiness"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrustReport" ADD CONSTRAINT "TrustReport_resolvedByUserId_fkey" FOREIGN KEY ("resolvedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

