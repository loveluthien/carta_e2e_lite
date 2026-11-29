import { expect, test, type Page } from '@playwright/test';
import { load, PlaywrightDevPage } from '../utilities';
import {
    UNKEPT_STATE,
    WorkspaceDatabase,
    importCatalog,
    openWorkspace,
    roundTripAcrossSessions,
    save,
    sessionState,
    start,
    stateDifferences,
    workspaceWarnings,
} from './helpers/workspace';

/**
 * The stored preferences of the user who opens the workspace. Each differs from the default, so a
 * value that the restore takes from the preferences of the opener, not from the workspace, shows.
 */
const OPENER_PREFERENCES = {
    regionColor: '#00ff00',
    regionLineWidth: 4,
    annotationColor: '#ff00ff',
    colormap: 'viridis',
    scaling: 2,
    percentile: 95,
    nanColorHex: '#ff0000',
    contourColor: '#00ffff',
    contourThickness: 3,
    astColor: 'auto-red',
    astGridVisible: false,
    astLabelsVisible: false,
    colorbarVisible: false,
    beamColor: '#ffff00',
    wcsType: 'degrees',
    zoomMode: 'full',
    autoWCSMatching: 3,
    pixelGridVisible: true,
};

// Each test builds a session, saves it, opens it in a new session of a user with other
// preferences, and compares what the stores hold before and after. A value that no test names
// shows here too.
test.describe('Workspace full state', () => {
    test.setTimeout(120_000);
    let database: WorkspaceDatabase;
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        await new PlaywrightDevPage(page).goto();
    });

    /** Runs code in the app. */
    const run = (page: Page, code: string) =>
        page.evaluate(`(async () => { const app = window.app; ${code} })()`);

    /** Opens two matched images, and changes their render settings, view, contours and regions. */
    const buildMatchedImages = async (page: Page) => {
        await load(page, 'cube.fits');
        await load(page, 'matching-cube.fits', true);
        await run(
            page,
            `const [first, second] = app.frames;
            await app.setSpatialMatchingEnabled(second, true);
            app.setSpectralMatchingEnabled(second, true);
            first.renderConfig.setColorMap('magma');
            first.renderConfig.setScaling(3);
            first.renderConfig.setGamma(1.5);
            first.renderConfig.setCustomScale(1, 5);
            second.renderConfig.setColorMap('cubehelix');
            second.renderConfig.setInverted(true);
            first.setZoom(3, true);
            first.setChannels(2, 0, true);
            const region = await first.regionSet.addRegionAsync(3, [{x: 5, y: 5}, {x: 4, y: 3}], 30, 'Box');
            region.setColor('#123456');
            region.setLineWidth(3);
            region.setDashLength(2);
            await first.regionSet.addRegionAsync(4, [{x: 8, y: 8}, {x: 2, y: 3}], 0, 'Ellipse');
            const contour = first.contourConfig;
            contour.setContourConfiguration([1, 2, 3], 0, 1);
            contour.setColor('#ff8800');
            first.applyContours();
            app.updateActiveImageByFrame(first);`,
        );
    };

    test('Gives back two matched images with their render settings, view, contours and regions', async ({
        page,
    }) => {
        await buildMatchedImages(page);
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    test('Gives back a color blend in front, and a catalog with its styles and table settings', async ({
        page,
    }) => {
        await start(page);
        await importCatalog(page);
        await load(page, 'HD163296_13CO_2-1_subimage.fits', true);
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        await run(
            page,
            `const display = [...app.catalogStore.catalogProfileStores.keys()].map(id => app.catalogStore.getCatalogDisplayStore(id))[0];
            display.setCatalogColor('#ff8800');
            display.setCatalogSize(12);
            const [, second, third] = app.frames;
            third.renderConfig.setColorMap('viridis');
            const blend = app.imageViewConfigStore.createColorBlending();
            blend.setTitleCustomText('Two lines');`,
        );
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    test('Gives back floating widgets that were moved, with their plot settings', async ({
        page,
    }) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `app.widgetsStore.createFloatingSpectralProfilerWidget();
            app.widgetsStore.createFloatingHistogramWidget();
            app.widgetsStore.createFloatingStatsWidget();
            const spectral = [...app.widgetsStore.spectralProfileWidgets.values()].at(-1);
            spectral.setLineWidth(2);
            spectral.setMeanRmsVisible(true);
            spectral.setPlotType('Points');
            [...app.widgetsStore.histogramWidgets.values()].at(-1).setMeanRmsVisible(true);`,
        );
        // Move the spectral profiler by its title, as the user does.
        const id = await page.evaluate(
            () =>
                (window as any).app.widgetsStore.floatingWidgets.findLast(
                    (widget: any) => widget.type === 'spectral-profiler',
                ).id,
        );
        const title = page.getByTestId(`${id}-header-title`);
        const box = (await title.boundingBox())!;
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 220, box.y + 150, { steps: 10 });
        await page.mouse.up();
        expect(
            await roundTripAcrossSessions(page, database, {
                preferences: OPENER_PREFERENCES,
            }),
        ).toEqual([]);
    });

    test('Gives back the same session over a session that changed the settings of the whole app', async ({
        page,
    }) => {
        await buildMatchedImages(page);
        await save(page, database, 'full-state');
        await openWorkspace(page, 'full-state');
        const fresh = await sessionState(page);
        // Change what a workspace sets for the whole app, and leave more images and widgets open.
        await load(page, 'iquv.fits', true);
        await run(
            page,
            `app.setCursorFrozen(!app.isCursorFrozen);
            app.toggleCursorMirror();
            app.toggleToolbarExpanded();
            app.animatorStore.setFrameRate(12);
            app.animatorStore.setPlayMode(1);
            app.overlaySettings.grid.setVisible(!app.overlaySettings.grid.isVisible);
            app.overlaySettings.title.setVisible(true);
            app.overlaySettings.global.setColor('auto-green');
            app.imageViewConfigStore.setMultiPanelEnabled(true);
            app.widgetsStore.createFloatingStatsWidget();
            app.dialogStore.showDialog('about-dialog');`,
        );
        expect(await openWorkspace(page, 'full-state', { fresh: false })).toBe(
            0,
        );
        expect(await workspaceWarnings(page)).toEqual([]);
        expect(
            stateDifferences(fresh, await sessionState(page), UNKEPT_STATE),
        ).toEqual([]);
    });
});
