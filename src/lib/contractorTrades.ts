// The contractor-side trade vocabulary — ONE copy of the two lists a service
// professional picks from, and the one answer to "which credentials does this
// work type actually require?".
//
// WHY THIS FILE EXISTS. `WORK_TYPES` was declared THREE times — in
// ContractorOnboarding.tsx, ProfileBar.tsx and ContractorProfileCompletion.tsx —
// and the three had already drifted in the way that matters. Only the
// onboarding copy carried `licence` and `insurance`, so the screen a fast-track
// contractor finishes their profile on (ContractorProfileCompletion) collected
// credentials while holding no idea which of them were mandatory. The other two
// copies also reworded the labels, so the same five choices read differently
// depending on which screen you were standing on.
//
// `AREAS` went through exactly this already, and the comment left behind in
// ContractorOnboarding.tsx is the argument for this file too: "Two copies of a
// list that MUST agree is a drift waiting to happen, and a drift here shows up
// as jobs quietly never reaching a pro rather than as an error." That lift
// missed the local AREAS copy in ContractorProfileCompletion, which is fixed in
// the same pass as this one.
//
// ⚠️ SPECIALTIES IS A STORED VOCABULARY, NOT A MENU. The labels below are
// written verbatim into `contractors.specialties`, and the platform's three
// matchers resolve them through the `service_specialty_map` TABLE in Postgres —
// which is the single source of truth for matching and is deliberately NOT
// mirrored here. So renaming a label is a DATA migration, never an edit to this
// file alone: existing rows keep the old string, and a specialty that maps to
// nothing reaches NOBODY, with no error and no empty state. Check
// `public.trade_reach(service)` before assuming a new label is covered, and add
// the `service_specialty_map` row in the same ship.
//
// This module is deliberately free of React and of the supabase client so the
// mobile app can import it unchanged.

/** What a work type demands of a contractor before they can be verified. */
export type CredentialRule = "required" | "optional" | "recommended" | "none";

export type WorkType = {
  id: string;
  /** The heading, on a screen that can afford two lines. */
  label: string;
  /** The explanatory second line. */
  sub: string;
  /**
   * The one-line form, for a `<select>` option that cannot render `sub`.
   * Spelled out per row rather than derived, because `label + " (" + sub + ")"`
   * does not reproduce the text these options have always shown — and a lift
   * that silently reworded five visible labels would be a copy change smuggled
   * in under a refactor.
   */
  short: string;
  /** Whether a provincial trade certificate is demanded. */
  licence: CredentialRule;
  /** Whether proof of liability insurance is demanded. */
  insurance: CredentialRule;
};

// Primary work classification. This decides which credentials we actually
// require: only regulated trades (electrical, gas, plumbing, HVAC) need a
// provincial licence; for moving/assembly/cleaning a licence isn't required
// and insurance is recommended rather than mandatory.
export const WORK_TYPES: WorkType[] = [
  {
    id: "regulated",
    label: "Regulated trade",
    sub: "Electrical, gas, plumbing, HVAC — needs a provincial certificate",
    short: "Regulated trade (electrical, gas, plumbing, HVAC)",
    licence: "required",
    insurance: "required",
  },
  {
    id: "skilled",
    label: "Skilled trade",
    sub: "Carpentry, drywall, painting, flooring, roofing, concrete, appliance install",
    short: "Skilled trade (carpentry, painting, flooring…)",
    licence: "optional",
    insurance: "required",
  },
  {
    id: "handyman",
    label: "General handyman & repairs",
    sub: "Multi-skill repairs and small jobs around the home",
    short: "General handyman & repairs",
    licence: "optional",
    insurance: "recommended",
  },
  {
    id: "moving",
    label: "Moving, assembly & delivery",
    sub: "Furniture & appliance moving, assembly, hauling — no trade licence needed",
    short: "Moving, assembly & delivery",
    licence: "none",
    insurance: "recommended",
  },
  {
    id: "home_services",
    label: "Cleaning, yard & seasonal",
    sub: "Cleaning, landscaping, snow removal, gutters",
    short: "Cleaning, yard & seasonal",
    licence: "none",
    insurance: "recommended",
  },
];

/**
 * The work type for an id, or undefined.
 *
 * Returns undefined rather than falling back to a default on purpose: a stored
 * `work_type` we don't recognise means the vocabulary changed under existing
 * rows, and quietly treating that as "handyman" would relax the credential
 * rules for the row we understand least. Callers decide, visibly.
 */
export function workType(id: string | null | undefined): WorkType | undefined {
  if (!id) return undefined;
  return WORK_TYPES.find(w => w.id === id);
}

/**
 * Does this work type demand the credential outright?
 *
 * Unknown work type answers TRUE — the strict direction. A credential prompt
 * shown to somebody who didn't strictly owe it costs an extra upload; one
 * skipped for a regulated trade puts an unlicensed electrician in front of a
 * customer. Tighten toward the server, never past it.
 */
export function licenceRequired(id: string | null | undefined): boolean {
  const w = workType(id);
  return w ? w.licence === "required" : true;
}

export function insuranceRequired(id: string | null | undefined): boolean {
  const w = workType(id);
  return w ? w.insurance === "required" : true;
}

/** Icon-bearing trade list for the specialty picker. */
export type Specialty = { iconName: string; label: string };

// ⚠️ Stored verbatim in `contractors.specialties` and resolved by
// `service_specialty_map`. Read the header note before editing a label.
export const SPECIALTIES: Specialty[] = [
  { iconName: "wrench", label: "General Repairs" },
  { iconName: "pipe", label: "Plumbing" },
  { iconName: "zap", label: "Electrical" },
  { iconName: "thermometer", label: "HVAC" },
  { iconName: "hammer", label: "Carpentry" },
  { iconName: "paint-roller", label: "Painting" },
  { iconName: "layers", label: "Drywall" },
  { iconName: "layers", label: "Flooring / Tile" },
  { iconName: "circle-dashed", label: "Tire Swap / Rotation" },
  { iconName: "car", label: "Oil Change" },
  { iconName: "battery", label: "Battery / Brakes" },
  { iconName: "car", label: "Vehicle Maintenance" },
  { iconName: "tree", label: "Landscaping" },
  { iconName: "snowflake", label: "Snow Removal" },
  { iconName: "cloud-rain", label: "Gutters" },
  { iconName: "door", label: "Windows & Doors" },
  { iconName: "building", label: "Siding & Roofing" },
  { iconName: "garage-door", label: "Garage" },
  { iconName: "trowel", label: "Concrete / Masonry" },
  { iconName: "wind", label: "Air Conditioning" },
  { iconName: "sparkles", label: "Cleaning Services" },
  { iconName: "key", label: "Locksmith" },
  { iconName: "refrigerator", label: "Appliance Repair / Install" },
  { iconName: "sun", label: "Solar" },
];

/** The specialty labels alone — the strings as they are stored. */
export const SPECIALTY_LABELS: string[] = SPECIALTIES.map(s => s.label);
