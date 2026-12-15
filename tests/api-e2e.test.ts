import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server.js";
import { prisma } from "../src/db/prisma.js";

describe("Fastify backend HTTP + RBAC + PostgreSQL E2E", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });
  it("serves health, catalog, filtered providers, RBAC guards, and request lifecycle", async () => {
    const app = await buildApp();

    const health = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().db).toBe("connected");

    const providers = await app.inject({ method: "GET", url: "/api/v1/providers?city=bengaluru" });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.length).toBeGreaterThanOrEqual(3);

    const unauthAdmin = await app.inject({ method: "GET", url: "/api/v1/admin/overview" });
    expect(unauthAdmin.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "studio@koraspatial.in", password: "KoraStudio#2026" },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = loginRes.cookies.find((c) => c.name === "gharsetu_session");
    expect(cookie?.value).toBeTruthy();

    const workspaceRes = await app.inject({
      method: "GET",
      url: "/api/v1/provider/workspace",
      cookies: { gharsetu_session: cookie!.value },
    });
    expect(workspaceRes.statusCode).toBe(200);
    expect(workspaceRes.json().data.provider.slug).toBe("kora-spatial-studio");

    const forbiddenAdmin = await app.inject({
      method: "GET",
      url: "/api/v1/admin/overview",
      cookies: { gharsetu_session: cookie!.value },
    });
    expect(forbiddenAdmin.statusCode).toBe(403);

    // Request submission + idempotency + cleanup
    const idem = `backend-e2e-${Date.now()}`;
    const reqRes = await app.inject({
      method: "POST",
      url: "/api/v1/requests",
      headers: { "idempotency-key": idem },
      payload: {
        categorySlug: "full-home-interiors",
        citySlug: "bengaluru",
        localityText: "Indiranagar, Bengaluru",
        projectStage: "Property possession received / ready for work",
        scopeDescription: `Fastify integration test 3BHK scope ${idem}`,
        customerName: "Test Homeowner",
        customerPhone: "9845099887",
        preferredContactMethod: "PHONE",
        consentGranted: true,
      },
    });
    expect(reqRes.statusCode).toBe(201);
    const refCode = reqRes.json().data.referenceCode;
    expect(refCode).toMatch(/^GS-/);

    await prisma.projectRequest.deleteMany({ where: { referenceCode: refCode } });
    await app.close();
  });

  it(
    "supports full v2 onboarding, moderation checks, client-to-brand chat, site visit, estimate revision & agreement",
    async () => {
      const app = await buildApp();
      const uniq = Date.now();
      const founderEmail = `e2e-brand-${uniq}@gharsetu.test`;
      let providerId: string | null = null;
      let requestRefCode: string | null = null;

      try {
        // 1. Brand Onboarding with optional previous works omitted
        const applyRes = await app.inject({
          method: "POST",
          url: "/api/v1/provider/apply",
          payload: {
            fullName: "Rohan Verma",
            email: founderEmail,
            password: "BrandPassword#2026",
            coFounderName: "Ananya Verma",
            coFounderPhone: "9845099111",
            coFounderEmail: `cofounder-${uniq}@gharsetu.test`,
            businessName: `Verma Design Lab ${uniq}`,
            websiteUrl: "https://vermalab.example.in",
            tagline: "Residential architecture and turnkey home interiors",
            overview:
              "Full-stack residential architecture and interior execution studio working across Bengaluru apartments and villas.",
            primaryCitySlug: "bengaluru",
            primaryLocality: "Koramangala",
            serviceAreasLabel: "South & East Bengaluru",
            serviceAreas: ["Koramangala", "Indiranagar"],
            categorySlugs: ["full-home-interiors"],
            propertyTypes: ["Apartment", "Villa"],
            minBudgetLakhs: 12,
            maxBudgetLakhs: 80,
            establishedYear: 2024,
            gstOrRegistrationRef: "29AABCV1234D1Z5",
            businessPhone: "9845099222",
            portfolioItems: [],
            attestationAccepted: true,
          },
        });
        expect(applyRes.statusCode).toBe(201);
        providerId = applyRes.json().data.providerId as string;

      // Verify brand logs in & receives session
      const brandLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: founderEmail, password: "BrandPassword#2026" },
      });
      expect(brandLogin.statusCode).toBe(200);
      const brandCookie = brandLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      // 2. Admin reviews previous works + content safety + GST/owner and approves
      const adminLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "ops@gharsetu.in", password: "GharsetuOps#2026" },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminCookie = adminLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const modRes = await app.inject({
        method: "POST",
        url: `/api/v1/admin/providers/${providerId}/moderate`,
        cookies: { gharsetu_session: adminCookie },
        payload: {
          decision: "APPROVE",
          reason: "GST, founder KYC, portfolio and NSFW checks passed",
          entityChecked: true,
          previousWorksReviewed: true,
          contentSafetyChecked: true,
        },
      });
      expect(modRes.statusCode).toBe(200);

      // 3. Brand Showcase Add + Delete & Invites + Role Edit
      const addWork = await app.inject({
        method: "POST",
        url: "/api/v1/provider/portfolio",
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Koramangala 3BHK Courtyard",
          locality: "Koramangala",
          yearLabel: "2025",
          budgetLabel: "₹28L",
          imageUrl: "/images/portfolio-courtyard-villa.jpg",
          imageAlt: "Courtyard villa interior view",
          images: ["/images/portfolio-courtyard-villa.jpg", "/images/hero-courtyard.jpg"],
        },
      });
      expect(addWork.statusCode).toBe(201);
      const workId = addWork.json().data.id as string;

      const delWork = await app.inject({
        method: "DELETE",
        url: `/api/v1/provider/portfolio/${workId}`,
        cookies: { gharsetu_session: brandCookie },
      });
      expect(delWork.statusCode).toBe(200);

      const inviteRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/members",
        cookies: { gharsetu_session: brandCookie },
        payload: {
          name: "Priya Rao",
          email: `priya-${uniq}@gharsetu.test`,
          role: "MANAGER",
        },
      });
      expect(inviteRes.statusCode).toBe(201);
      const memberId = (inviteRes.json().data.member?.id ?? inviteRes.json().data.id) as string;

      const roleRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/members/${memberId}`,
        cookies: { gharsetu_session: brandCookie },
        payload: { role: "ADMIN" },
      });
      expect(roleRes.statusCode).toBe(200);
      expect(roleRes.json().data.role).toBe("ADMIN");

      // 4. Client selects brand & submits query with address + media attachment
      const clientReqRes = await app.inject({
        method: "POST",
        url: "/api/v1/requests",
        headers: { "idempotency-key": `v2-client-${uniq}` },
        payload: {
          categorySlug: "full-home-interiors",
          citySlug: "bengaluru",
          localityText: "Koramangala 4th Block",
          siteAddress: "Flat 402, Lotus Enclave, Koramangala 4th Block",
          propertyType: "Apartment",
          projectStage: "Property possession received / ready for work",
          scopeDescription: `Complete 3BHK interior design and modular carpentry test ${uniq}`,
          mediaAttachments: [
            { url: "/images/hero-courtyard.jpg", mimeType: "image/jpeg", name: "living-room.jpg" },
          ],
          budgetRange: "₹15L - ₹30L",
          customerName: "Siddharth Menon",
          customerPhone: "9845099333",
          customerEmail: `client-${uniq}@gharsetu.test`,
          preferredContactMethod: "PHONE",
          preferredProviderId: providerId,
          consentGranted: true,
        },
      });
      expect(clientReqRes.statusCode).toBe(201);
      const reqData = clientReqRes.json().data as {
        referenceCode: string;
        enquiryPortalPath: string;
      };
      requestRefCode = reqData.referenceCode;
      const portalUrl = new URL(reqData.enquiryPortalPath, "http://localhost");
      const token = portalUrl.searchParams.get("token")!;
      expect(token).toBeTruthy();

      // Fetch brand workspace to get assignmentId
      const wsRes = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: brandCookie },
      });
      expect(wsRes.statusCode).toBe(200);
      const assignmentId = wsRes.json().data.assignments[0].id as string;

      // 5. Star lead -> Accept lead (starts chat) -> Message -> Online Video Site Visit -> Complete
      const starRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/star`,
        cookies: { gharsetu_session: brandCookie },
        payload: { isStarred: true },
      });
      expect(starRes.statusCode).toBe(200);

      const acceptRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/decision`,
        cookies: { gharsetu_session: brandCookie },
        payload: { decision: "ACCEPTED", note: "Fits our turnkey capacity" },
      });
      expect(acceptRes.statusCode).toBe(200);

      const brandMsgRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/messages`,
        cookies: { gharsetu_session: brandCookie },
        payload: { message: "Hello Siddharth, let us schedule a video walkthrough first." },
      });
      expect(brandMsgRes.statusCode).toBe(201);

      const visitRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/site-visit`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          siteVisitType: "ONLINE_VIDEO",
          scheduledAt: new Date(Date.now() + 86400000).toISOString(),
          meetingLink: "https://meet.example.com/vermalab-walkthrough",
        },
      });
      expect(visitRes.statusCode).toBe(200);

      const visitDoneRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/site-visit/complete`,
        cookies: { gharsetu_session: brandCookie },
      });
      expect(visitDoneRes.statusCode).toBe(200);

      // 6. Estimate v1 -> Client Revision -> Estimate v2 -> Client Approve & Dual E-Sign Agreement
      const est1Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Turnkey 3BHK Interiors v1",
          amountInr: 2250000,
          summary: "Kitchen, wardrobes, false ceiling, lighting and painting.",
          lineItems: [
            { label: "Modular Kitchen & Wardrobes", amountInr: 1450000 },
            { label: "Civil, Ceiling & Lighting", amountInr: 800000 },
          ],
          brandSignName: "Rohan Verma",
        },
      });
      expect(est1Res.statusCode).toBe(201);
      const est1Id = est1Res.json().data.id as string;

      const revRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${reqData.referenceCode}/threads/${assignmentId}/estimates/${est1Id}/respond`,
        payload: {
          token,
          action: "REVISION",
          revisionReason: "Please adjust ceiling budget by 1.5L",
        },
      });
      expect(revRes.statusCode).toBe(200);
      expect(revRes.json().data.estimate.status).toBe("REVISION_REQUESTED");

      const est2Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: brandCookie },
        payload: {
          title: "Turnkey 3BHK Interiors v2",
          amountInr: 2100000,
          summary: "Revised ceiling lighting specification as requested.",
          brandSignName: "Rohan Verma",
        },
      });
      expect(est2Res.statusCode).toBe(201);
      const est2Id = est2Res.json().data.id as string;

      const approveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${reqData.referenceCode}/threads/${assignmentId}/estimates/${est2Id}/respond`,
        payload: {
          token,
          action: "APPROVE",
          clientSignName: "Siddharth Menon",
        },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().data.agreement.agreementCode).toMatch(/^AGR-/);
      expect(approveRes.json().data.agreement.status).toBe("ACTIVE_SIGNED");

      // 7. Delete Account Query (does NOT delete user directly)
      const delQueryRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/account-deletion",
        cookies: { gharsetu_session: brandCookie },
        payload: { reason: "Closing seasonal intake temporarily via operations team." },
      });
      expect(delQueryRes.statusCode).toBe(201);
      expect(delQueryRes.json().data.referenceCode).toMatch(/^TR-/);
      expect(delQueryRes.json().data.submitted).toBe(true);

      const stillExists = await prisma.user.findUnique({ where: { email: founderEmail } });
      expect(stillExists).toBeTruthy();
    } finally {
      if (providerId) {
        await prisma.trustReport.deleteMany({ where: { targetProviderId: providerId } });
      }
      if (requestRefCode) {
        await prisma.projectRequest.deleteMany({ where: { referenceCode: requestRefCode } });
      }
      if (providerId) {
        await prisma.providerBusiness.deleteMany({ where: { id: providerId } });
      }
      await prisma.user.deleteMany({ where: { email: founderEmail } });
      await app.close();
    }
  }, 300_000);

  it("executes global country/currency, customer account, invite RBAC, org isolation, versioned agreement, project execution, handover & verified review lifecycle", async () => {
    const app = await buildApp();
    const uniq = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const citySlug = `sg-e2e-${uniq}`;
    const catSlug = `acoustic-design-${uniq}`;
    const providerEmail = `ind-${uniq}@gharsetu.test`;
    const viewerEmail = `viewer-${uniq}@gharsetu.test`;
    const customerEmail = `cust-${uniq}@gharsetu.test`;

    let createdProviderId: string | undefined;
    let createdRequestId: string | undefined;

    try {
      // 1. Admin creates global city (Singapore / SGD) & service category
      const adminLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "ops@gharsetu.in", password: "GharsetuOps#2026" },
      });
      expect(adminLogin.statusCode).toBe(200);
      const adminCookie = adminLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const cityRes = await app.inject({
        method: "POST",
        url: "/api/v1/admin/cities",
        cookies: { gharsetu_session: adminCookie },
        payload: {
          slug: citySlug,
          name: `Singapore Test ${uniq}`,
          state: "Central Region",
          countryCode: "SG",
          currencyCode: "SGD",
          localities: ["Orchard", "Marina Bay"],
          isLaunchActive: true,
          displayOrder: 99,
        },
      });
      expect(cityRes.statusCode).toBe(201);

      const catRes = await app.inject({
        method: "POST",
        url: "/api/v1/admin/categories",
        cookies: { gharsetu_session: adminCookie },
        payload: {
          slug: catSlug,
          name: "Acoustic & Spatial Engineering",
          shortDescription: "Soundproofing, home cinema acoustics, and architectural interiors.",
          ctaLabel: "Find acoustic engineers",
          isActive: true,
          displayOrder: 99,
        },
      });
      expect(catRes.statusCode).toBe(201);

      // 2. Individual professional onboarding in SG with +65 phone + 0 prior works (valid optional works)
      const applyRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/apply",
        payload: {
          accountType: "INDIVIDUAL",
          countryCode: "SG",
          currencyCode: "SGD",
          fullName: "Wei Lin Tan",
          email: providerEmail,
          password: "BrandPass#2026",
          businessName: `Wei Lin Spatial ${uniq}`,
          tagline: "Independent spatial & acoustic interior practitioner in Singapore.",
          overview: "Independent residential architect and acoustic fit-out consultant serving Marina Bay and Orchard.",
          primaryCitySlug: citySlug,
          primaryLocality: "Orchard",
          serviceAreasLabel: "Orchard, Marina Bay",
          serviceAreas: ["Orchard", "Marina Bay"],
          categorySlugs: [catSlug],
          propertyTypes: ["Apartment"],
          minBudgetLakhs: 40,
          establishedYear: 2024,
          gstOrRegistrationRef: "UEN-202499999K",
          businessPhone: "+65 9123 4567",
          portfolioItems: [],
          attestationAccepted: true,
        },
      });
      expect(applyRes.statusCode).toBe(201);
      createdProviderId = applyRes.json().data.providerId as string;
      const ownerCookie = applyRes.cookies.find((c) => c.name === "gharsetu_session")!.value;
      const providerSlug = applyRes.json().data.slug as string;

      // Admin approves provider
      const modRes = await app.inject({
        method: "POST",
        url: `/api/v1/admin/providers/${createdProviderId}/moderate`,
        cookies: { gharsetu_session: adminCookie },
        payload: {
          decision: "APPROVE",
          reason: "Verified SG UEN and individual practitioner credentials.",
          entityChecked: true,
          portfolioAttested: true,
          previousWorksReviewed: true,
          contentSafetyChecked: true,
        },
      });
      expect(modRes.statusCode).toBe(200);

      // 3. Invite VIEWER team member -> accept invite -> test RBAC 403 -> test Cross-Org Isolation
      const inviteRes = await app.inject({
        method: "POST",
        url: "/api/v1/provider/members",
        cookies: { gharsetu_session: ownerCookie },
        payload: { name: "Alex Lim", email: viewerEmail, role: "VIEWER" },
      });
      expect(inviteRes.statusCode).toBe(201);
      const invitePath = inviteRes.json().data.invitePath as string;
      const inviteToken = invitePath.replace("/invite/", "");
      expect(inviteToken.length).toBeGreaterThan(10);

      const acceptRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/accept-invite",
        payload: { token: inviteToken, fullName: "Alex Lim", password: "ViewerPass#2026" },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().data.role).toBe("VIEWER");
      const viewerCookie = acceptRes.cookies.find((c) => c.name === "gharsetu_session")!.value;

      // Viewer CAN read workspace, CANNOT mutate portfolio
      const viewerWs = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: viewerCookie },
      });
      expect(viewerWs.statusCode).toBe(200);
      expect(viewerWs.json().data.permissions.readWorkspace).toBe(true);
      expect(viewerWs.json().data.permissions.manageLeads).toBe(false);

      const viewerPortfolioBlock = await app.inject({
        method: "POST",
        url: "/api/v1/provider/portfolio",
        cookies: { gharsetu_session: viewerCookie },
        payload: {
          title: "Unauthorized Work",
          locality: "Orchard",
          yearLabel: "2025",
          imageUrl: "/images/hero-courtyard.jpg",
          imageAlt: "Blocked work",
        },
      });
      expect(viewerPortfolioBlock.statusCode).toBe(403);

      // 4. Customer registers (/api/v1/auth/register) & submits enquiry directly in SG
      const custReg = await app.inject({
        method: "POST",
        url: "/api/v1/auth/register",
        payload: {
          fullName: "Meera Nair",
          email: customerEmail,
          password: "CustomerPass#2026",
          phone: "+65 9876 5432",
          countryCode: "SG",
        },
      });
      expect(custReg.statusCode).toBe(201);
      const custCookie = custReg.cookies.find((c) => c.name === "gharsetu_session")!.value;

      const reqRes = await app.inject({
        method: "POST",
        url: "/api/v1/requests",
        cookies: { gharsetu_session: custCookie },
        headers: { "idempotency-key": `v3-sg-${uniq}` },
        payload: {
          countryCode: "SG",
          currencyCode: "SGD",
          categorySlug: catSlug,
          citySlug,
          localityText: "Orchard Road",
          siteAddress: "18 Orchard Boulevard, #12-04",
          propertyType: "Apartment",
          projectStage: "Property possession received / ready for work",
          scopeDescription: "Acoustic wall treatment and bespoke timber fit-out for living room.",
          budgetRange: "S$90K – S$250K",
          customerName: "Meera Nair",
          customerPhone: "+65 9876 5432",
          customerEmail,
          preferredContactMethod: "EMAIL",
          preferredProviderSlug: providerSlug,
          consentGranted: true,
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const refCode = reqRes.json().data.referenceCode as string;

      // Customer workspace sees the request automatically without needing token
      const custWs = await app.inject({
        method: "GET",
        url: "/api/v1/customer/workspace",
        cookies: { gharsetu_session: custCookie },
      });
      expect(custWs.statusCode).toBe(200);
      expect(custWs.json().data.requests.some((r: { referenceCode: string }) => r.referenceCode === refCode)).toBe(true);
      createdRequestId = custWs.json().data.requests[0]?.id as string | undefined;

      // Owner workspace loads lead -> assigns to Viewer member -> Viewer STILL blocked from lead mutation (403)
      const ownerWs = await app.inject({
        method: "GET",
        url: "/api/v1/provider/workspace",
        cookies: { gharsetu_session: ownerCookie },
      });
      expect(ownerWs.statusCode).toBe(200);
      const assignmentId = ownerWs.json().data.assignments[0].id as string;
      const viewerMemberId = ownerWs.json().data.provider.members.find((m: { email: string }) => m.email === viewerEmail).id as string;

      const assignRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/assign`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { memberId: viewerMemberId },
      });
      expect(assignRes.statusCode).toBe(200);

      // Cross-org isolation: seeded provider studio@koraspatial.in cannot access/mutate SG provider's lead
      const otherLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: "studio@koraspatial.in", password: "KoraStudio#2026" },
      });
      const otherCookie = otherLogin.cookies.find((c) => c.name === "gharsetu_session")!.value;
      const crossOrgAttempt = await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/leads/${assignmentId}/star`,
        cookies: { gharsetu_session: otherCookie },
        payload: { isStarred: true },
      });
      expect(crossOrgAttempt.statusCode).toBe(404);

      // 5. Estimate (SGD + 9% GST) -> Versioned Agreement negotiation (v1 CHANGES_REQUESTED -> v2 SIGN)
      const estRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/estimates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          title: "Acoustic & Timber Fit-Out Estimate",
          currencyCode: "SGD",
          amountInr: 100000,
          taxRatePercent: 9,
          taxLabel: "GST",
          summary: "Full acoustic paneling, lighting, and custom joinery.",
          lineItems: [{ label: "Acoustic paneling", amountInr: 60000 }, { label: "Joinery", amountInr: 40000 }],
          brandSignName: "Wei Lin Tan",
        },
      });
      expect(estRes.statusCode).toBe(201);
      expect(estRes.json().data.taxAmount).toBe(9000);
      expect(estRes.json().data.amountInr).toBe(109000);
      const estimateId = estRes.json().data.id as string;

      // Agreement v1 sent for review does NOT activate a Project yet!
      const agr1Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/agreements`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          estimateId,
          title: "Service Execution Agreement",
          customTerms: "30% mobilization, 40% midpoint, 30% handover.",
          taxRatePercent: 9,
          signatureProvider: "GHARSETU_AUDIT_CONSENT",
          brandSignName: "Wei Lin Tan",
          sendForReview: true,
        },
      });
      expect(agr1Res.statusCode).toBe(201);
      expect(agr1Res.json().data.version).toBe(1);
      expect(agr1Res.json().data.status).toBe("SENT_FOR_REVIEW");
      const agr1Id = agr1Res.json().data.id as string;

      // Verify project does not exist before dual-signature
      const preSignEnquiry = await app.inject({
        method: "GET",
        url: `/api/v1/enquiry/${refCode}`,
        cookies: { gharsetu_session: custCookie },
      });
      expect(preSignEnquiry.statusCode).toBe(200);
      expect(preSignEnquiry.json().data.assignments[0].project).toBeNull();

      // Client requests changes on v1
      const reqChangeRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/threads/${assignmentId}/agreements/${agr1Id}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "REQUEST_CHANGES", feedback: "Add 12-month defect liability clause." },
      });
      expect(reqChangeRes.statusCode).toBe(200);
      expect(reqChangeRes.json().data.agreement.status).toBe("CHANGES_REQUESTED");
      expect(reqChangeRes.json().data.project).toBeNull();

      // Provider issues Agreement v2 -> Client signs -> Project becomes ACTIVE
      const agr2Res = await app.inject({
        method: "POST",
        url: `/api/v1/provider/leads/${assignmentId}/agreements`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          estimateId,
          title: "Service Execution Agreement (Revised)",
          customTerms: "30/40/30 schedule + 12-month defect liability warranty.",
          taxRatePercent: 9,
          signatureProvider: "DOCUSIGN",
          brandSignName: "Wei Lin Tan",
          sendForReview: true,
        },
      });
      expect(agr2Res.statusCode).toBe(201);
      expect(agr2Res.json().data.version).toBe(2);
      const agr2Id = agr2Res.json().data.id as string;

      const signRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/threads/${assignmentId}/agreements/${agr2Id}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "SIGN", clientSignName: "Meera Nair" },
      });
      expect(signRes.statusCode).toBe(200);
      expect(signRes.json().data.agreement.status).toBe("ACTIVE_SIGNED");
      const projectId = signRes.json().data.project.id as string;
      expect(signRes.json().data.project.status).toBe("ACTIVE");
      expect(signRes.json().data.project.contractValue).toBe(109000);

      // 6. Project Execution: Milestone, Task, Internal vs Shared Updates, Change Order
      const msRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/milestones`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { title: "Acoustic Framing Inspection", amount: 30000 },
      });
      expect(msRes.statusCode).toBe(201);
      const milestoneId = msRes.json().data.id as string;

      const taskRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/tasks`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { title: "Measure room RT60", priority: "HIGH", milestoneId, assignedMemberId: viewerMemberId },
      });
      expect(taskRes.statusCode).toBe(201);

      await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/updates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          updateType: "PROGRESS",
          visibility: "INTERNAL_ONLY",
          title: "Internal supplier margin check",
          notes: "Strictly internal team financial audit note.",
        },
      });

      await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/updates`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          updateType: "PROGRESS",
          visibility: "SHARED_WITH_CLIENT",
          title: "Framing timber delivered",
          notes: "Acoustic battens arrived on site at Orchard Boulevard.",
        },
      });

      // Verify INTERNAL_ONLY is NOT leaked in client enquiry API!
      const clientCheck = await app.inject({
        method: "GET",
        url: `/api/v1/enquiry/${refCode}`,
        cookies: { gharsetu_session: custCookie },
      });
      const sharedUpdates = clientCheck.json().data.assignments[0].project.updates as Array<{ title: string }>;
      expect(sharedUpdates.some((u) => u.title === "Framing timber delivered")).toBe(true);
      expect(sharedUpdates.some((u) => u.title === "Internal supplier margin check")).toBe(false);

      // Change Order +11000 approved by client -> contractValue = 120000
      const coRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/change-orders`,
        cookies: { gharsetu_session: ownerCookie },
        payload: {
          title: "Add motorized blackout acoustic curtain track",
          description: "Concealed motorized pelmet + heavy velvet acoustic drapery.",
          amountDelta: 11000,
          timelineDeltaDays: 5,
          brandSignName: "Wei Lin Tan",
        },
      });
      expect(coRes.statusCode).toBe(201);
      const coId = coRes.json().data.id as string;

      const coApproveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/change-orders/${coId}/respond`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "APPROVE", clientSignName: "Meera Nair" },
      });
      expect(coApproveRes.statusCode).toBe(200);

      await app.inject({
        method: "PATCH",
        url: `/api/v1/provider/projects/${projectId}/milestones/${milestoneId}`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { status: "READY_FOR_REVIEW" },
      });

      const msApproveRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/milestones/${milestoneId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: { action: "APPROVE" },
      });
      expect(msApproveRes.statusCode).toBe(200);
      expect(msApproveRes.json().data.status).toBe("APPROVED");

      // 7. Handover & Verified Review gating
      const handoverRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/projects/${projectId}/handover`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { handoverNotes: "Acoustic calibration passed; warranties & drawings attached." },
      });
      expect(handoverRes.statusCode).toBe(200);
      expect(handoverRes.json().data.status).toBe("HANDOVER_PENDING");

      // Review MUST be blocked before client confirms handover
      const blockedReview = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: {
          overallRating: 5,
          qualityRating: 5,
          timelinessRating: 5,
          communicationRating: 5,
          comment: "Tried reviewing too early before confirming handover.",
        },
      });
      expect(blockedReview.statusCode).toBe(400);

      // Client confirms handover -> Project COMPLETED
      const confirmHandover = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/handover/confirm`,
        cookies: { gharsetu_session: custCookie },
        payload: { confirm: true },
      });
      expect(confirmHandover.statusCode).toBe(200);
      expect(confirmHandover.json().data.status).toBe("COMPLETED");

      // Client submits Verified Review -> Provider replies -> Public profile updated
      const reviewRes = await app.inject({
        method: "POST",
        url: `/api/v1/enquiry/${refCode}/projects/${projectId}/review`,
        cookies: { gharsetu_session: custCookie },
        payload: {
          overallRating: 5,
          qualityRating: 5,
          timelinessRating: 4,
          communicationRating: 5,
          comment: "Superb acoustic clarity and transparent change-order workflow!",
        },
      });
      expect(reviewRes.statusCode).toBe(201);
      const reviewId = reviewRes.json().data.id as string;

      const replyRes = await app.inject({
        method: "POST",
        url: `/api/v1/provider/reviews/${reviewId}/reply`,
        cookies: { gharsetu_session: ownerCookie },
        payload: { reply: "Thank you Meera! Enjoy the space." },
      });
      expect(replyRes.statusCode).toBe(200);

      const publicRes = await app.inject({ method: "GET", url: `/api/v1/providers/${providerSlug}` });
      expect(publicRes.statusCode).toBe(200);
      expect(publicRes.json().data.averageRating).toBe(5);
      expect(publicRes.json().data.reviewsCount).toBe(1);
      expect(publicRes.json().data.reviews[0].providerReply).toBe("Thank you Meera! Enjoy the space.");
    } finally {
      if (createdRequestId) {
        await prisma.projectRequest.deleteMany({ where: { id: createdRequestId } });
      }
      if (createdProviderId) {
        await prisma.providerBusiness.deleteMany({ where: { id: createdProviderId } });
      }
      await prisma.serviceCity.deleteMany({ where: { slug: citySlug } });
      await prisma.serviceCategory.deleteMany({ where: { slug: catSlug } });
      await prisma.user.deleteMany({ where: { email: { in: [providerEmail, viewerEmail, customerEmail] } } });
      await app.close();
    }
  }, 300_000);
});

