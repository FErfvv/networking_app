"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { BottomSheet } from "@/components/bottom-sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { mergeImportedContactAction } from "@/lib/actions/contacts";
import {
  defaultChoice,
  diffContact,
  MERGE_FIELD_LABELS,
  resolveMerge,
  type ExistingContact,
  type FieldDiff,
  type ImportCandidate,
  type MergeChoice,
  type MergeField,
  type MergePatch,
} from "@/lib/import/candidates";

export type MergeOutcome =
  | { kind: "merged"; patch: MergePatch }
  | { kind: "skipped" }
  | { kind: "separate" };

const BOTH_HINT: Partial<Record<MergeField, string>> = {
  email: "Keep the app's as the main email; add this one to other contact info",
  phone: "Keep the app's as the main number; add this one to other contact info",
  otherContact: "Combine both lists",
  generalNotes: "Add the imported note below yours",
};

/**
 * Side-by-side review of one imported contact against the saved person it
 * matched: for each field that differs, keep the app's value, take the
 * imported one, or (where it makes sense) keep both.
 */
export function ImportMergeSheet({
  candidate,
  saved,
  possible,
  remaining,
  onClose,
  onDone,
}: {
  candidate: ImportCandidate | null;
  saved: ExistingContact | null;
  /** Matched on name only — offer "different person". */
  possible: boolean;
  /** Other contacts still waiting for review after this one. */
  remaining: number;
  onClose: () => void;
  onDone: (outcome: MergeOutcome) => void;
}) {
  const open = candidate !== null && saved !== null;
  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={candidate ? `Review ${candidate.name}` : "Review"}
      description={
        possible
          ? "Someone in your People has the same name. If it's the same person, choose what to keep."
          : "This person is already in your People. Choose what to keep from each side."
      }
      className="max-w-2xl"
    >
      {open ? (
        // Keyed so choices reset for each contact.
        <MergeBody
          key={candidate.id}
          candidate={candidate}
          saved={saved}
          possible={possible}
          remaining={remaining}
          onDone={onDone}
        />
      ) : null}
    </BottomSheet>
  );
}

function MergeBody({
  candidate,
  saved,
  possible,
  remaining,
  onDone,
}: {
  candidate: ImportCandidate;
  saved: ExistingContact;
  possible: boolean;
  remaining: number;
  onDone: (outcome: MergeOutcome) => void;
}) {
  const diffs = useMemo(() => diffContact(saved, candidate), [saved, candidate]);
  const [choices, setChoices] = useState<Partial<Record<MergeField, MergeChoice>>>(() =>
    Object.fromEntries(diffs.map((d) => [d.field, defaultChoice(d)])),
  );
  const [saving, setSaving] = useState(false);

  const patch = useMemo(() => resolveMerge(saved, diffs, choices), [saved, diffs, choices]);
  const changes = Object.keys(patch).length;

  const setAll = (choice: "current" | "incoming") =>
    setChoices(Object.fromEntries(diffs.map((d) => [d.field, choice])));

  async function save() {
    if (changes === 0) {
      onDone({ kind: "skipped" });
      return;
    }
    setSaving(true);
    let result: Awaited<ReturnType<typeof mergeImportedContactAction>>;
    try {
      result = await mergeImportedContactAction(saved.id, patch);
    } catch {
      result = { ok: false, error: "Connection lost. Check your network and try again." };
    }
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(`Updated ${patch.name ?? saved.name}`);
    onDone({ kind: "merged", patch });
  }

  return (
    <div className="space-y-4 pb-2">
      {possible ? (
        <div className="rounded-xl border bg-muted/40 p-3 text-sm">
          <p className="font-medium">Saved: {saved.name}</p>
          <p className="text-muted-foreground">
            {[saved.company, saved.email, saved.phone].filter(Boolean).join(" · ") ||
              "No other details saved"}
          </p>
        </div>
      ) : null}

      {diffs.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setAll("current")}>
            Keep all from app
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setAll("incoming")}>
            Use all from import
          </Button>
        </div>
      ) : null}

      {diffs.map((d) => (
        <FieldChoice
          key={d.field}
          diff={d}
          value={choices[d.field] ?? defaultChoice(d)}
          onChange={(c) => setChoices((s) => ({ ...s, [d.field]: c }))}
          groupName={`${candidate.id}-${d.field}`}
        />
      ))}

      <div className="sticky bottom-0 -mx-4 space-y-2 border-t bg-background px-4 pt-3">
        <Button
          type="button"
          onClick={save}
          disabled={saving}
          aria-busy={saving}
          className="h-12 w-full rounded-xl text-base font-semibold"
        >
          {saving ? <Loader2 className="size-5 animate-spin" aria-hidden /> : null}
          {changes === 0
            ? "Keep as is"
            : `Save ${changes} ${changes === 1 ? "change" : "changes"}`}
          {remaining > 0 && !saving ? " & next" : ""}
        </Button>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            className="flex-1"
            disabled={saving}
            onClick={() => onDone({ kind: "skipped" })}
          >
            Skip
          </Button>
          {possible ? (
            <Button
              type="button"
              variant="ghost"
              className="flex-1"
              disabled={saving}
              onClick={() => onDone({ kind: "separate" })}
            >
              Different person
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function FieldChoice({
  diff,
  value,
  onChange,
  groupName,
}: {
  diff: FieldDiff;
  value: MergeChoice;
  onChange: (c: MergeChoice) => void;
  groupName: string;
}) {
  const multiline = diff.field === "generalNotes" || diff.field === "otherContact";
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium">{MERGE_FIELD_LABELS[diff.field]}</legend>
      <div className="grid gap-1.5 sm:grid-cols-2">
        <Option
          name={groupName}
          checked={value === "current"}
          onSelect={() => onChange("current")}
          label={diff.current === null ? "Leave blank" : "Keep from app"}
          text={diff.current}
          multiline={multiline}
        />
        <Option
          name={groupName}
          checked={value === "incoming"}
          onSelect={() => onChange("incoming")}
          label={diff.current === null ? "Add from import" : "Use from import"}
          text={diff.incoming}
          multiline={multiline}
        />
      </div>
      {diff.canCombine ? (
        <Option
          name={groupName}
          checked={value === "both"}
          onSelect={() => onChange("both")}
          label="Keep both"
          hint={BOTH_HINT[diff.field]}
        />
      ) : null}
    </fieldset>
  );
}

function Option({
  name,
  checked,
  onSelect,
  label,
  text,
  hint,
  multiline,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  text?: string | null;
  hint?: string;
  multiline?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition-colors",
        checked ? "border-primary bg-primary/5" : "hover:bg-muted",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onSelect}
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-muted-foreground">{label}</span>
        {text !== undefined ? (
          <span
            className={cn(
              "mt-0.5 block break-words",
              text === null && "text-muted-foreground italic",
              multiline && "max-h-32 overflow-y-auto whitespace-pre-wrap",
            )}
          >
            {text ?? "Empty"}
          </span>
        ) : null}
        {hint ? <span className="mt-0.5 block">{hint}</span> : null}
      </span>
    </label>
  );
}
