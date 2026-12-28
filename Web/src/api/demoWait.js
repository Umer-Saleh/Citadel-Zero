// Count only requests that have crossed the threshold. A quick response
// from a second request must not clear the first one's notice.
let waiting = 0;
const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isWaiting() {
  return waiting > 0;
}

export async function demoFetch(url, options) {
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    waiting++;
    if (waiting === 1) listeners.forEach(notify => notify());
  }, 3000);

  try {
    return await fetch(url, options);
  } finally {
    clearTimeout(timer);
    if (slow) {
      waiting--;
      if (waiting === 0) listeners.forEach(notify => notify());
    }
  }
}
