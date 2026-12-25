import type { Metadata } from "next";
import { AppHeader } from "@/components/AppHeader";
import { ProfileEditor } from "@/components/ProfileEditor";
import { requireProfile } from "@/lib/session";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const profile = await requireProfile("/profile");
  return (
    <>
      <AppHeader name={profile.name} />
      <main className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="font-display text-3xl font-semibold">Your food profile</h1>
        <p className="mt-1 text-ink-soft">These rules are checked by the server on every dish Genie adds and every order you place.</p>
        <div className="mt-6 rounded-3xl border border-line bg-paper p-6">
          <ProfileEditor profile={profile} />
        </div>
      </main>
    </>
  );
}
