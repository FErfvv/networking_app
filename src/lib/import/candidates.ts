import { z } from "zod";
import { isPlausiblePhone, normalizeLinkedIn } from "@/lib/validation/fields";
import type { RawContact } from "./vcard";

/** One row in the import checklist; `id` doubles as the idempotency key. */
export type ImportCandidate = {
  id: string;
  name: string;
  company: string | null;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  otherContact: string | null;
  linkedinUrl: string | null;
  generalNotes: string | null;
};

const isEmail = (v: string) => z.email().safeParse(v).success;

const clip = (v: string | null | undefined, max: number) => {
  const t = (v ?? "").trim().replace(/\s+/g, " ");
  return t ? t.slice(0, max) : null;
};

/**
 * Map a parsed vCard / Contact Picker entry onto our columns. The first valid
 * email and phone fill those fields; anything that doesn't fit (extra numbers,
 * odd formats, other links) goes into "other contact info" rather than being
 * dropped or failing validation.
 */
export function toCandidate(raw: RawContact, id: string = crypto.randomUUID()): ImportCandidate {
  const extras: string[] = [];

  let email: string | null = null;
  for (const e of raw.emails) {
    const v = e.trim().toLowerCase();
    if (!email && v.length <= 320 && isEmail(v)) email = v;
    else extras.push(e.trim());
  }

  let phone: string | null = null;
  for (const p of raw.phones) {
    const v = p.trim().replace(/\s+/g, " ");
    if (!phone && v.length <= 50 && isPlausiblePhone(v)) phone = v;
    else extras.push(v);
  }

  let linkedinUrl: string | null = null;
  for (const u of raw.urls) {
    const li = /linkedin\./i.test(u) ? normalizeLinkedIn(u) : null;
    if (li && !linkedinUrl && li.length <= 500) linkedinUrl = li;
    else extras.push(u.trim());
  }

  const other = [...new Set(extras.filter(Boolean))].join(" · ");
  return {
    id,
    name: clip(raw.name, 200) ?? "Unnamed",
    company: clip(raw.company, 200),
    jobTitle: clip(raw.jobTitle, 200),
    email,
    phone,
    otherContact: other ? other.slice(0, 500) : null,
    linkedinUrl,
    generalNotes: raw.note?.trim() ? raw.note.trim().slice(0, 20000) : null,
  };
}

/** Last 10 digits, so "+1 (555) 010-2000" and "555.010.2000" match. */
export function phoneKey(v: string | null | undefined): string | null {
  const digits = (v ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : null;
}

export const nameKey = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

// ---------------------------------------------------------------------------
// Matching imported rows against people already in the app
// ---------------------------------------------------------------------------

/** A saved person's importable fields (same shape as an import row; `id` is theirs). */
export type ExistingContact = ImportCandidate;

export const MERGE_FIELDS = [
  "name",
  "company",
  "jobTitle",
  "email",
  "phone",
  "otherContact",
  "linkedinUrl",
  "generalNotes",
] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export const MERGE_FIELD_LABELS: Record<MergeField, string> = {
  name: "Name",
  company: "Company",
  jobTitle: "Job title",
  email: "Email",
  phone: "Phone",
  otherContact: "Other contact info",
  linkedinUrl: "LinkedIn",
  generalNotes: "Notes",
};

/**
 * new       — nobody in the app matches; can be imported.
 * unchanged — matches someone and adds nothing new.
 * changed   — same email/phone as someone, with different or extra info.
 * possible  — only the name matches someone, with different or extra info;
 *             may be the same person or a namesake.
 */
export type MatchStatus = "new" | "unchanged" | "changed" | "possible";
export type Match = { status: MatchStatus; contactId: string | null };

const OTHER_SEP = " · ";
const splitOther = (v: string | null) =>
  (v ?? "")
    .split(/\s*·\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

/** Email lowercased, phone by last 10 digits, anything else as-is: "same value" key. */
function contactKey(part: string): string {
  const t = part.trim();
  if (isEmail(t.toLowerCase())) return `e:${t.toLowerCase()}`;
  const pk = isPlausiblePhone(t) ? phoneKey(t) : null;
  return pk ? `p:${pk}` : `o:${t.toLowerCase()}`;
}

const squash = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();

/** Is `incoming` already covered by `current` for this field? */
function sameValue(field: MergeField, current: string | null, incoming: string): boolean {
  if (current === null) return false;
  switch (field) {
    case "email":
      return current.toLowerCase() === incoming.toLowerCase();
    case "phone":
      return phoneKey(current) !== null && phoneKey(current) === phoneKey(incoming);
    case "otherContact": {
      const have = new Set(splitOther(current).map(contactKey));
      return splitOther(incoming).every((p) => have.has(contactKey(p)));
    }
    case "generalNotes":
      // Notes you added in the app usually extend the phone's note; that isn't a change.
      return squash(current).includes(squash(incoming));
    default:
      return squash(current) === squash(incoming);
  }
}

export type FieldDiff = {
  field: MergeField;
  current: string | null;
  incoming: string;
  /** "Keep both" is offered (and what it means depends on the field). */
  canCombine: boolean;
};

/**
 * Fields where the import has something the saved contact doesn't. A blank
 * field on the phone never counts: the app keeps info the phone lacks.
 */
export function diffContact(current: ExistingContact, incoming: ImportCandidate): FieldDiff[] {
  const out: FieldDiff[] = [];
  for (const field of MERGE_FIELDS) {
    const inc = incoming[field];
    if (!inc || sameValue(field, current[field], inc)) continue;
    out.push({
      field,
      current: current[field],
      incoming: inc,
      canCombine:
        current[field] !== null &&
        (field === "email" || field === "phone" || field === "otherContact" || field === "generalNotes"),
    });
  }
  return out;
}

export type MergeChoice = "current" | "incoming" | "both";
/** Columns to change on the saved contact. */
export type MergePatch = Partial<Omit<ImportCandidate, "id">>;

/** Sensible starting point: fill blanks, combine lists/notes, otherwise keep what's saved. */
export function defaultChoice(d: FieldDiff): MergeChoice {
  if (d.current === null) return "incoming";
  if (d.field === "otherContact" || d.field === "generalNotes") return "both";
  return "current";
}

const joinOther = (parts: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = contactKey(p);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out.length ? out.join(OTHER_SEP).slice(0, 500) : null;
};

/**
 * Turn per-field choices into the columns to update. Only changed fields are
 * returned. "Keep both" on email/phone keeps the saved value as the main one
 * and files the phone's value under other contact info; on other contact info
 * it merges the two lists; on notes it appends the phone's note.
 */
export function resolveMerge(
  current: ExistingContact,
  diffs: FieldDiff[],
  choices: Partial<Record<MergeField, MergeChoice>>,
): MergePatch {
  const patch: MergePatch = {};
  const extraOther: string[] = [];
  let other = current.otherContact;

  for (const d of diffs) {
    const choice = choices[d.field] ?? defaultChoice(d);
    if (choice === "current") continue;
    if (choice === "incoming" || !d.canCombine) {
      if (d.field === "otherContact") other = d.incoming;
      else patch[d.field] = d.incoming;
      continue;
    }
    switch (d.field) {
      case "email":
      case "phone":
        extraOther.push(d.incoming);
        break;
      case "otherContact":
        other = joinOther([...splitOther(current.otherContact), ...splitOther(d.incoming)]);
        break;
      case "generalNotes":
        patch.generalNotes = `${d.current}\n\n${d.incoming}`.slice(0, 20000);
        break;
    }
  }

  // Values replaced as the main email/phone are kept, not lost.
  for (const f of ["email", "phone"] as const) {
    if (patch[f] !== undefined && current[f]) extraOther.push(current[f]);
  }
  const mergedOther = extraOther.length ? joinOther([...splitOther(other), ...extraOther]) : other;
  if ((mergedOther ?? null) !== (current.otherContact ?? null)) patch.otherContact = mergedOther;
  return patch;
}

/**
 * Index saved contacts once, then match each imported row by (in order) main
 * email, main phone, an email/phone saved under other contact info, and
 * finally an exact name — but only when exactly one person has that name.
 */
export function makeMatcher(existing: ExistingContact[]) {
  const byKey = new Map<string, ExistingContact>();
  const byOtherKey = new Map<string, ExistingContact>();
  const byName = new Map<string, ExistingContact[]>();

  for (const c of existing) {
    if (c.email) byKey.set(`e:${c.email.toLowerCase()}`, c);
    const pk = phoneKey(c.phone);
    if (pk) byKey.set(`p:${pk}`, c);
    for (const part of splitOther(c.otherContact)) {
      const k = contactKey(part);
      if (!k.startsWith("o:") && !byOtherKey.has(k)) byOtherKey.set(k, c);
    }
    const nk = nameKey(c.name);
    byName.set(nk, [...(byName.get(nk) ?? []), c]);
  }

  const find = (c: ImportCandidate): { contact: ExistingContact; byName: boolean } | null => {
    const keys = [
      c.email ? `e:${c.email.toLowerCase()}` : null,
      phoneKey(c.phone) ? `p:${phoneKey(c.phone)}` : null,
      ...splitOther(c.otherContact).map(contactKey).filter((k) => !k.startsWith("o:")),
    ].filter((k): k is string => k !== null);
    for (const map of [byKey, byOtherKey]) {
      for (const k of keys) {
        const hit = map.get(k);
        if (hit) return { contact: hit, byName: false };
      }
    }
    const named = byName.get(nameKey(c.name));
    return named?.length === 1 ? { contact: named[0], byName: true } : null;
  };

  return (c: ImportCandidate): Match => {
    const hit = find(c);
    if (!hit) return { status: "new", contactId: null };
    const changed = diffContact(hit.contact, c).length > 0;
    return {
      status: !changed ? "unchanged" : hit.byName ? "possible" : "changed",
      contactId: hit.contact.id,
    };
  };
}
