import { PortfolioModerationStatus, SubscriptionStatus, VerificationStatus } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { rankProviders } from "../domain/marketplace.js";
import { formatBudgetRangeInr } from "../domain/constants.js";

export interface PublicProviderSummary {
  id: string;
  slug: string;
  accountType: string;
  businessName: string;
  tagline: string;
  countryCode: string;
  currencyCode: string;
  primaryCitySlug: string;
  primaryLocality: string;
  serviceAreasLabel: string;
  serviceAreas: string[];
  propertyTypes: string[];
  minBudgetLakhs: number;
  maxBudgetLakhs: number | null;
  budgetLabel: string;
  averageRating: number;
  reviewsCount: number;
  categories: { slug: string; name: string }[];
  coverImageUrl: string;
  coverImageAlt: string;
  portfolioCount: number;
  verificationBadge: string;
  matchReasons: string[];
}

export async function getActiveCategories() {
  return prisma.serviceCategory.findMany({
    where: { isActive: true },
    orderBy: { displayOrder: "asc" },
    select: {
      id: true,
      slug: true,
      name: true,
      shortDescription: true,
      ctaLabel: true,
      imageUrl: true,
      imageAlt: true,
    },
  });
}

export async function getCities() {
  return prisma.serviceCity.findMany({
    orderBy: { displayOrder: "asc" },
    select: {
      id: true,
      slug: true,
      name: true,
      state: true,
      countryCode: true,
      currencyCode: true,
      localities: true,
      isLaunchActive: true,
    },
  });
}

export interface SearchProvidersParams {
  citySlug?: string;
  localityQuery?: string;
  categorySlugs?: string[];
  propertyTypes?: string[];
  previewEmpty?: boolean;
}

export async function searchProviders(params: SearchProvidersParams): Promise<{
  providers: PublicProviderSummary[];
  cityRecord: { slug: string; name: string; isLaunchActive: boolean } | null;
}> {
  const cityNeedle = params.citySlug?.trim().toLowerCase() || "bengaluru";
  const cities = await getCities();
  const matchedCity =
    cities.find(
      (c) =>
        c.slug === cityNeedle ||
        c.name.toLowerCase() === cityNeedle ||
        c.localities.some((l) => l.toLowerCase() === cityNeedle)
    ) ?? null;

  if (params.previewEmpty) {
    return {
      providers: [],
      cityRecord: matchedCity
        ? { slug: matchedCity.slug, name: matchedCity.name, isLaunchActive: matchedCity.isLaunchActive }
        : { slug: cityNeedle, name: params.citySlug || "Bengaluru", isLaunchActive: false },
    };
  }

  const effectiveCitySlug = matchedCity?.slug ?? cityNeedle;
  const effectiveLocalityQuery =
    params.localityQuery?.trim() ||
    (matchedCity && matchedCity.name.toLowerCase() !== cityNeedle ? params.citySlug : "");

  const rawProviders = await prisma.providerBusiness.findMany({
    where: {
      primaryCitySlug: effectiveCitySlug,
      verificationStatus: VerificationStatus.APPROVED,
      isAcceptingLeads: true,
      subscription: {
        is: {
          status: { in: [SubscriptionStatus.PILOT_ACTIVE, SubscriptionStatus.ACTIVE] },
        },
      },
      categories: {
        some: {
          category: {
            isActive: true,
            ...(params.categorySlugs && params.categorySlugs.length > 0
              ? { slug: { in: params.categorySlugs } }
              : {}),
          },
        },
      },
    },
    select: {
      id: true,
      slug: true,
      accountType: true,
      businessName: true,
      tagline: true,
      countryCode: true,
      currencyCode: true,
      primaryCitySlug: true,
      primaryLocality: true,
      serviceAreasLabel: true,
      serviceAreas: true,
      propertyTypes: true,
      minBudgetLakhs: true,
      maxBudgetLakhs: true,
      averageRating: true,
      reviewsCount: true,
      profileCompletenessScore: true,
      categories: {
        where: { category: { isActive: true } },
        select: { category: { select: { slug: true, name: true } } },
      },
      portfolioItems: {
        where: { moderationStatus: PortfolioModerationStatus.APPROVED },
        orderBy: [{ isFeatured: "desc" }, { displayOrder: "asc" }],
        select: { id: true, imageUrl: true, imageAlt: true },
      },
    },
  });

  const filtered = rawProviders.filter((p) => {
    if (params.propertyTypes && params.propertyTypes.length > 0) {
      if (!params.propertyTypes.some((pt) => p.propertyTypes.includes(pt))) return false;
    }
    if (effectiveLocalityQuery && effectiveLocalityQuery.trim().length > 0) {
      const q = effectiveLocalityQuery.trim().toLowerCase();
      const haystack = `${p.primaryLocality} ${p.serviceAreas.join(" ")} ${p.serviceAreasLabel}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const ranked = rankProviders(
    filtered.map((p) => ({
      ...p,
      categorySlugs: p.categories.map((c) => c.category.slug),
      approvedPortfolioCount: p.portfolioItems.length,
    })),
    {
      categorySlugs: params.categorySlugs,
      localityQuery: effectiveLocalityQuery,
      propertyTypes: params.propertyTypes,
    }
  );

  const providers: PublicProviderSummary[] = ranked.map(({ provider, matchReasons }) => ({
    id: provider.id,
    slug: provider.slug,
    accountType: provider.accountType,
    businessName: provider.businessName,
    tagline: provider.tagline,
    countryCode: provider.countryCode,
    currencyCode: provider.currencyCode,
    primaryCitySlug: provider.primaryCitySlug,
    primaryLocality: provider.primaryLocality,
    serviceAreasLabel: provider.serviceAreasLabel,
    serviceAreas: provider.serviceAreas,
    propertyTypes: provider.propertyTypes,
    minBudgetLakhs: provider.minBudgetLakhs,
    maxBudgetLakhs: provider.maxBudgetLakhs,
    budgetLabel: formatBudgetRangeInr(provider.minBudgetLakhs),
    averageRating: provider.averageRating,
    reviewsCount: provider.reviewsCount,
    categories: provider.categories.map((c) => c.category),
    coverImageUrl: provider.portfolioItems[0]?.imageUrl ?? "/images/cat-interiors.jpg",
    coverImageAlt: provider.portfolioItems[0]?.imageAlt ?? `${provider.businessName} residential project`,
    portfolioCount: provider.portfolioItems.length,
    verificationBadge: "Profile checked",
    matchReasons,
  }));

  return {
    providers,
    cityRecord: matchedCity
      ? { slug: matchedCity.slug, name: matchedCity.name, isLaunchActive: matchedCity.isLaunchActive }
      : { slug: cityNeedle, name: params.citySlug || cityNeedle, isLaunchActive: false },
  };
}

export async function getPublicProviderBySlug(slug: string) {
  const provider = await prisma.providerBusiness.findFirst({
    where: {
      slug,
      verificationStatus: VerificationStatus.APPROVED,
    },
    select: {
      id: true,
      slug: true,
      accountType: true,
      businessName: true,
      tagline: true,
      overview: true,
      countryCode: true,
      currencyCode: true,
      primaryCitySlug: true,
      primaryLocality: true,
      serviceAreasLabel: true,
      serviceAreas: true,
      propertyTypes: true,
      minBudgetLakhs: true,
      maxBudgetLakhs: true,
      establishedYear: true,
      websiteUrl: true,
      coFounderName: true,
      verificationChecksJson: true,
      isAcceptingLeads: true,
      averageRating: true,
      reviewsCount: true,
      categories: {
        select: { category: { select: { id: true, slug: true, name: true } } },
      },
      portfolioItems: {
        where: { moderationStatus: PortfolioModerationStatus.APPROVED },
        orderBy: [{ isFeatured: "desc" }, { displayOrder: "asc" }],
        select: {
          id: true,
          title: true,
          locality: true,
          yearLabel: true,
          budgetLabel: true,
          summary: true,
          imageUrl: true,
          imageAlt: true,
          imagesJson: true,
          proposalDocUrl: true,
          estimationDocUrl: true,
          agreementDocUrl: true,
          completionDocUrl: true,
          clientTestimonial: true,
          clientName: true,
          isFeatured: true,
          category: { select: { name: true, slug: true } },
        },
      },
      reviews: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          id: true,
          reviewerName: true,
          overallRating: true,
          qualityRating: true,
          timelinessRating: true,
          communicationRating: true,
          comment: true,
          providerReply: true,
          providerRepliedAt: true,
          isVerified: true,
          createdAt: true,
        },
      },
    },
  });

  if (!provider) return null;

  const city = await prisma.serviceCity.findUnique({
    where: { slug: provider.primaryCitySlug },
    select: { slug: true, name: true },
  });

  const checks = (provider.verificationChecksJson ?? {}) as {
    entityChecked?: boolean;
    portfolioAttested?: boolean;
    previousWorksReviewed?: boolean;
    contentSafetyChecked?: boolean;
  };

  return {
    ...provider,
    cityName: city?.name ?? provider.primaryCitySlug,
    budgetScopeLabel: formatBudgetRangeInr(provider.minBudgetLakhs, provider.maxBudgetLakhs),
    checks: {
      entityChecked: Boolean(checks.entityChecked),
      portfolioAttested: Boolean(checks.portfolioAttested),
      previousWorksReviewed: Boolean(checks.previousWorksReviewed),
      contentSafetyChecked: Boolean(checks.contentSafetyChecked),
    },
  };
}

