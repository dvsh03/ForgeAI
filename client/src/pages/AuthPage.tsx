import React, { useState } from 'react';
import {
  Building2,
  Lock,
  Mail,
  User,
  ArrowRight,
  ShieldCheck,
  Eye,
  EyeOff,
  KeyRound,
  ArrowLeft,
  CheckCircle2,
} from 'lucide-react';
import { getApiUrl } from '../lib/api';

interface AuthPageProps {
  onAuthSuccess: (user: { name: string; email: string }) => void;
}

type AuthMode = 'login' | 'register' | 'forgot';
type ResetStep = 'request' | 'confirm';

async function postAuthJson<T>(
  endpoint: string,
  payload: Record<string, unknown>,
  onSlowRequest: (slow: boolean) => void,
): Promise<{ status: number; data: T & { error?: string } }> {
  const timer = window.setTimeout(() => onSlowRequest(true), 3000);
  try {
    const res = await fetch(getApiUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const rawText = await res.text();
    let parsed: (T & { error?: string }) | null = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText) as T & { error?: string };
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const fallbackMsg =
        res.status >= 502 && res.status <= 504
          ? 'Backend server is starting up. Please try again in a few seconds.'
          : `Request failed with status ${res.status}`;
      const error = new Error(parsed?.error || fallbackMsg) as Error & { status?: number };
      error.status = res.status;
      throw error;
    }

    if (!parsed) {
      throw new Error('Unexpected response from authentication server.');
    }

    return { status: res.status, data: parsed };
  } finally {
    window.clearTimeout(timer);
    onSlowRequest(false);
  }
}

export default function AuthPage({ onAuthSuccess }: AuthPageProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [resetStep, setResetStep] = useState<ResetStep>('request');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [issuedPreviewCode, setIssuedPreviewCode] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [wakingServer, setWakingServer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  const clearAlerts = () => {
    setError(null);
    setErrorStatus(null);
    setInfoBanner(null);
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    clearAlerts();
    setShowPassword(false);
    setShowConfirmPassword(false);
    if (nextMode === 'forgot') {
      setResetStep('request');
      setResetToken('');
      setIssuedPreviewCode(null);
      setPassword('');
      setConfirmPassword('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearAlerts();
    setLoading(true);

    try {
      if (mode === 'forgot') {
        const cleanEmail = email.trim();
        if (resetStep === 'request') {
          const { data } = await postAuthJson<{
            message: string;
            delivery?: 'email' | 'webhook' | 'in_app';
            resetToken?: string;
            expiresInMinutes?: number;
          }>('/api/auth/forgot-password', { email: cleanEmail }, setWakingServer);

          if (data.delivery === 'in_app' && data.resetToken) {
            setIssuedPreviewCode(data.resetToken);
            setResetToken(data.resetToken);
            setInfoBanner(
              `No email server is configured yet — use the verification code below (valid for ${
                data.expiresInMinutes ?? 15
              } min) to set a new password.`,
            );
          } else {
            setIssuedPreviewCode(null);
            setInfoBanner(
              data.message ||
                'If an account exists for that email, a verification code has been sent.',
            );
          }
          setPassword('');
          setConfirmPassword('');
          setResetStep('confirm');
          return;
        }

        if (password.length < 8) {
          throw new Error('New password must be at least 8 characters long.');
        }
        if (password !== confirmPassword) {
          throw new Error('Passwords do not match.');
        }

        const { data } = await postAuthJson<{
          token: string;
          user: { name: string; email: string };
        }>(
          '/api/auth/reset-password',
          {
            email: cleanEmail,
            token: resetToken.trim(),
            newPassword: password,
          },
          setWakingServer,
        );

        localStorage.setItem('token', data.token);
        localStorage.setItem('user', JSON.stringify(data.user));
        onAuthSuccess(data.user);
        return;
      }

      if (mode === 'register') {
        if (!name.trim()) {
          throw new Error('Please enter your full name.');
        }
        if (password.length < 8) {
          throw new Error('Password must be at least 8 characters long.');
        }
        if (password !== confirmPassword) {
          throw new Error('Passwords do not match.');
        }
      }

      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const payload =
        mode === 'login'
          ? { email: email.trim(), password }
          : { name: name.trim(), email: email.trim(), password };

      const { data } = await postAuthJson<{
        token: string;
        user: { name: string; email: string };
      }>(endpoint, payload, setWakingServer);

      localStorage.setItem('token', data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
      onAuthSuccess(data.user);
    } catch (err: unknown) {
      const typedErr = err as Error & { status?: number };
      setError(typedErr.message || 'Authentication failed');
      setErrorStatus(typedErr.status ?? null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen w-screen items-center justify-center bg-zinc-950 p-4 text-zinc-100">
      {/* Background ambient glow */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-violet-900/20 via-zinc-950 to-zinc-950" />

      <div className="relative w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 shadow-2xl backdrop-blur-xl">
        {/* Brand Header */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-violet-500/30 bg-violet-600/20 text-violet-400">
            <Building2 className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-100">
            ForgeAI Control Plane
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Autonomous AI Workforce Management & Governance
          </p>
        </div>

        {/* Mode Switcher or Forgot Password Header */}
        {mode !== 'forgot' ? (
          <div className="mb-6 flex rounded-lg border border-zinc-800 bg-zinc-950 p-1">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
                mode === 'login'
                  ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${
                mode === 'register'
                  ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              Create Account
            </button>
          </div>
        ) : (
          <div className="mb-5 flex items-center justify-between border-b border-zinc-800 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Reset Password</h2>
              <p className="text-[11px] text-zinc-400">
                {resetStep === 'request'
                  ? 'Enter your account email to generate a reset code'
                  : 'Enter your verification code and new password'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => switchMode('login')}
              className="flex items-center gap-1 text-xs font-medium text-violet-400 hover:text-violet-300"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Sign In
            </button>
          </div>
        )}

        {/* Info Banner */}
        {infoBanner && (
          <div className="mb-4 rounded-lg border border-emerald-900/60 bg-emerald-950/30 p-3 text-xs text-emerald-300">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div className="space-y-2">
                <p>{infoBanner}</p>
                {issuedPreviewCode && (
                  <div className="rounded border border-emerald-800/70 bg-zinc-950/80 px-2.5 py-1.5 font-mono text-[11px] text-emerald-200 select-all">
                    {issuedPreviewCode}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Cold-start notice */}
        {wakingServer && loading && (
          <div className="mb-4 rounded-lg border border-amber-900/60 bg-amber-950/30 p-3 text-xs text-amber-300">
            Waking up backend server (free tier cold start). Please hold on...
          </div>
        )}

        {/* Error message with contextual recovery actions */}
        {error && (
          <div className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 p-3 text-xs text-red-300">
            <p>{error}</p>
            {mode === 'register' && errorStatus === 409 && (
              <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-medium text-violet-300 underline hover:text-violet-200"
                >
                  Sign in with this email
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="font-medium text-violet-300 underline hover:text-violet-200"
                >
                  Forgot password?
                </button>
              </div>
            )}
            {mode === 'login' && errorStatus === 401 && (
              <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="font-medium text-violet-300 underline hover:text-violet-200"
                >
                  Forgot password? Reset it now
                </button>
              </div>
            )}
          </div>
        )}

        {/* Auth Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label className="block text-xs font-medium text-zinc-300">Full Name</label>
              <div className="relative mt-1">
                <User className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
                <input
                  type="text"
                  required
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Sahil Kumar"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-3 text-xs text-zinc-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-zinc-300">Email Address</label>
            <div className="relative mt-1">
              <Mail className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@acme.ai"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-3 text-xs text-zinc-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
              />
            </div>
          </div>

          {mode === 'forgot' && resetStep === 'confirm' && (
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-zinc-300">
                  Verification Code
                </label>
                <button
                  type="button"
                  onClick={() => {
                    clearAlerts();
                    setResetStep('request');
                  }}
                  className="text-[11px] font-medium text-violet-400 hover:text-violet-300"
                >
                  Request new code
                </button>
              </div>
              <div className="relative mt-1">
                <KeyRound className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
                <input
                  type="text"
                  required
                  autoComplete="one-time-code"
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  placeholder="Paste reset verification code"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-3 font-mono text-xs text-zinc-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          {(mode === 'login' ||
            mode === 'register' ||
            (mode === 'forgot' && resetStep === 'confirm')) && (
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-zinc-300">
                  {mode === 'forgot' ? 'New Password' : 'Password'}
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="text-[11px] font-medium text-violet-400 hover:text-violet-300"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative mt-1">
                <Lock className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="•••••••• (min 8 chars)"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-9 text-xs text-zinc-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-300"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          )}

          {(mode === 'register' || (mode === 'forgot' && resetStep === 'confirm')) && (
            <div>
              <label className="block text-xs font-medium text-zinc-300">
                {mode === 'forgot' ? 'Confirm New Password' : 'Confirm Password'}
              </label>
              <div className="relative mt-1">
                <Lock className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
                <input
                  type={showConfirmPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-9 text-xs text-zinc-200 placeholder-zinc-600 focus:border-violet-500 focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-300"
                >
                  {showConfirmPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-violet-600/20 transition-all hover:bg-violet-500 disabled:opacity-50"
          >
            <span>
              {loading
                ? 'Authenticating...'
                : mode === 'login'
                  ? 'Access Control Plane'
                  : mode === 'register'
                    ? 'Initialize Operator Account'
                    : resetStep === 'request'
                      ? 'Send Reset Code'
                      : 'Reset Password & Sign In'}
            </span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        {/* Footer security badges */}
        <div className="mt-6 flex items-center justify-center gap-4 text-[11px] text-zinc-500">
          <span className="flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            JWT Bearer Protected
          </span>
          <span>•</span>
          <span className="flex items-center gap-1">
            <Lock className="h-3.5 w-3.5 text-violet-400" />
            AES-256 Vault
          </span>
        </div>
      </div>
    </div>
  );
}
