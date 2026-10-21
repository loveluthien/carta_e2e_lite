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
export async function openWorkspace(page: Page, name = 'roundtrip') {
    await new PlaywrightDevPage(page).selectMenuItem('File', 'Open Workspace');
    const dialog = workspaceDialog(page);
    await dialog
        .locator('.filename-cell')
        .getByText(name, { exact: true })
        .click();
    await dialog.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect
        .poll(() => page.evaluate(() => (window as any).app.isLoadingWorkspace))
        .toBe(false);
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
    catalog: 55,
    rows: 58,
} as const;
export class BackendGate {
    private event: number | undefined;
    private held: Array<() => void> = [];
    get pending() {
        return this.held.length;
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
            server.onMessage((message) => {
                const send = () => socket.send(message);
                if (
                    Buffer.isBuffer(message) &&
                    message.length >= 8 &&
                    message.readUInt16LE(0) === this.event
                )
                    this.held.push(send);
                else send();
            });
        });
    }
}
