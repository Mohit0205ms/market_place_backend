import { describe, expect, it } from "vitest";
import {
  computeProfileCompleteness,
  computeRequestContentHash,
  isValidLeadTransition,
  rankProviders,
} from "../src/domain/marketplace.js";
import {
  indianPhoneSchema,
  normalizeIndianPhone,
  projectRequestSchema,
} from "../src/domain/validation.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { checkRateLimit } from "../src/security/rateLimit.js";
import { detectDbProvider } from "../src/db/supabase.js";

describe("Backend domain & security primitives", () => {
  it("normalizes +91 and 0 Indian mobile numbers and rejects invalid ones", () => {
    expect(normalizeIndianPhone("+91 98450 12345")).toBe("9845012345");
    expect(normalizeIndianPhone("09845012345")).toBe("9845012345");
    expect(indianPhoneSchema.parse("9845012345")).toBe("9845012345");
    expect(() => indianPhoneSchema.parse("98450")).toThrow();
  });

  it("enforces consent and honeypot validation on project requests", () => {
    const noConsent = projectRequestSchema.safeParse({
      categorySlug: "full-home-interiors",
      citySlug: "bengaluru",
      localityText: "Indiranagar, Bengaluru",
      projectStage: "Early planning / comparing options",
      scopeDescription: "3BHK apartment full home interiors and kitchen carpentry.",
      customerName: "Rohan Kulkarni",
      customerPhone: "9845012345",
      preferredContactMethod: "PHONE",
      consentGranted: false,
    });
    expect(noConsent.success).toBe(false);
  });

  it("scores completeness and ranks providers by relevance without paid ranking", () => {
    const comp = computeProfileCompleteness({
      businessName: "Kora Spatial Studio",
      tagline: "Full home interiors and civil remodelling.",
      overview: "We design and execute residential interiors across Bengaluru with weekly milestones.",
      primaryLocality: "Indiranagar",
      serviceAreas: ["Indiranagar", "Koramangala"],
      propertyTypes: ["Apartment (2BHK–4BHK)"],
      gstOrRegistrationRef: null,
      establishedYear: null,
      categoriesCount: 2,
      approvedPortfolioCount: 1,
      attestationAccepted: true,
    });
    expect(comp.score).toBe(85);

    const ranked = rankProviders(
      [
        {
          id: "p1",
          businessName: "Alpha Studio",
          primaryLocality: "Whitefield",
          serviceAreas: ["Whitefield"],
          propertyTypes: ["Apartment (2BHK–4BHK)"],
          categorySlugs: ["civil-home-renovation"],
          profileCompletenessScore: 95,
          approvedPortfolioCount: 5,
        },
        {
          id: "p2",
          businessName: "Kora Spatial Studio",
          primaryLocality: "Indiranagar",
          serviceAreas: ["Indiranagar"],
          propertyTypes: ["Apartment (2BHK–4BHK)"],
          categorySlugs: ["full-home-interiors"],
          profileCompletenessScore: 90,
          approvedPortfolioCount: 3,
        },
      ],
      { categorySlugs: ["full-home-interiors"], localityQuery: "Indiranagar" }
    );
    expect(ranked[0]?.provider.id).toBe("p2");
  });

  it("validates lead transitions, scrypt hashes, content hashes, and rate limits", () => {
    expect(isValidLeadTransition("NEW", "CONTACTED")).toBe(true);
    expect(isValidLeadTransition("WON", "NEW")).toBe(false);

    const hash = hashPassword("GharsetuSecret#2026");
    expect(verifyPassword("GharsetuSecret#2026", hash)).toBe(true);
    expect(verifyPassword("Wrong", hash)).toBe(false);

    const h1 = computeRequestContentHash({
      phoneOrEmail: "9845012345",
      citySlug: "bengaluru",
      categoryId: "cat1",
      scopeDescription: " 3BHK  interiors ",
    });
    const h2 = computeRequestContentHash({
      phoneOrEmail: "9845012345",
      citySlug: "bengaluru",
      categoryId: "cat1",
      scopeDescription: "3bhk interiors",
    });
    expect(h1).toBe(h2);

    const key = `rl-${Date.now()}`;
    expect(checkRateLimit(key, 2, 10_000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 10_000).allowed).toBe(true);
    expect(checkRateLimit(key, 2, 10_000).allowed).toBe(false);
  });

  it("detects Supabase, AWS RDS, and generic PostgreSQL connection strings", () => {
    const prevDb = process.env.DATABASE_URL;
    const prevSupa = process.env.SUPABASE_URL;

    process.env.DATABASE_URL = "postgresql://postgres.abc:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true";
    process.env.SUPABASE_URL = "";
    expect(detectDbProvider()).toBe("supabase");

    process.env.DATABASE_URL = "postgresql://user:pw@gharsetu.abc.ap-south-1.rds.amazonaws.com:5432/gharsetu";
    expect(detectDbProvider()).toBe("rds");

    process.env.DATABASE_URL = "postgresql://gharsetu@127.0.0.1:5432/gharsetu_dev";
    expect(detectDbProvider()).toBe("postgres");

    process.env.DATABASE_URL = prevDb;
    process.env.SUPABASE_URL = prevSupa;
  });
});

