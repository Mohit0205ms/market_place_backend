export interface CountryConfig {
  code: string;
  name: string;
  currencyCode: string;
  currencySymbol: string;
  locale: string;
  dialPrefix: string;
  taxLabel: string;
  defaultTaxRatePercent: number;
  businessIdLabel: string;
  budgetBuckets: readonly string[];
  agreementDisclaimer: string;
}

export const COUNTRY_CONFIGS: Record<string, CountryConfig> = {
  IN: {
    code: "IN",
    name: "India",
    currencyCode: "INR",
    currencySymbol: "₹",
    locale: "en-IN",
    dialPrefix: "+91",
    taxLabel: "GST",
    defaultTaxRatePercent: 18,
    businessIdLabel: "GSTIN / Business Reg. No.",
    budgetBuckets: [
      "₹8L – ₹15L",
      "₹15L – ₹30L",
      "₹30L+",
      "Not sure / prefer to discuss",
    ],
    agreementDisclaimer:
      "This platform agreement records scope, commercial terms, and consent-based e-signatures between Client and Service Provider. Statutory stamp duty or local notarization remains the parties' responsibility.",
  },
  AE: {
    code: "AE",
    name: "United Arab Emirates",
    currencyCode: "AED",
    currencySymbol: "AED ",
    locale: "en-AE",
    dialPrefix: "+971",
    taxLabel: "VAT",
    defaultTaxRatePercent: 5,
    businessIdLabel: "Trade License / TRN",
    budgetBuckets: [
      "AED 50K – 150K",
      "AED 150K – 400K",
      "AED 400K+",
      "Not sure / prefer to discuss",
    ],
    agreementDisclaimer:
      "This platform agreement records commercial scope and consent-based e-signatures between Client and Service Provider and does not substitute for municipal or legal notarization.",
  },
  US: {
    code: "US",
    name: "United States",
    currencyCode: "USD",
    currencySymbol: "$",
    locale: "en-US",
    dialPrefix: "+1",
    taxLabel: "Sales Tax",
    defaultTaxRatePercent: 0,
    businessIdLabel: "State License / EIN",
    budgetBuckets: [
      "$25K – $75K",
      "$75K – $200K",
      "$200K+",
      "Not sure / prefer to discuss",
    ],
    agreementDisclaimer:
      "This agreement facilitates project alignment and audit-logged consent signatures between Client and Service Provider and does not constitute legal advice or state-mandated contractor statutory notices.",
  },
  GB: {
    code: "GB",
    name: "United Kingdom",
    currencyCode: "GBP",
    currencySymbol: "£",
    locale: "en-GB",
    dialPrefix: "+44",
    taxLabel: "VAT",
    defaultTaxRatePercent: 20,
    businessIdLabel: "Company No. / VAT Reg.",
    budgetBuckets: [
      "£20K – £60K",
      "£60K – £150K",
      "£150K+",
      "Not sure / prefer to discuss",
    ],
    agreementDisclaimer:
      "This platform agreement records scope, fees, and consent-based e-signatures between Client and Service Provider and does not constitute independent legal advice.",
  },
  SG: {
    code: "SG",
    name: "Singapore",
    currencyCode: "SGD",
    currencySymbol: "S$",
    locale: "en-SG",
    dialPrefix: "+65",
    taxLabel: "GST",
    defaultTaxRatePercent: 9,
    businessIdLabel: "ACRA UEN / BCA Reg.",
    budgetBuckets: [
      "S$30K – S$90K",
      "S$90K – S$250K",
      "S$250K+",
      "Not sure / prefer to discuss",
    ],
    agreementDisclaimer:
      "This platform agreement facilitates scope and electronic consent alignment between Client and Service Provider and does not replace statutory contract formalities.",
  },
};

export const SUPPORTED_COUNTRIES = Object.values(COUNTRY_CONFIGS);

export function getCountryConfig(countryCode?: string | null): CountryConfig {
  const key = (countryCode || "IN").toUpperCase();
  return COUNTRY_CONFIGS[key] ?? COUNTRY_CONFIGS.IN!;
}

export function getCountryByCurrency(currencyCode?: string | null): CountryConfig {
  const needle = (currencyCode || "INR").toUpperCase();
  return (
    SUPPORTED_COUNTRIES.find((c) => c.currencyCode === needle) ?? COUNTRY_CONFIGS.IN!
  );
}

export function formatMoney(amount: number, currencyCode?: string | null): string {
  const cfg = getCountryByCurrency(currencyCode);
  try {
    return new Intl.NumberFormat(cfg.locale, {
      style: "currency",
      currency: cfg.currencyCode,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${cfg.currencySymbol}${Math.round(amount).toLocaleString("en-US")}`;
  }
}

export function computeTaxBreakdown(subtotal: number, taxRatePercent: number) {
  const cleanSub = Math.max(0, Math.round(subtotal));
  const cleanRate = Math.max(0, Math.min(50, Number(taxRatePercent) || 0));
  const taxAmount = Math.round((cleanSub * cleanRate) / 100);
  const totalAmount = cleanSub + taxAmount;
  return {
    subtotalAmount: cleanSub,
    taxRatePercent: cleanRate,
    taxAmount,
    totalAmount,
  };
}

export function normalizeGlobalPhone(raw: string, countryCode = "IN"): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";

  if (countryCode.toUpperCase() === "IN") {
    if ((trimmed.startsWith("+91") || !trimmed.startsWith("+")) && digits.length === 12 && digits.startsWith("91")) {
      return digits.slice(2);
    }
    if (!trimmed.startsWith("+") && digits.length === 11 && digits.startsWith("0")) {
      return digits.slice(1);
    }
  }

  return trimmed.startsWith("+") ? `+${digits}` : digits;
}

export function isValidGlobalPhone(raw: string, countryCode = "IN"): boolean {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return false;
  if (countryCode.toUpperCase() === "IN" && !trimmed.startsWith("+")) {
    const normalized = normalizeGlobalPhone(trimmed, "IN");
    return /^[6-9]\d{9}$/.test(normalized);
  }
  return digits.length >= 7 && digits.length <= 15;
}

export function buildAgreementTemplateText(params: {
  countryCode?: string | null;
  currencyCode?: string | null;
  customerName: string;
  providerName: string;
  title: string;
  siteLocation: string;
  version: number;
  subtotalAmount: number;
  taxLabel: string;
  taxRatePercent: number;
  taxAmount: number;
  totalAmount: number;
  scopeSummary: string;
  customTerms?: string;
}): string {
  const cfg = getCountryConfig(params.countryCode);
  const cur = params.currencyCode || cfg.currencyCode;
  const lines = [
    `SERVICE EXECUTION AGREEMENT (v${params.version})`,
    `Client: ${params.customerName}`,
    `Service Provider: ${params.providerName}`,
    `Project: ${params.title}`,
    `Site Location: ${params.siteLocation}`,
    `Commercial Breakdown: Subtotal ${formatMoney(params.subtotalAmount, cur)} + ${params.taxLabel} (${params.taxRatePercent}%) ${formatMoney(params.taxAmount, cur)} = Total ${formatMoney(params.totalAmount, cur)}`,
    `Scope of Services: ${params.scopeSummary}`,
  ];
  if (params.customTerms?.trim()) {
    lines.push(`Additional Terms & Payment Schedule: ${params.customTerms.trim()}`);
  }
  lines.push(`Platform Notice: ${cfg.agreementDisclaimer}`);
  return lines.join("\n\n");
}

