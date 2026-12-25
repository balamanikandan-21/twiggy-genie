"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut } from "lucide-react";
import { Logo } from "./Logo";

const LINKS = [
  { href: "/chat", label: "Genie", hideOnPhone: true },
  { href: "/orders", label: "Orders" },
  { href: "/profile", label: "Profile" },
];

export function AppHeader({ name, right }: { name?: string; right?: React.ReactNode }) {
  const path = usePathname();
  async function signOut() {
    await fetch("/session/logout", { method: "POST" }).catch(() => undefined);
    window.location.href = "/";
  }
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-cream/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-2 px-3 sm:gap-3 sm:px-4">
        <Logo href="/chat" />
        <nav className="ml-1 flex gap-0.5 text-sm sm:ml-2 sm:gap-1">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={path.startsWith(l.href) ? "page" : undefined}
              className={`${"hideOnPhone" in l ? "hidden sm:inline-block" : ""} rounded-full px-2.5 py-1.5 font-medium text-ink-soft sm:px-3 hover:bg-cardamom aria-[current=page]:bg-ink aria-[current=page]:text-cream`}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          {right}
          {name && <span className="hidden text-sm text-ink-soft sm:inline">Hi, {name.split(" ")[0]}</span>}
          <button onClick={signOut} className="rounded-full p-2 text-ink-soft hover:bg-cardamom" aria-label="Sign out" title="Sign out">
            <LogOut size={18} />
          </button>
        </div>
      </div>
    </header>
  );
}
