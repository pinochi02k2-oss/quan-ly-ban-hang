'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

type Step = { kind: 'password' } | { kind: 'mfa'; mfaToken: string } | { kind: 'enroll'; secret: string; otpauthUrl: string };

async function post(path: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Email, mật khẩu hoặc mã shop không đúng.',
  INVALID_MFA_CODE: 'Mã xác thực không đúng.',
  RATE_LIMITED: 'Bạn đã thử quá nhiều lần. Vui lòng đợi rồi thử lại.',
  VALIDATION_FAILED: 'Thông tin chưa hợp lệ.',
};
const message = (data: Record<string, unknown>) => MESSAGES[String(data.code)] ?? 'Không đăng nhập được. Vui lòng thử lại.';

/** Password → (TOTP challenge | TOTP enrollment) → session. Tokens never reach browser JavaScript. */
export function LoginForm() {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function afterAuth(status: number, data: Record<string, unknown>) {
    if (status !== 200) return setError(message(data));
    if (data.status === 'ok') return router.push('/app');
    if (data.status === 'mfa_required') return setStep({ kind: 'mfa', mfaToken: String(data.mfaToken) });
    if (data.status === 'mfa_enrollment_required') {
      const e = await post('/bff/mfa/enroll');
      if (e.status !== 200) return setError(message(e.data));
      return setStep({ kind: 'enroll', secret: String(e.data.secret), otpauthUrl: String(e.data.otpauthUrl) });
    }
    setError(message(data));
  }

  async function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(ev.currentTarget);
    try {
      if (step.kind === 'password') {
        const r = await post('/bff/login', { email: f.get('email'), password: f.get('password'), tenant: f.get('tenant') });
        await afterAuth(r.status, r.data);
      } else if (step.kind === 'mfa') {
        const r = await post('/bff/login/mfa', { mfaToken: step.mfaToken, code: f.get('code') });
        await afterAuth(r.status, r.data);
      } else {
        const r = await post('/bff/mfa/activate', { code: f.get('code') });
        await afterAuth(r.status, r.data);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} data-testid={`login-step-${step.kind}`}>
      {step.kind === 'password' && (
        <>
          <label htmlFor="tenant">Mã shop</label>
          <input id="tenant" name="tenant" required autoComplete="organization" />
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required autoComplete="username" />
          <label htmlFor="password">Mật khẩu</label>
          <input id="password" name="password" type="password" required autoComplete="current-password" />
        </>
      )}
      {step.kind === 'enroll' && (
        <>
          <p>Vai trò của bạn yêu cầu xác thực 2 lớp. Thêm khóa sau vào ứng dụng xác thực (Google Authenticator, Authy…), rồi nhập mã 6 số.</p>
          <code className="secret" data-testid="totp-secret">
            {step.secret}
          </code>
          <a href={step.otpauthUrl}>Mở trong ứng dụng xác thực</a>
        </>
      )}
      {step.kind !== 'password' && (
        <>
          <label htmlFor="code">Mã xác thực 6 số</label>
          <input id="code" name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoComplete="one-time-code" />
        </>
      )}
      <button type="submit" disabled={busy}>
        {step.kind === 'password' ? 'Đăng nhập' : 'Xác nhận'}
      </button>
      {error && (
        <p className="error" role="alert" data-testid="form-error">
          {error}
        </p>
      )}
    </form>
  );
}
