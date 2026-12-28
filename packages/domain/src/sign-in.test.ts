import { describe, expect, it } from 'vitest';
import { deviceLabel, guessablePassword, signInEventLabel, signInMethodLabel } from './sign-in';

describe('guessable passwords', () => {
  it.each([
    'kantora123456',
    'Парола2026!!',
    'password1234',
    'aaaaaaaaaaaa',
    '121212121212',
    'мария.иванова1',
    'Ivanova-Maria1',
  ])('refuses %s', (p) => {
    expect(guessablePassword(p, ['Мария Иванова', 'maria.ivanova@example.test'])).toBe(true);
  });
  it.each(['correct horse battery', 'синьо-зелен-чайник', 'kantora x7!mQ2pL', 'Zx9#kLm2$Qw8'])(
    'accepts %s',
    (p) => {
      expect(guessablePassword(p, ['Мария Иванова', 'maria.ivanova@example.test'])).toBe(false);
    },
  );
  it('a short name does not forbid its letters', () => {
    expect(guessablePassword('ana-sinya-chasha-7', ['Ana', 'a@example.test'])).toBe(false);
  });
});

describe('labels', () => {
  it('names the device without keeping the header', () => {
    const win =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';
    expect(deviceLabel(win)).toBe('Chrome на Windows');
    expect(deviceLabel(`${win} Edg/140.0`)).toBe('Edge на Windows');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18 like Mac OS X) Safari/604')).toBe(
      'Safari на iOS',
    );
    expect(deviceLabel('<script>')).toBe('Браузър');
    expect(deviceLabel(null)).toBe('Неизвестно устройство');
  });
  it('events and methods', () => {
    expect(signInEventLabel('sign_in')).toBe('Вход');
    expect(signInMethodLabel('sign_in', 'backup_code')).toBe('с резервен код');
    expect(signInMethodLabel('code_wrong', 'backup_code')).toBe('(резервен)');
    expect(signInMethodLabel('code_wrong', 'totp')).toBe('');
    expect(signInMethodLabel('sign_in', null)).toBe('');
  });
});
