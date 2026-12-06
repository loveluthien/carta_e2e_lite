# Scripting test plan

**Source:** [`tests/Scripting.spec.ts`](../tests/Scripting.spec.ts) · **Cases:** 1

Send `fetchParameter` through the backend HTTP scripting endpoint in a live browser session. Select `samples` from a map containing a numeric profile and a callable entry named `toJSON`. The JSON response should contain the profile as an array and reflect one read of its getter.
