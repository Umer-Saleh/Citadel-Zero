import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { provisionDemoVault } from './provisionDemo';
import { DEMO_FIXTURES } from './demoFixtures';

const write = vi.fn();
beforeEach(() => {
  write.mockClear();
  vi.stubGlobal('sessionStorage', { setItem: write });
  vi.stubGlobal('localStorage', { setItem: write });
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(write).not.toHaveBeenCalled();
});

test('provisioning needs no browser storage and returns no credentials', async () => {
  vi.stubGlobal('sessionStorage', undefined);
  vi.stubGlobal('localStorage', undefined);
  const noop = async () => {};
  await expect(provisionDemoVault({ signup: noop, login: noop, addItem: noop })).resolves.toBeUndefined();
});

describe('provisioning', () => {
  test('runs signup, login, then every fixture in order', async () => {
    const calls = [];
    const signup = vi.fn(async () => { calls.push('signup'); return { recoveryKey: 'K' }; });
    const login = vi.fn(async () => { calls.push('login'); });
    const addItem = vi.fn(async (d) => { calls.push('item:' + d.site); });

    await provisionDemoVault({ signup, login, addItem });

    expect(calls[0]).toBe('signup');
    expect(calls[1]).toBe('login');
    expect(calls.slice(2)).toEqual(DEMO_FIXTURES.map(f => 'item:' + f.site));
    expect(addItem).toHaveBeenCalledTimes(5);
    // signup and login must receive the SAME credentials.
    //
    // Compared positionally rather than as whole argument lists,
    // because login now takes two further arguments that signup does
    // not — the totpCode slot and the KDF material. The original
    // whole-list equality is preserved as the two explicit checks
    // below plus the argument assertions that follow it.
    expect(login.mock.calls[0][0]).toBe(signup.mock.calls[0][0]);   // email
    expect(login.mock.calls[0][1]).toBe(signup.mock.calls[0][1]);   // password
    expect(signup.mock.calls[0]).toHaveLength(2);
    expect(login.mock.calls[0][0]).toMatch(/^demo-[0-9a-f]{20}@demo\.invalid$/);
    expect(login.mock.calls[0][1]).toHaveLength(32);
  });

  test('login is never given a TOTP code — a new account cannot have 2FA', async () => {
    const login = vi.fn(async () => {});
    await provisionDemoVault({
      signup: async () => ({ recoveryKey: 'K' }), login, addItem: async () => {}
    });

    expect(login.mock.calls[0][2]).toBeUndefined();
  });

  test('the KDF material from signup is threaded into login', async () => {
    // Opaque on purpose. provisionDemoVault must forward whatever
    // signup returned without inspecting or reconstructing it — the
    // brand that makes login accept it is a Symbol this file cannot
    // see, so anything but a straight hand-off would fail in the app.
    const kdfMaterial = { marker: 'from-signup' };
    const signup = vi.fn(async () => ({ recoveryKey: 'K', kdfMaterial }));
    const login = vi.fn(async () => {});

    await provisionDemoVault({ signup, login, addItem: async () => {} });

    // Identity, not equality: the same object, unmodified.
    expect(login.mock.calls[0][3]).toBe(kdfMaterial);
    expect(login).toHaveBeenCalledTimes(1);
  });

  test('a signup that returns no material still provisions, without it', async () => {
    // The skip is an optimisation. Losing it must cost an extra
    // request, never the vault.
    const login = vi.fn(async () => {});
    const addItem = vi.fn(async () => {});

    await provisionDemoVault({
      signup: async () => undefined, login, addItem
    });

    expect(login.mock.calls[0][3]).toBeUndefined();
    expect(addItem).toHaveBeenCalledTimes(5);
    expect(login.mock.calls[0][0]).toMatch(/@demo\.invalid$/);
  });

  test('identities are unique and unbiased in shape', async () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const signup = vi.fn();
      await provisionDemoVault({ signup, login: async()=>{}, addItem: async()=>{} });
      const [email, password] = signup.mock.calls[0];
      expect(email).toMatch(/^demo-[0-9a-f]{20}@demo\.invalid$/);
      expect(password).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789+-]{32}$/);
      seen.add(email);
    }
    expect(seen.size).toBe(40);
  });

  test('credentials are NOT stored when provisioning fails', async () => {
    const signup = async () => { throw new Error('boom'); };
    await expect(provisionDemoVault({ signup, login: async()=>{}, addItem: async()=>{} })).rejects.toThrow();
  });

  test('credentials are NOT stored when an item write fails', async () => {
    let n = 0;
    const addItem = async () => { if (++n === 3) throw new Error('nope'); };
    await expect(provisionDemoVault({ signup: async()=>{}, login: async()=>{}, addItem })).rejects.toThrow();
  });
});
