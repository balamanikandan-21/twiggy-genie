import { Logo } from "@/components/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col px-5 py-8">
      <Logo />
      <div className="mt-10 rounded-3xl border border-line bg-paper p-6 shadow-sm sm:p-8">{children}</div>
    </main>
  );
}
