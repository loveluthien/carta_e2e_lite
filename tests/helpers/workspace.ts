import {
    expect,
    type Locator,
    type Page,
    type TestInfo,
} from '@playwright/test';
import {
    fixtureBrowserPath,
    fixtureFolder,
    load,
    pixel,
    PlaywrightDevPage,
    renderedPixelRgb,
} from '../../utilities';
import path from 'node:path';

// Keep workspace persistence inside the browser context; FITS/catalog reads still use CARTA.
export class WorkspaceDatabase {
    readonly entries = new Map<string, any>();
    writes = 0;
    failWrites = false;
    async install(page: Page) {
        await page.route('**/database/list/workspaces', (route) =>
            route.fulfill({
                json: {
                    success: true,
                    workspaces: [...this.entries.keys()].map((name) => ({
                        name,
                        date: 1,
                    })),
                },
            }),
        );
        await page.route('**/database/workspace/**', (route) => {
            const name = decodeURIComponent(
                new URL(route.request().url()).pathname.split('/').at(-1)!,
            );
            return route.fulfill({
                json: {
                    success: this.entries.has(name),
                    workspace: this.entries.get(name),
                },
            });
        });
        await page.route('**/database/workspace', async (route) => {
            const { workspaceName, workspace } = route.request().postDataJSON();
            if (route.request().method() === 'DELETE') {
                this.entries.delete(workspaceName);
                await route.fulfill({ json: { success: true } });
            } else if (this.failWrites) {
                await route.fulfill({ status: 503, json: { success: false } });
            } else {
                this.writes++;
                this.entries.set(workspaceName, structuredClone(workspace));
                await route.fulfill({
                    json: {
                        success: true,
                        workspace: { id: workspaceName, editable: true },
                    },
                });
            }
        });
    }
    copy(from: string, to: string) {
        const workspace = structuredClone(this.entries.get(from));
        this.entries.set(to, workspace);
        return workspace;
    }
}
export const catalog = (page: Page) =>
    page
        .locator('.catalog-overlay')
        .filter({ has: page.getByTestId('catalog-file-dropdown') })
        .first();
export const workspaceDialog = (page: Page) =>
    page.locator('.workspace-dialog');
export const catalogFolder = path.join(fixtureFolder, 'catalogs');
export const catalogDirectory = `${fixtureBrowserPath}/catalogs`;

export async function closeCatalogSettings(page: Page) {
    const close = page
        .locator(
            '[data-testid*="catalog-overlay"][data-testid*="floating-settings"][data-testid$="-header-close-button"]',
        )
        .first();
    await expect(close).toBeVisible();
    await close.click();
    await expect(page.locator('.catalog-settings')).toBeHidden();
}

export async function start(page: Page) {
    await new PlaywrightDevPage(page).goto();
    await load(page, 'catalog-image.fits', false, catalogFolder);
    await new PlaywrightDevPage(page).fillSnippetInput(
        'for (const widget of app.widgetsStore.spatialProfileWidgets.values()) { widget.setPrimaryLineColor("#215db0"); widget.setLineWidth(3); }',
    );
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .not.toEqual([0, 0, 0, 0]);
}
export async function importCatalog(
    page: Page,
    name = 'catalog-sky.vot',
    rows = 5,
    directoryPath = catalogDirectory,
) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Import Catalog');
    const browser = page.getByTestId('file-browser-dialog');
    await browser.locator('.edit-path-button').click();
    const directory = browser.getByPlaceholder(
        'Input directory path with respect to the top level folder',
    );
    await directory.fill(directoryPath);
    await directory.press('Enter');
    const filter = browser.getByRole('textbox', {
        name: 'Filter by filename with fuzzy',
    });
    await filter.fill(name);
    await filter.press('Enter');
    await browser.getByText(name, { exact: true }).first().click();
    await browser
        .getByRole('button', { name: 'Load catalog', exact: true })
        .click();
    await expect(browser).toBeHidden();
    await expect(
        catalog(page).getByTestId('catalog-table-filtering-info'),
    ).toContainText(`total ${rows} entries`);
}
export async function choose(page: Page, button: Locator, name: string) {
    await button.click();
    await page.getByRole('menuitem', { name, exact: true }).last().click();
}
export async function save(
    page: Page,
    database: WorkspaceDatabase,
    name = 'roundtrip',
) {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Save Workspace');
    const dialog = workspaceDialog(page);
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('Enter workspace name').fill(name);
    // The button says "Save without N items" when the session has items that the workspace cannot keep.
    await dialog.getByTestId('workspace-save-button').click();
    await expect(dialog).toBeHidden();
    expect(database.entries.has(name)).toBe(true);
    return database.entries.get(name);
}
/**
 * Opens a saved workspace from the Workspace dialog and waits for the restore to end. Each time the
 * restore pauses for Recovery, Skip all is clicked, so that the items are reported as skipped.
 *
 * @returns how many times the restore paused for Recovery.
 */
export async function openWorkspace(page: Page, name = 'roundtrip') {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page);
    await dialog
        .locator('.filename-cell')
        .getByText(name, { exact: true })
        .click();
    // The dialog checks the files and the catalog mirrors first. Its button then names how many items it leaves out.
    // A mirror test waits up to 10 s for an answer.
    const openButton = dialog.getByRole('button', {
        name: /^Open( without \d+ items?)?$/,
    });
    await expect(openButton).toBeVisible({ timeout: 15000 });
    await openButton.click();
    // The dialog closes only when the restore ends, so wait for the restore first.
    const recoveries = await finishRestore(page);
    await expect(dialog).toBeHidden();
    return recoveries;
}
/** Waits for the restore that is running to end, and clicks Skip all each time it pauses for Recovery. */
export async function finishRestore(page: Page, timeout?: number) {
    const skipAll = page.getByTestId('workspace-recovery-skip-all-button');
    let recoveries = 0;
    await expect
        .poll(
            async () => {
                if (await skipAll.isVisible()) {
                    await skipAll.click();
                    recoveries++;
                }
                return page.evaluate(
                    () => (window as any).app.isLoadingWorkspace,
                );
            },
            { timeout },
        )
        .toBe(false);
    return recoveries;
}
export async function catalogState(page: Page) {
    return page.evaluate(() => {
        const store = (window as any).app.catalogStore;
        return [...store.catalogProfileStores].map(([id, profile]: any) => {
            const display = store.getCatalogDisplayStore(id);
            return {
                id,
                table: profile.toTableConfig(),
                display: display.toConfig(),
                selected: Array.from(profile.selectedPointIndices),
                selectedOnly: display.isShowingSelectedData,
            };
        });
    });
}
export async function workspaceWarnings(page: Page) {
    return page.evaluate(() =>
        (window as any).app.logStore.logEntries
            .filter((entry: any) => entry.tags.includes('workspace'))
            .map((entry: any) => entry.message),
    );
}
export async function canvasRgbCount(
    page: Page,
    selector: string,
    rgb: number[],
    tolerance = 0,
) {
    return page
        .locator(selector)
        .first()
        .evaluate(
            (source: HTMLCanvasElement, { rgb, tolerance }) => {
                const canvas = document.createElement('canvas');
                canvas.width = source.width;
                canvas.height = source.height;
                const context = canvas.getContext('2d')!;
                context.drawImage(source, 0, 0);
                const data = context.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                ).data;
                let count = 0;
                for (let i = 0; i < data.length; i += 4)
                    if (
                        Math.abs(data[i] - rgb[0]) <= tolerance &&
                        Math.abs(data[i + 1] - rgb[1]) <= tolerance &&
                        Math.abs(data[i + 2] - rgb[2]) <= tolerance &&
                        data[i + 3]
                    )
                        count++;
                return count;
            },
            { rgb, tolerance },
        );
}
export async function plotOverlay(page: Page) {
    await catalog(page).getByTestId('catalog-plot-button').click();
    await expect
        .poll(() => canvasRgbCount(page, '#catalog-canvas', [0, 163, 150]))
        .toBeGreaterThan(0);
}
export async function evidence(page: Page, info: TestInfo, name: string) {
    // Record both outputs even for failure-recovery cases. Pixel assertions accompany the PNGs.
    await pixel(page, 8, 8, true);
    await page.mouse.move(0, 0);
    const ratioPopup = page
        .getByTestId('viewer-div')
        .locator('.image-ratio-popup');
    await expect(ratioPopup).toHaveCSS('opacity', '0');
    await expect
        .poll(() => renderedPixelRgb(page, 8, 8))
        .not.toEqual([0, 0, 0, 0]);
    await info.attach(`${name}-viewer`, {
        body: await page.getByTestId('viewer-div').screenshot(),
        contentType: 'image/png',
    });
    const profile = page
        .locator('.spatial-profiler-widget .profile-plot')
        .first();
    await expect(profile.locator('canvas').first()).toBeVisible();
    await info.attach(`${name}-profile`, {
        body: await profile.screenshot(),
        contentType: 'image/png',
    });
    // Chart.js readback can differ by a few RGB levels at antialiased stroke edges.
    const profileRgb = [33, 93, 176];
    await expect
        .poll(() =>
            canvasRgbCount(
                page,
                '.spatial-profiler-widget .profile-plot canvas',
                profileRgb,
                3,
            ),
        )
        .toBeGreaterThan(0);
}

// Delay real binary acknowledgments rather than substituting frontend stores or fake frames.
// Event numbers are CARTA protobuf/shared/enums.proto; the wire header is uint16 LE.
export const backendEvent = {
    image: 21,
    regionAck: 22,
    histogram: 23,
    regionStats: 27,
    catalog: 55,
    rows: 58,
    momentResponse: 62,
} as const;
// What the frontend sends the backend.
export const frontendEvent = {
    closeFile: 13,
    setStatsRequirements: 10,
    momentRequest: 61,
} as const;

/** One message through the gate, with the fields the tests read from it. */
export interface GateMessage {
    direction: 'sent' | 'received';
    event: number;
    fileId?: number;
    regionId?: number;
    /** For a statistics requirement, how many statistics configs it asks for. */
    statsConfigs?: number;
}

/**
 * The file and region a statistics requirement or statistics message names, and for a requirement
 * how many configs it carries. Both messages start with `sfixed32 file_id = 1; sfixed32 region_id = 2`,
 * and a requirement lists its configs as field 3.
 */
function decodeStatsMessage(body: Buffer) {
    // proto3 leaves out a field that is 0, so an ID it leaves out is 0.
    const fields = { fileId: 0, regionId: 0, statsConfigs: 0 };
    const varint = (at: number) => {
        let value = 0;
        let shift = 0;
        let byte: number;
        do {
            byte = body[at++];
            value += (byte & 0x7f) * 2 ** shift;
            shift += 7;
        } while (byte & 0x80);
        return { value, at };
    };
    let at = 0;
    while (at < body.length) {
        const key = varint(at);
        at = key.at;
        const field = Math.floor(key.value / 8);
        const wireType = key.value % 8;
        if (wireType === 5) {
            if (field === 1) fields.fileId = body.readInt32LE(at);
            if (field === 2) fields.regionId = body.readInt32LE(at);
            at += 4;
        } else if (wireType === 2) {
            const length = varint(at);
            at = length.at + length.value;
            if (field === 3) fields.statsConfigs++;
        } else if (wireType === 0) at = varint(at).at;
        else if (wireType === 1) at += 8;
        else break;
    }
    return fields;
}

function describeMessage(
    direction: GateMessage['direction'],
    message: Buffer,
): GateMessage {
    const event = message.readUInt16LE(0);
    const isStats =
        (direction === 'sent' &&
            event === frontendEvent.setStatsRequirements) ||
        (direction === 'received' && event === backendEvent.regionStats);
    if (!isStats) return { direction, event };
    const { statsConfigs, ...ids } = decodeStatsMessage(message.subarray(8));
    return {
        direction,
        event,
        ...ids,
        ...(direction === 'sent' ? { statsConfigs } : {}),
    };
}

export class BackendGate {
    private event: number | undefined;
    private held: Array<() => void> = [];
    /** Every message through the gate, in the order the page sent or was given it. Kept across reloads. */
    readonly traffic: GateMessage[] = [];
    get pending() {
        return this.held.length;
    }
    /** Where the traffic ends now, to read only what comes after with {@link trafficSince}. */
    mark() {
        return this.traffic.length;
    }
    trafficSince(mark: number) {
        return this.traffic.slice(mark);
    }
    arm(event: number) {
        this.event = event;
    }
    disarm() {
        this.event = undefined;
    }
    release() {
        this.event = undefined;
        this.held.splice(0).forEach((send) => send());
    }
    async install(page: Page) {
        await page.routeWebSocket(/ws:\/\/localhost:\d+\//, (socket) => {
            const server = socket.connectToServer();
            socket.onMessage((message) => {
                if (Buffer.isBuffer(message) && message.length >= 8)
                    this.traffic.push(describeMessage('sent', message));
                server.send(message);
            });
            server.onMessage((message) => {
                const isMessage =
                    Buffer.isBuffer(message) && message.length >= 8;
                const send = () => {
                    if (isMessage)
                        this.traffic.push(describeMessage('received', message));
                    socket.send(message);
                };
                if (isMessage && message.readUInt16LE(0) === this.event)
                    this.held.push(send);
                else send();
            });
        });
    }
}

// Layer 09: the image view grid lives in the session; settings and toolbar edits also write the preference.
// Answer preference writes in the browser so no grid default reaches the shared backend.
export class PreferenceLog {
    readonly writes: Record<string, unknown>[] = [];
    async install(page: Page) {
        await page.route('**/database/preferences', async (route) => {
            const method = route.request().method();
            if (method === 'GET') return route.fallback();
            if (method === 'PUT')
                this.writes.push(route.request().postDataJSON());
            await route.fulfill({ json: { success: true } });
        });
    }
    gridWrites() {
        const keys = [
            'imageMultiPanelEnabled',
            'imagePanelMode',
            'imagePanelColumns',
            'imagePanelRows',
        ];
        return this.writes.filter((write) =>
            Object.keys(write).some((key) => keys.includes(key)),
        );
    }
    clear() {
        this.writes.length = 0;
    }
}
export type Grid = {
    multiPanelEnabled: boolean;
    panelMode: string;
    panelColumns: number;
    panelRows: number;
};
export const grid = (
    multiPanelEnabled: boolean,
    panelMode: string,
    panelColumns: number,
    panelRows: number,
): Grid => ({ multiPanelEnabled, panelMode, panelColumns, panelRows });
export function gridState(page: Page) {
    return page.evaluate(() => {
        const app = (window as any).app;
        const config = app.imageViewConfigStore;
        const preference = app.preferenceStore;
        // The image view settings also keep other values, such as the tab of the settings panel.
        const { multiPanelEnabled, panelMode, panelColumns, panelRows } =
            config.toConfig();
        return {
            session: { multiPanelEnabled, panelMode, panelColumns, panelRows },
            shown: {
                mode: config.imagePanelMode,
                columns: config.numImageColumns,
                rows: config.numImageRows,
            },
            preference: {
                multiPanelEnabled: preference.isImageMultiPanelEnabled,
                panelMode: preference.imagePanelMode,
                panelColumns: preference.imagePanelColumns,
                panelRows: preference.imagePanelRows,
            },
        };
    });
}
// The image view components of a saved layout, docked or floating.
export function imageViews(layout: any): any[] {
    const found: any[] = [];
    JSON.stringify(layout, (_key, value) => {
        if (value?.type === 'component' && value.id === 'image-view')
            found.push(value);
        return value;
    });
    return found;
}
// The shown image panels as `column-row` ids, with their size relative to the viewer.
export function panels(page: Page) {
    return page.evaluate(() => {
        const viewer = document
            .querySelector('[data-testid="viewer-div"]')!
            .getBoundingClientRect();
        return [...document.querySelectorAll('.image-panel-div')]
            .filter((panel) => panel.id.startsWith('image-panel-'))
            .map((panel) => {
                const box = panel.getBoundingClientRect();
                return {
                    id: panel.id.replace('image-panel-', ''),
                    width: Math.round((box.width / viewer.width) * 100) / 100,
                    height:
                        Math.round((box.height / viewer.height) * 100) / 100,
                    top: Math.round(box.top - viewer.top),
                };
            });
    });
}
export async function openGridSettings(page: Page) {
    await page.getByTestId('image-view-header-settings-button').click();
    await page
        .locator('.image-view-settings')
        .getByRole('tab', { name: 'Global', exact: true })
        .click();
    const id = (name: string) =>
        page.getByTestId(`image-view-settings-multi-panel-${name}`);
    return {
        toggle: id('toggle'),
        mode: id('mode-dropdown'),
        columns: id('columns-input'),
        rows: id('rows-input'),
        moreColumns: id('columns-input-increment-button'),
        fewerColumns: id('columns-input-decrement-button'),
        moreRows: id('rows-input-increment-button'),
        fewerRows: id('rows-input-decrement-button'),
    };
}
export async function closeGridSettings(page: Page) {
    await new PlaywrightDevPage(page).closeWidget(
        'image-view-floating-settings',
    );
    await expect(page.locator('.image-view-settings')).toBeHidden();
}
export const multiPanelSwitch = (page: Page) =>
    page.getByTestId('image-view-header-multipanel-view-switch');
/**
 * Takes a screenshot of the whole app, after the app has nothing left to draw. The screenshot is
 * taken again until two screenshots in a row are the same.
 *
 * A cursor that is not frozen follows the mouse, and a workspace does not save it. So the cursor of
 * the active image is put at the center of the image, and the mouse moves to the top left corner.
 * Then the cursor information and the cursor profiles show the same point in each screenshot. The
 * cursor is set through the app, because a widget can cover the center of the image view.
 */
export async function settledScreen(page: Page, mask: Locator[] = []) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
        const app = (window as any).app;
        const frame = app.activeFrame;
        if (frame && !app.isCursorFrozen) {
            const { width, height } = frame.frameInfo.fileInfoExtended;
            const center = {
                x: Math.floor(width / 2),
                y: Math.floor(height / 2),
            };
            frame.setCursorPosition(center);
            frame.updateCursorRegion(center);
        }
    });
    // A view shows its size for a moment after the layout changes.
    await expect
        .poll(() =>
            page
                .locator('.image-ratio-popup')
                .evaluateAll((popups) =>
                    popups.every(
                        (popup) => getComputedStyle(popup).opacity === '0',
                    ),
                ),
        )
        .toBe(true);
    await expect(page.locator('.bp6-toast')).toHaveCount(0, {
        timeout: 15_000,
    });
    await expect
        .poll(() => page.evaluate(() => (window as any).app.isLoadingWorkspace))
        .toBe(false);
    // Wait until each image that a view shows has its tiles, its contours and its vector overlay.
    // Two screenshots in a row can be the same while the backend is still sending them.
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const drawing =
                        app.imageViewConfigStore.visibleFrames.filter(
                            (frame: any) =>
                                (frame.contourProgress >= 0 &&
                                    frame.contourProgress < 1) ||
                                (frame.vectorOverlayConfig.isEnabled &&
                                    frame.vectorOverlayStore.progress < 1),
                        );
                    return drawing.length + app.tileService.remainingTiles;
                }),
            { timeout: 30_000 },
        )
        .toBe(0);
    let previous: Buffer | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
        const shot = await page.screenshot({ animations: 'disabled', mask });
        if (previous?.equals(shot)) return shot;
        previous = shot;
        await page.waitForTimeout(500);
    }
    return previous!;
}
/** The largest share of pixels that may differ when `expectSameScreen` compares two screenshots. */
export const MAX_DIFF_RATIO = 0.0008;
/**
 * Checks that the app looks the same as in the screenshot `before`, which `settledScreen` took
 * before the workspace was saved. A pixel counts as different when one of its color channels
 * differs by more than `threshold`. The test fails when more than `maxDiffRatio` of the pixels
 * differ. Both screenshots and a picture of the different pixels are attached to the test.
 */
export async function expectSameScreen(
    page: Page,
    info: TestInfo,
    before: Buffer,
    {
        mask = [] as Locator[],
        threshold = 24,
        maxDiffRatio = MAX_DIFF_RATIO,
    } = {},
) {
    let after = await settledScreen(page, mask);
    let result = await compareScreens(page, before, after, threshold);
    // Attach the first difference when it is too large, so that a mismatch that goes away later
    // still shows in the report.
    if (result.ratio > maxDiffRatio) {
        await info.attach('screen-first-difference', {
            body: result.diff,
            contentType: 'image/png',
        });
    }
    // The app can still be drawing a late tile, so look again for a while.
    const deadline = Date.now() + 15_000;
    while (result.ratio > maxDiffRatio && Date.now() < deadline) {
        await page.waitForTimeout(1000);
        after = await settledScreen(page, mask);
        result = await compareScreens(page, before, after, threshold);
    }
    info.annotations.push({
        type: 'screen-difference',
        description: `${result.count} pixels, ${result.ratio}`,
    });
    await info.attach('screen-before-save', {
        body: before,
        contentType: 'image/png',
    });
    await info.attach('screen-after-open', {
        body: after,
        contentType: 'image/png',
    });
    await info.attach('screen-difference', {
        body: result.diff,
        contentType: 'image/png',
    });
    expect(result.size, 'the screenshots have the same size').toEqual(
        result.expectedSize,
    );
    expect(
        result.ratio,
        `${result.count} pixels differ between the app before the save and after the open`,
    ).toBeLessThanOrEqual(maxDiffRatio);
}
/**
 * Returns the share of pixels that differ between the screenshot `before` and the app now. A pixel
 * differs when one of its color channels differs by more than `threshold`.
 */
export async function screenDifference(
    page: Page,
    before: Buffer,
    { mask = [] as Locator[], threshold = 24 } = {},
) {
    const after = await settledScreen(page, mask);
    return (await compareScreens(page, before, after, threshold)).ratio;
}
/** Compares two PNG screenshots in a blank page, so that the app under test is not touched. */
async function compareScreens(
    page: Page,
    before: Buffer,
    after: Buffer,
    threshold: number,
) {
    const blank = await page.context().newPage();
    try {
        const result = await blank.evaluate(
            async ({ before, after, threshold }) => {
                const decode = async (base64: string) => {
                    const bytes = Uint8Array.from(atob(base64), (c) =>
                        c.charCodeAt(0),
                    );
                    const bitmap = await createImageBitmap(
                        new Blob([bytes], { type: 'image/png' }),
                    );
                    const canvas = new OffscreenCanvas(
                        bitmap.width,
                        bitmap.height,
                    );
                    const context = canvas.getContext('2d')!;
                    context.drawImage(bitmap, 0, 0);
                    return context.getImageData(
                        0,
                        0,
                        bitmap.width,
                        bitmap.height,
                    );
                };
                const a = await decode(before);
                const b = await decode(after);
                const width = Math.min(a.width, b.width);
                const height = Math.min(a.height, b.height);
                const canvas = new OffscreenCanvas(width, height);
                const context = canvas.getContext('2d')!;
                const diff = context.createImageData(width, height);
                let count = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const i = (y * a.width + x) * 4;
                        const j = (y * b.width + x) * 4;
                        const k = (y * width + x) * 4;
                        let different = false;
                        for (let c = 0; c < 3; c++)
                            if (
                                Math.abs(a.data[i + c] - b.data[j + c]) >
                                threshold
                            )
                                different = true;
                        if (different) count++;
                        // Draw a different pixel red, and the others as a faded copy of the screenshot.
                        diff.data[k] = different ? 255 : 128 + b.data[j] / 2;
                        diff.data[k + 1] = different
                            ? 0
                            : 128 + b.data[j + 1] / 2;
                        diff.data[k + 2] = different
                            ? 0
                            : 128 + b.data[j + 2] / 2;
                        diff.data[k + 3] = 255;
                    }
                }
                context.putImageData(diff, 0, 0);
                const blob = await canvas.convertToBlob({ type: 'image/png' });
                const buffer = new Uint8Array(await blob.arrayBuffer());
                let binary = '';
                for (const byte of buffer) binary += String.fromCharCode(byte);
                return {
                    count,
                    ratio: count / (width * height),
                    size: [b.width, b.height],
                    expectedSize: [a.width, a.height],
                    diff: btoa(binary),
                };
            },
            {
                before: before.toString('base64'),
                after: after.toString('base64'),
                threshold,
            },
        );
        return { ...result, diff: Buffer.from(result.diff, 'base64') };
    } finally {
        await blank.close();
    }
}
