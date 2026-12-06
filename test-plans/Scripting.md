# Scripting test plan

**Source:** [`tests/Scripting.spec.ts`](../tests/Scripting.spec.ts) · **Cases:** 3

Send `fetchParameter` through the backend HTTP scripting endpoint in a live browser session. Use a map containing a numeric profile and an entry named `toJSON` with callable samples.

| Return path                           | Expected response                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `samples`                             | The profile is an array and reflects one read of its getter.                                                             |
| `samples[`                            | The request reports the missing literal key.                                                                             |
| `{ "id": "id", "toJSON": "samples" }` | Each entry retains its ID, the profile retains its numeric samples under `toJSON`, and the callable samples are omitted. |
