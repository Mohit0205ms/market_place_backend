import {
  ContactMethod,
  LeadStatus,
  PortfolioModerationStatus,
  PrismaClient,
  RequestRoutingStatus,
  RoutingType,
  SubscriptionPlanCode,
  SubscriptionStatus,
  UserRole,
  VerificationStatus,
} from "@prisma/client";
import { hashPassword } from "../src/auth/password.js";
import { computeProfileCompleteness, computeRequestContentHash } from "../src/domain/marketplace.js";
import { buildCustomerConsentText, CONSENT_VERSION } from "../src/domain/constants.js";

const prisma = new PrismaClient();

async function main() {
  console.log("Seeding Gharsetu backend database...");

  const adminEmail = "ops@gharsetu.in";
  const koraEmail = "studio@koraspatial.in";
  const deccanEmail = "hello@deccanbuildcraft.in";
  const nivasaEmail = "connect@nivasaatelier.in";
  const puneEmail = "projects@sahyadriinteriors.in";

  const adminUser = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      passwordHash: hashPassword("GharsetuOps#2026"),
      fullName: "Asha Deshmukh (Operations)",
      phone: "9845000001",
      role: UserRole.ADMIN,
    },
  });

  const koraUser = await prisma.user.upsert({
    where: { email: koraEmail },
    update: {},
    create: {
      email: koraEmail,
      passwordHash: hashPassword("KoraStudio#2026"),
      fullName: "Meera Nair",
      phone: "9845011101",
      role: UserRole.PROVIDER,
    },
  });

  const deccanUser = await prisma.user.upsert({
    where: { email: deccanEmail },
    update: {},
    create: {
      email: deccanEmail,
      passwordHash: hashPassword("DeccanBuild#2026"),
      fullName: "Vikram Hegde",
      phone: "9845011102",
      role: UserRole.PROVIDER,
    },
  });

  const nivasaUser = await prisma.user.upsert({
    where: { email: nivasaEmail },
    update: {},
    create: {
      email: nivasaEmail,
      passwordHash: hashPassword("NivasaAtelier#2026"),
      fullName: "Ananya Rao",
      phone: "9845011103",
      role: UserRole.PROVIDER,
    },
  });

  const puneUser = await prisma.user.upsert({
    where: { email: puneEmail },
    update: {},
    create: {
      email: puneEmail,
      passwordHash: hashPassword("Sahyadri#2026"),
      fullName: "Siddharth Joshi",
      phone: "9822011104",
      role: UserRole.PROVIDER,
    },
  });

  const categoriesData = [
    {
      slug: "full-home-interiors",
      name: "Full Home Interiors",
      shortDescription:
        "Spatial planning, bespoke woodwork, lighting, and turnkey execution for apartments and villas.",
      ctaLabel: "Browse interior studios",
      imageUrl: "/images/cat-interiors.jpg",
      imageAlt: "Warm contemporary Bengaluru apartment living room",
      displayOrder: 1,
      isActive: true,
    },
    {
      slug: "turnkey-home-construction",
      name: "Turnkey Home Construction",
      shortDescription:
        "Independent plot construction, structural engineering, civil execution, and site supervision.",
      ctaLabel: "Browse builders & architects",
      imageUrl: "/images/cat-construction.jpg",
      imageAlt: "Modern Indian independent house construction site",
      displayOrder: 2,
      isActive: false,
    },
    {
      slug: "civil-home-renovation",
      name: "Civil & Home Renovation",
      shortDescription:
        "Structural remodelling, kitchen and bathroom upgrades, waterproofing, and floor extensions.",
      ctaLabel: "Browse renovation specialists",
      imageUrl: "/images/cat-renovation.jpg",
      imageAlt: "Contemporary kitchen renovation in Pune home",
      displayOrder: 3,
      isActive: false,
    },
    {
      slug: "architectural-design-planning",
      name: "Architectural Design & Planning",
      shortDescription:
        "Concept architecture, municipal sanction drawings, 3D structural coordination, and site audits.",
      ctaLabel: "Browse architectural practices",
      imageUrl: "/images/portfolio-courtyard-villa.jpg",
      imageAlt: "Contemporary Indian courtyard duplex architectural study",
      displayOrder: 4,
      isActive: false,
    },
  ];

  const categoryMap = new Map<string, string>();
  for (const cat of categoriesData) {
    const record = await prisma.serviceCategory.upsert({
      where: { slug: cat.slug },
      update: cat,
      create: cat,
    });
    categoryMap.set(cat.slug, record.id);
  }

  const citiesData = [
    {
      slug: "bengaluru",
      name: "Bengaluru",
      state: "Karnataka",
      countryCode: "IN",
      currencyCode: "INR",
      localities: ["Indiranagar", "Koramangala", "Sadashivanagar", "Whitefield", "Jayanagar", "HSR Layout", "Yelahanka", "Hebbal"],
      isLaunchActive: true,
      displayOrder: 1,
    },
    {
      slug: "pune",
      name: "Pune",
      state: "Maharashtra",
      countryCode: "IN",
      currencyCode: "INR",
      localities: ["Koregaon Park", "Baner", "Kothrud", "Aundh", "Viman Nagar"],
      isLaunchActive: true,
      displayOrder: 2,
    },
    {
      slug: "mumbai",
      name: "Mumbai",
      state: "Maharashtra",
      countryCode: "IN",
      currencyCode: "INR",
      localities: ["Bandra", "Andheri", "Powai", "Worli", "Thane"],
      isLaunchActive: true,
      displayOrder: 3,
    },
    {
      slug: "hyderabad",
      name: "Hyderabad",
      state: "Telangana",
      countryCode: "IN",
      currencyCode: "INR",
      localities: ["Jubilee Hills", "Banjara Hills", "Gachibowli", "Kondapur"],
      isLaunchActive: false,
      displayOrder: 4,
    },
    {
      slug: "dubai",
      name: "Dubai",
      state: "Dubai",
      countryCode: "AE",
      currencyCode: "AED",
      localities: ["Downtown Dubai", "Dubai Marina", "Jumeirah", "Palm Jumeirah"],
      isLaunchActive: false,
      displayOrder: 5,
    },
  ];

  for (const city of citiesData) {
    await prisma.serviceCity.upsert({
      where: { slug: city.slug },
      update: city,
      create: city,
    });
  }

  const providersSeed = [
    {
      slug: "kora-spatial-studio",
      ownerUserId: koraUser.id,
      businessName: "Kora Spatial Studio",
      tagline:
        "Full home interiors and civil remodelling for 2BHK–4BHK apartments, with in-house site supervision and transparent milestone schedules.",
      overview:
        "We design and execute full-home residential interiors and structural apartment remodels across Bengaluru. Our team manages spatial planning, custom joinery, lighting, and on-site civil coordination with weekly milestone updates.",
      primaryCitySlug: "bengaluru",
      primaryLocality: "Indiranagar",
      serviceAreasLabel: "Indiranagar · Serves East, Central & North Bengaluru",
      serviceAreas: ["Indiranagar", "East Bengaluru", "Central Bengaluru", "North Bengaluru", "Koramangala", "Whitefield"],
      propertyTypes: ["Apartment (2BHK–4BHK)", "Independent House / Villa"],
      minBudgetLakhs: 12,
      maxBudgetLakhs: 45,
      establishedYear: 2018,
      websiteUrl: "https://koraspatial.in",
      gstOrRegistrationRef: "29AABCK4819Q1Z5",
      businessPhone: "9845011101",
      businessEmail: koraEmail,
      coFounderName: "Arjun Menon",
      coFounderPhone: "9845011199",
      coFounderEmail: "arjun@koraspatial.in",
      verificationStatus: VerificationStatus.APPROVED,
      verificationChecksJson: {
        entityChecked: true,
        portfolioAttested: true,
        previousWorksReviewed: true,
        contentSafetyChecked: true,
        checkedAt: "2026-10-12T10:00:00.000Z",
        checkedBy: adminUser.email,
      },
      attestationAcceptedAt: new Date("2026-10-10T09:00:00.000Z"),
      categorySlugs: ["full-home-interiors", "civil-home-renovation"],
      portfolio: [
        {
          title: "12th Main 3BHK Residence",
          locality: "Indiranagar",
          yearLabel: "2025",
          budgetLabel: "₹24L",
          summary: "Full-home timber joinery, lime-washed walls, and daylight optimization for a 1,850 sq ft apartment.",
          categorySlug: "full-home-interiors",
          imageUrl: "/images/cat-interiors.jpg",
          images: ["/images/cat-interiors.jpg", "/images/cat-renovation.jpg", "/images/portfolio-courtyard-villa.jpg"],
          imageAlt: "Kora Spatial Studio living room project in Indiranagar",
          proposalDocUrl: "/privacy",
          estimationDocUrl: "/privacy",
          agreementDocUrl: "/privacy",
          completionDocUrl: "/privacy",
          clientTestimonial: "Weekly milestone schedules and site supervision kept carpentry and electrical finish right on budget.",
          clientName: "Siddharth & Kavya Nair",
          isFeatured: false,
          displayOrder: 1,
        },
        {
          title: "3rd Block Kitchen & Civil Remodel",
          locality: "Koramangala",
          yearLabel: "2024",
          budgetLabel: "₹14L",
          summary: "Load-bearing lintel reinforcement, honed granite worktops, and concealed plumbing overhaul.",
          categorySlug: "civil-home-renovation",
          imageUrl: "/images/cat-renovation.jpg",
          images: ["/images/cat-renovation.jpg", "/images/cat-interiors.jpg"],
          imageAlt: "Koramangala Kitchen & Dining Remodel",
          proposalDocUrl: "/privacy",
          estimationDocUrl: "/privacy",
          agreementDocUrl: "/privacy",
          completionDocUrl: "/privacy",
          clientTestimonial: "Clean structural waterproofing and zero surprises on the itemized BOQ.",
          clientName: "Priya Deshpande",
          isFeatured: false,
          displayOrder: 2,
        },
        {
          title: "Terracotta Courtyard Residence",
          locality: "Sadashivanagar",
          yearLabel: "2025",
          budgetLabel: "₹42L",
          summary: "Structural wall reconfiguration, custom teak louvers, and lime-plaster finishes across a 3,200 sq ft duplex in Sadashivanagar.",
          categorySlug: "full-home-interiors",
          imageUrl: "/images/portfolio-courtyard-villa.jpg",
          images: ["/images/portfolio-courtyard-villa.jpg", "/images/hero-courtyard.jpg", "/images/cat-interiors.jpg"],
          imageAlt: "Sadashivanagar Courtyard Villa",
          proposalDocUrl: "/privacy",
          estimationDocUrl: "/privacy",
          agreementDocUrl: "/privacy",
          completionDocUrl: "/privacy",
          clientTestimonial: "The courtyard daylighting and custom teak joinery transformed our duplex.",
          clientName: "Raghavendra Rao",
          isFeatured: true,
          displayOrder: 3,
        },
      ],
    },
    {
      slug: "deccan-buildcraft-llp",
      ownerUserId: deccanUser.id,
      businessName: "Deccan Buildcraft LLP",
      tagline: "Turnkey independent home construction on 30×40 and 40×60 plots, covering structural RCC, masonry, MEP, and finishing.",
      overview: "Deccan Buildcraft LLP handles ground-up independent residence construction and architectural coordination across South and East Bengaluru.",
      primaryCitySlug: "bengaluru",
      primaryLocality: "Koramangala",
      serviceAreasLabel: "Koramangala · Serves South & East Bengaluru",
      serviceAreas: ["Koramangala", "South Bengaluru", "East Bengaluru", "HSR Layout", "Jayanagar", "Whitefield"],
      propertyTypes: ["Independent House / Villa"],
      minBudgetLakhs: 45,
      maxBudgetLakhs: 180,
      establishedYear: 2016,
      gstOrRegistrationRef: "29AABCD7721K1Z2",
      businessPhone: "9845011102",
      businessEmail: deccanEmail,
      verificationStatus: VerificationStatus.APPROVED,
      verificationChecksJson: { entityChecked: true, portfolioAttested: true, checkedAt: "2026-10-14T11:30:00.000Z", checkedBy: adminUser.email },
      attestationAcceptedAt: new Date("2026-10-11T09:00:00.000Z"),
      categorySlugs: ["turnkey-home-construction", "architectural-design-planning"],
      portfolio: [
        {
          title: "40×60 Courtyard Residence",
          locality: "HSR Layout",
          yearLabel: "2025",
          summary: "Ground + 2 RCC residential build with passive cooling louvers and rainwater harvesting.",
          categorySlug: "turnkey-home-construction",
          imageUrl: "/images/cat-construction.jpg",
          imageAlt: "Deccan Buildcraft turnkey villa construction site",
          isFeatured: true,
          displayOrder: 1,
        },
      ],
    },
    {
      slug: "nivasa-atelier",
      ownerUserId: nivasaUser.id,
      businessName: "Nivasa Atelier",
      tagline: "Bespoke residential interiors, kitchen and bath renovations, and climate-responsive natural material detailing.",
      overview: "Nivasa Atelier is a boutique interior architecture and home renovation practice in North Bengaluru.",
      primaryCitySlug: "bengaluru",
      primaryLocality: "Sadashivanagar",
      serviceAreasLabel: "Sadashivanagar · Serves North & West Bengaluru",
      serviceAreas: ["Sadashivanagar", "North Bengaluru", "West Bengaluru", "Hebbal", "Yelahanka", "Indiranagar"],
      propertyTypes: ["Apartment (2BHK–4BHK)", "Independent House / Villa"],
      minBudgetLakhs: 9,
      maxBudgetLakhs: 35,
      establishedYear: 2020,
      gstOrRegistrationRef: "29AADCN9910M1Z9",
      businessPhone: "9845011103",
      businessEmail: nivasaEmail,
      verificationStatus: VerificationStatus.APPROVED,
      verificationChecksJson: { entityChecked: true, portfolioAttested: true, checkedAt: "2026-10-18T14:00:00.000Z", checkedBy: adminUser.email },
      attestationAcceptedAt: new Date("2026-10-15T10:00:00.000Z"),
      categorySlugs: ["full-home-interiors", "civil-home-renovation"],
      portfolio: [
        {
          title: "Sadashivanagar Kitchen & Dining Remodel",
          locality: "Sadashivanagar",
          yearLabel: "2025",
          summary: "Complete kitchen stripping, waterproofing, honed granite counters, and oak joinery.",
          categorySlug: "civil-home-renovation",
          imageUrl: "/images/cat-renovation.jpg",
          imageAlt: "Nivasa Atelier kitchen and home remodel",
          isFeatured: true,
          displayOrder: 1,
        },
      ],
    },
    {
      slug: "sahyadri-spatial-works",
      ownerUserId: puneUser.id,
      businessName: "Sahyadri Spatial Works",
      tagline: "Residential interiors and structural renovations across Koregaon Park, Baner, and Kothrud in Pune.",
      overview: "Sahyadri Spatial Works partners with Pune homeowners on apartment renovations, kitchen/bath upgrades, and full-home interiors.",
      primaryCitySlug: "pune",
      primaryLocality: "Baner",
      serviceAreasLabel: "Baner · Serves West & Central Pune",
      serviceAreas: ["Baner", "Aundh", "Kothrud", "Koregaon Park", "Viman Nagar"],
      propertyTypes: ["Apartment (2BHK–4BHK)", "Independent House / Villa"],
      minBudgetLakhs: 10,
      maxBudgetLakhs: 40,
      establishedYear: 2019,
      gstOrRegistrationRef: "27AABCS1120P1Z1",
      businessPhone: "9822011104",
      businessEmail: puneEmail,
      verificationStatus: VerificationStatus.PENDING_REVIEW,
      verificationChecksJson: { entityChecked: false, portfolioAttested: true },
      attestationAcceptedAt: new Date("2026-11-28T10:00:00.000Z"),
      categorySlugs: ["full-home-interiors", "civil-home-renovation"],
      portfolio: [
        {
          title: "Baner 3BHK Kitchen Upgrade",
          locality: "Baner",
          yearLabel: "2025",
          summary: "Turnkey kitchen and utility civil renovation.",
          categorySlug: "civil-home-renovation",
          imageUrl: "/images/cat-renovation.jpg",
          imageAlt: "Baner kitchen renovation project",
          isFeatured: false,
          displayOrder: 1,
        },
      ],
    },
  ];

  const providerMap = new Map<string, string>();
  for (const p of providersSeed) {
    const completeness = computeProfileCompleteness({
      businessName: p.businessName,
      tagline: p.tagline,
      overview: p.overview,
      primaryLocality: p.primaryLocality,
      serviceAreas: p.serviceAreas,
      propertyTypes: p.propertyTypes,
      gstOrRegistrationRef: p.gstOrRegistrationRef,
      establishedYear: p.establishedYear,
      categoriesCount: p.categorySlugs.length,
      approvedPortfolioCount: p.portfolio.length,
      attestationAccepted: true,
    });

    const provider = await prisma.providerBusiness.upsert({
      where: { slug: p.slug },
      update: {
        profileCompletenessScore: completeness.score,
        websiteUrl: "websiteUrl" in p ? (p.websiteUrl as string) : null,
        coFounderName: "coFounderName" in p ? (p.coFounderName as string) : null,
        coFounderPhone: "coFounderPhone" in p ? (p.coFounderPhone as string) : null,
        coFounderEmail: "coFounderEmail" in p ? (p.coFounderEmail as string) : null,
        verificationChecksJson: p.verificationChecksJson,
      },
      create: {
        slug: p.slug,
        ownerUserId: p.ownerUserId,
        businessName: p.businessName,
        websiteUrl: "websiteUrl" in p ? (p.websiteUrl as string) : null,
        tagline: p.tagline,
        overview: p.overview,
        primaryCitySlug: p.primaryCitySlug,
        primaryLocality: p.primaryLocality,
        serviceAreasLabel: p.serviceAreasLabel,
        serviceAreas: p.serviceAreas,
        propertyTypes: p.propertyTypes,
        minBudgetLakhs: p.minBudgetLakhs,
        maxBudgetLakhs: p.maxBudgetLakhs,
        establishedYear: p.establishedYear,
        gstOrRegistrationRef: p.gstOrRegistrationRef,
        businessPhone: p.businessPhone,
        businessEmail: p.businessEmail,
        coFounderName: "coFounderName" in p ? (p.coFounderName as string) : null,
        coFounderPhone: "coFounderPhone" in p ? (p.coFounderPhone as string) : null,
        coFounderEmail: "coFounderEmail" in p ? (p.coFounderEmail as string) : null,
        verificationStatus: p.verificationStatus,
        verificationChecksJson: p.verificationChecksJson,
        attestationAcceptedAt: p.attestationAcceptedAt,
        isAcceptingLeads: true,
        profileCompletenessScore: completeness.score,
      },
    });
    providerMap.set(p.slug, provider.id);

    await prisma.providerMember.upsert({
      where: { providerId_email: { providerId: provider.id, email: p.businessEmail } },
      update: { userId: p.ownerUserId, status: "ACTIVE" },
      create: {
        providerId: provider.id,
        userId: p.ownerUserId,
        name: p.businessName,
        email: p.businessEmail,
        phone: p.businessPhone,
        role: "OWNER",
        status: "ACTIVE",
      },
    });

    if ("coFounderEmail" in p && p.coFounderEmail && p.coFounderName) {
      await prisma.providerMember.upsert({
        where: { providerId_email: { providerId: provider.id, email: p.coFounderEmail as string } },
        update: {},
        create: {
          providerId: provider.id,
          name: p.coFounderName as string,
          email: p.coFounderEmail as string,
          phone: (p.coFounderPhone as string) || null,
          role: "ADMIN",
          status: "ACTIVE",
        },
      });
    }

    for (const catSlug of p.categorySlugs) {
      const catId = categoryMap.get(catSlug);
      if (catId) {
        await prisma.providerCategory.upsert({
          where: { providerId_categoryId: { providerId: provider.id, categoryId: catId } },
          update: {},
          create: { providerId: provider.id, categoryId: catId },
        });
      }
    }

    for (const item of p.portfolio) {
      const existingItem = await prisma.portfolioItem.findFirst({
        where: { providerId: provider.id, title: item.title },
      });
      const richItem = item as typeof item & {
        budgetLabel?: string;
        images?: string[];
        proposalDocUrl?: string;
        estimationDocUrl?: string;
        agreementDocUrl?: string;
        completionDocUrl?: string;
        clientTestimonial?: string;
        clientName?: string;
      };
      if (existingItem) {
        await prisma.portfolioItem.update({
          where: { id: existingItem.id },
          data: {
            budgetLabel: richItem.budgetLabel ?? existingItem.budgetLabel,
            imagesJson: richItem.images ?? [item.imageUrl],
            proposalDocUrl: richItem.proposalDocUrl ?? existingItem.proposalDocUrl,
            estimationDocUrl: richItem.estimationDocUrl ?? existingItem.estimationDocUrl,
            agreementDocUrl: richItem.agreementDocUrl ?? existingItem.agreementDocUrl,
            completionDocUrl: richItem.completionDocUrl ?? existingItem.completionDocUrl,
            clientTestimonial: richItem.clientTestimonial ?? existingItem.clientTestimonial,
            clientName: richItem.clientName ?? existingItem.clientName,
          },
        });
      } else {
        await prisma.portfolioItem.create({
          data: {
            providerId: provider.id,
            categoryId: item.categorySlug ? categoryMap.get(item.categorySlug) ?? null : null,
            title: item.title,
            locality: item.locality,
            yearLabel: item.yearLabel,
            budgetLabel: richItem.budgetLabel ?? null,
            summary: item.summary,
            imageUrl: item.imageUrl,
            imageAlt: item.imageAlt,
            imagesJson: richItem.images ?? [item.imageUrl],
            proposalDocUrl: richItem.proposalDocUrl ?? null,
            estimationDocUrl: richItem.estimationDocUrl ?? null,
            agreementDocUrl: richItem.agreementDocUrl ?? null,
            completionDocUrl: richItem.completionDocUrl ?? null,
            clientTestimonial: richItem.clientTestimonial ?? null,
            clientName: richItem.clientName ?? null,
            isFeatured: item.isFeatured,
            moderationStatus:
              p.verificationStatus === VerificationStatus.APPROVED
                ? PortfolioModerationStatus.APPROVED
                : PortfolioModerationStatus.PENDING,
            displayOrder: item.displayOrder,
          },
        });
      }
    }

    await prisma.providerSubscription.upsert({
      where: { providerId: provider.id },
      update: {},
      create: {
        providerId: provider.id,
        planCode: SubscriptionPlanCode.PILOT_FREE,
        status: SubscriptionStatus.PILOT_ACTIVE,
        priceInr: 0,
        billingCycleDays: 90,
        startsAt: new Date("2026-10-15T00:00:00.000Z"),
        endsAt: new Date("2027-01-15T00:00:00.000Z"),
        termsAcceptedAt: new Date("2026-10-15T00:00:00.000Z"),
        notes: "Bengaluru launch pilot cohort — zero-fee trial before paid subscription validation.",
        updatedByUserId: adminUser.id,
      },
    });
  }

  const existingReq = await prisma.projectRequest.findUnique({
    where: { referenceCode: "GS-2026-4819" },
  });

  if (!existingReq) {
    const interiorsCatId = categoryMap.get("full-home-interiors")!;
    const koraId = providerMap.get("kora-spatial-studio")!;
    const nivasaId = providerMap.get("nivasa-atelier")!;

    const req1 = await prisma.projectRequest.create({
      data: {
        referenceCode: "GS-2026-4819",
        contentHash: computeRequestContentHash({
          phoneOrEmail: "9845012345",
          citySlug: "bengaluru",
          categoryId: interiorsCatId,
          scopeDescription: "3BHK apartment (1,650 sq ft). Looking for full home interiors.",
        }),
        categoryId: interiorsCatId,
        citySlug: "bengaluru",
        localityText: "Indiranagar, Bengaluru",
        propertyType: "Apartment (2BHK–4BHK)",
        projectStage: "Property possession received / ready for work",
        scopeDescription: "3BHK apartment (1,650 sq ft). Looking for full home interiors including custom wardrobes, kitchen remodel, and living room lighting.",
        startTiming: "In 1–3 months",
        budgetRange: "₹15L – ₹30L",
        customerName: "Rohan Kulkarni",
        customerPhone: "9845012345",
        customerEmail: "rohan.kulkarni@example.in",
        preferredContactMethod: ContactMethod.PHONE,
        preferredProviderId: koraId,
        routingStatus: RequestRoutingStatus.ROUTED,
      },
    });

    await prisma.consentRecord.create({
      data: {
        subjectType: "CUSTOMER_REQUEST",
        subjectId: req1.id,
        consentVersion: CONSENT_VERSION,
        consentText: buildCustomerConsentText("Kora Spatial Studio"),
        granted: true,
      },
    });

    await prisma.providerLeadAssignment.create({
      data: {
        requestId: req1.id,
        providerId: koraId,
        status: LeadStatus.CONTACTED,
        routingType: RoutingType.DIRECT_REQUEST,
        routingReason: "Homeowner requested callback on Kora Spatial Studio profile.",
        contactAttemptsCount: 1,
        lastContactedAt: new Date("2026-12-01T11:30:00.000Z"),
        acknowledgedAt: new Date("2026-12-01T10:15:00.000Z"),
        providerNote: "Spoke with homeowner; site measurement scheduled for Saturday.",
      },
    });

    await prisma.providerLeadAssignment.create({
      data: {
        requestId: req1.id,
        providerId: nivasaId,
        status: LeadStatus.NEW,
        routingType: RoutingType.AUTO,
        routingReason: "Category & East/North Bengaluru service-area fallback.",
      },
    });
  }

  // 4. Configurable Cross-Industry Project Templates (BRD Section 7)
  const systemTemplates = [
    {
      slug: "turnkey-residential-construction",
      name: "Turnkey Residential Construction",
      vertical: "CONSTRUCTION",
      description: "7-stage residential construction lifecycle from BOQ & foundation to structural inspections and handover.",
      stagesJson: [
        "Enquiry & Estimate",
        "Contract & Initiation",
        "Design & Preparation",
        "BOQ & Budget",
        "Site Execution",
        "Monitoring & Inspections",
        "Handover & Closure",
      ],
      enabledModulesJson: ["tasks", "milestones", "dms", "site_logs", "inspections", "financials", "client_portal"],
      defaultMilestonesJson: [
        { title: "Site Clearing, Excavation & Plinth Beam", description: "Boundary marking, footing excavation, and plinth concrete pour." },
        { title: "RCC Superstructure & Roof Slabs", description: "Column, beam, and slab casting with cube test verification." },
        { title: "Brickwork, Plastering & MEP Rough-In", description: "Masonry walls, internal/external plastering, plumbing & electrical conduits." },
        { title: "Flooring, Waterproofing, Painting & Handover", description: "Tile laying, flood testing, fixtures, and as-built handover pack." },
      ],
      defaultTasksJson: [
        { title: "Verify soil test & structural footing drawing R01", stageName: "Design & Preparation", priority: "HIGH" },
        { title: "Finalize steel & concrete grade BOQ baseline", stageName: "BOQ & Budget", priority: "HIGH" },
        { title: "Schedule plinth reinforcement QC inspection", stageName: "Site Execution", priority: "MEDIUM" },
      ],
      docCategoriesJson: ["LEGAL", "FINANCIAL", "ENGINEERING", "CONSTRUCTION", "SITE_QUALITY", "APPROVALS_HANDOVER"],
      isActive: true,
    },
    {
      slug: "interior-design-fitout",
      name: "Full Home Interior Design & Fit-Out",
      vertical: "INTERIOR",
      description: "Consultation, site measurement, mood boards, material selections, carpentry & handover.",
      stagesJson: [
        "Consultation",
        "Site Measurement",
        "Concept & Mood Boards",
        "Material & Finish Selection",
        "Client Approval",
        "Execution Coordination",
        "Handover",
      ],
      enabledModulesJson: ["tasks", "milestones", "dms", "site_logs", "financials", "client_portal"],
      defaultMilestonesJson: [
        { title: "Measurement & 2D Furniture Layout", description: "Laser site measure and zoning approvals." },
        { title: "3D Renders & Material Selection", description: "Laminates, veneers, stone, hardware & lighting schedule sign-off." },
        { title: "Modular Carpentry, Lighting & Handover", description: "Factory installation, deep clean, and final snag closure." },
      ],
      defaultTasksJson: [
        { title: "Capture laser site measurements & electrical points", stageName: "Site Measurement", priority: "HIGH" },
        { title: "Upload kitchen & wardrobe elevation drawings for client approval", stageName: "Client Approval", priority: "MEDIUM" },
      ],
      docCategoriesJson: ["LEGAL", "FINANCIAL", "DESIGN", "SITE_QUALITY", "APPROVALS_HANDOVER"],
      isActive: true,
    },
    {
      slug: "architectural-design-planning",
      name: "Architectural Design & Planning",
      vertical: "ARCHITECTURE",
      description: "Brief, site analysis, concept design, sanction drawings, working drawings, and handover.",
      stagesJson: ["Brief", "Site Analysis", "Concept Design", "Design Development", "Technical Drawings", "Reviews & Submissions", "Handover"],
      enabledModulesJson: ["tasks", "milestones", "dms", "client_portal"],
      defaultMilestonesJson: [
        { title: "Concept & Massing Presentation", description: "Site setbacks, sun-path & floor plan concepts." },
        { title: "Good-for-Construction (GFC) Drawing Set", description: "Coordinated architectural & structural working drawings." },
      ],
      defaultTasksJson: [],
      docCategoriesJson: ["DESIGN", "ENGINEERING", "LEGAL", "APPROVALS_HANDOVER"],
      isActive: true,
    },
    {
      slug: "engineering-consultancy",
      name: "Engineering & Structural Consultancy",
      vertical: "ENGINEERING",
      description: "Project brief, structural/MEP calculations, technical drawings, internal & client review.",
      stagesJson: ["Project Brief", "Assessment", "Calculations", "Technical Documentation", "Internal Review", "Client Review", "Final Submission"],
      enabledModulesJson: ["tasks", "milestones", "dms", "inspections"],
      defaultMilestonesJson: [
        { title: "Structural Design Basis Report (DBR)", description: "Load assumptions, IS code checks, and soil parameters." },
        { title: "Issued for Construction (IFC) Calculations", description: "Bar bending schedules and MEP schematics." },
      ],
      defaultTasksJson: [],
      docCategoriesJson: ["ENGINEERING", "SITE_QUALITY", "APPROVALS_HANDOVER"],
      isActive: true,
    },
  ];

  const templateMap = new Map<string, string>();
  for (const tpl of systemTemplates) {
    const rec = await prisma.projectTemplate.upsert({
      where: { slug: tpl.slug },
      update: tpl,
      create: tpl,
    });
    templateMap.set(tpl.slug, rec.id);
  }

  // 5. Seed Constructor Operating System Sample Workspace for Deccan Buildcraft LLP
  const deccanId = providerMap.get("deccan-buildcraft-llp");
  if (deccanId) {
    const existingCust = await prisma.customerRecord.findFirst({
      where: { providerId: deccanId, email: "mahesh.g@jayanagarhomes.in" },
    });
    const cust =
      existingCust ??
      (await prisma.customerRecord.create({
        data: {
          providerId: deccanId,
          customerType: "INDIVIDUAL",
          name: "Mahesh Gowda",
          email: "mahesh.g@jayanagarhomes.in",
          phone: "9845077123",
          city: "Bengaluru",
          billingAddress: "42, 4th Block East, Jayanagar, Bengaluru",
          notes: "40x60 residential plot G+2 construction client.",
        },
      }));

    const existingCrmLead = await prisma.crmLead.findUnique({ where: { leadCode: "CRM-2026-1001" } });
    if (!existingCrmLead) {
      await prisma.crmLead.create({
        data: {
          providerId: deccanId,
          customerId: cust.id,
          leadCode: "CRM-2026-1001",
          source: "REFERRAL",
          contactName: "Kavitha Shetty",
          contactPhone: "9845088234",
          contactEmail: "kavitha@shettyholdings.in",
          location: "HSR Layout Sector 2, Bengaluru",
          projectType: "CONSTRUCTION",
          scopeSummary: "30x40 corner plot duplex construction — structural shell & turnkey finish quote requested.",
          budgetLabel: "₹95L – ₹1.2Cr",
          expectedTimeline: "Within 1 month",
          stage: "QUOTATION_SENT",
          quotationAmount: 9800000,
          quotationNotes: "Shared itemized RCC + MEP + finishing BOQ v1.",
          notesJson: [],
        },
      });
    }

    const existingConstrProj = await prisma.project.findUnique({ where: { projectCode: "PRJ-2026-DC01" } });
    if (!existingConstrProj) {
      const constrTplId = templateMap.get("turnkey-residential-construction") ?? null;
      const proj = await prisma.project.create({
        data: {
          projectCode: "PRJ-2026-DC01",
          providerId: deccanId,
          customerId: cust.id,
          templateId: constrTplId,
          templateSnapshotJson: {
            templateName: "Turnkey Residential Construction",
            vertical: "CONSTRUCTION",
            stages: systemTemplates[0]!.stagesJson,
            enabledModules: systemTemplates[0]!.enabledModulesJson,
          },
          vertical: "CONSTRUCTION",
          currentStage: "Site Execution",
          locationText: "Jayanagar 4th Block, Bengaluru",
          description: "Ground + 2 RCC framed residence on 2,400 sq ft plot with solar provisions and rainwater harvesting.",
          title: "40x60 Jayanagar G+2 Residence Build",
          countryCode: "IN",
          currencyCode: "INR",
          contractValue: 11200000,
          status: "ACTIVE",
          milestones: {
            create: [
              { title: "Footing Excavation & Plinth Concrete", displayOrder: 1, amount: 2200000, status: "APPROVED", approvedAt: new Date("2026-11-15T10:00:00.000Z") },
              { title: "Ground & First Floor RCC Slabs", displayOrder: 2, amount: 3600000, status: "IN_PROGRESS" },
              { title: "Masonry, Plastering & MEP Rough-In", displayOrder: 3, amount: 2800000, status: "PENDING" },
              { title: "Finishing, Waterproofing & Handover", displayOrder: 4, amount: 2600000, status: "PENDING" },
            ],
          },
          tasks: {
            create: [
              { title: "Complete 1st-floor slab shuttering & prop check", stageName: "Site Execution", priority: "HIGH", status: "IN_PROGRESS" },
              { title: "Collect 28-day plinth concrete cube test report", stageName: "Monitoring & Inspections", priority: "MEDIUM", status: "DONE" },
              { title: "Confirm concealed conduit layout with electrical team", stageName: "Site Execution", priority: "HIGH", status: "TODO" },
            ],
          },
          updates: {
            create: [
              {
                authorName: "Vikram Hegde",
                authorRole: "BRAND",
                updateType: "SITE_LOG",
                visibility: "SHARED_WITH_CLIENT",
                title: "Daily Site Log: 1st Floor Centering Complete",
                notes: "8 carpenters + 4 helpers on site. Shuttering alignment checked and bar bending 80% complete.",
              },
            ],
          },
          inspections: {
            create: [
              {
                providerId: deccanId,
                title: "Plinth Beam Steel & Shuttering QC",
                templateName: "RCC Slab Pour QC",
                locationArea: "Ground Plinth",
                inspectorName: "Vikram Hegde",
                status: "PASSED",
                checklistJson: [
                  { item: "Formwork alignment, props & shuttering bracing verified", status: "PASS", note: "Plumb checked" },
                  { item: "Reinforcement steel bar spacing, cover blocks & lap lengths checked", status: "PASS", note: "40mm cover blocks" },
                ],
                findings: "Ready for M25 concrete pour.",
              },
            ],
          },
          budgetItems: {
            create: [
              { providerId: deccanId, costCode: "STR-01", category: "CIVIL_STRUCTURAL", title: "Excavation, PCC, Steel & RCC Concrete", estimatedAmount: 5400000, committedAmount: 4200000 },
              { providerId: deccanId, costCode: "MEP-02", category: "MEP", title: "Plumbing, Sanitary & Electrical Works", estimatedAmount: 1900000, committedAmount: 850000 },
              { providerId: deccanId, costCode: "FIN-03", category: "FINISHES", title: "Flooring, Doors, Windows & Paint", estimatedAmount: 3200000, committedAmount: 0 },
            ],
          },
          expenses: {
            create: [
              {
                providerId: deccanId,
                category: "CIVIL_STRUCTURAL",
                vendorName: "Sri Balaji Steels & Cement",
                title: "Fe-550D TMT Reinforcement Batch #2",
                amount: 940000,
                recordedByName: "Vikram Hegde",
              },
            ],
          },
          payments: {
            create: [
              { providerId: deccanId, title: "Mobilization & Plinth Stage Invoice", type: "RECEIPT", amount: 2200000, status: "RECEIVED", receivedAt: new Date("2026-11-16T09:00:00.000Z"), referenceNo: "UTR-881204", clientVisible: true },
              { providerId: deccanId, title: "1st Floor Slab Stage Invoice", type: "INVOICE", amount: 1800000, status: "INVOICED", clientVisible: true },
            ],
          },
        },
      });

      await prisma.dmsFolder.createMany({
        data: [
          { providerId: deccanId, projectId: proj.id, name: "01 Contracts & Statutory" },
          { providerId: deccanId, projectId: proj.id, name: "02 Structural & GFC Drawings" },
          { providerId: deccanId, projectId: proj.id, name: "03 BOQ & Invoices" },
        ],
      });
    }
  }

  console.log("Backend seed complete.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

