---
'@leed-ai/git-gateway-core': patch
---

`applyDelta` measures a delta's instructions before allocating its result, so a delta whose header
claims a result its instructions do not produce is refused as `invalid_pack` without allocating it.
A pushed pack could otherwise make the gateway allocate an arbitrary amount of memory from a few
bytes of delta header, or fail with a `RangeError` instead of a refusal.
