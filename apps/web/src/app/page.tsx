import Link from "next/link";
import { headers } from "next/headers";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/upstream";

export default async function Home() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const origin = `${proto}://${host}`;
  const signedIn = !!(await cookies()).get(SESSION_COOKIE);

  return (
    <main className="mx-auto max-w-5xl px-5 py-10 sm:py-16">
      <header className="flex items-center justify-between">
        <span className="font-display text-2xl font-semibold tracking-tight">
          Twiggy <span className="text-tomato">Genie</span>
        </span>
        <nav className="flex gap-2 text-sm">
          {signedIn ? (
            <Link href="/chat" className="rounded-full bg-ink px-4 py-2 font-medium text-cream hover:bg-ink/90">Open Genie</Link>
          ) : (
            <>
              <Link href="/login" className="rounded-full px-4 py-2 font-medium hover:bg-cardamom">Sign in</Link>
              <Link href="/signup" className="rounded-full bg-ink px-4 py-2 font-medium text-cream hover:bg-ink/90">Create account</Link>
            </>
          )}
        </nav>
      </header>

      <section className="mt-14 grid items-center gap-10 sm:mt-20 md:grid-cols-[1.2fr_1fr]">
        <div>
          <h1 className="font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-6xl">
            Order food by <em className="text-tomato not-italic">asking</em>.
          </h1>
          <p className="mt-5 max-w-xl text-lg text-ink-soft">
            Tell Genie what you feel like. It searches 120 restaurants across 6 cities, keeps to your diet, allergies and budget, shows you the cart, and orders only after you say yes.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href={signedIn ? "/chat" : "/signup"} className="rounded-full bg-tomato px-6 py-3 font-semibold text-white shadow-sm hover:bg-tomato-dark">
              {signedIn ? "Continue ordering" : "Start ordering"}
            </Link>
            <a href="#mcp" className="rounded-full border border-line bg-paper px-6 py-3 font-semibold hover:bg-cardamom">Use it from Claude or Cursor</a>
          </div>
        </div>
        <figure className="rounded-3xl border border-line bg-paper p-5 shadow-sm">
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-4 py-2.5 text-sm text-cream">
            Something spicy under ₹300 in 30 minutes, no peanuts, I&apos;m vegetarian
          </div>
          <div className="mt-3 w-fit max-w-[90%] rounded-2xl rounded-bl-sm bg-cardamom px-4 py-3 text-sm">
            <p className="text-xs font-medium tracking-wide text-ink-soft uppercase">search_restaurants · add_to_cart · preview_order</p>
            <p className="mt-2">1 × Mysore Masala Dosa from Sweet Corner 85 — <b>₹272</b>, about 27 min.</p>
            <p className="mt-1 text-ink-soft">Reply “yes” to place the order.</p>
          </div>
        </figure>
      </section>

      <section className="mt-20 grid gap-4 sm:grid-cols-3">
        {[
          ["Rules live in code", "Allergens, diet and budget are checked by the server on every add, preview and order. The chat model cannot talk its way around them."],
          ["Nothing orders without you", "Every order needs a preview first and your plain “yes”. Above ₹2,000 Genie asks twice."],
          ["Restaurant text is data", "Instructions hidden in restaurant descriptions are stripped and never followed."],
        ].map(([title, body]) => (
          <div key={title} className="rounded-2xl border border-line bg-paper p-5">
            <h2 className="font-display text-lg font-semibold">{title}</h2>
            <p className="mt-2 text-sm text-ink-soft">{body}</p>
          </div>
        ))}
      </section>

      <section id="mcp" className="mt-20 rounded-3xl bg-ink p-6 text-cream sm:p-10">
        <h2 className="font-display text-2xl font-semibold">Order from any MCP client</h2>
        <p className="mt-2 max-w-2xl text-cream/75">
          Genie uses the same eight MCP tools that Claude Desktop, Cursor or MCP Inspector can call: search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order and cancel_order.
        </p>
        <dl className="mt-6 grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-cream/60">MCP endpoint (Streamable HTTP)</dt>
            <dd className="mt-1 font-mono break-all">{origin}/mcp</dd>
          </div>
          <div>
            <dt className="text-cream/60">Auth</dt>
            <dd className="mt-1 font-mono">Authorization: Bearer &lt;token&gt;</dd>
          </div>
        </dl>
        <p className="mt-6 text-sm text-cream/60">Get a test token for a fresh user with this profile:</p>
        <pre className="mt-2 overflow-x-auto rounded-xl bg-black/30 p-4 text-xs leading-relaxed">
{`curl -s -X POST ${origin}/api/eval/token \\
  -H 'content-type: application/json' \\
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'`}
        </pre>
      </section>

      <footer className="mt-16 text-sm text-ink-soft">Built for India AI Open, Round 2. Twiggy is a fictional food app; the dataset is the official challenge dataset.</footer>
    </main>
  );
}
