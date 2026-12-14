import {
  AlertCircle,
  ArrowRight,
  Building2,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Server,
  ShieldCheck,
  Smartphone,
  User,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  api,
  getRemoteServerUrl,
  isAndroidAppRuntime,
  setAuthToken,
  setRemoteServerUrl,
} from '../lib/api';
import type { AuthCompanyOption, AuthSessionResponse } from '../types';

interface LoginViewProps {
  preselectedTenantId?: string;
  noticeMessage?: string | null;
  onAuthenticated: (session: AuthSessionResponse) => void;
}

export function LoginView({
  preselectedTenantId,
  noticeMessage,
  onAuthenticated,
}: LoginViewProps) {
  const [companies, setCompanies] = useState<AuthCompanyOption[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState<string>(preselectedTenantId || '');
  const [loadingCompanies, setLoadingCompanies] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Sign-in fields
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run setup fields (only used when selected company needsSetup)
  const [setupFullName, setSetupFullName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Android APK connection mode (On-Device Offline vs Remote Office/Cloud Server)
  const isAndroidRuntime = isAndroidAppRuntime();
  const [serverUrlInput, setServerUrlInput] = useState<string>(() => getRemoteServerUrl());
  const [showServerPanel, setShowServerPanel] = useState(false);
  const [serverReloadKey, setServerReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    async function fetchCompanies() {
      setLoadingCompanies(true);
      setLoadError('');
      try {
        const res = await api.getAuthCompanies();
        if (!active) return;
        setCompanies(res.companies || []);
        const preferred =
          preselectedTenantId && res.companies.some((c) => c.id === preselectedTenantId)
            ? preselectedTenantId
            : res.defaultTenantId || res.companies[0]?.id || '';
        setSelectedTenantId(preferred);
      } catch (err: unknown) {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load company workspaces.');
      } finally {
        if (active) setLoadingCompanies(false);
      }
    }
    fetchCompanies();
    return () => {
      active = false;
    };
  }, [preselectedTenantId, serverReloadKey]);

  const selectedCompany = companies.find((c) => c.id === selectedTenantId) || companies[0] || null;
  const isSetupMode = Boolean(selectedCompany?.needsSetup);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCompany) return;
    setError('');

    if (isSetupMode) {
      if (password.length < 6) {
        setError('Please choose a password of at least 6 characters.');
        return;
      }
      if (password !== setupConfirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setSubmitting(true);
      try {
        const session = await api.setupAdmin({
          tenantId: selectedCompany.id,
          username: username.trim() || 'admin',
          fullName: setupFullName.trim() || undefined,
          email: setupEmail.trim() || undefined,
          password,
        });
        setAuthToken(session.token);
        onAuthenticated(session);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Could not complete administrator setup.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!username.trim() || !password) {
      setError('Enter both username and password.');
      return;
    }

    setSubmitting(true);
    try {
      const session = await api.login({
        tenantId: selectedCompany.id,
        username: username.trim(),
        password,
      });
      setAuthToken(session.token);
      onAuthenticated(session);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid company, username, or password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen w-full bg-slate-100 text-slate-900">
      {/* Left Brand & Company Selector Column */}
      <div className="hidden w-[420px] shrink-0 flex-col justify-between bg-slate-900 p-8 text-slate-200 lg:flex">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
              <img
                src="/assets/aistudio/Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png"
                alt="N3Rah Book"
                className="h-full w-full object-contain"
              />
            </div>
            <div>
              <div className="font-display text-lg font-bold tracking-tight text-white">
                N3RAH BOOK
              </div>
              <div className="text-xs text-slate-400">
                Multi-Tenant GST Billing &amp; Inventory
              </div>
            </div>
          </div>

          <div className="mt-10">
            <h2 className="font-display text-2xl font-semibold leading-snug text-white">
              Isolated Company Workspaces
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-400">
              Sign in with your firm&apos;s user credentials to access isolated inventory, GST tax
              invoices, CRM ledgers, and custom firm branding.
            </p>
          </div>

          <div className="mt-8 space-y-3 text-xs text-slate-300">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" />
              <span>
                Each company maintains its own user accounts, roles, and separate database file.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" />
              <span>
                Signing out immediately ends your session so another operator or firm can sign in
                safely.
              </span>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-800 pt-4 text-[11px] text-slate-500">
          N3RAH BOOK Desktop &amp; Web ERP · Secure Multi-Company Access
        </div>
      </div>

      {/* Right Interactive Sign-In Workspace */}
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-8 sm:px-8">
        <div className="w-full max-w-md">
          {/* Mobile Brand Header */}
          <div className="mb-6 flex items-center justify-center gap-2.5 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-lg bg-white p-0.5 shadow-xs">
              <img
                src="/assets/aistudio/Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png"
                alt="N3Rah Book"
                className="h-full w-full object-contain"
              />
            </div>
            <div>
              <div className="font-display text-base font-bold text-slate-900">N3RAH BOOK</div>
              <div className="text-[11px] text-slate-500">Multi-Tenant Inventory ERP</div>
            </div>
          </div>

          {noticeMessage && (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-medium text-blue-800">
              <ShieldCheck className="h-4 w-4 shrink-0 text-blue-600" />
              <span>{noticeMessage}</span>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
            <div className="mb-5">
              <h1 className="font-display text-lg font-semibold text-slate-900">
                {isSetupMode ? 'Set Firm Administrator Password' : 'Sign In to Company Workspace'}
              </h1>
              <p className="mt-1 text-xs text-slate-500">
                {isSetupMode
                  ? 'First-time security setup for this firm. Choose your administrator password to unlock and protect this workspace.'
                  : 'Select your company below and enter your username and password.'}
              </p>
            </div>

            {loadingCompanies ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Loading company workspaces...
              </div>
            ) : loadError ? (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3.5 text-xs text-red-700">
                {loadError}
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Step 1: Select Company */}
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-700">
                    Company / Firm
                  </label>
                  <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
                    {companies.map((c) => {
                      const active = selectedCompany?.id === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedTenantId(c.id);
                            setError('');
                            setPassword('');
                            setSetupConfirmPassword('');
                          }}
                          className={`flex w-full items-center justify-between gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                            active
                              ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {c.logoDataUrl ? (
                              <img
                                src={c.logoDataUrl}
                                alt={c.name}
                                className="h-8 w-8 shrink-0 rounded border border-slate-200 bg-white object-contain p-0.5"
                              />
                            ) : (
                              <div
                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded font-display text-xs font-bold ${
                                  active
                                    ? 'bg-blue-700 text-white'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                <Building2 className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-slate-900">
                                {c.name}
                              </div>
                              <div className="truncate font-mono text-[11px] text-slate-500">
                                {c.gstin ? `GSTIN ${c.gstin}` : c.state}
                                {c.needsSetup ? ' · First-Run Setup' : ''}
                              </div>
                            </div>
                          </div>
                          {active && <Check className="h-4 w-4 shrink-0 text-blue-700" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Username */}
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {isSetupMode ? 'Administrator Username' : 'Username or Email'}
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="admin"
                      className="h-9 w-full rounded-md border border-slate-300 pr-3 pl-9 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                {isSetupMode && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Full Name <span className="text-slate-400">(optional)</span>
                      </label>
                      <input
                        type="text"
                        value={setupFullName}
                        onChange={(e) => setSetupFullName(e.target.value)}
                        placeholder="Firm Administrator"
                        className="h-9 w-full rounded-md border border-slate-300 px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Email <span className="text-slate-400">(optional)</span>
                      </label>
                      <input
                        type="email"
                        value={setupEmail}
                        onChange={(e) => setSetupEmail(e.target.value)}
                        placeholder="admin@company.in"
                        className="h-9 w-full rounded-md border border-slate-300 px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {/* Password */}
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {isSetupMode ? 'Create Password (min 6 characters)' : 'Password'}
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={isSetupMode ? 6 : 1}
                      autoComplete={isSetupMode ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={isSetupMode ? 'Choose a strong password' : 'Enter password'}
                      className="h-9 w-full rounded-md border border-slate-300 pr-9 pl-9 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((s) => !s)}
                      className="absolute top-2 right-2.5 rounded p-0.5 text-slate-400 hover:text-slate-600"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {isSetupMode && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Confirm Password
                    </label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={setupConfirmPassword}
                      onChange={(e) => setSetupConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="h-9 w-full rounded-md border border-slate-300 px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !selectedCompany}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-blue-700 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
                >
                  <span>
                    {submitting
                      ? isSetupMode
                        ? 'Setting up workspace...'
                        : 'Signing in...'
                      : isSetupMode
                        ? 'Set Password & Sign In'
                        : 'Sign In'}
                  </span>
                  {!submitting && <ArrowRight className="h-4 w-4" />}
                </button>
              </form>
            )}

            {isAndroidRuntime && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
                    {getRemoteServerUrl() ? (
                      <>
                        <Server className="h-3.5 w-3.5 text-blue-600" />
                        <span>Connected to Server</span>
                      </>
                    ) : (
                      <>
                        <Smartphone className="h-3.5 w-3.5 text-emerald-600" />
                        <span>On-Device Standalone Mode</span>
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowServerPanel((v) => !v)}
                    className="font-medium text-blue-700 hover:underline"
                  >
                    {showServerPanel ? 'Close' : 'Change Mode'}
                  </button>
                </div>

                {showServerPanel && (
                  <div className="mt-3 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                    <p className="text-[11px] leading-relaxed text-slate-600">
                      Leave empty to run 100% locally on your Android phone (offline), or enter your
                      office/cloud N3RAH BOOK server URL to sync live.
                    </p>
                    <input
                      type="url"
                      value={serverUrlInput}
                      onChange={(e) => setServerUrlInput(e.target.value)}
                      placeholder="https://your-server.example.com"
                      className="h-8 w-full rounded border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            setError('');
                            setRemoteServerUrl(serverUrlInput);
                            setShowServerPanel(false);
                            setServerReloadKey((k) => k + 1);
                          } catch (err: unknown) {
                            setError(err instanceof Error ? err.message : 'Invalid URL');
                          }
                        }}
                        className="h-8 rounded bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800"
                      >
                        Apply Server URL
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setServerUrlInput('');
                          setRemoteServerUrl('');
                          setShowServerPanel(false);
                          setServerReloadKey((k) => k + 1);
                        }}
                        className="h-8 rounded border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        Use On-Device Offline
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
