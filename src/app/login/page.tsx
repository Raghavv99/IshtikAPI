"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, KeyRound, Layers3, LoaderCircle, LockKeyhole, Sparkles } from "lucide-react";

export default function LoginPage() {
  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/auth/${signup ? "register" : "login"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "Unable to sign in");
      router.push("/dashboard");
      router.refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  return (
    <main className="auth-page">
      <div className="auth-glow" />
      <Link className="brand auth-brand" href="/"><span className="brand-mark"><Layers3 size={17} /></span><span>ishtik<span className="brand-light">.api</span></span></Link>
      <section className="auth-card">
        <div className="auth-orb"><KeyRound size={20} /></div>
        <p className="eyebrow">YOUR AI GATEWAY</p>
        <h1>{signup ? "Build with one key." : "Welcome back."}</h1>
        <p className="auth-copy">{signup ? "Route every model through one secure, unified API." : "Sign in to manage your providers, aliases, and keys."}</p>
        <form onSubmit={submit} className="auth-form">
          <label>Email address<input type="email" autoComplete="email" placeholder="you@company.com" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Password<input type="password" autoComplete={signup ? "new-password" : "current-password"} placeholder={signup ? "At least 12 characters" : "Your password"} minLength={signup ? 12 : 1} required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="button button-primary auth-submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={16} /> : <>{signup ? "Create account" : "Sign in"}<ArrowRight size={16} /></>}</button>
        </form>
        <div className="auth-switch">{signup ? "Already have an account?" : "New to Ishtik?"} <button onClick={() => { setSignup(!signup); setError(""); }}>{signup ? "Sign in" : "Create an account"}</button></div>
        <div className="auth-foot"><LockKeyhole size={13} /> Your provider credentials are encrypted at rest</div>
      </section>
      <div className="auth-bottom"><Sparkles size={14} /> One key. Every model. Your rules.</div>
    </main>
  );
}
