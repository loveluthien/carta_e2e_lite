import { expect, test, type Page } from '@playwright/test';
import { load, PlaywrightDevPage } from '../utilities';
import {
    WorkspaceDatabase,
    expectSameScreen,
    openWorkspace,
    save,
    settledScreen,
    workspaceWarnings,
} from './helpers/workspace';

// Each test saves a session, changes it, opens the workspace again and checks that the app looks as
// it did before the save. These cover what the round trips in Workspace.spec.ts do not show.
test.describe('Workspace round trip', () => {
    test.setTimeout(120_000);
    let database: WorkspaceDatabase;
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        await new PlaywrightDevPage(page).goto();
    });

    /** Runs a snippet of code in the app. */
    const run = (page: Page, code: string) =>
        page.evaluate(`(async () => { const app = window.app; ${code} })()`);

    test('Restores the contours and the vector overlay drawn on an image', async ({
        page,
    }, info) => {
        await load(page, 'iquv.fits');
        await run(
            page,
            `const frame = app.activeFrame;
            const min = frame.renderConfig.scaleMinVal;
            const max = frame.renderConfig.scaleMaxVal;
            const contour = frame.contourConfig;
            contour.setContourConfiguration([0.25, 0.5, 0.75].map(f => min + f * (max - min)), 0, 1);
            contour.setColor('#ff00ff');
            contour.setThickness(2);
            frame.applyContours();
            const vector = frame.vectorOverlayConfig;
            vector.setVectorOverlayConfiguration(1, 1, 4, false, false, 0, false, 0, 0, 1);
            vector.setColor('#00ff00');
            vector.setThickness(2);
            frame.applyVectorOverlay();`,
        );
        const drawn = () =>
            page.evaluate(() => {
                const frame = (window as any).app.activeFrame;
                return {
                    contours:
                        frame.contourConfig.isEnabled && frame.contourProgress,
                    vectors:
                        frame.vectorOverlayConfig.isEnabled &&
                        frame.vectorOverlayStore.progress,
                };
            });
        await expect
            .poll(drawn, { timeout: 30_000 })
            .toEqual({ contours: 1, vectors: 1 });
        const screen = await settledScreen(page);
        await save(page, database);

        // Take both overlays off, so that the restore has to draw them again.
        await run(
            page,
            'app.activeFrame.clearContours(); app.activeFrame.clearVectorOverlay();',
        );
        await openWorkspace(page);
        await expect
            .poll(drawn, { timeout: 30_000 })
            .toEqual({ contours: 1, vectors: 1 });
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores ellipse, polygon, polyline and rotated regions, and text, compass and ruler annotations', async ({
        page,
    }, info) => {
        await load(page, 'cube.fits');
        await run(
            page,
            `const { width, height } = app.activeFrame.frameInfo.fileInfoExtended;
            const set = app.activeFrame.regionSet;
            const at = (fx, fy) => ({ x: fx * width, y: fy * height });
            const size = (fx, fy) => ({ x: fx * width, y: fy * height });
            const add = async (type, points, rotation, name, color) => {
                const region = await set.addRegionAsync(type, points, rotation, name);
                region.setColor(color);
                region.setLineWidth(2);
            };
            await add(4, [at(0.25, 0.7), size(0.12, 0.06)], 30, 'Ellipse', '#ff0000');
            await add(6, [at(0.55, 0.55), at(0.75, 0.6), at(0.65, 0.8)], 0, 'Polygon', '#00ff00');
            await add(2, [at(0.1, 0.1), at(0.3, 0.2), at(0.45, 0.1)], 0, 'Polyline', '#0000ff');
            await add(3, [at(0.75, 0.25), size(0.2, 0.1)], 45, 'Rotated', '#ffff00');
            await add(15, [at(0.3, 0.45), size(0.2, 0.06)], 0, 'Text', '#ff00ff');
            await add(16, [at(0.85, 0.85), size(0.1, 0.1)], 0, 'Compass', '#00ffff');
            await add(14, [at(0.1, 0.9), at(0.4, 0.75)], 0, 'Ruler', '#ffffff');
            set.deselectRegion?.();`,
        );
        const regions = () =>
            page.evaluate(() =>
                (window as any).app.activeFrame.regionSet.regions
                    .filter((region: any) => region.regionId !== 0)
                    .map((region: any) => [
                        region.regionType,
                        region.name,
                        region.color,
                        Math.round(region.rotation),
                    ]),
            );
        const before = await regions();
        expect(before.map(([type]: any[]) => type)).toEqual([
            4, 6, 2, 3, 15, 16, 14,
        ]);
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `const set = app.activeFrame.regionSet;
            for (const region of set.regions.filter(r => r.regionId !== 0)) set.deleteRegion(region);`,
        );
        await openWorkspace(page);
        await expect.poll(regions).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores the pan and zoom of each image', async ({ page }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        // Pan and zoom each image differently, without spatial matching.
        await run(
            page,
            `const [first, second] = app.frames;
            for (const frame of [first, second]) frame.spatialReference && app.setSpatialMatchingEnabled?.(frame, false);
            first.setZoom(4, true);
            first.setCenter(20, 30, false);
            second.setZoom(1.5, true);
            second.setCenter(60, 40, false);
            app.updateActiveImageByFrame(first);`,
        );
        const views = () =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) => [
                    frame.filename,
                    Number(frame.zoomLevel.toFixed(3)),
                    Number(frame.center.x.toFixed(2)),
                    Number(frame.center.y.toFixed(2)),
                ]),
            );
        const before = await views();
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            'for (const frame of app.frames) frame.fitZoom(); app.updateActiveImageByFrame(app.frames[1]);',
        );
        await openWorkspace(page);
        await expect.poll(views).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });

    test('Restores log scaling, bias, contrast, an inverted colormap, and gamma scaling on another image', async ({
        page,
    }, info) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        await load(page, 'HD163296_C18O_2-1_subimage.fits', true);
        await new PlaywrightDevPage(page).fillSnippetInput(
            'app.imageViewConfigStore.setMultiPanelEnabled(true);',
        );
        await run(
            page,
            `const [first, second] = app.frames;
            first.renderConfig.setScaling(1);
            first.renderConfig.setScalingParameter(1, 500);
            first.renderConfig.setColorMap('viridis');
            first.renderConfig.setBiasContrast(0.3, 1.6);
            second.renderConfig.setScaling(5);
            second.renderConfig.setGamma(0.4);
            second.renderConfig.setColorMap('magma');
            second.renderConfig.setInverted(true);`,
        );
        const renders = () =>
            page.evaluate(() =>
                (window as any).app.frames.map((frame: any) =>
                    frame.renderConfig.toConfig(),
                ),
            );
        const before = await renders();
        const screen = await settledScreen(page);
        await save(page, database);

        await run(
            page,
            `for (const frame of app.frames) {
                frame.renderConfig.setScaling(0);
                frame.renderConfig.setColorMap('gray');
                frame.renderConfig.setInverted(false);
                frame.renderConfig.resetBias();
                frame.renderConfig.resetContrast();
            }`,
        );
        await openWorkspace(page);
        await expect.poll(renders).toEqual(before);
        expect(await workspaceWarnings(page)).toEqual([]);
        await expectSameScreen(page, info, screen);
    });
});
