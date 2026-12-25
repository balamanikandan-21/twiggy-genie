"use client";
import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { ProfileFields, type ProfileValues } from "./ProfileFields";

const input = "mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2.5 outline-none focus:border-ink/40 focus:ring-2 focus:ring-turmeric/40";
const primary = "w-full rounded-full bg-tomato px-5 py-3 font-semibold text-white hover:bg-tomato-dark disabled:opacity-60";

/** Only allow same-site relative paths as the post-login destination. */
const safeNext = (next?: string) => (next && next.startsWith("/") && !next.startsWith("//") ? next : "/chat");

function ErrorNote({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="rounded-xl bg-chili/10 px-3 py-2 text-sm text-chili">
      {text}
    </p>
  );
}

export function LoginForm({ next, expired }: { next?: string; expired?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(expired ? "Your session ended. Please sign in again." : null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/session/login", { method: "POST", json: { email, password } });
      window.location.href = safeNext(next);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That email and password don't match." : (err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Welcome back</h1>
      <ErrorNote text={error} />
      <label className="block">
        <span className="text-sm font-medium">Email</span>
        <input className={input} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="block">
        <span className="text-sm font-medium">Password</span>
        <input className={input} type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button className={primary} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      <p className="text-center text-sm text-ink-soft">
        New here? <Link href={`/signup${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-medium text-tomato underline-offset-2 hover:underline">Create an account</Link>
      </p>
      <p className="text-center text-xs text-ink-soft">The first sign-in after a quiet spell can take up to a minute while the server wakes up.</p>
    </form>
  );
}

export function SignupForm({ next }: { next?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<ProfileValues>({ name: "", diet: "veg", allergens: [], city: "Bengaluru", budget: 500, address: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError("Use at least 8 characters for your password.");
    setBusy(true);
    setError(null);
    try {
      await api("/session/signup", {
        method: "POST",
        json: { email, password, ...profile, address: profile.address.trim() || undefined },
      });
      window.location.href = safeNext(next);
    } catch (err) {
      setError(err instanceof ApiError && err.code === "EMAIL_TAKEN" ? "An account with this email already exists. Sign in instead." : (err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold">Create your account</h1>
        <p className="mt-1 text-sm text-ink-soft">Genie uses your diet, allergies and budget on every order.</p>
      </div>
      <ErrorNote text={error} />
      <label className="block">
        <span className="text-sm font-medium">Email</span>
        <input className={input} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="block">
        <span className="text-sm font-medium">Password</span>
        <input className={input} type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <ProfileFields value={profile} onChange={setProfile} />
      <button className={primary} disabled={busy}>{busy ? "Creating account…" : "Create account"}</button>
      <p className="text-center text-sm text-ink-soft">
        Already have an account? <Link href="/login" className="font-medium text-tomato underline-offset-2 hover:underline">Sign in</Link>
      </p>
    </form>
  );
}
