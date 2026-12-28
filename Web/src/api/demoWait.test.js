import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api } from './client';
import { isWaiting, subscribe } from './demoWait';

vi.mock('../lib/demo', () => ({ DEMO_MODE: true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function pending() {
  const { promise, resolve, reject } = Promise.withResolvers();
  fetch.mockReturnValueOnce(promise);
  return {
    result: api.get('/api/vault'),
    finish: () => resolve(new Response('[]')),
    fail: () => reject(new TypeError('offline'))
  };
}

test('a warm response leaves no delayed notice', async () => {
  const request = pending();
  vi.advanceTimersByTime(2999);
  expect(isWaiting()).toBe(false);
  request.finish();
  await expect(request.result).resolves.toEqual([]);
  vi.advanceTimersByTime(3000);
  expect(isWaiting()).toBe(false);
});

test('the notice starts after three seconds and clears on a network failure', async () => {
  const request = pending();
  vi.advanceTimersByTime(2999);
  expect(isWaiting()).toBe(false);
  vi.advanceTimersByTime(1);
  expect(isWaiting()).toBe(true);
  request.fail();
  await expect(request.result).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  expect(isWaiting()).toBe(false);
});

test('overlapping requests share one notice until the last slow response', async () => {
  const changes = [];
  const unsubscribe = subscribe(() => changes.push(isWaiting()));
  try {
    const first = pending();
    const second = pending();
    vi.advanceTimersByTime(3000);
    const quick = pending();
    quick.finish();
    await quick.result;
    first.finish();
    await first.result;
    expect(changes).toEqual([true]);
    second.finish();
    await second.result;
    expect(changes).toEqual([true, false]);
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    unsubscribe();
  }
});
