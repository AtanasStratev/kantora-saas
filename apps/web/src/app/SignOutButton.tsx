'use client';
import { authClient } from '@/lib/auth-client';

export async function signOutFully(): Promise<void> {
  await authClient.signOut();
  // A full load: nothing of the office stays in the memory of the page.
  window.location.assign('/login');
}

export function SignOutButton() {
  return (
    <button
      type="button"
      className="w-full rounded border border-line-strong px-3 py-1.5"
      onClick={() => void signOutFully()}
    >
      Изход
    </button>
  );
}
