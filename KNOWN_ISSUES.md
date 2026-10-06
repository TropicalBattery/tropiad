# Known Issues

## Zernio client handler leak in `getZernioClient()`

- **File:** `lib/zernio/client.ts`
- **Cause:** `getZernioClient()` calls `new Zernio()` on every invocation. Each `Zernio` constructor registers its auth and error-handling interceptors on the SDK's single shared HTTP client (a module-level singleton inside `@zernio/node`), so every call adds another pair of handlers.
- **Symptom:** In a long-running server process (warm serverless instance or `next start`), the profile and connect code paths (`lib/zernio/profile.ts`, `lib/zernio/connect.ts`) accumulate interceptors without bound. This is a memory and handler leak, and every request runs through all the accumulated handlers.
- **Current partial mitigation:** `lib/agents/scheduler.ts` (analytics pulls) reuses a single cached `Zernio` instance and does not leak. The other call sites still construct a new client per call.
- **Likely fix:** Memoize a single client in `getZernioClient()` (lazy module-level instance), or otherwise avoid re-registering interceptors when the client is constructed repeatedly.
- **Status:** Open. Out of scope for the Zernio post-analytics work; not fixed.
