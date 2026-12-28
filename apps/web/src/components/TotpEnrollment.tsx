'use client';
import QRCode from 'qrcode';
import { Field } from './ui';

export type Enrollment = { qrDataUrl: string; secret: string; backupCodes: string[] };

/** Drawn in the browser: the address holds a secret and goes to nobody else. */
export async function enrollment(uri: string, backupCodes: string[]): Promise<Enrollment> {
  return {
    qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 192 }),
    secret: new URL(uri).searchParams.get('secret') ?? '',
    backupCodes,
  };
}

/** The three steps with an authenticator application: first set-up and a new phone. */
export function TotpEnrollment({ value }: { value: Enrollment }) {
  return (
    <>
      <p className="mb-2 text-sm">1. Сканирайте кода с приложението:</p>
      <img
        src={value.qrDataUrl}
        width={192}
        height={192}
        className="mx-auto mb-2 rounded bg-qr-surface p-2"
        alt="QR код за приложението за удостоверяване"
      />
      <p className="mb-4 text-center text-xs text-fg-muted">
        Или въведете ръчно: <code className="select-all break-all">{value.secret}</code>
      </p>
      <p className="mb-1 text-sm">
        2. Запишете резервните кодове на сигурно място (всеки работи веднъж):
      </p>
      <pre className="mb-4 rounded border border-line bg-surface-sunken p-2 text-xs select-all">
        {value.backupCodes.join('\n')}
      </pre>
      <Field
        label="3. Въведете 6-цифрения код от приложението"
        id="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        autoFocus
      />
    </>
  );
}
