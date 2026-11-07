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
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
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
    await dialog.getByRole('button', { name: 'Open', exact: true }).click();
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
