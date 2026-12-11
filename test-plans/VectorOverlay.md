# VectorOverlay test plan

**Source:** [`tests/VectorOverlay.spec.ts`](../tests/VectorOverlay.spec.ts) · **Cases:** 3

Vector configuration, rendering, invalid sources and clearing.

## Setup and checks

- Run each Playwright case in a fresh page against the configured CARTA server. Use the existing fixture and helper calls named by the source test.
- Check the requested widget/dialog state, data or store values, and the effect in the image viewer and applicable profiler. Treat a visible canvas alone as insufficient for a numerical result.
- For viewer or profile changes, compare a stable PNG with a reviewed baseline; inspect overlay text and numeric readouts as well.
- For rejected input or a failed operation, verify no unwanted image is created and the user can recover. Exercise every button relevant to the scenario.
- Referenced FITS fixtures: `iquv.fits`.
- Named Chromium PNG baselines cover the white vector canvas, threshold-rejected empty canvas, and mapped-color canvas. Canvas pixel checks verify visibility and exact white RGB values, while store checks verify generated vertices and applied settings. The edge case sums the alpha of the vector canvas: an antialiased rectangle adds up to its set area, so the expected value comes from the set width and length, not from CARTA.
- The edge case also sets line color opacity to 50% and 0%, then restores a color without an alpha value through the workspace config. The canvas alpha sums to half the set line area within 2% at 50% and has no visible pixels at 0%. Omitting alpha restores the opaque line rendering.

## Cases

| Test                                                                                                | Action                                                                                                                                                                                       | Expected result                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [configures every dialog control and renders the output canvas](../tests/VectorOverlay.spec.ts)     | On iquv.fits, edit vector sources, averaging, threshold, debiasing, length, rotation, and color controls; apply, switch source combinations, then clear.                                     | Applied settings match the store; each source combination produces vertices and visible canvas pixels; both sources None disables Apply; Clear removes tiles and canvas pixels.                                                                                                                                        |
| [threshold rejects vectors and recovers with white rendered pixels](../tests/VectorOverlay.spec.ts) | Apply a white constant-color overlay, raise Stokes I threshold above all fixture values, restore it, change thickness, rotation, and colormap, then hide/show the overlay in the Image List. | White RGB pixels and PNG match the baseline; excessive threshold leaves no vertices/pixels and matches the empty PNG; recovery restores the baseline; styling changes the rendered canvas and mapped colors match their PNG; hiding clears canvas pixels without destroying vertices, and showing restores them.       |
| [vector edges fade into the background at the set size](../tests/VectorOverlay.spec.ts)             | On iquv.fits with 4-pixel averaging and the Blueprint orange #C87619, draw 20 px intensity blocks, then 4 x 20 px lines, then 400 px blocks that overlap (CARTAvis/carta-frontend#3143).     | The canvas alpha sums to 16 x 20 x 20 px for the blocks and 16 x 4 x 20 px for the lines, within 2% (the old solid edge made them 10% and 31% larger); edge pixels have partial alpha and read back as the vector colour within 6; each row of the overlapping blocks is solid between its first and last solid pixel. |

## Run

```sh
npm test -- --project=test-group3 tests/VectorOverlay.spec.ts
```
