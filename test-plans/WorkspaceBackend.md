# Workspace backend test plan

**Source:** [`tests/WorkspaceBackend.spec.ts`](../tests/WorkspaceBackend.spec.ts) · **Cases:** 4 · **Project:** `test-group2`

Workspaces saved to the backend and opened again, as in the tester's workspace tests in CARTAvis/carta_robot_test. The other workspace specs keep workspaces in the browser; these cases do not mock the `/database/workspace` requests.

## Setup and checks

- Each case starts a new session with the test preferences and builds the state through the UI: menus, the file browser, dialogs and widgets.
- The case reads what the backend stored from the workspace files in the worker's HOME (`.carta/config/workspaces/`), not through the frontend.
- Each workspace has a new name (`e2e-` and 8 random characters). Each case deletes the workspaces it saved, so nothing is left in the backend's workspace folder.
- Before the open, the case starts a new session and opens another image (`cube.fits`), so that the restore replaces a session that is not the saved one.
- The case compares the state and a screenshot from before the save with the state and the app after the open. The X and Y profilers can show a different set of top axis labels after the open, so the screen comparison allows 0.15% of the pixels to differ.
- `hdu-coverage.fits` is made by [`create-hdu-coverage.mjs`](../test_data/create-hdu-coverage.mjs). It has an image HDU and a `coverage` image HDU.

## Cases

| Case | Name                         | What it checks                                                                                                                                                                                                                                                                                                                                      |
| ---: | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | HDU, contours, vector, match | Open `hdu-coverage.fits`, draw a rectangle, append its HDU 1 from the File Info HDU list and match the two in XY. Apply contours (level 10, width 5) and a vector overlay (threshold 16.5). The backend lists the workspace. Reopened: files, HDUs, region, contours, vector threshold, spatial reference and screen are as before.                 |
|    2 | RGB blending                 | Select three `m16_f*.fits` files with Cmd or Ctrl and load them with RGB blending. Choose tab10 for layer 3 and alpha 0.5 for layer 2 in the widget. Reopened: the blended image is in front with the same alpha and colormaps, and the screen is as before.                                                                                        |
|    3 | Replace and delete           | Save a workspace, change the colormap and save under the same name. The dialog asks first. Cancel keeps the saved colormap, OK replaces it. Delete the workspace from the Open Workspace dialog: it leaves the list and the backend.                                                                                                                |
|    4 | Image View Settings          | On `HD163296_13CO_2-1_subimage.fits`, set the title, ticks, grid, border, numbers, labels, colorbar numbers and beam to different swatches, with custom title, label and colorbar texts and a solid beam of width 3. Each color is drawn. Reopened: the settings and the number of pixels of each color are as before, and the screen is as before. |
