import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, FolderLock, FolderOpen, KeyRound, ListChecks, Lock, Mail, MessagesSquare, ShieldCheck } from "lucide-react";
import { api, ApiError, IS_DESKTOP, setDesktopTokens } from "../lib/api";
import { useAuth } from "../store/AuthContext";
import { Button, Field, Input, toast } from "../components/ui";
import { errMessage } from "../lib/utils";

const loginSchema = z.object({ email: z.string().email("Enter a valid email"), password: z.string().min(1, "Password is required") });
type LoginForm = z.infer<typeof loginSchema>;

declare global { interface Window { google?: any } }

function GoogleButton({ onToken }: { onToken: (t: string) => Promise<void> }) {
  const ref = useRef<HTMLDivElement>(null);
  const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string) || "";
  const [failed, setFailed] = useState("");
  useEffect(() => {
    if (!clientId) return;
    const render = () => {
      if (!window.google?.accounts?.id || !ref.current) return;
      window.google.accounts.id.initialize({ client_id: clientId, callback: (r: any) => void onToken(r.credential).catch((e) => setFailed(errMessage(e))) });
      window.google.accounts.id.renderButton(ref.current, { theme: "outline", size: "large", width: 320 });
    };
    if (window.google) render();
    else {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.onload = render;
      document.head.appendChild(s);
    }
  }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!clientId) return null;
  return (
    <div className="mt-4">
      <div className="my-4 flex items-center gap-3 text-xs text-ink-400"><span className="h-px flex-1 bg-ink-200" />or<span className="h-px flex-1 bg-ink-200" /></div>
      <div ref={ref} className="flex justify-center" />
      {failed && <p className="mt-2 text-center text-sm text-red-600">{failed}</p>}
    </div>
  );
}

export default function LoginPage() {
  const { login, loginWithGoogleToken } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState("");
  const branding = useQuery({ queryKey: ["public-settings"], queryFn: () => api.get<{ companyName: string; logoUrl: string; googleEnabled?: boolean }>("/api/settings/public") });
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<LoginForm>({ resolver: zodResolver(loginSchema) });

  const onSubmit = async (vals: LoginForm) => {
    setServerError("");
    try {
      await login(vals.email.trim().toLowerCase(), vals.password);
      navigate("/", { replace: true });
    } catch (e) {
      setServerError(errMessage(e));
    }
  };

  return (
    <div className="flex min-h-screen">
      <div className="relative hidden w-[44%] flex-col justify-between overflow-hidden bg-ink-950 p-10 text-white lg:flex">
        <div>
          <div className="flex items-center gap-3">
            {branding.data?.logoUrl ? <img src={branding.data.logoUrl} alt="" className="h-10 w-10 rounded-xl object-contain" /> : <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 font-bold">CW</div>}
            <div>
              <p className="font-semibold">{branding.data?.companyName ?? "Company Workspace"}</p>
              <p className="text-xs text-ink-400">Internal workspace</p>
            </div>
          </div>
          <h2 className="mt-16 max-w-md text-3xl font-semibold leading-snug">One secure place for your team's work, messages and company files.</h2>
          <div className="mt-10 space-y-5 text-sm text-ink-300">
            <Feature icon={<MessagesSquare className="h-5 w-5" />} title="Team communication" text="Direct messages, groups and channels — in real time." />
            <Feature icon={<ListChecks className="h-5 w-5" />} title="Tasks & projects" text="Assigned work, deadlines and progress your whole team can see." />
            <Feature icon={<FolderLock className="h-5 w-5" />} title="Company-owned files" text="Documents stay under company control — even when people leave." />
            <Feature icon={<ShieldCheck className="h-5 w-5" />} title="Roles & permissions" text="Admins control exactly who can access what." />
          </div>
        </div>
        <p className="text-xs text-ink-500">Authorized employees only. Access is logged.</p>
      </div>

      <div className="flex flex-1 items-center justify-center bg-white px-4 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white">CW</div>
              <p className="font-semibold text-ink-950">{branding.data?.companyName ?? "Company Workspace"}</p>
            </div>
          </div>
          <h1 className="text-2xl font-semibold text-ink-950">Sign in</h1>
          <p className="mb-6 mt-1 text-sm text-ink-500">Use your company email and password.</p>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <Field label="Email" error={errors.email?.message}>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                <Input type="email" autoComplete="email" placeholder="you@company.com" className="pl-9" {...register("email")} />
              </div>
            </Field>
            <Field label="Password" error={errors.password?.message}>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
                <Input type="password" autoComplete="current-password" placeholder="••••••••" className="pl-9" {...register("password")} />
              </div>
            </Field>
            {serverError && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{serverError}</div>}
            <div className="flex items-center justify-between">
              <Link to="/verify-email" className="text-[13px] font-medium text-brand-700 hover:underline">Resend confirmation email</Link>
              <Link to="/forgot-password" className="text-[13px] font-medium text-brand-700 hover:underline">Forgot password?</Link>
            </div>
            <Button type="submit" loading={isSubmitting} className="w-full" size="md">Sign in <ArrowRight className="h-4 w-4" /></Button>
          </form>

          {branding.data?.googleEnabled && (
            <GoogleButton onToken={async (t) => { await loginWithGoogleToken(t); navigate("/", { replace: true }); }} />
          )}

          <p className="mt-8 text-center text-[13px] text-ink-400">
            New to the company? Ask an administrator to invite you.
          </p>
        </div>
      </div>
    </div>
  );
}

function Feature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="flex gap-3.5">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white">{icon}</span>
      <div>
        <p className="font-medium text-white">{title}</p>
        <p className="mt-0.5 text-ink-400">{text}</p>
      </div>
    </div>
  );
}

const forgotSchema = z.object({ email: z.string().email("Enter a valid email") });
export function ForgotPasswordPage() {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof forgotSchema>>({ resolver: zodResolver(forgotSchema) });
  const [sent, setSent] = useState<{ message: string; devResetToken?: string } | null>(null);
  const [error, setError] = useState("");
  const onSubmit = async (vals: z.infer<typeof forgotSchema>) => {
    setError("");
    try {
      const data = await api.post<{ message: string; devResetToken?: string }>("/api/auth/forgot-password", vals);
      setSent(data);
    } catch (e) { setError(errMessage(e)); }
  };
  return (
    <AuthShell title="Reset your password" subtitle="We'll email you a secure reset link.">
      {sent ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{sent.message}</div>
          {sent.devResetToken && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <p className="font-semibold">Development mode (no email configured)</p>
              <p className="mt-1">Use this reset link locally:</p>
              <Link className="mt-1 block break-all font-medium underline" to={`/reset-password?token=${sent.devResetToken}`}>
                {`/reset-password?token=${sent.devResetToken}`}
              </Link>
            </div>
          )}
          <Link to="/login" className="block text-center text-sm font-medium text-brand-700 hover:underline">Back to sign in</Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="Company email" error={errors.email?.message}>
            <div className="relative"><Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" /><Input type="email" placeholder="you@company.com" className="pl-9" {...register("email")} /></div>
          </Field>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" loading={isSubmitting} className="w-full">Send reset link</Button>
          <Link to="/login" className="block text-center text-sm text-ink-500 hover:text-ink-800">Back to sign in</Link>
        </form>
      )}
    </AuthShell>
  );
}

const resetSchema = z.object({ password: z.string().min(8, "At least 8 characters"), confirm: z.string() }).refine((v) => v.password === v.confirm, { message: "Passwords do not match", path: ["confirm"] });
export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof resetSchema>>({ resolver: zodResolver(resetSchema) });
  const [error, setError] = useState("");
  const onSubmit = async (vals: z.infer<typeof resetSchema>) => {
    setError("");
    try {
      await api.post("/api/auth/reset-password", { token, password: vals.password });
      toast("Password updated. Sign in with your new password.");
      navigate("/login", { replace: true });
    } catch (e) { setError(e instanceof ApiError ? e.message : errMessage(e)); }
  };
  return (
    <AuthShell title="Set a new password" subtitle="Choose a strong password you don't use elsewhere.">
      {!token ? (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">This reset link is missing its token. Request a new one from the <Link className="underline" to="/forgot-password">forgot password</Link> page.</p>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="New password" error={errors.password?.message}><Input type="password" autoComplete="new-password" {...register("password")} /></Field>
          <Field label="Confirm new password" error={errors.confirm?.message}><Input type="password" autoComplete="new-password" {...register("confirm")} /></Field>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" loading={isSubmitting} className="w-full"><KeyRound className="h-4 w-4" />Update password</Button>
        </form>
      )}
    </AuthShell>
  );
}

const acceptSchema = z.object({
  fullName: z.string().max(120).optional(),
  password: z.string().min(8, "At least 8 characters"),
  confirm: z.string(),
}).refine((v) => v.password === v.confirm, { message: "Passwords do not match", path: ["confirm"] });
export function AcceptInvitePage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof acceptSchema>>({ resolver: zodResolver(acceptSchema) });
  const [error, setError] = useState("");
  const onSubmit = async (vals: z.infer<typeof acceptSchema>) => {
    setError("");
    try {
      const data = await api.post<{ user: any; accessToken?: string; refreshToken?: string }>("/api/auth/accept-invite", { token, password: vals.password, fullName: vals.fullName || undefined });
      if (IS_DESKTOP) setDesktopTokens(data.accessToken ?? null, data.refreshToken ?? null);
      setUser(data.user);
      toast("Welcome aboard — your account is active.");
      navigate("/", { replace: true });
    } catch (e) { setError(errMessage(e)); }
  };
  return (
    <AuthShell title="Accept your invitation" subtitle="Set your name and a password to activate your company account.">
      {!token ? (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">This invitation link is missing its token. Ask your administrator to resend the invitation.</p>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="Full name" error={errors.fullName?.message} hint="Leave blank if already set by your admin"><Input placeholder="Your full name" {...register("fullName")} /></Field>
          <Field label="Create password" error={errors.password?.message}><Input type="password" autoComplete="new-password" {...register("password")} /></Field>
          <Field label="Confirm password" error={errors.confirm?.message}><Input type="password" autoComplete="new-password" {...register("confirm")} /></Field>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" loading={isSubmitting} className="w-full">Activate account <ArrowRight className="h-4 w-4" /></Button>
        </form>
      )}
    </AuthShell>
  );
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const [state, setState] = useState<"idle" | "verifying" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const [resendEmail, setResendEmail] = useState("");
  const [resendMsg, setResendMsg] = useState("");

  const verify = async () => {
    setState("verifying"); setError("");
    try {
      await api.post("/api/auth/verify-email", { token });
      setState("done");
    } catch (e) {
      setState("error"); setError(errMessage(e));
    }
  };

  const resend = async (e: React.FormEvent) => {
    e.preventDefault();
    setResendMsg("");
    try {
      const d = await api.post<{ message: string; devVerificationToken?: string }>("/api/auth/resend-verification", { email: resendEmail.trim() });
      setResendMsg(d.devVerificationToken ? `Dev mode link: /verify-email?token=${d.devVerificationToken}` : d.message);
    } catch (err) { setResendMsg(errMessage(err)); }
  };

  return (
    <AuthShell title="Confirm your email" subtitle={token ? "Activate your company account by confirming this email address." : "Enter your email and we'll send you a confirmation link."}>
      {token && state !== "done" && (
        <div className="mb-5">
          {state === "error" && <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
          <Button className="w-full" loading={state === "verifying"} disabled={state === "verifying"} onClick={() => void verify()}>
            <ShieldCheck className="h-4 w-4" />Confirm email & activate account
          </Button>
        </div>
      )}
      {state === "done" && (
        <div className="mb-5 space-y-3 text-center">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            ✅ Email confirmed — your account is active. A welcome email is on its way (if mail is configured).
          </div>
          <Button className="w-full" onClick={() => navigate("/login", { replace: true })}>Continue to sign in</Button>
        </div>
      )}
      <form onSubmit={resend} className="space-y-3 border-t border-ink-100 pt-4" noValidate>
        <p className="text-[13px] text-ink-500">Didn't get the email, or did the link expire? Request a new confirmation link:</p>
        <div className="flex gap-2">
          <Input type="email" required placeholder="you@company.com" value={resendEmail} onChange={(e) => setResendEmail(e.target.value)} />
          <Button type="submit" variant="secondary">Resend</Button>
        </div>
        {resendMsg && <p className="break-all text-[13px] text-ink-600">{resendMsg}</p>}
      </form>
    </AuthShell>
  );
}

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  const branding = useQuery({ queryKey: ["public-settings"], queryFn: () => api.get<{ companyName: string }>("/api/settings/public") });
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-950 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2.5 text-white">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold">CW</div>
          <span className="font-semibold">{branding.data?.companyName ?? "Company Workspace"}</span>
          <FolderOpen className="hidden" />
        </div>
        <div className="card p-6 sm:p-8">
          <h1 className="text-xl font-semibold text-ink-950">{title}</h1>
          <p className="mb-6 mt-1 text-sm text-ink-500">{subtitle}</p>
          {children}
        </div>
      </div>
    </div>
  );
}
