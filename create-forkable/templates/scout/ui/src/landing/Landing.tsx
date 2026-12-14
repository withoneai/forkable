import { useState } from "react";
import { Link } from "react-router-dom";
import { IconArrowRight, IconBrandGithub, IconCheck, IconCopy, IconMoon, IconSun } from "@tabler/icons-react";
import { Logo, useTheme } from "../components/Shell";
import sampleLight from "../assets/landing/sample-light.png";
import sampleDark from "../assets/landing/sample-dark.png";
import butterfly from "../assets/ascii-butterfly.png";
import largeAndSmall from "../assets/ascii-large-and-small.png";
import { NPM_PACKAGE } from "../lib/npm";

const STEPS = [
  { n: "01", t: "Say who you sell to", d: "One sentence. Claude Code turns it into filters and rules you can edit: stage, size, country, and the must-haves a company has to show on its own site." },
  { n: "02", t: "Scout finds and reads", d: "Exa finds companies by what they do. Firecrawl reads their home, integrations and careers pages. Your Claude Code checks each rule and keeps the quote." },
  { n: "03", t: "The right people", d: "Apollo or Hunter finds the person who owns the problem at each company that passed, with a work email. Only when you press Find people." },
  { n: "04", t: "A first email, ready", d: "ZeroBounce checks every email twice. Scout drafts the first email from your pitch and their own site. You press Send in Gmail, or Push to HubSpot or Attio." },
];
const APPS = [
  { p: "exa", t: "Exa", j: "Finds companies by meaning, with HQ, size and funding" },
  { p: "firecrawl", t: "Firecrawl", j: "Reads each site as clean text, links included" },
  { p: "apollo", t: "Apollo", j: "Finds people by title and reveals work emails" },
  { p: "hunter", t: "Hunter", j: "People and emails by domain, and a second check" },
  { p: "zero-bounce", t: "ZeroBounce", j: "Says whether an email will land" },
  { p: "gmail", t: "Gmail", j: "Sends the emails you approve and brings replies back. Only when you press Send" },
  { p: "hubspot", t: "HubSpot or Attio", j: "Gets the companies and people you keep, with a note. Only when you press Push" },
  { p: "anthropic", t: "Claude Code, Codex or Gemini", j: "Your own subscription reads every page, with every tool turned off" },
];

/** The public site build (VITE_SITE=1): the page people share. Its button installs Scout with one command. */
const SITE = import.meta.env.VITE_SITE === "1";

export function Landing() {
  const { dark, toggle } = useTheme();
  const [copied, setCopied] = useState(false);
  const cmd = "npm create forkable@latest scout";
  const copy = async () => { try { await navigator.clipboard.writeText(cmd); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* blocked */ } };
  return (
    <div className="land">
      <header className="land-header">
        <nav>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <Link to="/" style={{ display: "flex", alignItems: "center", gap: 8 }} aria-label="Scout home">
              <Logo size={22} color="var(--land-fg)" />
              <span className="serif" style={{ fontSize: 17, letterSpacing: "-0.01em" }}>Scout</span>
            </Link>
            <span className="hide-sm" style={{ width: 1, height: 16, background: "var(--land-border-strong)" }} />
            <a className="hide-sm" href="https://forkable.dev" target="_blank" rel="noreferrer" style={{ fontSize: 12, color: "var(--land-subtle)" }}>Part of Forkable</a>
          </div>
          <div className="land-links">
            <a href="#how">How it works</a><a href="#apps">Your apps</a><a href="#fork">{SITE ? "Get it" : "Fork it"}</a>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <a className="land-icon" href="https://github.com/withoneai/forkable-scout" target="_blank" rel="noreferrer" aria-label="GitHub"><IconBrandGithub size={16} /></a>
            <button className="land-icon" onClick={toggle} aria-label="Theme">{dark ? <IconSun size={16} /> : <IconMoon size={16} />}</button>
            {SITE ? <a className="land-open" href="#fork">Get Scout</a> : <Link className="land-open" to="/start">Open Scout</Link>}
          </div>
        </nav>
      </header>

      <section id="top" style={{ position: "relative", overflow: "hidden", paddingTop: 144 }}>
        <img src={butterfly} alt="" className="ascii" style={{ width: 280, left: "calc(50% - 680px)", top: 170, transform: "rotate(-14deg)" }} />
        <img src={largeAndSmall} alt="" className="ascii" style={{ width: 250, right: "calc(50% - 680px)", top: 90, transform: "rotate(10deg)" }} />
        <div className="hero">
          <div style={{ display: "flex", justifyContent: "center" }}>
            <a href="#fork" className="pill"><span className="dot" style={{ background: "var(--land-forest)" }} /><span style={{ color: "var(--land-fg)", fontWeight: 500 }}>Free and open source</span><span style={{ width: 1, height: 12, background: "var(--land-border-strong)" }} />A Forkable business</a>
          </div>
          <h1 className="display hero-title">Every company that fits,<br className="hide-sm" /> <span style={{ color: "var(--land-forest)" }}>and who to email at each</span></h1>
          <p className="hero-sub">Describe who you sell to in one sentence. Scout finds companies that fit, checks every rule with a quote from their own site, and finds the person who owns the problem with an email checked twice. <span style={{ color: "var(--land-fg)" }}>It's a Forkable business, so you can fork it and run your own.</span></p>
          <div className="hero-cta">
            <button className="term" onClick={copy} aria-label={`Copy ${cmd}`}><span style={{ opacity: 0.6 }}>$</span><span className="ellipsis">{cmd}</span>{copied ? <IconCheck size={14} /> : <IconCopy size={14} style={{ opacity: 0.7 }} />}</button>
            {SITE ? <a className="learn" href="#how">How it works<IconArrowRight size={14} /></a> : <Link className="learn" to="/start">Open Scout<IconArrowRight size={14} /></Link>}
          </div>
          <p style={{ marginTop: 16, fontSize: 13, color: "var(--land-subtle)" }}>Just want to use it? <span className="mono">npx {NPM_PACKAGE}</span>. Look first: <span className="mono">npx {NPM_PACKAGE} demo</span> opens a sample hunt.</p>
        </div>

        <div style={{ position: "relative", marginTop: 64 }}>
          <div className="horizon" />
          <div style={{ position: "relative", maxWidth: 1200, margin: "0 auto", padding: "0 24px" }}>
            <div className="hero-window">
              <div style={{ width: 1440, transformOrigin: "top left", transform: "scale(var(--s))", height: "calc(860px * var(--s))", ["--s" as string]: "calc((min(100vw, 1200px) - 50px) / 1440px)" } as React.CSSProperties}>
                <img src={dark ? sampleDark : sampleLight} alt="A sample hunt in Scout: 18 of 25 real AI assistant companies that people text passed, each with what they sell, stage, raised, HQ and a check for every rule" width={1440} height={900} style={{ display: "block", width: 1440, height: 860, objectFit: "cover", objectPosition: "top left" }} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="how" className="band" style={{ padding: "88px 0" }}>
        <div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 36 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 640 }}>
            <span className="kicker">How it works</span>
            <h2 className="display" style={{ fontSize: 40, lineHeight: 1.1, margin: 0 }}>A lead is a company that fits, a person who owns it, and an email that lands.</h2>
          </div>
          <div className="grid4">
            {STEPS.map((s) => (
              <div key={s.n} className="land-card" style={{ padding: 22, display: "flex", flexDirection: "column", gap: 10 }}>
                <span className="mono" style={{ fontSize: 12, color: "var(--land-forest)" }}>{s.n}</span>
                <span style={{ fontWeight: 600, fontSize: 16 }}>{s.t}</span>
                <span style={{ color: "var(--land-muted)", lineHeight: 1.55, fontSize: 14 }}>{s.d}</span>
              </div>
            ))}
          </div>
          <div className="land-card" style={{ padding: 28, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 28 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <span className="kicker">Every claim has a quote</span>
              <span className="display" style={{ fontSize: 26, lineHeight: 1.2 }}>Messaging channel: Meta. Proof found.</span>
              <span style={{ color: "var(--land-muted)", lineHeight: 1.55, fontSize: 14 }}>Scout never says an assistant works over iMessage, acts on your calendar or runs on a given messaging provider unless the company's own pages say so. Click any row to see the words and the link.</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, justifyContent: "center" }}>
              <div className="quote" style={{ fontSize: 16 }}>“Your private WhatsApp chat with Ordaily runs on Meta’s WhatsApp Business Platform.”</div>
              <span className="src">ordaily.ai/legal/privacy-policy · sample hunt, 9 Dec 2026</span>
            </div>
          </div>
        </div>
      </section>

      <section id="apps" style={{ padding: "88px 0", borderTop: "1px solid var(--land-border)" }}>
        <div className="wrap" style={{ display: "flex", flexDirection: "column", gap: 32 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 680 }}>
            <span className="kicker">Your apps, through One</span>
            <h2 className="display" style={{ fontSize: 40, lineHeight: 1.1, margin: 0 }}>Your accounts. Your bill. Your click.</h2>
            <p style={{ margin: 0, color: "var(--land-muted)", lineHeight: 1.6 }}>You connect your own apps once, on One's page. The research apps are read only. Gmail, HubSpot and Attio act only when you press Send or Push. Every call goes from your computer to One on your own sign-in, and if an app runs out of credits Scout moves to the next one that can do the job.</p>
          </div>
          <div className="grid3">
            {APPS.map((a) => (
              <div key={a.p} className="land-card" style={{ padding: 18, display: "flex", gap: 12, alignItems: "flex-start" }}>
                <img src={`/${a.p}.svg`} alt="" width={26} height={26} style={{ borderRadius: 6 }} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><span style={{ fontWeight: 600 }}>{a.t}</span><span style={{ color: "var(--land-muted)", fontSize: 14, lineHeight: 1.5 }}>{a.j}</span></div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="fork" className="band" style={{ padding: "96px 0 72px" }}>
        <div className="wrap" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 22, textAlign: "center" }}>
          <span className="kicker">{SITE ? "Run it on your computer" : "Run it yourself"}</span>
          <h2 className="display" style={{ fontSize: 44, lineHeight: 1.08, margin: 0, maxWidth: SITE ? 820 : 680 }}>{SITE ? "One command. Continue with One. Your first leads in minutes." : "Fork it. Continue with One. Find your first leads in minutes."}</h2>
          <div className="cmd" style={{ maxWidth: "100%", overflow: "hidden" }}>
            <span style={{ color: "var(--land-subtle)" }}>$</span><span className="ellipsis" style={{ maxWidth: 640 }}>{cmd}</span>
            <button className="icon-btn" onClick={copy}>{copied ? <IconCheck size={16} style={{ color: "var(--land-forest)" }} /> : <IconCopy size={16} />}</button>
          </div>
          <div style={{ display: "flex", gap: 22, flexWrap: "wrap", justifyContent: "center", color: "var(--land-muted)", fontSize: 14 }}>
            {(SITE ? ["Leads stay in ~/.scout on your computer", "Needs Node 22.12+ and Claude Code, Codex or Gemini", "MIT licensed"] : ["Leads stay in ~/.scout on your computer", "Secrets in your macOS Keychain", "MIT licensed"]).map((t) => <span key={t} className="status"><IconCheck size={15} style={{ color: "var(--land-forest)" }} />{t}</span>)}
          </div>
        </div>
      </section>
      <footer style={{ borderTop: "1px solid var(--land-border)", padding: "24px 0" }}>
        <div className="wrap" style={{ display: "flex", alignItems: "center", gap: 10, color: "var(--land-subtle)", fontSize: 13 }}>
          <Logo size={16} />Scout · built on One Connect<span className="spacer" /><a href="https://withone.ai" target="_blank" rel="noreferrer">withone.ai</a>
        </div>
      </footer>
    </div>
  );
}
