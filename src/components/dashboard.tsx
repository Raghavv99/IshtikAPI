"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, BadgeCheck, BookOpen, Check, ChevronDown,
  CircleHelp, Clock3, Copy, Cpu, KeyRound, Layers3, LoaderCircle, LogOut, Plus,
  RefreshCw, Route, Settings2, ShieldCheck, Trash2, TriangleAlert, X,
} from "lucide-react";
import { uniqueModelAlias } from "@/lib/model-alias";

type Provider = { id: string; name: string; kind: string; base_url: string | null; enabled: number; key_hint: string };
type Alias = { id: string; name: string; provider_id: string; target_model: string; fallback_provider_id: string | null; fallback_model: string | null; enabled: number; provider_name: string; provider_kind: string; fallback_provider_name: string | null };
type ApiKey = { id: string; label: string; prefix: string; status: string; rate_limit: number | null; spend_limit: number | null; requests: number; estimated_spend: number; created_at: string; last_used_at: string | null; model_name: string | null; route_alias: string | null };
type UsageLog = { id: string; alias: string; target_model: string; provider: string; status: number; input_tokens: number; output_tokens: number; latency_ms: number; created_at: string };
type ModelOption = { id: string; name: string };
type DashboardData = { metrics: { requests: number; input_tokens: number; output_tokens: number; estimated_cost: number; avg_latency: number }; activeAliases: { count: number }; activeProviders: { count: number }; logs: UsageLog[] };
type Panel = "overview" | "providers" | "aliases" | "keys" | "connect";
type ProviderForm = { name: string; kind: string; apiKey: string; baseUrl: string };
type AliasForm = { name: string; providerId: string; targetModel: string; fallbackProviderId: string; fallbackModel: string };
type ConfirmDialog = { title: string; description: string; confirmLabel: string; action: () => Promise<void> };

const providerKinds = [
  { value: "openai", label: "OpenAI" }, { value: "anthropic", label: "Anthropic" },
  { value: "gemini", label: "Google Gemini" }, { value: "openrouter", label: "OpenRouter" }, { value: "custom", label: "Custom OpenAI-compatible" },
];
const initialProvider: ProviderForm = { name: "", kind: "openai", apiKey: "", baseUrl: "" };
const initialAlias: AliasForm = { name: "", providerId: "", targetModel: "", fallbackProviderId: "", fallbackModel: "" };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message ?? "The request could not be completed");
  return body as T;
}

function number(value: number | undefined): string {
  return new Intl.NumberFormat("en-US").format(value ?? 0);
}

function money(value: number | undefined): string {
  return `$${(value ?? 0).toFixed(4)}`;
}

function makeAliasName(model: string, aliases: Alias[], excludingId?: string): string {
  return uniqueModelAlias(model, aliases.filter((alias) => alias.id !== excludingId).map((alias) => alias.name));
}

export default function Dashboard({ email }: { email: string }) {
  const [panel, setPanel] = useState<Panel>("overview");
  const [data, setData] = useState<DashboardData | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [modelCatalog, setModelCatalog] = useState<Record<string, ModelOption[]>>({});
  const [loadingModels, setLoadingModels] = useState("");
  const [modelError, setModelError] = useState("");
  const [aliasModalOpen, setAliasModalOpen] = useState(false);
  const [editingAlias, setEditingAlias] = useState<string | null>(null);
  const [modelPickerProvider, setModelPickerProvider] = useState<Provider | null>(null);
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [addingModels, setAddingModels] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialog | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState("");
  const [providerForm, setProviderForm] = useState<ProviderForm>(initialProvider);
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [aliasForm, setAliasForm] = useState<AliasForm>(initialAlias);
  const [keyLabel, setKeyLabel] = useState("");
  const [keyRate, setKeyRate] = useState("");
  const [keySpend, setKeySpend] = useState("");
  const [keyAliasId, setKeyAliasId] = useState("");
  const [keyModelName, setKeyModelName] = useState("");
  const [revealedSecret, setRevealedSecret] = useState("");
  const [revealedKeyId, setRevealedKeyId] = useState("");
  const [selectedKeyId, setSelectedKeyId] = useState("");
  const [testing, setTesting] = useState("");

  const reload = useCallback(async () => {
    const [overview, providerResult, aliasResult, keyResult] = await Promise.all([
      api<DashboardData>("/api/dashboard"), api<{ providers: Provider[] }>("/api/providers"),
      api<{ aliases: Alias[] }>("/api/aliases"), api<{ keys: ApiKey[] }>("/api/keys"),
    ]);
    setData(overview);
    setProviders(providerResult.providers);
    setAliases(aliasResult.aliases);
    setKeys(keyResult.keys);
  }, []);

  useEffect(() => {
    reload().catch((error: unknown) => setToast(error instanceof Error ? error.message : "Could not load your workspace"))
      .finally(() => setBusy(false));
  }, [reload]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  const activeKey = useMemo(() => keys.find((key) => key.id === selectedKeyId) ?? keys.find((key) => key.status === "active"), [keys, selectedKeyId]);
  const endpoint = typeof window === "undefined" ? "" : window.location.origin;
  const aliasPreview = aliasForm.name.trim() || (editingAlias
    ? aliases.find((alias) => alias.id === editingAlias)?.name ?? ""
    : makeAliasName(aliasForm.targetModel, aliases));

  async function loadProviderModels(providerId: string): Promise<ModelOption[]> {
    setLoadingModels(providerId);
    setModelError("");
    try {
      const result = await api<{ models: ModelOption[] }>(`/api/providers/${providerId}/models`);
      setModelCatalog((current) => ({ ...current, [providerId]: result.models }));
      return result.models;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not load provider models";
      setModelError(message);
      throw error;
    } finally {
      setLoadingModels((current) => current === providerId ? "" : current);
    }
  }

  function openAliasModal(alias?: Alias) {
    setEditingAlias(alias?.id ?? null);
    setModelError("");
    setAliasForm(alias ? {
      name: alias.name,
      providerId: alias.provider_id,
      targetModel: alias.target_model,
      fallbackProviderId: alias.fallback_provider_id ?? "",
      fallbackModel: alias.fallback_model ?? "",
    } : initialAlias);
    setAliasModalOpen(true);
    if (alias && !modelCatalog[alias.provider_id]) {
      loadProviderModels(alias.provider_id).catch((error: unknown) => setToast(error instanceof Error ? error.message : "Could not load provider models"));
    }
  }

  async function submitProvider(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      if (editingProvider) {
        const { apiKey: secret, ...rest } = providerForm;
        await api(`/api/providers/${editingProvider}`, { method: "PATCH", body: JSON.stringify({ ...rest, ...(secret ? { apiKey: secret } : {}) }) });
      } else {
        await api("/api/providers", { method: "POST", body: JSON.stringify(providerForm) });
      }
      setProviderForm(initialProvider);
      setEditingProvider(null);
      await reload();
      setToast(editingProvider ? "Provider updated · test the connection to choose models" : "Provider saved · test the connection to choose models");
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not save provider"); }
    finally { setSaving(false); }
  }

  function editProvider(provider: Provider) {
    setEditingProvider(provider.id);
    setProviderForm({ name: provider.name, kind: provider.kind, apiKey: "", baseUrl: provider.base_url ?? "" });
    document.getElementById("provider-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function toggleProvider(provider: Provider) {
    try {
      await api(`/api/providers/${provider.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !provider.enabled }) });
      await reload();
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not update provider"); }
  }

  async function testProvider(provider: Provider) {
    setTesting(provider.id);
    try {
      await api<{ message: string }>(`/api/providers/${provider.id}/test`, { method: "POST" });
      const models = await loadProviderModels(provider.id);
      setModelPickerProvider(provider);
      setSelectedModelIds(models.map((model) => model.id));
      setModelSearch("");
      if (models.length) setToast(`Connection successful · ${number(models.length)} models found`);
      else setToast("Connection successful, but no models were returned");
    } catch (error) { setToast(error instanceof Error ? error.message : "Connection test failed"); }
    finally { setTesting(""); }
  }

  function deleteProvider(provider: Provider) {
    setConfirmDialog({
      title: `Remove ${provider.name}?`,
      description: "Aliases using this provider will also be deleted. This cannot be undone.",
      confirmLabel: "Remove provider",
      action: async () => {
        await api(`/api/providers/${provider.id}`, { method: "DELETE" });
        await reload();
        setToast("Provider removed");
      },
    });
  }

  async function addSelectedModels() {
    if (!modelPickerProvider || !selectedModelIds.length) return;
    setAddingModels(true);
    try {
      const result = await api<{ created: number; skipped: number }>("/api/aliases/bulk", {
        method: "POST",
        body: JSON.stringify({ providerId: modelPickerProvider.id, modelIds: selectedModelIds }),
      });
      setModelPickerProvider(null);
      await reload();
      setToast(`${number(result.created)} model routes added${result.skipped ? ` · ${number(result.skipped)} already existed` : ""}`);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Could not add selected models");
    } finally {
      setAddingModels(false);
    }
  }

  async function runConfirmation() {
    if (!confirmDialog) return;
    setConfirming(true);
    try {
      await confirmDialog.action();
      setConfirmDialog(null);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "The action could not be completed");
    } finally {
      setConfirming(false);
    }
  }

  async function submitAlias(event: React.FormEvent) {
    event.preventDefault();
    if (!aliasForm.targetModel) {
      setModelError("Choose a model from the provider catalog.");
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: aliasPreview,
        providerId: aliasForm.providerId,
        targetModel: aliasForm.targetModel,
        fallbackProviderId: aliasForm.fallbackProviderId || "",
        fallbackModel: aliasForm.fallbackModel || "",
      };
      if (editingAlias) {
        await api(`/api/aliases/${editingAlias}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api("/api/aliases", { method: "POST", body: JSON.stringify(body) });
      }
      setAliasForm(initialAlias);
      setAliasModalOpen(false);
      setEditingAlias(null);
      await reload();
      setToast(editingAlias ? "Route updated · changes apply to new requests immediately" : "Model alias created");
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not create alias"); }
    finally { setSaving(false); }
  }

  async function updateAliasRoute(alias: Alias, update: { enabled?: boolean } | null) {
    if (!update) {
      setConfirmDialog({
        title: `Delete "${alias.name}"?`,
        description: "Apps using this alias will no longer be able to route requests through it.",
        confirmLabel: "Delete alias",
        action: async () => {
          await api(`/api/aliases/${alias.id}`, { method: "DELETE" });
          await reload();
          setToast("Alias deleted");
        },
      });
      return;
    }
    try { await api(`/api/aliases/${alias.id}`, { method: "PATCH", body: JSON.stringify(update) }); await reload(); }
    catch (error) { setToast(error instanceof Error ? error.message : "Could not update alias"); }
  }

  async function createKey(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await api<{ key: { id: string; secret: string } }>("/api/keys", {
        method: "POST",
        body: JSON.stringify({
          label: keyLabel,
          rateLimit: keyRate ? Number(keyRate) : null,
          spendLimit: keySpend ? Number(keySpend) : null,
          aliasId: keyAliasId,
          modelName: keyAliasId ? keyModelName : "",
        }),
      });
      setRevealedSecret(result.key.secret);
      setRevealedKeyId(result.key.id);
      setSelectedKeyId(result.key.id);
      setKeyLabel("");
      setKeyRate("");
      setKeySpend("");
      setKeyAliasId("");
      setKeyModelName("");
      await reload();
      setToast("API key created — copy it now, it won't be shown again");
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not create key"); }
    finally { setSaving(false); }
  }

  async function updateKey(key: ApiKey, action: "revoke" | "activate" | "delete") {
    if (action === "delete") {
      setConfirmDialog({
        title: `Delete "${key.label}"?`,
        description: "This API key will be permanently removed and can no longer authenticate requests.",
        confirmLabel: "Delete key",
        action: async () => {
          await api(`/api/keys/${key.id}`, { method: "DELETE" });
          if (selectedKeyId === key.id) setSelectedKeyId("");
          await reload();
          setToast("API key deleted");
        },
      });
      return;
    }
    try {
      await api(`/api/keys/${key.id}`, { method: "PATCH", body: JSON.stringify({ status: action === "revoke" ? "revoked" : "active" }) });
      await reload();
    } catch (error) { setToast(error instanceof Error ? error.message : "Could not update key"); }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setToast("Copied to clipboard"); }
    catch { setToast("Clipboard access was denied by your browser"); }
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  const title: Record<Panel, string> = { overview: "Overview", providers: "Provider vault", aliases: "Model aliases", keys: "API keys", connect: "Quick connect" };
  const nav: { id: Panel; label: string; icon: typeof Activity }[] = [
    { id: "overview", label: "Overview", icon: Activity }, { id: "providers", label: "Providers", icon: Cpu },
    { id: "aliases", label: "Model aliases", icon: Route }, { id: "keys", label: "API keys", icon: KeyRound },
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand side-brand" href="/dashboard"><span className="brand-mark"><Layers3 size={17} /></span><span>ishtik<span className="brand-light">.api</span></span></Link>
        <div className="workspace-switch"><span className="workspace-avatar">{email.slice(0, 1).toUpperCase()}</span><span className="workspace-name">{email}</span><ChevronDown size={14} /></div>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="main-nav">
          {nav.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${panel === id ? "selected" : ""}`} onClick={() => setPanel(id)}><Icon size={16} /><span>{label}</span>{id === "aliases" && aliases.length > 0 && <span className="nav-count">{aliases.length}</span>}</button>)}
          <button className={`nav-item ${panel === "connect" ? "selected" : ""}`} onClick={() => setPanel("connect")}><BookOpen size={16} /><span>Quick connect</span></button>
        </nav>
        <div className="sidebar-bottom">
          <div className="side-status"><span className="status-dot" /> Gateway operational</div>
          <button className="nav-item side-help" onClick={() => setPanel("connect")}><CircleHelp size={16} /><span>Documentation</span><ArrowUpRight size={13} /></button>
          <div className="user-profile"><div className="profile-avatar">{email.slice(0, 1).toUpperCase()}</div><div className="profile-copy"><strong>{email.split("@")[0]}</strong><span>Personal workspace</span></div><button className="icon-button" title="Sign out" onClick={logout}><LogOut size={15} /></button></div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar"><div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{title[panel]}</strong></div><div className="topbar-right"><span className="live-indicator"><i /> Live</span><button className="button button-subtle button-sm" onClick={() => reload().catch((error) => setToast(error.message))}><RefreshCw size={14} /> Refresh</button></div></header>
        <div className="content-area">
          {busy ? <div className="loading-view"><LoaderCircle className="spin" size={22} /><span>Loading your workspace…</span></div> : (
            <>
              {panel === "overview" && <Overview data={data} aliases={aliases} logs={data?.logs ?? []} go={setPanel} />}
              {panel === "providers" && <section className="page-section">
                <PageHeading eyebrow="CONNECTIONS" title="Provider vault" description="Connect the providers you trust. Keys are encrypted before they touch disk." action={<span className="secure-label"><ShieldCheck size={14} /> AES-256-GCM encrypted</span>} />
                <div className="provider-grid">{providers.map((provider) => <ProviderCard key={provider.id} provider={provider} testing={testing === provider.id} test={() => testProvider(provider)} edit={() => editProvider(provider)} toggle={() => toggleProvider(provider)} remove={() => deleteProvider(provider)} />)}
                  {!providers.length && <EmptyCard icon={<Cpu size={20} />} title="No providers yet" body="Connect an upstream model provider to start routing requests." />}
                </div>
                <div className="form-card" id="provider-form"><div className="form-card-head"><div className="mini-icon"><Plus size={16} /></div><div><h3>{editingProvider ? "Edit provider" : "Add a provider"}</h3><p>Credentials are never returned to the browser.</p></div>{editingProvider && <button className="icon-button form-close" onClick={() => { setEditingProvider(null); setProviderForm(initialProvider); }}><X size={16} /></button>}</div>
                  <form onSubmit={submitProvider} className="form-grid">
                    <label>Provider name<input required maxLength={64} placeholder="My OpenAI account" value={providerForm.name} onChange={(e) => setProviderForm({ ...providerForm, name: e.target.value })} /></label>
                    <label>Provider type<select value={providerForm.kind} onChange={(e) => setProviderForm({ ...providerForm, kind: e.target.value })}>{providerKinds.map((kind) => <option value={kind.value} key={kind.value}>{kind.label}</option>)}</select></label>
                    <label className="full-field">API key<input required={!editingProvider} type="password" autoComplete="new-password" placeholder={editingProvider ? "Leave blank to keep current key" : "sk-…"} value={providerForm.apiKey} onChange={(e) => setProviderForm({ ...providerForm, apiKey: e.target.value })} /></label>
                    {(providerForm.kind === "custom" || providerForm.baseUrl) && <label className="full-field">OpenAI-compatible base URL<input required={providerForm.kind === "custom"} type="url" placeholder="https://api.example.com/v1" value={providerForm.baseUrl} onChange={(e) => setProviderForm({ ...providerForm, baseUrl: e.target.value })} /><small>Use a trusted HTTPS endpoint. Redirects to other hosts are blocked.</small></label>}
                    <div className="form-actions"><span className="form-note"><ShieldCheck size={13} /> Stored encrypted · masked after save</span><button className="button button-primary" disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}{editingProvider ? "Save changes" : "Connect provider"}</button></div>
                  </form>
                </div>
              </section>}
              {panel === "aliases" && <section className="page-section">
                <PageHeading eyebrow="ROUTING RULES" title="Model aliases" description="Choose a discovered provider model and set the exact name your clients will use." action={<button className="button button-primary" onClick={() => openAliasModal()} disabled={!providers.some((provider) => provider.enabled)}><Plus size={15} />Add model route</button>} />
                <div className="alias-list">{aliases.map((alias) => <AliasRow key={alias.id} alias={alias} toggle={() => updateAliasRoute(alias, { enabled: !alias.enabled })} edit={() => openAliasModal(alias)} remove={() => updateAliasRoute(alias, null)} />)}
                  {!aliases.length && <EmptyCard icon={<Route size={20} />} title="No aliases configured" body="Add a route to any model discovered from your connected provider keys." />}
                </div>
              </section>}
              {panel === "keys" && <section className="page-section">
                <PageHeading eyebrow="ACCESS CONTROL" title="Ishtik API keys" description="Create and revoke keys for your applications. Secrets are only displayed once." action={<span className="secure-label"><ShieldCheck size={14} /> Hashed at rest</span>} />
                <div className="key-list">{keys.map((key) => <KeyRow key={key.id} item={key} secret={revealedKeyId === key.id ? revealedSecret : ""} copy={copy} toggle={() => updateKey(key, key.status === "active" ? "revoke" : "activate")} remove={() => updateKey(key, "delete")} />)}
                  {!keys.length && <EmptyCard icon={<KeyRound size={20} />} title="No API keys yet" body="Create a key to authenticate your apps against the Ishtik gateway." />}
                </div>
                <div className="form-card"><div className="form-card-head"><div className="mini-icon"><KeyRound size={16} /></div><div><h3>Generate a new key</h3><p>Keys start with ishtik_live_ and are stored as SHA-256 hashes.</p></div></div>
                  <form onSubmit={createKey} className="form-grid">
                    <label className="full-field">Key label<input required maxLength={64} placeholder="Claude Code · local" value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} /></label>
                    <label className="full-field">Claude Code model route <span className="optional">OPTIONAL</span><select value={keyAliasId} onChange={(event) => {
                      const aliasId = event.target.value;
                      setKeyAliasId(aliasId);
                      setKeyModelName(aliases.find((alias) => alias.id === aliasId)?.name ?? "");
                    }}><option value="">All workspace routes</option>{aliases.filter((alias) => alias.enabled).map((alias) => <option value={alias.id} key={alias.id}>{alias.name} → {alias.target_model}</option>)}</select><small>Adds a model name private to this key and routes it to the selected model.</small></label>
                    {keyAliasId && <label className="full-field">Model name shown to Claude Code and API clients<input required maxLength={128} pattern="[a-zA-Z0-9._:-]+" placeholder="claude-sonnet-4-5" value={keyModelName} onChange={(event) => setKeyModelName(event.target.value)} /><small>Set this name in Claude Code as ANTHROPIC_MODEL. This key will route it to the selected model above.</small></label>}
                    <label>Rate limit <span className="optional">REQUESTS / MIN · OPTIONAL</span><input type="number" min="1" max="10000" placeholder="No limit" value={keyRate} onChange={(e) => setKeyRate(e.target.value)} /></label>
                    <label>Spend cap <span className="optional">ESTIMATED USD · OPTIONAL</span><input type="number" min="0.01" step="0.01" placeholder="No cap" value={keySpend} onChange={(e) => setKeySpend(e.target.value)} /></label>
                    <div className="form-actions"><span className="form-note"><TriangleAlert size={13} /> Model pricing estimates are approximate</span><button className="button button-primary" disabled={saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}Generate key</button></div>
                  </form>
                </div>
              </section>}
              {panel === "connect" && <QuickConnect endpoint={endpoint} keys={keys} aliases={aliases} activeKey={activeKey} revealedSecret={revealedSecret} revealedKeyId={revealedKeyId} selectedKeyId={selectedKeyId} setSelectedKeyId={setSelectedKeyId} copy={copy} go={() => setPanel("keys")} />}
            </>
          )}
        </div>
      </main>
      {aliasModalOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAliasModalOpen(false); }}>
        <section className="alias-modal" role="dialog" aria-modal="true" aria-labelledby="alias-modal-title">
          <div className="form-card-head"><div className="mini-icon"><Route size={16} /></div><div><h3 id="alias-modal-title">{editingAlias ? "Change model route" : "Add a model route"}</h3><p>Changes apply to new API requests immediately.</p></div><button className="icon-button form-close" aria-label="Close dialog" onClick={() => setAliasModalOpen(false)}><X size={16} /></button></div>
          <form onSubmit={submitAlias} className="form-grid">
            <label className="full-field">Model name shown to Claude Code and API clients<input required maxLength={128} pattern="[a-zA-Z0-9._:-]+" placeholder={aliasPreview || "Choose a model to suggest a name"} value={aliasForm.name || aliasPreview} onChange={(event) => setAliasForm({ ...aliasForm, name: event.target.value })} /><small>Clients send this value in their model field; Ishtik maps it to the provider model you select.</small></label>
            <label className="full-field">Provider<select required value={aliasForm.providerId} onChange={(event) => {
              const providerId = event.target.value;
              setAliasForm({ ...aliasForm, providerId, targetModel: "" });
              if (providerId) loadProviderModels(providerId).catch((error: unknown) => setToast(error instanceof Error ? error.message : "Could not load models"));
            }}><option value="">Choose provider</option>{providers.filter((provider) => provider.enabled).map((provider) => <option value={provider.id} key={provider.id}>{provider.name} · {provider.kind}</option>)}</select></label>
            <label className="full-field">Output model<select required value={aliasForm.targetModel} disabled={!aliasForm.providerId || loadingModels === aliasForm.providerId} onChange={(event) => setAliasForm({ ...aliasForm, targetModel: event.target.value })}>
              <option value="">{loadingModels === aliasForm.providerId ? "Loading available models…" : "Select a model"}</option>
              {aliasForm.targetModel && !(modelCatalog[aliasForm.providerId] ?? []).some((model) => model.id === aliasForm.targetModel) && <option value={aliasForm.targetModel}>{aliasForm.targetModel} · current route</option>}
              {(modelCatalog[aliasForm.providerId] ?? []).map((model) => <option value={model.id} key={model.id}>{model.name === model.id ? model.id : `${model.name} · ${model.id}`}</option>)}
            </select></label>
            <label>Fallback provider <span className="optional">OPTIONAL</span><select value={aliasForm.fallbackProviderId} onChange={(event) => {
              const fallbackProviderId = event.target.value;
              setAliasForm({ ...aliasForm, fallbackProviderId, fallbackModel: "" });
              if (fallbackProviderId) loadProviderModels(fallbackProviderId).catch((error: unknown) => setToast(error instanceof Error ? error.message : "Could not load models"));
            }}><option value="">No fallback</option>{providers.filter((provider) => provider.enabled && provider.id !== aliasForm.providerId).map((provider) => <option value={provider.id} key={provider.id}>{provider.name} · {provider.kind}</option>)}</select></label>
            <label>Fallback model <span className="optional">OPTIONAL</span><select value={aliasForm.fallbackModel} disabled={!aliasForm.fallbackProviderId || loadingModels === aliasForm.fallbackProviderId} onChange={(event) => setAliasForm({ ...aliasForm, fallbackModel: event.target.value })}><option value="">{aliasForm.fallbackProviderId ? "Select fallback model" : "No fallback"}</option>
              {(modelCatalog[aliasForm.fallbackProviderId] ?? []).map((model) => <option value={model.id} key={model.id}>{model.name === model.id ? model.id : `${model.name} · ${model.id}`}</option>)}
            </select></label>
            {modelError && <p className="inline-notice full-field"><TriangleAlert size={14} />{modelError}</p>}
            <div className="form-actions"><span className="form-note"><Activity size={13} />{number(modelCatalog[aliasForm.providerId]?.length)} models available</span><button className="button button-primary" disabled={saving || !aliasForm.targetModel}>{saving ? <LoaderCircle size={15} className="spin" /> : editingAlias ? <Check size={15} /> : <Plus size={15} />}{editingAlias ? "Save route" : "Create route"}</button></div>
          </form>
        </section>
      </div>}
      {modelPickerProvider && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !addingModels) setModelPickerProvider(null); }}>
        <section className="model-picker-modal" role="dialog" aria-modal="true" aria-labelledby="model-picker-title">
          <div className="form-card-head"><div className="mini-icon"><Cpu size={16} /></div><div><h3 id="model-picker-title">Choose models</h3><p>Connection verified for {modelPickerProvider.name}. Selected models become active routes.</p></div><button className="icon-button form-close" aria-label="Close dialog" disabled={addingModels} onClick={() => setModelPickerProvider(null)}><X size={16} /></button></div>
          <div className="model-picker-toolbar"><label className="model-search-label"><span>Search models</span><input type="search" value={modelSearch} onChange={(event) => setModelSearch(event.target.value)} placeholder="Filter by model name or ID" /></label>
            <button type="button" className="button button-outline button-sm" onClick={() => setSelectedModelIds(selectedModelIds.length === (modelCatalog[modelPickerProvider.id] ?? []).length ? [] : (modelCatalog[modelPickerProvider.id] ?? []).map((model) => model.id))}>
              {selectedModelIds.length === (modelCatalog[modelPickerProvider.id] ?? []).length ? "Clear selection" : "Select all"}
            </button>
          </div>
          <div className="model-picker-summary"><span>{number(selectedModelIds.length)} of {number(modelCatalog[modelPickerProvider.id]?.length)} selected</span><span>All models are selected by default</span></div>
          <div className="model-picker-list">
            {(modelCatalog[modelPickerProvider.id] ?? []).filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(modelSearch.trim().toLowerCase())).map((model) => {
              const checked = selectedModelIds.includes(model.id);
              const alreadyAdded = aliases.some((alias) => alias.provider_id === modelPickerProvider.id && alias.target_model === model.id);
              return <label className="model-picker-option" key={model.id}>
                <input type="checkbox" checked={checked} disabled={addingModels} onChange={() => setSelectedModelIds((current) => checked ? current.filter((id) => id !== model.id) : [...current, model.id])} />
                <span className="model-picker-copy"><strong>{model.name}</strong><code>{model.id}</code></span>
                {alreadyAdded && <span className="model-existing">Already added</span>}
              </label>;
            })}
            {!modelCatalog[modelPickerProvider.id]?.length && <div className="model-picker-empty">The provider returned no models.</div>}
            {!!modelCatalog[modelPickerProvider.id]?.length && !modelCatalog[modelPickerProvider.id].some((model) => `${model.name} ${model.id}`.toLowerCase().includes(modelSearch.trim().toLowerCase())) && <div className="model-picker-empty">No models match your search.</div>}
          </div>
          <div className="modal-actions"><span className="form-note"><ShieldCheck size={13} />Existing routes are safely skipped</span><div><button type="button" className="button button-outline" disabled={addingModels} onClick={() => setModelPickerProvider(null)}>Cancel</button><button type="button" className="button button-primary" disabled={addingModels || !selectedModelIds.length} onClick={addSelectedModels}>{addingModels ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}{addingModels ? "Adding models…" : `Add ${number(selectedModelIds.length)} models`}</button></div></div>
        </section>
      </div>}
      {confirmDialog && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !confirming) setConfirmDialog(null); }}>
        <section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-description">
          <div className="confirm-icon"><TriangleAlert size={19} /></div><h3 id="confirm-title">{confirmDialog.title}</h3><p id="confirm-description">{confirmDialog.description}</p>
          <div className="modal-actions"><button className="button button-outline" disabled={confirming} onClick={() => setConfirmDialog(null)}>Cancel</button><button className="button button-danger" disabled={confirming} onClick={runConfirmation}>{confirming ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />}{confirmDialog.confirmLabel}</button></div>
        </section>
      </div>}
      {toast && <div className="toast" role="status"><BadgeCheck size={16} /><span>{toast}</span><button onClick={() => setToast("")}><X size={14} /></button></div>}
    </div>
  );
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="page-description">{description}</p></div>{action}</div>;
}

function EmptyCard({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return <div className="empty-card"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{body}</p></div>;
}

function Overview({ data, aliases, logs, go }: { data: DashboardData | null; aliases: Alias[]; logs: UsageLog[]; go: (panel: Panel) => void }) {
  const metrics = data?.metrics;
  const cards = [
    { label: "Requests · 30 days", value: number(metrics?.requests), note: "Across all API keys", icon: Activity, color: "mint" },
    { label: "Tokens processed", value: number((metrics?.input_tokens ?? 0) + (metrics?.output_tokens ?? 0)), note: `${number(metrics?.input_tokens)} in · ${number(metrics?.output_tokens)} out`, icon: ArrowDownToLine, color: "violet" },
    { label: "Estimated spend", value: money(metrics?.estimated_cost), note: "Known model pricing only", icon: ArrowUpRight, color: "amber" },
    { label: "Average latency", value: `${Math.round(metrics?.avg_latency ?? 0)} ms`, note: "Upstream request time", icon: Clock3, color: "blue" },
  ];
  return <section className="page-section">
    <PageHeading eyebrow="YOUR WORKSPACE" title="Overview" description="Your gateway at a glance. Metrics update as requests flow through Ishtik." action={<span className="date-range">Last 30 days <ChevronDown size={14} /></span>} />
    <div className="metric-grid">{cards.map(({ label, value, note, icon: Icon, color }) => <article className="metric-card" key={label}><div className="metric-top"><span>{label}</span><span className={`metric-icon ${color}`}><Icon size={16} /></span></div><strong>{value}</strong><small>{note}</small></article>)}</div>
    <div className="overview-lower">
      <div className="surface-card usage-card"><div className="surface-head"><div><h2>Recent requests</h2><p>Latest activity across your API keys</p></div><span className="table-live"><i /> LIVE LOGS</span></div>
        {logs.length ? <div className="table-wrap"><table><thead><tr><th>MODEL ALIAS</th><th>EXECUTED MODEL</th><th>STATUS</th><th>TOKENS</th><th>LATENCY</th></tr></thead><tbody>{logs.map((log) => <tr key={log.id}><td><span className="alias-cell"><span className="tiny-model">M</span>{log.alias}</span><small>{new Date(log.created_at.replace(" ", "T") + "Z").toLocaleString()}</small></td><td><span className="mono">{log.target_model}</span><small>{log.provider}</small></td><td><span className={`status-pill ${log.status >= 400 ? "status-bad" : "status-ok"}`}><i />{log.status}</span></td><td className="token-count">{number(log.input_tokens + log.output_tokens)}</td><td className="latency">{log.latency_ms} ms</td></tr>)}</tbody></table></div> : <div className="table-empty"><div className="empty-icon"><Activity size={20} /></div><strong>No requests recorded yet</strong><span>Once an API key routes a request, usage and latency appear here.</span><button className="button button-outline button-sm" onClick={() => go(aliases.length ? "connect" : "aliases")}>{aliases.length ? "Set up Claude Code" : "Create your first alias"}<ArrowRight size={14} /></button></div>}
      </div>
      <div className="right-stack">
        <div className="surface-card quick-card"><div className="surface-head"><div><h2>Gateway status</h2><p>Your routing configuration</p></div><span className="status-pill status-ok"><i /> READY</span></div>
          <div className="config-row"><div className="config-symbol providers-symbol"><Cpu size={16} /></div><div><strong>Connected providers</strong><span>Ready for requests</span></div><b>{number(data?.activeProviders.count)}</b></div>
          <div className="config-row"><div className="config-symbol alias-symbol"><Route size={16} /></div><div><strong>Active aliases</strong><span>Available model routes</span></div><b>{number(data?.activeAliases.count)}</b></div>
          <button className="text-link" onClick={() => go("aliases")}>Manage aliases <ArrowRight size={14} /></button>
        </div>
        <div className="connect-promo"><div className="promo-orbit"><Layers3 size={17} /></div><p className="eyebrow">READY TO SHIP?</p><h3>One key for every model.</h3><p>Connect Claude Code or any OpenAI-compatible client to your gateway.</p><button className="button button-primary button-sm" onClick={() => go("connect")}>Quick connect <ArrowRight size={14} /></button><div className="promo-glow" /></div>
      </div>
    </div>
  </section>;
}

function ProviderCard({ provider, testing, test, edit, toggle, remove }: { provider: Provider; testing: boolean; test: () => void; edit: () => void; toggle: () => void; remove: () => void }) {
  const label = providerKinds.find((item) => item.value === provider.kind)?.label ?? provider.kind;
  const initials = provider.kind === "gemini" ? "G" : provider.kind === "anthropic" ? "A" : provider.kind === "openrouter" ? "O" : provider.kind === "custom" ? "↗" : "O";
  return <article className={`provider-card ${!provider.enabled ? "disabled-card" : ""}`}><div className="provider-card-top"><div className={`provider-logo logo-${provider.kind}`}>{initials}</div><span className={`provider-status ${provider.enabled ? "enabled" : ""}`}><i />{provider.enabled ? "Enabled" : "Disabled"}</span><button className="icon-button more-button" title="Remove provider" onClick={remove}><Trash2 size={15} /></button></div>
    <h3>{provider.name}</h3><p className="provider-type">{label}{provider.kind === "custom" && provider.base_url ? ` · ${new URL(provider.base_url).host}` : ""}</p><div className="provider-secret"><KeyRound size={13} />{provider.key_hint}</div>
    <div className="provider-actions"><button className="button button-outline button-sm" onClick={test} disabled={testing}>{testing ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />}Test</button><button className="button button-ghost button-sm" onClick={edit}><Settings2 size={14} />Edit</button><button className="provider-toggle" aria-label={`${provider.enabled ? "Disable" : "Enable"} ${provider.name}`} onClick={toggle}><span className={provider.enabled ? "on" : ""} /></button></div>
  </article>;
}

function AliasRow({ alias, toggle, edit, remove }: { alias: Alias; toggle: () => void; edit: () => void; remove: () => void }) {
  return <article className={`alias-row ${!alias.enabled ? "muted-row" : ""}`}><div className="alias-symbol"><Route size={16} /></div><div className="alias-main"><strong>{alias.name}</strong><span><span className="route-arrow">↳</span>{alias.provider_name}<span className="mini-separator">/</span><span className="mono">{alias.target_model}</span></span></div>
    {alias.fallback_provider_name && <div className="fallback-tag"><RefreshCw size={11} /> Fallback: {alias.fallback_provider_name}{alias.fallback_model ? ` / ${alias.fallback_model}` : ""}</div>}
    <span className={`provider-status ${alias.enabled ? "enabled" : ""}`}><i />{alias.enabled ? "Active" : "Paused"}</span><button className="button button-outline button-sm" onClick={edit}>Change route</button><button className="provider-toggle" aria-label={`${alias.enabled ? "Disable" : "Enable"} ${alias.name}`} onClick={toggle}><span className={alias.enabled ? "on" : ""} /></button><button className="icon-button danger-hover" title="Delete alias" onClick={remove}><Trash2 size={15} /></button>
  </article>;
}

function KeyRow({ item, secret, copy, toggle, remove }: { item: ApiKey; secret: string; copy: (value: string) => void; toggle: () => void; remove: () => void }) {
  return <article className="key-row"><div className="key-icon"><KeyRound size={16} /></div><div className="key-main"><strong>{item.label}</strong><code>{secret || item.prefix}</code><span>{item.model_name ? `Model ${item.model_name} → ${item.route_alias ?? "selected route"} · ` : "All workspace models · "}Created {new Date(item.created_at.replace(" ", "T") + "Z").toLocaleDateString()} · Last used {item.last_used_at ? new Date(item.last_used_at.replace(" ", "T") + "Z").toLocaleDateString() : "Never"}</span></div>
    <div className="key-usage"><strong>{number(item.requests)}</strong><span>requests</span></div><div className="key-usage"><strong>{money(item.estimated_spend)}</strong><span>estimated spend</span></div>
    {secret && <button className="button button-outline button-sm" onClick={() => copy(secret)}><Copy size={14} />Copy</button>}
    <span className={`key-status ${item.status}`}>{item.status}</span><button className="icon-button" title={item.status === "active" ? "Revoke key" : "Activate key"} onClick={toggle}>{item.status === "active" ? <ShieldCheck size={15} /> : <RefreshCw size={15} />}</button><button className="icon-button danger-hover" title="Delete key" onClick={remove}><Trash2 size={15} /></button>
  </article>;
}

function QuickConnect({ endpoint, keys, aliases, activeKey, revealedSecret, revealedKeyId, selectedKeyId, setSelectedKeyId, copy, go }: { endpoint: string; keys: ApiKey[]; aliases: Alias[]; activeKey?: ApiKey; revealedSecret: string; revealedKeyId: string; selectedKeyId: string; setSelectedKeyId: (id: string) => void; copy: (value: string) => void; go: () => void }) {
  const picked = keys.find((key) => key.id === selectedKeyId) ?? activeKey;
  const secret = picked?.id === revealedKeyId ? revealedSecret : "YOUR_ISHTIK_API_KEY";
  const modelName = picked?.model_name ?? aliases.find((alias) => alias.enabled)?.name ?? "";
  const shell = `export ANTHROPIC_BASE_URL="${endpoint}"\nexport ANTHROPIC_API_KEY="${secret}"${modelName ? `\nexport ANTHROPIC_MODEL="${modelName}"` : ""}`;
  const curlModel = JSON.stringify(modelName || "YOUR_MODEL_ALIAS");
  const curl = `curl ${endpoint}/v1/messages \\\n  -H "x-api-key: $ANTHROPIC_API_KEY" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "content-type: application/json" \\\n  -d '{"model":${curlModel},"max_tokens":128,"messages":[{"role":"user","content":"Hello"}]}'`;
  return <section className="page-section">
    <PageHeading eyebrow="DEVELOPER SETUP" title="Quick connect" description="Point Claude Code or your favorite client at Ishtik. One endpoint, all your aliases." action={<span className="secure-label"><Activity size={14} /> API ready</span>} />
    <div className="connect-layout"><div className="connect-main">
      <div className="connect-step"><div className="step-number">01</div><div className="step-content"><h2>Choose an API key</h2><p>Secrets are shown only once when created. Select a key and paste its secret below.</p>{keys.length ? <select className="connect-select" value={picked?.id ?? ""} onChange={(e) => setSelectedKeyId(e.target.value)}>{keys.filter((key) => key.status === "active").map((key) => <option value={key.id} key={key.id}>{key.label} · {key.prefix}</option>)}</select> : <div className="inline-notice"><TriangleAlert size={14} /> You need an active key before connecting. <button onClick={go}>Create key</button></div>}</div></div>
      <div className="connect-step"><div className="step-number">02</div><div className="step-content"><h2>Configure Claude Code</h2><p>Set these environment variables in your shell. The model name matches this key&apos;s configured route.</p><CodeBlock code={shell} copy={() => copy(shell)} /></div></div>
      <div className="connect-step"><div className="step-number">03</div><div className="step-content"><h2>Send a test request</h2><p>Your alias must exist and be enabled before this request will route.</p><CodeBlock code={curl} copy={() => copy(curl)} /></div></div>
      <div className="connect-tip"><ShieldCheck size={16} /><span><strong>Keep keys private.</strong> Store them in your local environment or secret manager — never commit them to source control.</span></div>
    </div><aside className="connect-side"><div className="side-info-icon"><Layers3 size={17} /></div><h3>Compatible by design</h3><p>Ishtik speaks both Anthropic Messages and OpenAI Chat Completions APIs.</p><div className="endpoint-line"><span>ANTHROPIC</span><code>POST /v1/messages</code><Check size={14} /></div><div className="endpoint-line"><span>OPENAI</span><code>POST /v1/chat/completions</code><Check size={14} /></div><div className="endpoint-line"><span>MODELS</span><code>GET /v1/models</code><Check size={14} /></div><div className="connect-side-divider" /><div className="side-info-icon side-icon-blue"><Activity size={17} /></div><h3>Model aliases</h3><p>Models listed by <code>/v1/models</code> are the active aliases in your workspace.</p><div className="alias-example"><span className="green-dot" />{keys.length ? "Your API key is ready" : "Create a key to begin"}</div></aside></div>
  </section>;
}

function CodeBlock({ code, copy }: { code: string; copy: () => void }) {
  return <div className="code-block"><div className="code-toolbar"><span><i /> SHELL</span><button onClick={copy}><Copy size={13} />Copy</button></div><pre>{code}</pre></div>;
}
