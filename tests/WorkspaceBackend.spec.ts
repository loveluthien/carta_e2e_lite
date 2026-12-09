import { expect, test, type Locator, type Page } from '../fixtures';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fixtureBrowserPath, load, PlaywrightDevPage } from '../utilities';
import {
    canvasRgbCount,
    expectBackendStoresUserData,
    expectSameScreen,
    openWorkspace,
    settledScreen,
    workspaceDialog,
    workspaceSaveButton,
    PreferenceStore,
} from './helpers/workspace';

// These tests save workspaces to the backend, as the tester does, and do not mock the
// /database/workspace requests. Each workspace has a new name, and each test deletes the
// workspaces that it saved.

const saved = new Set<string>();
const newName = () => {
    const name = `e2e-${randomUUID().slice(0, 8)}`;
    saved.add(name);
    return name;
};

// The backend keeps each workspace in a file of the worker's HOME. The tests read the files, so that they
// check what the backend stored, not what the frontend reads back.
const workspaceFolder = (home: string) =>
    path.join(home, '.carta', 'config', 'workspaces');
const storedNames = (home: string) =>
    existsSync(workspaceFolder(home))
        ? readdirSync(workspaceFolder(home))
              .filter((file) => file.endsWith('.json'))
              .map((file) => file.slice(0, -'.json'.length))
        : [];
const stored = (home: string, name: string) => {
    const file = path.join(workspaceFolder(home), `${name}.json`);
    return existsSync(file)
        ? JSON.parse(readFileSync(file, 'utf8'))
        : undefined;
};

async function saveWorkspace(page: Page, name: string) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    await workspaceSaveButton(dialog).click();
}

/** Starts a new session in the same page, so that nothing from before the reload is left. */
async function newSession(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.setTestPreferences();
}

async function drawRectangle(page: Page) {
    await page.getByTestId('rectangle-region-shortcut-button').click();
    const canvas = page
        .locator('.region-stage > .konvajs-content > canvas')
        .first();
    const box = (await canvas.boundingBox())!;
    await canvas.dragTo(canvas, {
        sourcePosition: { x: box.width * 0.3, y: box.height * 0.3 },
        targetPosition: { x: box.width * 0.5, y: box.height * 0.5 },
    });
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    (window as any).app.activeFrame.regionSet.regions.filter(
                        (region: any) => region.regionId > 0,
                    ).length,
            ),
        )
        .toBe(1);
}

/** Appends an HDU of a file with the File Info HDU list, as a user does. */
async function appendHdu(page: Page, file: string, hdu: string) {
    const carta = new PlaywrightDevPage(page);
    await carta.selectMenuItem('File', 'Append Image');
    const browser = page.getByTestId('file-browser-dialog');
    // The browser opens in the folder used last, which another test can change.
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(fixtureBrowserPath);
    await directory.press('Enter');
    const filter = browser.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(file);
    await filter.press('Enter');
    await browser
        .getByTestId('file-list')
        .getByText(file, { exact: true })
        .click();
    await expect(browser.getByText(`= ${file}`)).toBeVisible();
    const hduList = browser.locator('.file-info-panel-top select');
    await expect(hduList).toBeVisible();
    await hduList.selectOption({ label: hdu });
    const append = browser.getByRole('button', { name: 'Append' });
    await expect(append).toBeEnabled();
    await append.click();
    await expect(browser).toBeHidden();
    await expect
        .poll(() => page.evaluate(() => (window as any).app.frames.length))
        .toBe(2);
}

async function applyContours(page: Page, level: string, thickness: string) {
    await page.getByTestId('contour-dialog-button').click();
    const dialog = page.getByTestId('contour-dialog');
    const levels = dialog
        .getByTestId('contour-config-level-input-form')
        .locator('input');
    await levels.fill(level);
    await levels.press('Enter');
    await dialog.getByTestId('contour-dailog-styling-tab-title').click();
    const width = dialog.getByTestId('contour-thickness-input');
    await width.fill(thickness);
    await width.press('Enter');
    await dialog.getByTestId('contour-config-apply-button').click();
    await new PlaywrightDevPage(page).closeDialog('contour-dialog');
    await expect
        .poll(() =>
            page.evaluate(
                () => (window as any).app.activeFrame.contourProgress,
            ),
        )
        .toBe(1);
}

async function applyVectorOverlay(page: Page, threshold: string) {
    await page.getByTestId('vector-dialog-button').click();
    const dialog = page.getByTestId('vector-dialog');
    await dialog
        .getByTestId('vector-field-threshold-toggle')
        .click({ force: true });
    const input = dialog.getByTestId('vector-field-threshold-input');
    await input.fill(threshold);
    await input.press('Enter');
    await dialog.getByTestId('vector-field-apply-button').click();
    await new PlaywrightDevPage(page).closeDialog('vector-dialog');
    await expect
        .poll(
            () =>
                page.evaluate(
                    () =>
                        (window as any).app.activeFrame.vectorOverlayStore
                            .progress,
                ),
            { timeout: 30_000 },
        )
        .toBe(1);
}

/** Selects a colormap with the keyboard, so that hover previews do not move the menu under the pointer. */
async function chooseColormap(
    page: Page,
    dropdown: ReturnType<Page['locator']>,
    name: string,
) {
    await dropdown.click();
    const item = page.getByRole('menuitem', { name, exact: true });
    await item.focus();
    await item.press('Enter');
    await expect(item).toBeHidden();
    await page.mouse.move(0, 0);
}

async function settingsTab(page: Page, name: string) {
    if (!(await page.locator('.image-view-settings').isVisible()))
        await page.getByTestId('image-view-header-settings-button').click();
    await page
        .locator('.image-view-settings')
        .getByRole('tab', { name, exact: true })
        .click();
    return page.locator(
        '.image-view-settings [role="tabpanel"][aria-hidden="false"]',
    );
}

const field = (panel: Locator, label: RegExp) =>
    panel.locator('.bp6-form-group').filter({
        has: panel
            .page()
            .locator('.bp6-label')
            .filter({
                hasText: new RegExp(
                    label.source.replace(/\$$/, '\\s*$'),
                    label.flags,
                ),
            }),
    });

const turnOn = (panel: Locator, label: RegExp) =>
    field(panel, label).getByRole('checkbox').setChecked(true, { force: true });

/**
 * Picks the swatch at `index` in a color list, as the tester does, and returns the color that the
 * swatch shows, as [r, g, b].
 */
async function chooseSwatch(panel: Locator, label: RegExp, index: number) {
    const page = panel.page();
    const button = field(panel, label).locator('button.colorselect');
    await button.click();
    await page.locator('.colorselect .bp6-menu-item').nth(index).click();
    await expect(page.locator('.colorselect .bp6-menu-item')).toHaveCount(0);
    const color = await button
        .locator('.dropdown-color')
        .evaluate((block) => getComputedStyle(block).backgroundColor);
    return color.match(/\d+/g)!.slice(0, 3).map(Number);
}

test.beforeAll(async ({ cartaBackend }) => {
    await expectBackendStoresUserData(cartaBackend.url);
});

test.describe('Workspace saved to the backend', () => {
    test.beforeEach(async ({ page }) => {
        await new PreferenceStore().install(page);
        await newSession(page);
    });

    test.afterEach(async ({ page }) => {
        if (page.isClosed() || !saved.size) return;
        await page.evaluate(
            async (names) => {
                for (const name of names)
                    await (window as any).app.apiService.clearWorkspace(name);
            },
            [...saved],
        );
        saved.clear();
    });

    test('Restores contours, a vector overlay, a region and an appended HDU matched in XY after a reload over another image', async ({
        page,
        cartaBackend,
    }, info) => {
        await load(page, 'hdu-coverage.fits');
        await drawRectangle(page);
        await appendHdu(page, 'hdu-coverage.fits', '1: coverage');
        const imageList = page.locator('.layer-list-widget').first();
        await imageList.getByTestId('image-list-0-matching-xy').click();
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[0].secondarySpatialImages
                            .length,
                ),
            )
            .toBe(1);
        await applyContours(page, '10', '5');
        await applyVectorOverlay(page, '16.5');
        const frames = () =>
            page.evaluate(() => {
                const frames = (window as any).app.frames;
                return frames.map((frame: any) => ({
                    file: frame.filename,
                    hdu: frame.frameInfo.hdu,
                    regions: frame.regionSet.regions.filter(
                        (region: any) => region.regionId > 0,
                    ).length,
                    contours: frame.contourConfig.levels,
                    contourThickness: frame.contourConfig.thickness,
                    vectorThreshold: frame.vectorOverlayConfig.threshold,
                    // File IDs change in a restore, so compare the place in the image list.
                    spatialReference: frames.indexOf(frame.spatialReference),
                }));
            });
        const expected = await frames();
        expect(expected.map(({ hdu }: any) => hdu)).toEqual(['0', '1']);
        const before = await settledScreen(page);

        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();
        expect(storedNames(cartaBackend.home)).toContain(name);

        // Start again, and open another image first, so that the restore replaces a session
        // that is not the saved one.
        await newSession(page);
        await load(page, 'cube.fits');
        expect(await openWorkspace(page, name)).toBe(0);
        await expect.poll(frames).toEqual(expected);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });
    });

    test('Restores RGB blending loaded from the file browser, with the colormap and the alpha changed in the widget', async ({
        page,
    }, info) => {
        const browser = page.getByTestId('file-browser-dialog');
        const files = ['m16_f0444w.fits', 'm16_f0770w.fits', 'm16_f1130w.fits'];
        const filter = browser.getByRole('textbox', {
            name: 'Filter by filename with fuzzy',
        });
        await filter.fill('m16_f');
        await filter.press('Enter');
        await browser.getByText(files[0], { exact: true }).click();
        for (const file of files.slice(1))
            await browser
                .getByText(file, { exact: true })
                .click({ modifiers: ['ControlOrMeta'] });
        await browser
            .getByRole('button', { name: 'Load with RGB blending' })
            .click();
        await expect(browser).toBeHidden();
        const config = page.locator('.color-blending-config');
        await expect(config).toBeVisible();
        await chooseColormap(
            page,
            config.getByTestId('colormap-dropdown').nth(2),
            'tab10',
        );
        const alpha = config.locator('.alpha-input input').nth(1);
        await alpha.fill('0.5');
        await alpha.press('Enter');
        // Leave the input, so that its focus ring and its tooltip are not in the screenshot.
        await alpha.blur();
        await expect(page.locator('.bp6-tooltip')).toHaveCount(0);
        const blending = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const blend = [
                    ...app.imageViewConfigStore.colorBlendingImageMap.values(),
                ][0];
                return {
                    front: app.activeImage?.type,
                    alpha: blend ? [...blend.alpha] : null,
                    colorMaps: (blend?.frames ?? []).map(
                        (frame: any) => frame.renderConfig.colorMap,
                    ),
                };
            });
        await expect.poll(blending).toMatchObject({ alpha: [1, 0.5, 1] });
        const expected = await blending();
        expect(expected.colorMaps[2]).toBe('tab10');
        const before = await settledScreen(page);

        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();

        await newSession(page);
        await load(page, 'cube.fits');
        expect(await openWorkspace(page, name)).toBe(0);
        await expect.poll(blending).toEqual(expected);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });
    });

    test('Asks before replacing a workspace of the same name, and deletes it from the dialog', async ({
        page,
        cartaBackend,
    }) => {
        await load(page, 'cube.fits');
        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();
        const colorMap = async () =>
            stored(cartaBackend.home, name)?.files?.[0]?.renderConfig?.colorMap;
        const first = await colorMap();
        expect(first).toBeTruthy();

        const renderConfig = page.locator('.render-config-container').first();
        await chooseColormap(
            page,
            renderConfig.getByTestId('colormap-dropdown'),
            'viridis',
        );
        const alert = page.getByRole('alertdialog');

        // Cancel keeps the saved workspace.
        await saveWorkspace(page, name);
        await expect(alert).toContainText(
            `A workspace named "${name}" already exists. Saving replaces it.`,
        );
        await alert
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        await expect(alert).toBeHidden();
        expect(await colorMap()).toBe(first);

        // OK replaces it.
        await workspaceSaveButton(workspaceDialog(page)).click();
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(workspaceDialog(page)).toBeHidden();
        await expect.poll(colorMap).toBe('viridis');

        // Delete it from the Open Workspace dialog.
        await new PlaywrightDevPage(page).selectMenuItem(
            'File',
            'Open Workspace',
        );
        const dialog = workspaceDialog(page);
        await dialog
            .locator('.filename-cell')
            .getByText(name, { exact: true })
            .click();
        await dialog
            .getByRole('button', { name: 'Delete', exact: true })
            .click();
        await alert.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(
            dialog.locator('.filename-cell').getByText(name, { exact: true }),
        ).toBeHidden();
        await expect
            .poll(() => storedNames(cartaBackend.home))
            .not.toContain(name);
        saved.delete(name);
    });

    test('Restores the colors, texts and beam set in Image View Settings, and draws each element in its color', async ({
        page,
    }, info) => {
        // The settings take many steps in the dialog.
        test.setTimeout(120_000);
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        const colors: Record<string, number[]> = {};
        let panel = await settingsTab(page, 'Title');
        await turnOn(panel, /^Visible$/);
        await turnOn(panel, /^Custom text$/);
        await field(panel, /^Text \(Current image only\)$/)
            .getByRole('textbox')
            .fill('Restored title');
        await turnOn(panel, /^Custom color$/);
        colors.title = await chooseSwatch(panel, /^Color$/, 3);
        panel = await settingsTab(page, 'Ticks');
        await turnOn(panel, /^Custom color$/);
        colors.ticks = await chooseSwatch(panel, /^Color$/, 1);
        panel = await settingsTab(page, 'Grids');
        await turnOn(panel, /^WCS grid$/);
        await turnOn(panel, /^Custom color$/);
        colors.grid = await chooseSwatch(panel, /^Color$/, 2);
        panel = await settingsTab(page, 'Border');
        await turnOn(panel, /^Custom color$/);
        colors.border = await chooseSwatch(panel, /^Color$/, 4);
        panel = await settingsTab(page, 'Numbers');
        await turnOn(panel, /^Custom color$/);
        colors.numbers = await chooseSwatch(panel, /^Color$/, 5);
        panel = await settingsTab(page, 'Labels');
        await turnOn(panel, /^Custom text$/);
        await field(panel, /^Label text \(X\)$/)
            .getByRole('textbox')
            .fill('ABCDE');
        await field(panel, /^Label text \(Y\)$/)
            .getByRole('textbox')
            .fill('XYZ');
        await turnOn(panel, /^Custom color$/);
        colors.labels = await chooseSwatch(panel, /^Color$/, 6);
        panel = await settingsTab(page, 'Colorbar');
        await turnOn(panel, /^Label$/);
        await turnOn(panel, /^Label custom text$/);
        await field(panel, /^Label text$/)
            .getByRole('textbox')
            .fill('Velocity');
        await turnOn(panel, /^Numbers custom color$/);
        colors.colorbarNumbers = await chooseSwatch(
            panel,
            /^Numbers color$/,
            9,
        );
        panel = await settingsTab(page, 'Beam');
        colors.beam = await chooseSwatch(panel, /^Color$/, 13);
        await field(panel, /^Type$/)
            .locator('select')
            .selectOption('solid');
        const width = field(panel, /^Width\s*\(px\)$/).locator('input');
        await width.fill('3');
        await width.press('Enter');
        await new PlaywrightDevPage(page).closeWidget(
            'image-view-floating-settings',
        );
        await expect(page.locator('.image-view-settings')).toBeHidden();

        // Count the pixels of each color on the canvas that draws it. The swatches differ, so each
        // count belongs to one element.
        const canvases: Record<string, string> = {
            title: '#overlay-canvas',
            ticks: '#overlay-canvas',
            grid: '#overlay-canvas',
            border: '#overlay-canvas',
            numbers: '#overlay-canvas',
            labels: '#overlay-canvas',
            colorbarNumbers: '.colorbar-stage canvas',
            beam: '.beam-profile-stage canvas',
        };
        const counts = async () => {
            const result: Record<string, number> = {};
            for (const [name, selector] of Object.entries(canvases))
                result[name] = await canvasRgbCount(
                    page,
                    selector,
                    colors[name],
                    3,
                );
            return result;
        };
        const settings = () =>
            page.evaluate(() => {
                const app = (window as any).app;
                const frame = app.activeFrame;
                const beam = frame.overlayBeamSettings;
                return {
                    look: app.overlaySettings.toConfig(true),
                    texts: app.overlaySettings.toTextConfig(),
                    title: frame.titleCustomText,
                    colorbarLabel: frame.colorbarLabelCustomText,
                    beam: {
                        color: beam.color,
                        type: beam.type,
                        width: beam.width,
                    },
                };
            });
        const expected = await settings();
        expect(expected.beam).toMatchObject({ type: 'solid', width: 3 });
        const drawn = await counts();
        info.annotations.push({
            type: 'color-pixels',
            description: JSON.stringify(drawn),
        });
        for (const [name, count] of Object.entries(drawn))
            expect(count, `pixels of the ${name} color`).toBeGreaterThan(0);
        const before = await settledScreen(page);

        const name = newName();
        await saveWorkspace(page, name);
        await expect(workspaceDialog(page)).toBeHidden();

        await newSession(page);
        await load(page, 'cube.fits');
        expect(await openWorkspace(page, name)).toBe(0);
        await expect.poll(settings).toEqual(expected);
        await expect.poll(counts).toEqual(drawn);
        // The X and Y profilers can show every top axis label after the open, and every other label before
        // the save. Which labels they show depends on the size that the plot had before, not on the workspace.
        await expectSameScreen(page, info, before, { maxDiffRatio: 0.0015 });
    });
});
