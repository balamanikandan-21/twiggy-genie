import Link from "next/link";

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="font-display text-lg font-semibold tracking-tight whitespace-nowrap sm:text-xl">
      Twiggy <span className="text-tomato">Genie</span>
    </Link>
  );
}
