import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
    activate,
    getFrames,
    load,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../utilities';
import {
    WorkspaceDatabase,
    BackendGate,
    backendEvent,
    canvasRgbCount,
    catalog,
    catalogDirectory,
    catalogFolder,
    catalogState,
    choose,
    closeCatalogSettings,
    evidence,
    importCatalog,
    openWorkspace,
    plotOverlay,
    save,
    start,
    workspaceDialog,
    workspaceWarnings,
} from './helpers/workspace';

const graph = (page: Page, type: string) =>
    page.getByTestId(`catalog-${type}-plot`);
// Chart.js draws catalog points into a WebGL overlay, so read the plotted values from the stores
// the plot component reads: the shown plot settings, sliced to the visible rows.
async function plotValues(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const bindings = app.catalogStore.widgetBindings;
        const shown = bindings
            .componentIds()
            .map((id: string) => bindings.displayedForComponent(id))
            .find((state: any) => state?.widgetId !== undefined);
        const widget = app.widgetsStore.catalogPlotWidgets.get(shown.widgetId);
        const profile = app.catalogStore.catalogProfileStores.get(
            shown.catalogFileId,
        );
        const rows = profile.numVisibleRows;
        if (!widget.yColumnName)
            return {
                x: Array.from(
                    profile.get1DPlotData(widget.xColumnName).wcsData ?? [],
                ).slice(0, rows),
                y: [],
            };
        const coords = profile.get2DPlotData(
            widget.xColumnName,
            widget.yColumnName,
            profile.catalogData,
        );
        return {
            x: Array.from(coords.wcsX ?? []).slice(0, rows),
            y: Array.from(coords.wcsY ?? []).slice(0, rows),
        };
    });
}
async function plot(page: Page, type: 'histogram' | 'scatter') {
    await choose(
        page,
        catalog(page).getByTestId('catalog-rendering-type-dropdown'),
        type === 'histogram' ? 'Histogram' : '2D scatter',
    );
    await choose(
        page,
        catalog(page).getByTestId('catalog-rendering-column-x-dropdown'),
        'Flux',
    );
    if (type === 'scatter')
        await choose(
            page,
            catalog(page).getByTestId('catalog-rendering-column-y-dropdown'),
            'Size',
        );
    await catalog(page).getByTestId('catalog-plot-button').click();
    await expect(graph(page, type).locator('canvas').first()).toBeVisible();
}
async function selectPlotPoint(page: Page) {
    const target = graph(page, 'scatter');
    // Map the data point (30, 8) through the scatter plot's Chart.js chart area, as its click handler does.
    const position = await target
        .locator('canvas')
        .first()
        .evaluate((canvas: any) => {
            let fiber =
                canvas[
                    Object.keys(canvas).find((key) =>
                        key.startsWith('__reactFiber$'),
                    )!
                ];
            while (fiber && !fiber.stateNode?.chartArea) fiber = fiber.return;
            const { chartArea, props } = fiber.stateNode;
            return {
                x:
                    chartArea.left +
                    ((30 - props.xMin) / (props.xMax - props.xMin)) *
                        (chartArea.right - chartArea.left),
                y:
                    chartArea.bottom -
                    ((8 - props.yMin) / (props.yMax - props.yMin)) *
                        (chartArea.bottom - chartArea.top),
            };
        });
    await target.locator('.annotation-stage').click({ position });
    await expect
        .poll(async () => (await catalogState(page))[0]?.selected)
        .toEqual([2]);
}
async function summaryWarning(page: Page, name: string) {
    await expect(
        page
            .locator('.bp6-toast')
            .filter({ hasText: `item(s) in workspace "${name}"` }),
    ).toHaveCount(1);
    await expect.poll(() => workspaceWarnings(page)).not.toEqual([]);
}

function simbadResponse() {
    return {
        metadata: [
            { name: 'ra', datatype: 'DOUBLE', unit: 'deg' },
            { name: 'dec', datatype: 'DOUBLE', unit: 'deg' },
            { name: 'main_id', datatype: 'CHAR' },
        ],
        data: [
            [180.004, -30.003, 'Alpha'],
            [179.999, -30, 'Beta'],
        ],
    };
}

// One backend is shared with the other specs; workspace storage and remote services are per-page.
test.describe('Workspace', () => {
    test.describe.configure({ mode: 'default' });
    test.setTimeout(90_000);
    let database: WorkspaceDatabase;
    let gate: BackendGate;
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        gate = new BackendGate();
        await gate.install(page);
        await start(page);
    });
    test.afterEach(() => gate.release());

    test('Restores images, active image, rendering and embedded layout', async ({
        page,
    }, info) => {
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await activate(page, 'catalog-image.fits');
        // Author image settings through the supported Snippets UI.
        await new PlaywrightDevPage(page).fillSnippetInput(
            'app.activeFrame.renderConfig.setScaling(0); app.activeFrame.renderConfig.setColorMap("gray"); app.activeFrame.renderConfig.setCustomScale(0, 100);',
        );
        const rgb = await renderedPixelRgb(page, 8, 8);
        expect(rgb[3]).toBe(255);
        for (const component of rgb.slice(0, 3))
            expect(component).toBeCloseTo((17 * 255) / 100, -1);
        const before = (await getFrames(page)).map(({ id, ...frame }) => frame);
        const workspace = await save(page, database);
        expect(workspace.workspaceVersion).toBe(2);
        expect(workspace.files.map((file: any) => file.source.type)).toEqual([
            'file',
            'file',
        ]);
        expect(workspace.layout.docked).toBeTruthy();
        await load(
            page,
            'catalog-angular-size-image.fits',
            false,
            catalogFolder,
        );
        await openWorkspace(page);
        await expect
            .poll(async () =>
                (await getFrames(page)).map(({ id, ...frame }) => frame),
            )
            .toEqual(before);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe('catalog-image.fits');
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        await evidence(page, info, 'images');
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'workspace-images.png',
        );
    });

    test('Restores catalog filters, sorting, row limits and overlay styling', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        const maxRows = catalog(page).locator('.catalog-max-rows input');
        await maxRows.fill('4');
        await maxRows.press('Tab');

        await catalog(page)
            .getByTestId('filterable-table-filter-input-3')
            .first()
            .fill('>=30');
        await catalog(page).getByTestId('catalog-filter-button').click();
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        await catalog(page)
            .getByTestId('filterable-table-header-3')
            .last()
            .click();
        await catalog(page).getByTestId('catalog-plot-button').click();
        await catalog(page).getByTestId('catalog-size-button').click();
        await page.getByTestId('catalog-settings-size-input').fill('14');
        await page.getByTestId('catalog-settings-size-input').press('Tab');
        await page.getByTestId('catalog-settings-thickness-input').fill('3');
        await page.getByTestId('catalog-settings-thickness-input').press('Tab');
        await closeCatalogSettings(page);
        const workspace = await save(page, database);
        const saved = workspace.catalogs[0];
        expect(saved.tableConfig.columnSettings.Flux.filter).toBe('>=30');
        expect(saved.tableConfig.maxRows).toBe(4);
        expect(saved.tableConfig.sorting.columnName).toBe('Flux');
        expect(saved.displayConfig.size).toBe(14);
        expect(saved.displayConfig.thickness).toBe(3);
        await catalog(page).getByTestId('catalog-reset-button').click();
        await openWorkspace(page);
        const restored = (await catalogState(page))[0];
        expect(restored.table).toMatchObject(saved.tableConfig);
        expect(restored.display).toMatchObject(saved.displayConfig);
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'filtered');
    });

    test('Restores size, color and orientation mappings and per-catalog settings tabs', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await catalog(page).getByTestId('catalog-size-button').click();
        await choose(
            page,
            page.getByTestId('catalog-settings-major-size-column-dropdown'),
            'Size',
        );
        await page.getByTestId('catalog-settings-color-tab-title').click();
        await choose(
            page,
            page.getByTestId('catalog-settings-color-column-dropdown'),
            'Flux',
        );
        await page
            .getByTestId('catalog-settings-orientation-tab-title')
            .click();
        await choose(
            page,
            page.getByTestId('catalog-settings-orientation-column-dropdown'),
            'Size',
        );
        await closeCatalogSettings(page);
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].displayConfig).toMatchObject({
            sizeAxis: { mapColumn: 'Size' },
            colorAxis: { mapColumn: 'Flux' },
            orientationAxis: { mapColumn: 'Size' },
        });
        await openWorkspace(page);
        expect((await catalogState(page))[0].display).toMatchObject(
            workspace.catalogs[0].displayConfig,
        );
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const store = (window as any).app.catalogStore;
                    const display = store.getCatalogDisplayStore(
                        store.activeCatalogFiles[0],
                    );
                    return [
                        Array.from(display.sizeMapData),
                        Array.from(display.colorMapData),
                        Array.from(display.orientationMapData),
                    ];
                }),
            )
            .toEqual([
                [4, 6, 8, 10, 12],
                [10, 20, 30, 40, 50],
                [4, 6, 8, 10, 12],
            ]);
        // Re-saving proves restored widget tabs refer to workspace IDs, even after reopening.
        const resaved = await save(page, database, 'resaved');
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await evidence(page, info, 'mapped');
    });

    for (const type of ['histogram', 'scatter'] as const) {
        test(`Restores ${type} plots with hidden source columns and widget bindings`, async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plotOverlay(page);
            await plot(page, type);
            const workspace = await save(page, database);
            // Persisted fixture hides plot inputs, while the saved plot still depends on them.
            workspace.catalogs[0].tableConfig.displayedColumns = [
                'Name',
                'RAJ2000',
                'DEJ2000',
            ];
            await openWorkspace(page);
            await expect(
                graph(page, type).locator('canvas').first(),
            ).toBeVisible();
            await expect
                .poll(() => plotValues(page).then((values) => values.x))
                .toEqual([10, 20, 30, 40, 50]);
            if (type === 'scatter')
                expect((await plotValues(page)).y).toEqual([4, 6, 8, 10, 12]);
            expect(
                (await catalogState(page))[0].table.displayedColumns,
            ).toEqual(['Name', 'RAJ2000', 'DEJ2000']);
            const resaved = await save(page, database, 'plot-resaved');
            expect(resaved.catalogWidgets).toMatchObject(
                workspace.catalogWidgets,
            );
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBeGreaterThan(0);
            await info.attach(`${type}-plot`, {
                body: await graph(page, type).screenshot(),
                contentType: 'image/png',
            });
            await evidence(page, info, type);
        });
    }

    test('Restores selected rows by identity and selected-only table and overlay', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await plot(page, 'scatter');
        await selectPlotPoint(page);
        const selectedOnly = page
            .locator('.bp6-form-group')
            .filter({ hasText: 'Selected only' })
            .locator('input');
        await selectedOnly.locator('xpath=..').click();
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].selection.rowHashes).toHaveLength(1);
        expect(workspace.catalogs[0].selection.isShowingSelectedData).toBe(
            true,
        );
        await openWorkspace(page);
        await expect
            .poll(async () => (await catalogState(page))[0]?.selected)
            .toEqual([2]);
        await expect(selectedOnly).toBeChecked();
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText('Gamma');
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [172, 47, 51]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'selected');
    });

    test('Skips missing images and attached catalogs with one summary warning', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        const workspace = await save(page, database);
        workspace.files[0].source.filename = 'workspace-missing.fits';
        await openWorkspace(page);
        expect((await getFrames(page)).map((frame) => frame.filename)).toEqual([
            'catalog-image-shifted.fits',
        ]);
        expect(await catalogState(page)).toEqual([]);
        await summaryWarning(page, 'roundtrip');
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            'workspace-missing.fits',
        );
        await evidence(page, info, 'missing-image');
    });

    test('Keeps valid table rows when a saved overlay mapping is invalid', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        const workspace = await save(page, database);
        workspace.catalogs[0].displayConfig.sizeAxis = {
            mapColumn: 'MissingSize',
        };
        workspace.catalogs[0].tableConfig.columnSettings ??= {};
        workspace.catalogs[0].tableConfig.columnSettings.Flux = {
            filter: '>=30',
            width: 160,
        };
        await openWorkspace(page);
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('3 filtered entries');
        expect(
            (await catalogState(page))[0].table.columnSettings.Flux,
        ).toMatchObject({ filter: '>=30', width: 160 });
        await summaryWarning(page, 'roundtrip');
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            'MissingSize',
        );
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBe(0);
        await evidence(page, info, 'invalid-mapping');
    });

    for (const unavailable of ['column', 'row'] as const) {
        test(`Disables selected-only mode when a selected ${unavailable} is unavailable`, async ({
            page,
        }, info) => {
            await importCatalog(page);
            await plotOverlay(page);
            await plot(page, 'scatter');
            await selectPlotPoint(page);
            const workspace = await save(page, database);
            const selection = workspace.catalogs[0].selection;
            selection.isShowingSelectedData = true;
            if (unavailable === 'column')
                selection.columns = ['MissingIdentity'];
            else selection.rowHashes = ['no-longer-present'];
            await openWorkspace(page);
            expect((await catalogState(page))[0]).toMatchObject({
                selected: [],
                selectedOnly: false,
            });
            await summaryWarning(page, 'roundtrip');
            await expect(
                catalog(page).getByTestId('filterable-table-0-0'),
            ).toHaveText('Alpha');
            await evidence(page, info, 'missing-selection');
        });
    }

    test('Round-trips image arithmetic sources without treating the expression as a filename', async ({
        page,
    }, info) => {
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Append Image',
        );
        const browser = page.getByTestId('file-browser-dialog');
        await browser
            .getByRole('button', { name: 'Filter', exact: true })
            .click();
        await page
            .getByRole('menuitem', { name: 'Image arithmetic', exact: true })
            .click();
        await browser
            .getByPlaceholder('Enter an image arithmetic expression')
            .fill('"catalog-image.fits" * 2');
        await browser
            .getByRole('button', { name: 'Append expression', exact: true })
            .click();
        await expect(browser).toBeHidden();
        await expect.poll(() => getFrames(page)).toHaveLength(2);
        const workspace = await save(page, database);
        expect(workspace.files[1].source).toMatchObject({
            type: 'lel',
            expression: '"catalog-image.fits" * 2',
        });
        const rgb = await renderedPixelRgb(page, 8, 8);
        await openWorkspace(page);
        const resaved = await save(page, database, 'lel-resaved');
        expect(resaved.files.map((file: any) => file.source)).toEqual(
            workspace.files.map((file: any) => file.source),
        );
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        await evidence(page, info, 'lel');
    });

    test('Round-trips polarization hypercube sources and their selected Stokes plane', async ({
        page,
    }, info) => {
        const workspace = await save(page, database);
        const directory = workspace.files[0].source.directory.replace(
            /\/catalogs\/?$/,
            '',
        );
        workspace.files[0].source = {
            type: 'hypercube',
            directory,
            stokesFiles: ['I', 'Q', 'U', 'V'].map((name, index) => ({
                filename: `stokes.${name}.fits`,
                polarizationType: index + 1,
            })),
        };
        workspace.files[0].stokes = 2;
        await openWorkspace(page);
        await expect
            .poll(() =>
                page.evaluate(() => [
                    (window as any).app.activeFrame.frameInfo.fileInfoExtended
                        .stokes,
                    (window as any).app.activeFrame.stokes,
                ]),
            )
            .toEqual([4, 2]);
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .not.toEqual([0, 0, 0, 0]);
        const rgb = await renderedPixelRgb(page, 8, 8);
        const resaved = await save(page, database, 'hypercube-resaved');
        expect(resaved.files[0].source.type).toBe('hypercube');
        expect(
            resaved.files[0].source.stokesFiles.map(
                (file: any) => file.filename,
            ),
        ).toEqual([
            'stokes.I.fits',
            'stokes.Q.fits',
            'stokes.U.fits',
            'stokes.V.fits',
        ]);
        await openWorkspace(page, 'hypercube-resaved');
        await expect.poll(() => renderedPixelRgb(page, 8, 8)).toEqual(rgb);
        await evidence(page, info, 'hypercube');
    });

    for (const service of ['simbad', 'vizier'] as const) {
        test(`Re-runs a saved ${service} query and restores its overlay`, async ({
            page,
        }, info) => {
            let requests = 0;
            await page.route(
                service === 'simbad'
                    ? '**/sim-tap/sync?**'
                    : '**/viz-bin/votable?**',
                async (route) => {
                    requests++;
                    if (service === 'simbad')
                        await route.fulfill({
                            json: simbadResponse(),
                            headers: { 'access-control-allow-origin': '*' },
                        });
                    else
                        await route.fulfill({
                            contentType: 'text/xml',
                            body: readFileSync(
                                path.join(catalogFolder, 'catalog-sky.vot'),
                                'utf8',
                            ),
                            headers: { 'access-control-allow-origin': '*' },
                        });
                },
            );
            const workspace = await save(page, database);
            workspace.catalogs = [
                {
                    id: 7,
                    associatedImageId: workspace.files[0].id,
                    source: {
                        type: service,
                        center: { x: 180, y: -30 },
                        system: 'FK5',
                        radius: 1,
                        radiusUnits: 'arcmin',
                        maxObjects: 5,
                        ...(service === 'vizier' ? { table: 'e2e' } : {}),
                    },
                    displayConfig: {
                        imageOverlay: {
                            xAxis: service === 'simbad' ? 'ra' : 'RAJ2000',
                            yAxis: service === 'simbad' ? 'dec' : 'DEJ2000',
                            system: 'FK5',
                        },
                    },
                },
            ];
            await openWorkspace(page);
            await expect.poll(() => catalogState(page)).toHaveLength(1);
            await expect
                .poll(() =>
                    canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]),
                )
                .toBeGreaterThan(0);
            const resaved = await save(page, database, 'query-resaved');
            expect(resaved.catalogs[0].source).toEqual(
                workspace.catalogs[0].source,
            );
            expect(resaved.catalogs[0].contentHash).toBeTruthy();
            await openWorkspace(page, 'query-resaved');
            expect(requests).toBe(2);
            expect(await workspaceWarnings(page)).toEqual([]);
            await evidence(page, info, service);
        });
    }

    for (const change of [
        'row count',
        'row content',
        'request failure',
    ] as const) {
        test(`Warns when a restored online catalog has a ${change}`, async ({
            page,
        }, info) => {
            let changed = false;
            await page.route('**/sim-tap/sync?**', async (route) => {
                if (changed && change === 'request failure')
                    return route.fulfill({
                        status: 503,
                        body: 'Mirror unavailable',
                        headers: { 'access-control-allow-origin': '*' },
                    });
                const response = simbadResponse();
                if (changed && change === 'row count') response.data.pop();
                if (changed && change === 'row content')
                    response.data[0][2] = 'Replaced';
                await route.fulfill({
                    json: response,
                    headers: { 'access-control-allow-origin': '*' },
                });
            });
            await new PlaywrightDevPage(page).selectMenuItem(
                'View',
                'Online Data Query',
            );
            await page
                .getByRole('dialog', { name: 'Online Data Query' })
                .getByRole('button', { name: 'Query', exact: true })
                .click();
            await expect(
                catalog(page).getByTestId('catalog-table-filtering-info'),
            ).toContainText('total 2 entries');
            await plotOverlay(page);
            await save(page, database);
            changed = true;
            await openWorkspace(page);
            await summaryWarning(page, 'roundtrip');
            const warnings = (await workspaceWarnings(page)).join('\n');
            expect(warnings).toMatch(
                change === 'row count'
                    ? /now has 1 rows instead of 2/
                    : change === 'row content'
                      ? /returned different data/
                      : /Could not load the catalog/,
            );
            expect(await catalogState(page)).toHaveLength(
                change === 'request failure' ? 0 : 1,
            );
            await evidence(page, info, 'changed-query');
        });
    }

    test('Restores the front image before a background-image catalog binds widgets', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await importCatalog(page, 'catalog-pixel.vot');
        await activate(page, 'catalog-image.fits');
        const workspace = await save(page, database);
        // Reverse catalog opening order to expose accidental selection of the last opened image.
        workspace.catalogs.reverse();
        await openWorkspace(page);
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.filename),
            )
            .toBe('catalog-image.fits');
        const resaved = await save(page, database, 'background-resaved');
        expect(resaved.selectedFile).toBe(workspace.selectedFile);
        for (const saved of workspace.catalogs)
            expect(
                resaved.catalogs.find((entry: any) => entry.id === saved.id)
                    .associatedImageId,
            ).toBe(saved.associatedImageId);
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await evidence(page, info, 'background-catalog');
    });

    test('Falls back to a remaining catalog and preserves plot type after the last close', async ({
        page,
    }, info) => {
        await importCatalog(page);
        const originalId = (await catalogState(page))[0].id;
        await plotOverlay(page);
        await catalog(page).getByTestId('catalog-orientation-button').click();
        await closeCatalogSettings(page);

        await plot(page, 'scatter');
        await importCatalog(page, 'catalog-pixel.vot');
        await catalog(page).getByTestId('catalog-close-button').click();
        await expect.poll(() => catalogState(page)).toHaveLength(1);
        await expect(
            catalog(page).getByTestId('filterable-table-0-0'),
        ).toHaveText('Alpha');
        await catalog(page).getByTestId('catalog-close-button').click();
        await expect.poll(() => catalogState(page)).toEqual([]);
        await expect(
            page.getByText('Catalog 2D scatter', { exact: true }),
        ).toBeVisible();
        await importCatalog(page);
        expect((await catalogState(page))[0].id).toBe(originalId);
        expect(
            await page.evaluate((id) => {
                const widgets = (window as any).app.widgetsStore.catalogWidgets;
                return [...widgets.values()].map((widget: any) =>
                    widget.settingsTabFor(id),
                );
            }, originalId),
        ).toEqual([3]);

        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 5 entries');
        await plotOverlay(page);
        await evidence(page, info, 'catalog-close');
    });

    test('Handles dialog validation, cancel, deletion and failed-save retry', async ({
        page,
    }, info) => {
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('File', 'Save Workspace');
        const dialog = workspaceDialog(page);
        await expect(
            dialog.getByRole('button', { name: 'Save', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await expect(
            dialog.getByRole('button', { name: 'Delete', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await dialog.getByPlaceholder('Enter workspace name').fill('retry');
        database.failWrites = true;
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(
            page.getByText('Error saving workspace', { exact: true }),
        ).toBeVisible();
        await expect(dialog).toBeVisible();
        expect(database.writes).toBe(0);
        database.failWrites = false;
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        await carta.selectMenuItem('File', 'Open Workspace');
        await expect(
            dialog.getByRole('button', { name: 'Open', exact: true }),
        ).toHaveAttribute('aria-disabled', 'true');
        await dialog
            .locator('.filename-cell')
            .getByText('retry', { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'Cancel' })
            .click();
        expect(database.entries.has('retry')).toBe(true);
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK', exact: true })
            .click();
        await expect.poll(() => database.entries.size).toBe(0);
        await dialog
            .getByRole('button', { name: 'Close', exact: true })
            .click();
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        await evidence(page, info, 'dialog');
    });

    for (const loading of ['image', 'catalog', 'rows'] as const) {
        test(`Rejects saving while ${loading} data is loading and recovers after completion`, async ({
            page,
        }, info) => {
            if (loading === 'rows')
                await importCatalog(
                    page,
                    'workspace-stream.vot',
                    125,
                    catalogDirectory.replace(/catalogs$/, 'workspaces'),
                );
            gate.arm(backendEvent[loading]);
            const carta = new PlaywrightDevPage(page);
            if (loading === 'image')
                await carta.fillSnippetInput(
                    `void app.appendFile(${JSON.stringify(catalogDirectory)}, "catalog-image-shifted.fits", "", false, false);`,
                );
            else if (loading === 'catalog')
                await carta.fillSnippetInput(
                    `void app.appendCatalog(${JSON.stringify(catalogDirectory)}, "catalog-sky.vot", 50);`,
                );
            else await catalog(page).getByTestId('catalog-plot-button').click();
            await expect.poll(() => gate.pending).toBeGreaterThan(0);
            if (loading !== 'rows') {
                await page
                    .getByRole('menuitem', { name: 'File', exact: true })
                    .click();
                await expect(
                    page.getByRole('menuitem', {
                        name: 'Save Workspace',
                        exact: true,
                    }),
                ).toHaveAttribute('aria-disabled', 'true');
                await page
                    .getByRole('menuitem', { name: 'File', exact: true })
                    .click();
                await expect(
                    page.getByRole('menuitem', {
                        name: 'Save Workspace',
                        exact: true,
                    }),
                ).toBeHidden();
            }
            expect(
                await page.evaluate(() =>
                    (window as any).app.saveWorkspace('incomplete'),
                ),
            ).toBe(false);
            await expect(page.getByRole('alertdialog')).toContainText(
                loading === 'rows'
                    ? 'catalog data is still loading'
                    : 'file is still loading',
            );
            expect(database.writes).toBe(0);
            await page
                .getByRole('alertdialog')
                .getByRole('button', { name: 'OK' })
                .click();
            gate.release();
            await expect
                .poll(() =>
                    page.evaluate(() => {
                        const app = (window as any).app;
                        return (
                            app.isFileLoading ||
                            app.openingImageCount > 0 ||
                            app.catalogStore.isOpeningCatalog ||
                            app.catalogStore.streamingCatalogNames.length > 0
                        );
                    }),
                )
                .toBe(false);
            await save(page, database, 'completed');
            expect(database.writes).toBe(1);
            await evidence(page, info, 'save-recovery');
        });
    }

    test('Rejects saving while an online query is running', async ({
        page,
    }, info) => {
        let release!: () => void;
        let queried = false;
        const pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        await page.route('**/sim-tap/sync?**', async (route) => {
            queried = true;
            await pending;
            await route.fulfill({
                json: simbadResponse(),
                headers: { 'access-control-allow-origin': '*' },
            });
        });
        const carta = new PlaywrightDevPage(page);
        await carta.selectMenuItem('View', 'Online Data Query');
        await page
            .getByRole('dialog', { name: 'Online Data Query' })
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        await expect.poll(() => queried).toBe(true);
        // The query modal blocks menus. Invoke the same command via the app API to check its guard.
        expect(
            await page.evaluate(() =>
                (window as any).app.saveWorkspace('incomplete'),
            ),
        ).toBe(false);
        await expect(page.getByRole('alertdialog')).toContainText(
            /(?:online catalog query is still running|file is still loading)/,
        );
        expect(database.writes).toBe(0);
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' })
            .click();
        release();
        await expect(
            catalog(page).getByTestId('catalog-table-filtering-info'),
        ).toContainText('total 2 entries');
        await save(page, database, 'completed');
        await evidence(page, info, 'query-guard');
    });

    test('Rejects saving a partly restored workspace', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await save(page, database);
        gate.arm(backendEvent.catalog);
        await page.evaluate(() => {
            (window as any).workspaceLoad = (window as any).app.loadWorkspace(
                'roundtrip',
            );
        });
        await expect.poll(() => gate.pending).toBeGreaterThan(0);
        expect(
            await page.evaluate(() =>
                (window as any).app.saveWorkspace('partial'),
            ),
        ).toBe(false);
        await expect(page.getByRole('alertdialog')).toContainText(
            'workspace is still loading',
        );
        expect(database.writes).toBe(1);
        await page
            .getByRole('alertdialog')
            .getByRole('button', { name: 'OK' })
            .click();
        gate.release();
        expect(await page.evaluate(() => (window as any).workspaceLoad)).toBe(
            true,
        );
        await save(page, database, 'complete');
        expect(database.entries.get('complete').catalogs).toHaveLength(1);
        await evidence(page, info, 'restore-guard');
    });

    for (const late of ['image', 'catalog'] as const) {
        test(`Keeps the latest workspace and removes a superseded late ${late}`, async ({
            page,
        }, info) => {
            if (late === 'catalog') await importCatalog(page);
            await save(page, database, 'older');
            const newer = database.copy('older', 'newer');
            newer.files[0].source.filename = 'catalog-image-shifted.fits';
            newer.catalogs = [];
            newer.catalogWidgets = {};
            delete newer.layout;
            gate.arm(backendEvent[late]);
            await page.evaluate(() => {
                (window as any).oldWorkspaceLoad = (
                    window as any
                ).app.loadWorkspace('older');
            });
            await expect.poll(() => gate.pending).toBeGreaterThan(0);
            // Only the first request should be held. Release forwarding for the newer load while
            // retaining the old response, then explicitly deliver it after the newer session exists.
            gate.disarm();
            expect(
                await page.evaluate(() =>
                    (window as any).app.loadWorkspace('newer'),
                ),
            ).toBe(true);
            gate.release();
            expect(
                await page.evaluate(() => (window as any).oldWorkspaceLoad),
            ).toBe(false);
            expect(
                (await getFrames(page)).map((frame) => frame.filename),
            ).toEqual(['catalog-image-shifted.fits']);
            expect(await catalogState(page)).toEqual([]);
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            (window as any).app.activeWorkspace.files[0].source
                                .filename,
                    ),
                )
                .toBe('catalog-image-shifted.fits');
            await evidence(page, info, 'latest-workspace');
        });
    }

    test('Upgrades a legacy file workspace and rejects an invalid workspace without losing the session', async ({
        page,
    }, info) => {
        const legacy = await save(page, database, 'legacy');
        legacy.workspaceVersion = 1;
        for (const file of legacy.files) {
            Object.assign(file, file.source);
            delete file.source;
            delete file.type;
        }
        delete legacy.catalogs;
        delete legacy.catalogWidgets;
        delete legacy.layout;
        await openWorkspace(page, 'legacy');
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        database.entries.set('invalid', {
            workspaceVersion: 2,
            frontendVersion: '6.0.0',
            files: [{ id: 0, source: { type: 'unknown' } }],
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText('invalid', { exact: true })
            .click();
        await dialog.getByRole('button', { name: 'Open', exact: true }).click();
        await expect(
            page.getByText('Could not load workspace "invalid"', {
                exact: true,
            }),
        ).toBeVisible();
        expect((await getFrames(page))[0].filename).toBe('catalog-image.fits');
        await dialog
            .getByRole('button', { name: 'Close', exact: true })
            .click();
        await evidence(page, info, 'legacy');
    });

    test('Restores loaded catalog rows beyond the initial preview without unhiding plot columns', async ({
        page,
    }, info) => {
        await importCatalog(
            page,
            'workspace-stream.vot',
            125,
            catalogDirectory.replace(/catalogs$/, 'workspaces'),
        );
        await plot(page, 'histogram');
        await page.getByTestId('catalog-plot-widget-plot-button').click();
        await expect
            .poll(() => plotValues(page).then((values) => values.x.length))
            .toBe(125);
        const workspace = await save(page, database);
        expect(workspace.catalogs[0].tableConfig.loadedRows).toBe(125);
        workspace.catalogs[0].tableConfig.displayedColumns = [
            'Name',
            'RAJ2000',
            'DEJ2000',
        ];
        await openWorkspace(page);
        await expect
            .poll(() => plotValues(page).then((values) => values.x))
            .toEqual(Array.from({ length: 125 }, (_, index) => index + 1));
        expect((await catalogState(page))[0].table.loadedRows).toBe(125);
        expect(
            (await catalogState(page))[0].table.displayedColumns,
        ).not.toContain('Flux');
        await evidence(page, info, 'loaded-rows');
    });

    test('Restores authored overlay colors, shapes and axes independently of plot controls', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await plot(page, 'scatter');
        const workspace = await save(page, database);
        const display = workspace.catalogs[0].displayConfig;
        expect(display.imageOverlay).toMatchObject({
            xAxis: 'RAJ2000',
            yAxis: 'DEJ2000',
        });
        expect(display).toMatchObject({ xAxis: 'Flux', yAxis: 'Size' });
        Object.assign(display, {
            color: '#ff0000',
            highlightColor: '#0000ff',
            shape: 1,
            size: 12,
            thickness: 3,
        });
        await openWorkspace(page);
        expect((await catalogState(page))[0].display).toMatchObject(display);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [255, 0, 0]))
            .toBeGreaterThan(0);
        await expect
            .poll(() => plotValues(page).then((values) => values.x))
            .toEqual([10, 20, 30, 40, 50]);
        await evidence(page, info, 'authored-overlay');
        await expect(page.locator('#catalog-canvas').first()).toHaveScreenshot(
            'workspace-custom-overlay.png',
        );
    });

    test('Omits an oversized selection entirely and reports one save warning', async ({
        page,
    }, info) => {
        const count = 100_001;
        await page.route('**/sim-tap/sync?**', (route) =>
            route.fulfill({
                json: {
                    metadata: simbadResponse().metadata,
                    data: Array.from({ length: count }, (_, index) => [
                        180.001,
                        -30.001,
                        `Source-${index}`,
                    ]),
                },
                headers: { 'access-control-allow-origin': '*' },
            }),
        );
        const workspace = await save(page, database, 'large-source');
        workspace.catalogs = [
            {
                id: 1,
                associatedImageId: workspace.files[0].id,
                source: {
                    type: 'simbad',
                    center: { x: 180, y: -30 },
                    system: 'FK5',
                    radius: 1,
                    radiusUnits: 'arcmin',
                    maxObjects: count,
                },
            },
        ];
        await openWorkspace(page, 'large-source');
        // Avoid 100,001 DOM clicks: this boundary fixture uses the supported Snippets interface.
        await new PlaywrightDevPage(page).fillSnippetInput(
            `const catalog = app.catalogStore.catalogProfileStores.values().next().value; catalog.setSelectedPointIndices(Array.from({length: ${count}}, (_, index) => index), false); app.catalogStore.getCatalogDisplayStore(catalog.catalogInfo.fileId).setShowSelectedData(true);`,
        );
        const saved = await save(page, database, 'large-selection');
        expect(saved.catalogs[0].selection).toBeUndefined();
        await expect(
            page.locator('.bp6-toast').filter({
                hasText:
                    'item(s) could not be saved in workspace "large-selection"',
            }),
        ).toHaveCount(1);
        expect((await workspaceWarnings(page)).join('\n')).toContain(
            '100001 rows are selected',
        );
        await openWorkspace(page, 'large-selection');
        expect((await catalogState(page))[0]).toMatchObject({
            selected: [],
            selectedOnly: false,
        });
        await evidence(page, info, 'large-selection');
    });

    test('Restores image references, regions and color blend membership with stable workspace IDs', async ({
        page,
    }, info) => {
        await importCatalog(page);
        await plotOverlay(page);
        await load(page, 'catalog-image-shifted.fits', true, catalogFolder);
        await new PlaywrightDevPage(page).fillSnippetInput(`
const first = app.frames[0], second = app.frames[1];
await app.setSpatialReference(first); await app.setSpatialMatchingEnabled(second, true);
app.setRasterScalingReference(first); app.setRasterScalingMatchingEnabled(second, true);
app.updateActiveImageByFrame(first);
const region = await first.regionSet.addRegionAsync(3, [{x: 8, y: 8}, {x: 4, y: 4}]);
region.setName("Workspace region"); region.setColor("#ff00ff");
const blend = app.imageViewConfigStore.createColorBlending();
while (blend.selectedFrames.length) blend.deleteSelectedFrame(0);
blend.addSelectedFrame(second);
blend.setAlpha(0, 0.8); blend.setAlpha(1, 0.25);
app.updateActiveImageByFrame(first);
`);
        const workspace = await save(page, database);
        expect(workspace.files[1].references).toMatchObject({
            spatial: workspace.files[0].id,
            raster: workspace.files[0].id,
        });
        expect(workspace.colorBlendingImages).toHaveLength(1);
        expect(workspace.colorBlendingImages[0]).toMatchObject({
            selectedFrameId: [workspace.files[1].id],
            alpha: [0.8, 0.25],
        });
        expect(workspace.files[0].regionsSet.regions[0]).toMatchObject({
            name: 'Workspace region',
            color: '#ff00ff',
        });
        await openWorkspace(page);
        const resaved = await save(page, database, 'references-resaved');
        expect(resaved.references).toEqual(workspace.references);
        expect(resaved.files.map((file: any) => file.references)).toEqual(
            workspace.files.map((file: any) => file.references),
        );
        expect(resaved.files[0].regionsSet).toEqual(
            workspace.files[0].regionsSet,
        );
        expect(resaved.colorBlendingImages).toEqual(
            workspace.colorBlendingImages,
        );
        expect(resaved.selectedFile).toBe(workspace.selectedFile);
        expect(resaved.catalogWidgets).toMatchObject(workspace.catalogWidgets);
        await expect
            .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
            .toBeGreaterThan(0);
        await evidence(page, info, 'references-and-blend');
    });
});
