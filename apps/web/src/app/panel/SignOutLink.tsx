'use client';
import { signOutFully } from '../SignOutButton';

export function SignOutLink() {
  return (
    <button type="button" onClick={() => void signOutFully()} className="underline">
      Изход
    </button>
  );
}
