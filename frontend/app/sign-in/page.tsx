'use client';

/**
 * /sign-in - Cognito SRP via Amplify v6.
 *
 * Steps:
 *   signIn     email + password
 *   newPassword  first sign-in after an invite (temporary password)
 *   forgot       request a reset code by email
 *   reset        enter the code and a new password
 */
import {
  confirmResetPassword,
  confirmSignIn,
  resetPassword,
  signIn,
} from 'aws-amplify/auth';
import { ThemeToggle } from '../_ui/ThemeToggle';
import { TracksMark } from '../_ui/TracksMark';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { configureAmplify, isAuthConfigured } from '../_lib/amplify';
import { useAuth } from '../_lib/auth';

type Step = 'signIn' | 'newPassword' | 'forgot' | 'reset';

const PASSWORD_RULES = 'At least 12 characters, with an uppercase letter, a lowercase letter and a number.';

const COPY: Record<Step, { heading: string; intro: string; submit: string; busy: string }> = {
  signIn: {
    heading: 'Sign in',
    intro: 'Tracks is invite only. Use the email your invitation was sent to.',
    submit: 'Sign in',
    busy: 'Signing in\u2026',
  },
  newPassword: {
    heading: 'Choose a password',
    intro: `Your invitation came with a temporary password. Pick your own to finish signing in. ${PASSWORD_RULES}`,
    submit: 'Set password',
    busy: 'Saving\u2026',
  },
  forgot: {
    heading: 'Reset your password',
    intro: "Enter your email and we'll send you a code.",
    submit: 'Send code',
    busy: 'Sending\u2026',
  },
  reset: {
    heading: 'Enter your code',
    intro: `Check your email for the code, then choose a new password. ${PASSWORD_RULES}`,
    submit: 'Reset password',
    busy: 'Resetting\u2026',
  },
};

export default function SignInPage() {
  const router = useRouter();
  const { user, refresh } = useAuth();

  const [step, setStep] = useState<Step>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    configureAmplify();
  }, []);

  useEffect(() => {
    if (user) router.replace('/');
  }, [user, router]);

  function go(next: Step) {
    setStep(next);
    setError(null);
    setNotice(null);
    setNewPassword('');
    setConfirmPassword('');
  }

  async function finishSignIn() {
    await refresh();
    router.replace('/');
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if ((step === 'newPassword' || step === 'reset') && newPassword !== confirmPassword) {
      setError("The passwords don't match.");
      return;
    }

    setSubmitting(true);
    const username = email.trim().toLowerCase();
    try {
      if (step === 'signIn') {
        const res = await signIn({ username, password });
        if (res.isSignedIn) await finishSignIn();
        else if (res.nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED') go('newPassword');
        else setError(`Sign-in needs a step this app doesn't support yet (${res.nextStep.signInStep}).`);
      } else if (step === 'newPassword') {
        const res = await confirmSignIn({ challengeResponse: newPassword });
        if (res.isSignedIn) await finishSignIn();
        else setError(`Sign-in needs a step this app doesn't support yet (${res.nextStep.signInStep}).`);
      } else if (step === 'forgot') {
        await resetPassword({ username });
        go('reset');
        setNotice(`If ${username} has a Tracks account, a code is on its way.`);
      } else {
        await confirmResetPassword({ username, confirmationCode: code.trim(), newPassword });
        go('signIn');
        setPassword('');
        setNotice('Password reset. Sign in with your new password.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  const copy = COPY[step];

  return (
    <main className="tracks-auth">
      <div className="tracks-auth-card">
        <div className="tracks-auth-top">
          <div className="tracks-brand">
            <TracksMark size={28} />
            <span>Tracks</span>
          </div>
          <ThemeToggle />
        </div>
        <h1>{copy.heading}</h1>
        <p className="tracks-dim">{copy.intro}</p>

        {!isAuthConfigured() && (
          <p className="tracks-error" role="alert">
            Sign-in isn't configured for this build (missing Cognito settings).
          </p>
        )}

        <form className="tracks-form" onSubmit={onSubmit}>
          {(step === 'signIn' || step === 'forgot' || step === 'reset') && (
            <label className="tracks-field">
              <span>Email</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                readOnly={step === 'reset'}
              />
            </label>
          )}
          {step === 'signIn' && (
            <label className="tracks-field">
              <span>Password</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          {step === 'reset' && (
            <label className="tracks-field">
              <span>Code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          )}
          {(step === 'newPassword' || step === 'reset') && (
            <>
              <label className="tracks-field">
                <span>New password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </label>
              <label className="tracks-field">
                <span>Confirm new password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </label>
            </>
          )}

          {error && (
            <p className="tracks-error" role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className="tracks-notice" role="status">
              {notice}
            </p>
          )}

          <button type="submit" className="tracks-button" disabled={submitting || !isAuthConfigured()}>
            {submitting ? copy.busy : copy.submit}
          </button>
        </form>

        {step === 'signIn' && (
          <button type="button" className="tracks-link" onClick={() => go('forgot')}>
            Forgot your password?
          </button>
        )}
        {(step === 'forgot' || step === 'reset') && (
          <button type="button" className="tracks-link" onClick={() => go('signIn')}>
            Back to sign in
          </button>
        )}
      </div>
    </main>
  );
}
