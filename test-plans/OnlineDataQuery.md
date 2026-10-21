# OnlineDataQuery test plan

**Source:** [`tests/OnlineDataQuery.spec.ts`](../tests/OnlineDataQuery.spec.ts) · **Cases:** 4

Query failure/retry, catalog overlay rendering, the search radius a query sends, and filtering, sorting and selecting an online catalog.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the existing fixture and helper calls named by the source test.
- Check the requested widget/dialog state, data or store values, and the effect in the image viewer and applicable profiler. Treat a visible canvas alone as insufficient for a numerical result.
- For viewer or profile changes, compare a stable PNG with a reviewed baseline; inspect overlay text and numeric readouts as well.
- For rejected input or a failed operation, verify no unwanted image is created and the user can recover. Exercise every button relevant to the scenario.
- Referenced FITS fixtures: `catalog-image.fits`.
- Current source contains no named PNG baseline check; the table below describes intended outcomes and does not claim any test has passed.

## Cases

| Test (source line)                                                                                                              | Action                                                                                                                            | Expected result                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [online catalog query recovers from a failed mirror and plots sources](../tests/OnlineDataQuery.spec.ts#L4)                     | Load the catalog image and issue a SIMBAD TAP query with first response injected as HTTP 503 and second as a two-row JSON result. | Failure leaves query retryable and creates no catalog; retry closes dialog, shows two rows and a nonempty overlay beside viewer/profile.                                                                                         |
| [search radius sends the same SIMBAD circle before and after switching to a larger unit](../tests/OnlineDataQuery.spec.ts#L175) | Enter 363.069 arcsec and query, then reopen the dialog, switch the unit to deg and query again.                                   | The field shows 0.100853 (dividing by 3600, not 0.100852 from multiplying by 1/3600), and both queries' circles use 0.100853. Mirror checks are not counted.                                                                     |
| [filters, sorts, selects and resets an online catalog in memory](../tests/OnlineDataQuery.spec.ts)                              | Query four SIMBAD rows A–D, filter ra >=179.998, sort by ra, click the first row, plot, sort the other way, then reset.           | The table shows A B C as the top 3 of 4 entries, then B C A; clicking B selects the first table row, which maps to the second query row; the overlay draws the 3 filtered sources; then A C B; reset shows all 4 in query order. |
| [draws only the online sources a filter keeps when they are not adjacent rows](../tests/OnlineDataQuery.spec.ts)                | Query four SIMBAD rows A–D, filter ra >=180 so A and C remain with B between them dropped, plot, then select C in the table.      | The table shows the top 2 of 4 entries; the overlay draws exactly A and C at their independently projected positions; selecting C centres the viewer on C.                                                                       |

## Run

```sh
npm test -- --project=test-group2 tests/OnlineDataQuery.spec.ts
```

## Exact overlay checks

Independently project both returned sky coordinates using the fixture's SIN WCS and compare the catalog GPU position buffers. Require the expected teal RGB (0, 163, 150), not merely an arbitrary non-transparent pixel. Attach the rendered viewer PNG.
