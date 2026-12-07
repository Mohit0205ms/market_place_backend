import { prisma } from "../db/prisma.js";
import { generateReferenceCode } from "../domain/marketplace.js";
import { cityWaitlistSchema, trustReportSchema } from "../domain/validation.js";

export async function submitTrustReport(rawInput: unknown, reporterRole = "CUSTOMER") {
  const input = trustReportSchema.parse(rawInput);

  let targetProviderId: string | null = null;
  if (input.targetProviderSlug) {
    const provider = await prisma.providerBusiness.findUnique({
      where: { slug: input.targetProviderSlug },
      select: { id: true },
    });
    targetProviderId = provider?.id ?? null;
  }

  const referenceCode = generateReferenceCode("TR");

  const report = await prisma.$transaction(async (tx) => {
    const created = await tx.trustReport.create({
      data: {
        referenceCode,
        reporterRole,
        reporterContact: input.reporterContact || null,
        targetProviderId,
        relatedRequestCode: input.relatedRequestCode || null,
        reasonCategory: input.reasonCategory,
        details: input.details,
      },
    });

    await tx.analyticsEvent.create({
      data: {
        eventName: "trust_report_submitted",
        providerId: targetProviderId,
        metadataJson: { reasonCategory: input.reasonCategory, status: created.status },
      },
    });

    await tx.notificationOutbox.create({
      data: {
        channel: "EMAIL",
        recipientType: "ADMIN",
        recipientAddress: "ops@gharsetu.in",
        templateKey: "trust_report_created",
        payloadJson: { referenceCode, reasonCategory: input.reasonCategory },
      },
    });

    return created;
  });

  return { id: report.id, referenceCode: report.referenceCode, status: report.status };
}

export async function registerCityInterest(rawInput: unknown) {
  const input = cityWaitlistSchema.parse(rawInput);
  const entry = await prisma.cityInterestWaitlist.create({
    data: {
      cityName: input.cityName,
      categorySlug: input.categorySlug || null,
      contactEmail: input.contactEmail,
      notes: input.notes || null,
    },
  });

  await prisma.analyticsEvent.create({
    data: {
      eventName: "city_waitlist_registered",
      citySlug: input.cityName.toLowerCase(),
      categorySlug: input.categorySlug || null,
    },
  });

  return { id: entry.id, cityName: entry.cityName };
}

