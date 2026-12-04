// Existing synthetic network fixtures intercept global fetch for DNS and feeds.
// Production code must receive the real Gateway binding instead.
export const syntheticEgress = {
  fetch(input: RequestInfo | URL, init?: RequestInit) {
    return globalThis.fetch(input, init);
  },
};
