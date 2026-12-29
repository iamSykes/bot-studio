import { useState, type FormEvent, type InputHTMLAttributes } from 'react';
import type { SessionInfo } from '@studio/shared/state';
import { desktop } from './desktop';
import { api, connect, useStudio } from './store';
import { Button, Code } from './ui';

export const Field = ({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string }) => (
  <label className="block text-[13px] text-soft">{label}<input {...rest} className="mt-1 block h-11 w-full rounded-lg bg-well px-3 text-[16px] text-fg" /></label>
);

/** Covers everything until this device has signed in. The account itself is made once, on the PC. */
export function SignIn() {
  const session = useStudio().session;
  if (!session) return null;
  return (
    <main className="grid h-dvh overflow-auto p-6">
      <div className="drag fixed inset-x-0 top-0 h-13" />
      <div className="m-auto w-[min(100%,320px)]">{session.account ? <Form key="in" session={session} /> : session.local ? <Form key="new" session={session} create />
        : <><h1 className="text-[20px] leading-7">Create your account on the PC first</h1><p className="mt-2 text-soft">Open Bot Studio on the PC and choose a username and password. Then sign in here with the same ones.</p></>}</div>
    </main>
  );
}

function Form({ session, create = false }: { session: SessionInfo; create?: boolean }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (create && password.length < 8) return setError('Use at least 8 characters for the password.');
    if (create && password !== again) return setError('The two passwords are not the same.');
    setBusy(true); setError('');
    try { await api(create ? '/api/account' : '/api/login', { name, password }); void connect(); } catch (x) { setError((x as Error).message); setBusy(false); }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4">
      <div><h1 className="text-[20px] leading-7">{create ? 'Create your account' : 'Sign in to Bot Studio'}</h1>
        {create && <p className="mt-1 text-soft">Your PC, phone and TV will ask for it. It is saved only on this PC.</p>}</div>
      <Field label="Username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      <Field label="Password" name="password" type="password" autoComplete={create ? 'new-password' : 'current-password'} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
      {create && <Field label="Password again" name="again" type="password" autoComplete="new-password" maxLength={200} value={again} onChange={(e) => setAgain(e.target.value)} />}
      {error && <p role="alert" className="text-bad">{error}</p>}
      <Button type="submit" variant="primary" disabled={busy || !name.trim() || !password || (create && !again)} className="h-11 w-full">{create ? 'Create account' : 'Sign in'}</Button>
      {!create && session.file && <details className="text-[13px] text-faint"><summary>Forgot your password?</summary><p className="mt-2">Quit Bot Studio{desktop ? ' from its icon next to the clock' : ''}, delete the file below, and open it again to create a new account. Your projects stay.</p><p className="mt-2 break-all"><Code>{session.file}</Code></p></details>}
    </form>
  );
}
