# Workspace snapshot test plan

**Source:** [`tests/WorkspaceSnapshot.spec.ts`](../tests/WorkspaceSnapshot.spec.ts) · **Cases:** 16 · **Project:** `test-group2`

Session state that a workspace keeps besides images, regions and catalogs: widget, dialog, toolbar and panel settings, online query forms and generated previews.

## Setup and checks

- Each case starts like [`Workspace.spec.ts`](../tests/Workspace.spec.ts): `catalog-image.fits` in the Default layout, an in-memory workspace database per page and `BackendGate`.
- Each case changes the session, saves a workspace, changes the session again, opens the workspace and checks the session and the saved JSON.
- Splatalogue and VizieR answers are fixed HTTP responses. `PreferenceLog` answers preference writes in the browser, so no preference reaches the shared backend, and shows that a restore writes none.
- Cases read and set state through `window.app` where the UI has no stable control, and check the visible control where it has one.

## Cases

| Case | Name                                  | What it checks                                                                                                                                                                                                                                               |
| ---: | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
|    1 | PV generator range                    | Choose a spectral range on a cube and make a PV image, so that the PV image is in front. The workspace saves the range with the cube. The layout schema of this branch rejects a floating PV Generator, so the restore is not checked here.                  |
|    2 | Spectral line query                   | Query three mock lines, then set a column width, hide a column, sort, select a line and filter. The workspace saves the query and the table settings. Reset, then reopened: the query runs once more and the table is as it was. A failed query is reported. |
|    3 | Log widget                            | Set the log level to Warning and hide a tag. Reset, then reopened: the level and the hidden tag are back, and the select shows Warning.                                                                                                                      |
|    4 | Catalog Show header                   | Hide the header of a catalog table with the switch. Show it again, then reopen: the switch is off and the separator is at 100%.                                                                                                                              |
|    5 | Bias / Contrast section               | Open the Bias / Contrast section of the Render Configuration widget. Close it, then reopen: the section is open.                                                                                                                                             |
|    6 | Region dialog coordinates             | Show one region in image and one in world coordinates. Swap both, then reopen: each region is back, and the dialog shows Image for the first.                                                                                                                |
|    7 | Dialog below a widget                 | Open the Contour dialog, then a floating widget above it. The workspace saves 0 widgets below the dialog. Raise the dialog, then reopen: the widget is above the dialog again.                                                                               |
|    8 | Preferences, Layout and About dialogs | Open the three dialogs on the Performance and Layout tabs. Close them, then reopen: they are open on those tabs, and no preference is written.                                                                                                               |
|    9 | Snippet dialog                        | Open a named snippet. Reopened: the dialog shows it. A shared workspace opens the dialog empty. A missing name opens it empty and is reported.                                                                                                               |
|   10 | File Info search                      | Search the header for NAXIS. Clear and close, then reopen: the search is open with NAXIS, and it stays open after the restore ends.                                                                                                                          |
|   11 | HiPS query form                       | Fill the HiPS form and query by center. Change the fields, then reopen: the form is as it was.                                                                                                                                                               |
|   12 | VizieR tables                         | Query VizieR and select a table. Clear the selection, then reopen: the list and the selection are back without a new query. A workspace without a list clears the list and its count.                                                                        |
|   13 | Image toolbar                         | Collapse the toolbar, choose the catalog layer, an ellipse in region-creating mode, and mirror the cursor. Reset, then reopened: all are back.                                                                                                               |
|   14 | Beam tab image                        | Show the beam of the image that is not in front on the Beam tab. Reset, then reopened: the tab shows that image again.                                                                                                                                       |
|   15 | Region the backend refused            | Give a region a temporary ID below 0, as a refused region keeps. The save succeeds without it, and the save warning names it.                                                                                                                                |
|   16 | Last used folder                      | Open an image from another folder after the save. Reopened: the last used folder is the one before, and no preference is written.                                                                                                                            |
