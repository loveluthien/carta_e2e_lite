# Workspace snapshot test plan

**Source:** [`tests/WorkspaceSnapshot.spec.ts`](../tests/WorkspaceSnapshot.spec.ts) · **Cases:** 5 · **Project:** `test-group2`

Session state that a workspace keeps besides images, regions and catalogs: widget, dialog, toolbar and panel settings, online query forms and generated previews.

## Setup and checks

- Each case starts like [`Workspace.spec.ts`](../tests/Workspace.spec.ts): `catalog-image.fits` in the Default layout, an in-memory workspace database per page and `BackendGate`.
- Each case changes the session, saves a workspace, changes the session again, opens the workspace and checks the session and the saved JSON.
- Splatalogue answers are fixed HTTP responses.
- Cases read and set state through `window.app` where the UI has no stable control, and check the visible control where it has one.

## Cases

| Case | Name                    | What it checks                                                                                                                                                                                                                                               |
| ---: | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
|    1 | PV generator range      | Choose a spectral range on a cube and make a PV image, so that the PV image is in front. The workspace saves the range with the cube. The layout schema of this branch rejects a floating PV Generator, so the restore is not checked here.                  |
|    2 | Spectral line query     | Query three mock lines, then set a column width, hide a column, sort, select a line and filter. The workspace saves the query and the table settings. Reset, then reopened: the query runs once more and the table is as it was. A failed query is reported. |
|    3 | Log widget              | Set the log level to Warning and hide a tag. Reset, then reopened: the level and the hidden tag are back, and the select shows Warning.                                                                                                                      |
|    4 | Catalog Show header     | Hide the header of a catalog table with the switch. Show it again, then reopen: the switch is off and the separator is at 100%.                                                                                                                              |
|    5 | Bias / Contrast section | Open the Bias / Contrast section of the Render Configuration widget. Close it, then reopen: the section is open.                                                                                                                                             |
