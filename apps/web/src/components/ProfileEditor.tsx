"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Profile } from "@/lib/types";
import { ProfileFields, type ProfileValues } from "./ProfileFields";

export function ProfileEditor({ profile }: { profile: Profile }) {
  const [value, setValue] = useState<ProfileValues>({
    name: profile.name ?? "",
    diet: profile.diet,
    allergens: profile.allergens.filter(Boolean),
    city: profile.city,
    budget: profile.budget,
    address: profile.address ?? "",
  });
  const [state, setState] = useState<{ busy: boolean; note: string | null; error: string | null }>({ busy: false, note: null, error: null });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setState({ busy: true, note: null, error: null });
    try {
      await api<Profile>("/api/me", { method: "PATCH", json: { ...value, address: value.address.trim() || null } });
      setState({ busy: false, note: "Saved. Genie will use this from your next message.", error: null });
    } catch (err) {
      setState({ busy: false, note: null, error: (err as Error).message });
    }
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <p className="text-sm text-ink-soft">Signed in as {profile.email}</p>
      {state.error && <p role="alert" className="rounded-xl bg-chili/10 px-3 py-2 text-sm text-chili">{state.error}</p>}
      <ProfileFields value={value} onChange={setValue} />
      <div className="flex items-center gap-3">
        <button className="rounded-full bg-ink px-6 py-2.5 font-semibold text-cream hover:bg-ink/90 disabled:opacity-60" disabled={state.busy}>
          {state.busy ? "Saving…" : "Save changes"}
        </button>
        {state.note && <span role="status" className="text-sm text-leaf">{state.note}</span>}
      </div>
    </form>
  );
}
