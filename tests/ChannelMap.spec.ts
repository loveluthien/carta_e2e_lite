import { test, expect, type Locator, type Page } from '../fixtures';
import { PlaywrightDevPage, renderedPixelRgb } from '../utilities';

const widget = (page: Page) => page.locator('.channel-map-control-containers');
const field = (page: Page, label: string) =>
    widget(page).locator('.bp6-form-group').filter({ hasText: label });
const labels = (page: Page) => page.locator('.channel-map-label-span');
const startChannel = (page: Page) =>
    widget(page).getByRole('spinbutton', { name: 'Start channel' });
const channelStep = (page: Page) =>
    widget(page).getByRole('spinbutton', { name: 'Channel step' });
const mapButtons = (page: Page) =>
    widget(page).locator('.channel-map-channel-control-buttons button');
const spinButtons = (page: Page, label: string) =>
    field(page, label).locator('.bp6-button-group.bp6-vertical button');

async function setNumber(input: Locator, value: number) {
    await input.fill(String(value));
    await input.press('Enter');
    await input.press('Tab');
}

async function expectChannels(page: Page, channels: number[]) {
    await expect(labels(page)).toHaveText(channels.map(String));
    // Channel selection is debounced; labels alone can precede the histogram.
    await expect
        .poll(() =>
            page.evaluate((channels) => {
                const frame = (window as any).app.activeFrame;
                return (
                    channels.includes(frame.channel) &&
                    frame.requiredChannel === frame.channel &&
                    frame.renderConfig.histChannel === frame.channel
                );
            }, channels),
        )
        .toBe(true);
}

// Per channel of cube.fits (file 0, Stokes I): whether the backend ended its
// tile stream, how many tiles are still requested, and whether every tile the
// view needs is in the GPU cache, which the panel is drawn from.
const channelTiles = (page: Page, channels: number[]) =>
    page.evaluate((channels) => {
        const app = (window as any).app;
        const service = app.tileService;
        const frame = app.frames[0];
        const [tiles] = frame.requiredTiles;
        return channels.map((channel) => {
            const key = `${frame.frameInfo.fileId}_${frame.stokes}_${channel}`;
            return {
                pending: service.pendingRequests.get(key)?.size ?? 0,
                cached: tiles.every((tile: any) =>
                    service.getTile(
                        tile.encode(),
                        frame.frameInfo.fileId,
                        channel,
                        true,
                    ),
                ),
            };
        });
    }, channels);

// A panel is drawn once its channel's tiles are cached.
async function waitForChannelTiles(page: Page, channels: number[]) {
    await expect
        .poll(async () =>
            (await channelTiles(page, channels)).every(
                (c) => c.cached && !c.pending,
            ),
        )
        .toBe(true);
}

async function toggle(page: Page, label: string) {
    await field(page, label).locator('.bp6-control-indicator').first().click();
}

async function openMap(page: Page) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage('cube.fits');
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggle(page, 'Enable channel map mode');
    await expect(labels(page)).toHaveCount(4);
    return carta;
}

async function requireChannelStep(page: Page) {
    // TODO: Remove this version gate once carta-frontend#2863 is in the test builds.
    test.skip(
        (await channelStep(page).count()) === 0,
        'Needs the Channel step control (carta-frontend#2863)',
    );
}

async function openSteppedMap(page: Page) {
    const carta = await openMap(page);
    await requireChannelStep(page);
    await page.getByTestId('animator-0-header-title').click();
    await toggle(page, 'Show channel string');
    await page.evaluate(() => {
        const app = (window as any).app;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        const config = app.activeFrame.renderConfig;
        config.setColorMap('gray');
        config.setScaling(0);
        config.setCustomScale(0, 12);
    });
    await expect(channelStep(page)).toHaveValue('1');
    await spinButtons(page, 'Channel step').first().click();
    await expect(channelStep(page)).toHaveValue('2');
    return carta;
}

async function expectMapPanelColors(page: Page, grayLevels: number[]) {
    await expect
        .poll(() =>
            page
                .locator('#raster-canvas')
                .evaluate((canvas: HTMLCanvasElement, panelCount) => {
                    const context = canvas.getContext('2d')!;
                    // Sample above each midline to stay inside a FITS pixel.
                    return [
                        [0.25, 0.22],
                        [0.75, 0.22],
                        [0.25, 0.72],
                    ]
                        .slice(0, panelCount)
                        .map(([x, y]) =>
                            Array.from(
                                context.getImageData(
                                    Math.floor(canvas.width * x),
                                    Math.floor(canvas.height * y),
                                    1,
                                    1,
                                ).data,
                            ),
                        );
                }, grayLevels.length),
        )
        .toEqual(
            grayLevels.map((level) => [
                expect.closeTo(level, -1),
                expect.closeTo(level, -1),
                expect.closeTo(level, -1),
                255,
            ]),
        );
}

async function panelPixels(page: Page) {
    return page
        .locator('#raster-canvas')
        .evaluate((canvas: HTMLCanvasElement) => {
            const context = canvas.getContext('2d')!;
            // Sample above each midline to stay inside a FITS pixel.
            return [
                [0.25, 0.22],
                [0.75, 0.22],
                [0.25, 0.72],
                [0.75, 0.72],
            ].map(([x, y]) =>
                Array.from(
                    context.getImageData(
                        Math.floor(canvas.width * x),
                        Math.floor(canvas.height * y),
                        1,
                        1,
                    ).data,
                ),
            );
        });
}

const imageList = (page: Page) => page.locator('.layer-list-widget').last();
// The Layers column's raster toggles, not the Matching column's R buttons.
const rasterButtons = (page: Page) =>
    imageList(page)
        .locator('a.bp6-button:not([data-testid])')
        .filter({ hasText: /^R$/ });
const blendConfig = (page: Page) =>
    page.locator('.color-blending-config').last();

// Load images, match each to the first one through the Image List, and give
// each a black-to-color linear colormap with its own maximum.
async function openBlend(
    page: Page,
    files: string[],
    layers: [string, number][],
) {
    const carta = new PlaywrightDevPage(page);
    await carta.goto();
    await carta.loadImage(files[0]);
    for (const file of files.slice(1)) {
        await carta.loadImage(file, true);
    }
    for (let row = 1; row < files.length; row++) {
        await imageList(page)
            .getByTestId(`image-list-${row}-matching-xy`)
            .click();
        await imageList(page)
            .getByTestId(`image-list-${row}-matching-z`)
            .click();
    }
    await page.evaluate((layers) => {
        const app = (window as any).app;
        app.preferenceStore.preferences.set('pixelGridVisible', false);
        layers.forEach(([hex, max], index) => {
            const config = app.frames[index].renderConfig;
            config.setColorMap('custom');
            config.setCustomHexStart('#000000');
            config.setCustomHexEnd(hex);
            config.setScaling(0);
            config.setCustomScale(0, max);
        });
    }, layers);
    await carta.selectMenuItem('File', 'Multi-Color Blending');
    await expect(page.getByTestId('image-view-header-title')).toContainText(
        'Color Blending 1',
    );
    return carta;
}

async function showBlendMap(carta: PlaywrightDevPage, page: Page) {
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggle(page, 'Enable channel map mode');
    await expect(labels(page)).toHaveCount(4);
    await toggle(page, 'Show channel string');
}

const remainingTiles = (page: Page) =>
    page.evaluate(() => (window as any).app.tileService.remainingTiles);

const centerPixel = (page: Page) =>
    page
        .locator('#raster-canvas')
        .evaluate((canvas: HTMLCanvasElement) =>
            Array.from(
                canvas
                    .getContext('2d')!
                    .getImageData(
                        Math.floor(canvas.width / 2),
                        Math.floor(canvas.height * 0.45),
                        1,
                        1,
                    ).data,
            ),
        );

// Wait until every requested tile has arrived, then read the four panels.
async function settledPanels(page: Page) {
    await expect.poll(() => remainingTiles(page)).toBe(0);
    return panelPixels(page);
}

const near = (a: number, b: number, tolerance = 2) =>
    Math.abs(a - b) <= tolerance;

// These CARTA messages begin with sfixed32 file_id (field 1), omitted for file 0.
function fileIdOf(message: Buffer) {
    return message[8] === 0x0d ? message.readInt32LE(9) : 0;
}

type TileRequest = { fileId: number; kind: 'channels' | 'tiles' | 'cancel' };

function tileRequest(message: Buffer): TileRequest | undefined {
    const event = message.readUInt16LE(0);
    const fileId = fileIdOf(message);
    if (event === 30) return { fileId, kind: 'tiles' }; // ADD_REQUIRED_TILES
    if (event !== 6) return; // SET_IMAGE_CHANNELS

    // Skip the optional sfixed32 file, channel and Stokes fields to required_tiles.
    let offset = 8;
    for (const tag of [0x0d, 0x15, 0x1d]) {
        if (message[offset] === tag) offset += 5;
    }
    if (message[offset] !== 0x22) return;
    if (message[offset + 1] !== 0) return { fileId, kind: 'channels' };
    // An empty tile list with channel_map_enabled unset cancels the stream.
    // An empty list followed by channel_map_enabled only updates the selection.
    if (message.length === offset + 2) return { fileId, kind: 'cancel' };
}

async function watchTiles(page: Page, baseURL: string) {
    const tiles = new Map<number, number>();
    const requests: TileRequest[] = [];
    const holdFiles = new Set<number>();
    const held: Array<() => void> = [];
    const heldTiles = new Map<number, number>();
    let drop = () => {};
    const port = new URL(baseURL).port;
    await page.routeWebSocket(
        (url) => url.port === port,
        (ws) => {
            const server = ws.connectToServer();
            drop = () => {
                ws.close({ code: 1012, reason: 'Injected connection loss' });
                server.close();
            };
            ws.onMessage((message) => {
                if (Buffer.isBuffer(message) && message.length >= 8) {
                    const request = tileRequest(message);
                    if (request) requests.push(request);
                }
                server.send(message);
            });
            server.onMessage((message) => {
                const event =
                    Buffer.isBuffer(message) && message.length >= 8
                        ? message.readUInt16LE(0)
                        : undefined;
                // REGION_HISTOGRAM_DATA=23, RASTER_TILE_DATA=32, RASTER_TILE_SYNC=49.
                if (event === 23 || event === 32 || event === 49) {
                    const fileId = fileIdOf(message as Buffer);
                    if (event === 32) {
                        tiles.set(fileId, (tiles.get(fileId) ?? 0) + 1);
                    }
                    if (holdFiles.has(fileId)) {
                        if (event === 32) {
                            heldTiles.set(
                                fileId,
                                (heldTiles.get(fileId) ?? 0) + 1,
                            );
                        }
                        held.push(() => ws.send(message));
                        return;
                    }
                }
                ws.send(message);
            });
        },
    );
    return {
        tiles,
        requests,
        hold: (fileId: number) => holdFiles.add(fileId),
        heldTiles: (fileId: number) => heldTiles.get(fileId) ?? 0,
        release() {
            holdFiles.clear();
            heldTiles.clear();
            held.splice(0).forEach((send) => send());
        },
        drop: () => drop(),
    };
}

async function retryConnection(page: Page) {
    const alert = page.getByRole('alertdialog');
    await expect(alert).toContainText('disconnected from the server');
    await alert.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(alert).toBeHidden();
    await expect
        .poll(() =>
            page.evaluate(() => {
                const app = (window as any).app;
                return (
                    app.backendService.connectionStatus === 2 &&
                    !app.isResumingSession
                );
            }),
        )
        .toBe(true);
}

test.describe('Channel Map Widget', () => {
    test.setTimeout(90000);
    test.beforeEach(async ({ page }) => page.setDefaultTimeout(10000));

    test('Shows an empty state without an image', async ({ page }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await page
            .getByTestId('file-browser-dialog-header-close-button')
            .click();
        await carta.selectMenuItem('Widgets', 'Channel Map Control');

        await expect(widget(page)).toContainText('No file loaded');
        await expect(
            page.getByTestId('channel-map-control-0-header-title'),
        ).toBeVisible();
    });

    test('Navigates channels and pages, resizes the grid, and rejects invalid input', async ({
        page,
    }) => {
        const carta = await openMap(page);
        await toggle(page, 'Show channel string');
        const columns = widget(page).getByRole('spinbutton', {
            name: 'Number of columns',
        });
        const rows = widget(page).getByRole('spinbutton', {
            name: 'Number of rows',
        });
        await expect(columns).toHaveValue('2');
        await expect(rows).toHaveValue('2');
        await setNumber(rows, 1);
        await expectChannels(page, [0, 1]);
        await spinButtons(page, 'Number of rows').first().click();
        await expectChannels(page, [0, 1, 2, 3]);
        await spinButtons(page, 'Number of rows').last().click();
        await expectChannels(page, [0, 1]);

        const buttons = mapButtons(page);
        await expect(buttons).toHaveCount(4);
        await buttons.nth(0).click(); // previous page at the lower bound
        await expect(startChannel(page)).toHaveValue('0');
        await buttons.nth(1).click(); // previous channel at the lower bound
        await expect(startChannel(page)).toHaveValue('0');
        await buttons.nth(2).click();
        await expectChannels(page, [1, 2]);
        await buttons.nth(3).click();
        await expectChannels(page, [3, 4]);
        await buttons.nth(2).click();
        await expectChannels(page, [4]);
        await buttons.nth(3).click(); // no channel beyond the cube
        await expect(startChannel(page)).toHaveValue('4');
        await buttons.nth(1).click();
        await buttons.nth(0).click();
        await expectChannels(page, [1, 2]);

        await setNumber(startChannel(page), 99);
        await expectChannels(page, [1, 2]);
        await setNumber(startChannel(page), 0);
        await spinButtons(page, 'Start channel').first().click();
        await expectChannels(page, [1, 2]);
        await spinButtons(page, 'Start channel').last().click();
        await expectChannels(page, [0, 1]);
        const slider = field(page, 'Start channel').getByRole('slider');
        await slider.focus();
        await slider.press('Home');
        await slider.press('ArrowRight');
        await slider.press('ArrowRight');
        await expectChannels(page, [2, 3]);
        await slider.press('ArrowLeft');
        await slider.press('ArrowLeft');
        await expect(startChannel(page)).toHaveValue('0');
        await setNumber(columns, 1);
        await expectChannels(page, [0]);
        await spinButtons(page, 'Number of columns').first().click();
        await expectChannels(page, [0, 1]);
        await spinButtons(page, 'Number of columns').last().click();
        await expectChannels(page, [0]);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Navigation.png',
        );
    });

    test('Renders sparse channels and shares stepped navigation with the Animator', async ({
        page,
    }) => {
        const carta = await openSteppedMap(page);
        const animator = page.getByTestId('animator-control-input');
        await expect(animator).toHaveValue('2');
        await expect(animator).toBeDisabled();
        await expectChannels(page, [0, 2, 4]);
        await expectMapPanelColors(page, [32, 128, 255]);

        await labels(page).nth(1).click({ force: true });
        await page.getByTestId('animator-next-button').click();
        await expect(labels(page).nth(2)).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );
        await page.getByTestId('animator-previous-button').click();
        await expect(labels(page).nth(1)).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );

        const rows = widget(page).getByRole('spinbutton', {
            name: 'Number of rows',
        });
        await setNumber(rows, 1);
        await expectChannels(page, [0, 2]);
        const buttons = mapButtons(page);
        await buttons.nth(2).click();
        await expectChannels(page, [2, 4]);
        await buttons.nth(1).click();
        await expectChannels(page, [0, 2]);
        await buttons.nth(3).click();
        await expectChannels(page, [4]);
        await buttons.nth(0).click();
        await expectChannels(page, [0, 2]);

        await setNumber(rows, 2);
        await spinButtons(page, 'Channel step').last().click();
        await expectChannels(page, [0, 1, 2, 3]);
        await setNumber(channelStep(page), 2);
        await expectChannels(page, [0, 2, 4]);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expectMapPanelColors(page, [32, 128, 255]);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-StepTwo.png',
        );
    });

    test('Keeps the rendered grid when Channel step input is below the minimum', async ({
        page,
    }) => {
        await openSteppedMap(page);
        await expectChannels(page, [0, 2, 4]);
        await expectMapPanelColors(page, [32, 128, 255]);
        const raster = page.locator('#raster-canvas');
        const before = await raster.evaluate((canvas: HTMLCanvasElement) =>
            canvas.toDataURL('image/png'),
        );

        await setNumber(channelStep(page), 0.5);
        await expectChannels(page, [0, 2, 4]);
        await expect(channelStep(page)).toHaveAttribute('aria-valuenow', '2');
        await expectMapPanelColors(page, [32, 128, 255]);
        const after = await raster.evaluate((canvas: HTMLCanvasElement) =>
            canvas.toDataURL('image/png'),
        );
        expect(after === before, 'The raster PNG should stay unchanged').toBe(
            true,
        );

        await setNumber(channelStep(page), 3);
        await expectChannels(page, [0, 3]);
        await expectMapPanelColors(page, [32, 255]);
    });

    test('Keeps the last stepped channel selected when the Animator moves past the cube', async ({
        page,
    }) => {
        const carta = await openSteppedMap(page);
        await setNumber(startChannel(page), 1);
        await expectChannels(page, [1, 3]);
        await labels(page).nth(1).click({ force: true });
        const slider = page.getByTestId('animator-slider').getByRole('slider');
        await expect(slider).toHaveAttribute('aria-valuenow', '3');
        await page.getByTestId('animator-next-button').click();
        await expect(slider).toHaveAttribute('aria-valuenow', '3');
        await expectChannels(page, [1, 3]);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expectMapPanelColors(page, [64, 255]);
        const viewer = page.getByTestId('viewer-div');
        await expect(viewer).toHaveScreenshot('ChannelMap-StepBoundary.png');

        await slider.press('ArrowRight');
        await expectChannels(page, [1, 3]);
        await expect(slider).toHaveAttribute('aria-valuenow', '3');
        await expectMapPanelColors(page, [64, 255]);
        await slider.blur();
        await expect(viewer).toHaveScreenshot('ChannelMap-StepBoundary.png');
    });

    test('Stops playback on entry and resumes from the selected channel after exit', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await requireChannelStep(page);
        await carta.closeWidget('channel-map-control');
        await page.getByTestId('animator-0-header-title').click();
        await page.evaluate(() => {
            const app = (window as any).app;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            const config = app.activeFrame.renderConfig;
            config.setColorMap('gray');
            config.setScaling(0);
            config.setCustomScale(2, 3);
        });
        const play = page.getByTestId('animator-play-stop-button');
        const mapMode = page.getByTestId(
            'image-view-header-channel-map-button',
        );
        const channel = page.getByTestId('animator-slider').getByRole('slider');
        await expect(channel).toHaveText('0');
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .toEqual([0, 0, 0, 255]);

        await play.click();
        await expect(channel).not.toHaveText('0');
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .toEqual([255, 255, 255, 255]);
        await mapMode.click();
        await expect(play).toBeDisabled();
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.animatorStore.isAnimationActive,
                ),
            )
            .toBe(false);

        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Show channel string');
        await setNumber(startChannel(page), 1);
        await expectChannels(page, [1, 2, 3, 4]);
        await expect(labels(page).first()).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('progress-cloud')).toBeHidden();
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-PlaybackStopped.png',
        );

        await mapMode.click();
        await expect(labels(page)).toHaveCount(0);
        await expect(play).toBeEnabled();
        await expect(channel).toHaveText('1');
        await expect
            .poll(() => renderedPixelRgb(page, 8, 8))
            .toEqual([255, 255, 255, 255]);
        await play.click();
        await expect(channel).not.toHaveText('1');
        await play.click();
    });

    test('Renders label styling and keeps the selected channel in the spectral profile', async ({
        page,
    }) => {
        const carta = await openMap(page);
        await page.evaluate(async () => {
            await (window as any).app.activeFrame.regionSet.addRegionAsync(0, [
                { x: 8, y: 8 },
            ]);
        });
        await expect(startChannel(page)).toHaveValue('0');
        await toggle(page, 'Show channel string');
        await toggle(page, 'Show frequency string');
        await toggle(page, 'Show velocity string');
        await setNumber(startChannel(page), 1);
        await expect(labels(page)).toHaveCount(4);
        await expect(labels(page).first()).toContainText('1');
        await expect(labels(page).first()).toContainText('MHz');
        await expect(labels(page).first()).toContainText('km/s');

        await field(page, 'Show frequency string')
            .getByText('Show unit')
            .click();
        await field(page, 'Show velocity string')
            .getByText('Show unit')
            .click();
        await expect(labels(page).first()).not.toContainText('MHz');
        await expect(labels(page).first()).not.toContainText('km/s');

        await setNumber(
            widget(page).getByRole('spinbutton', { name: 'Font size' }),
            18,
        );
        await expect(labels(page).first()).toHaveCSS('font-size', '18px');
        await spinButtons(page, 'Font').first().click();
        await expect(labels(page).first()).toHaveCSS('font-size', '19px');
        await spinButtons(page, 'Font').last().click();
        await expect(labels(page).first()).toHaveCSS('font-size', '18px');
        await field(page, 'Font').locator('button').first().click();
        await page.locator('.fontselect [role="menuitem"]').nth(1).click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.channelMapStore.font),
            )
            .toBe(1);
        await toggle(page, 'Custom color');
        await expect(field(page, 'Color').last()).toBeVisible();
        await field(page, 'Color').last().locator('button.colorselect').click();
        await page.locator('.colorselect [role="menuitem"]').nth(1).click();
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.channelMapStore.color),
            )
            .not.toBe('auto-light_gray');
        await field(page, 'Color').last().locator('button.colorselect').click();
        await page.locator('.colorselect .custom-color button').click();
        await expect(page.locator('.color-picker-popup')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(labels(page).first()).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );

        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        const rgb = await page
            .locator('#raster-canvas')
            .first()
            .evaluate((source: HTMLCanvasElement) => {
                const copy = document.createElement('canvas');
                copy.width = source.width;
                copy.height = source.height;
                const context = copy.getContext('2d')!;
                context.drawImage(source, 0, 0);
                return [0.25, 0.75].map((x) =>
                    Array.from(
                        context.getImageData(
                            Math.floor(copy.width * x),
                            Math.floor(copy.height * 0.25),
                            1,
                            1,
                        ).data,
                    ),
                );
            });
        for (const [sample, ranges] of [
            [
                rgb[0],
                [
                    [225, 255],
                    [150, 200],
                    [0, 60],
                    [255, 255],
                ],
            ],
            [
                rgb[1],
                [
                    [225, 255],
                    [220, 255],
                    [120, 190],
                    [255, 255],
                ],
            ],
        ] as const) {
            sample.forEach((value, channel) => {
                expect(value).toBeGreaterThanOrEqual(ranges[channel][0]);
                expect(value).toBeLessThanOrEqual(ranges[channel][1]);
            });
        }
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Configured.png',
        );

        await labels(page).nth(2).click({ force: true });
        await expect
            .poll(() =>
                page.evaluate(() => (window as any).app.activeFrame.channel),
            )
            .toBe(3);
        await expect(labels(page).nth(2)).toHaveCSS(
            'border-color',
            'rgb(255, 0, 0)',
        );
        await page.locator('#SpectralProfilerButton').click();
        await page
            .getByTestId('spectral-profiler-0-content')
            .getByTestId('spectral-profiler-region-dropdown')
            .click();
        await page
            .getByTestId('spectral-profiler-region-dropdown-region-1')
            .click();
        await page.keyboard.press('Escape');
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const app = (window as any).app;
                    const profile = app.spectralProfiles
                        .get(app.activeFrame.frameInfo.fileId)
                        ?.get(1);
                    return Array.from(profile?.profiles?.values() ?? []).some(
                        (series: any) =>
                            Array.from(series.values()).some(
                                (curve: any) => curve.values?.length === 5,
                            ),
                    );
                }),
            )
            .toBe(true);
        const profile = page.locator(
            '.floating-content > .spectral-profiler-widget .line-plot-component',
        );
        await expect(profile).toBeVisible();
        const values = await page.evaluate(() => {
            const app = (window as any).app;
            const profile = app.spectralProfiles
                .get(app.activeFrame.frameInfo.fileId)
                ?.get(1);
            return Array.from(profile?.profiles?.values() ?? []).flatMap(
                (series: any) =>
                    Array.from(series.values()).flatMap((curve: any) =>
                        Array.from(curve.values ?? []),
                    ),
            );
        });
        expect(values).toEqual([1.5, 3, 6, 12, 24]);
        await expect(profile).toHaveScreenshot(
            'ChannelMap-SpectralProfile.png',
        );

        await page.getByTestId('image-view-header-channel-map-button').click();
        await expect(labels(page)).toHaveCount(0);
        await carta.closeWidget('spectral-profiler');
        await page.mouse.move(0, 0);
        await expect(page.getByTestId('viewer-div')).toHaveScreenshot(
            'ChannelMap-Disabled.png',
        );
    });

    test('Switches the displayed image and handles a single-channel cube', async ({
        page,
    }) => {
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('single.fits', true);
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Enable channel map mode');
        const image = widget(page).getByTestId('image-dropdown');
        await expect(
            widget(page).getByTestId('channel-map-blend-note'),
        ).toBeHidden();
        await expect(image.locator('option')).toHaveCount(2);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        // Start the single-channel checks after all four cube panels have rendered.
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await image.selectOption({ label: '1: single.fits' });
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'single.fits',
        );
        await expect(labels(page)).toHaveCount(0);
        await expect(
            field(page, 'Start channel').getByRole('slider'),
        ).toBeDisabled();
        await expect(startChannel(page)).toHaveValue('0');
        await setNumber(startChannel(page), 99);
        await expect
            .poll(() =>
                page.evaluate(
                    () => (window as any).app.channelMapStore.startChannel,
                ),
            )
            .toBe(0);
        await setNumber(startChannel(page), 0);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await carta.closeWidget('channel-map-control');
        await page.locator('.root-menu').hover();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });

    test('Requests the tiles again when the image is switched back before they arrive', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await waitForChannelTiles(page, [0]);
        await carta.loadImage('single.fits', true);
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await toggle(page, 'Enable channel map mode');
        const image = widget(page).getByTestId('image-dropdown');

        watch.hold(0);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        // Channel 0 was cached in the normal viewer. Hold all three new tiles.
        await expect.poll(() => watch.heldTiles(0)).toBe(3);
        await image.selectOption({ label: '1: single.fits' });
        await expect(labels(page)).toHaveCount(0);
        await page.evaluate(() => {
            const appWindow = window as any;
            appWindow.lateCubeTiles = 0;
            appWindow.app.backendService.rasterTileStream.subscribe(
                (tile: { fileId: number; channel: number }) => {
                    if (tile.fileId === 0 && tile.channel > 0)
                        appWindow.lateCubeTiles++;
                },
            );
        });
        watch.release();
        await expect
            .poll(() => page.evaluate(() => (window as any).lateCubeTiles))
            .toBe(3);

        const reselect = watch.requests.length;
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
        await expect
            .poll(() => watch.requests.slice(reselect))
            .toContainEqual({ fileId: 0, kind: 'channels' });
        await waitForChannelTiles(page, [0, 1, 2, 3]);
        await carta.closeWidget('channel-map-control');
        await page.locator('.root-menu').hover();
        await expect(page.locator('#raster-canvas').first()).toHaveScreenshot(
            'ChannelMap-SourceRestored.png',
        );
    });

    test('Renders each color blending layer in every panel', async ({
        page,
    }) => {
        // stokes.Q.fits has the cube's grid and twice its values.
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await showBlendMap(carta, page);
        await expect(page.getByTestId('viewer-div')).not.toContainText(
            'Not supported',
        );
        await expect(labels(page)).toHaveText(['0', '1', '2', '3']);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);

        // Both layers add up in each panel, in the panel's own channel.
        const brighter = (a: number[], b: number[]) =>
            a[0] > b[0] && a[1] > b[1];
        await expect
            .poll(async () => {
                const pixels = await settledPanels(page);
                return (
                    pixels.every(
                        ([r, g, b, a]) =>
                            r > 0 && near(r, g) && b === 0 && a === 255,
                    ) &&
                    brighter(pixels[1], pixels[0]) &&
                    brighter(pixels[2], pixels[1]) &&
                    brighter(pixels[3], pixels[2])
                );
            })
            .toBe(true);
        const blended = await panelPixels(page);
        await expect(page.locator('#raster-canvas')).toHaveScreenshot(
            'ChannelMap-ColorBlending.png',
        );

        // Hiding the green layer in the Image List leaves only the red layer.
        await rasterButtons(page).nth(1).click();
        await expect
            .poll(() => panelPixels(page))
            .toEqual(blended.map(([r]) => [r, 0, 0, 255]));
        await rasterButtons(page).nth(1).click();
        await expect.poll(() => panelPixels(page)).toEqual(blended);

        // Half alpha on the green layer halves its contribution.
        const alpha = blendConfig(page).locator('.alpha-input input').nth(1);
        await alpha.fill('0.5');
        await alpha.press('Enter');
        await expect
            .poll(async () =>
                (await panelPixels(page)).every(([r, g]) => near(g, r / 2, 3)),
            )
            .toBe(true);
        await alpha.fill('1');
        await alpha.press('Enter');
        await expect.poll(() => panelPixels(page)).toEqual(blended);

        // A blue colormap on the second layer moves its share to blue.
        await page.evaluate(() =>
            (window as any).app.frames[1].renderConfig.setCustomHexEnd(
                '#0000ff',
            ),
        );
        const redAndBlue = blended.map(([r]) => [
            r,
            0,
            expect.closeTo(r, -0.5),
            255,
        ]);
        await expect.poll(() => panelPixels(page)).toEqual(redAndBlue);

        // Hiding the whole blend raster empties every panel.
        await rasterButtons(page).nth(2).click();
        await expect(page.locator('#raster-canvas')).toHaveCount(0);
        await rasterButtons(page).nth(2).click();
        await expect.poll(() => panelPixels(page)).toEqual(redAndBlue);

        // The next page shows channels 1 to 4; channel 4 saturates both layers.
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await setNumber(startChannel(page), 1);
        await expect(labels(page)).toHaveText(['1', '2', '3', '4']);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => {
                const pixels = await settledPanels(page);
                return (
                    pixels.every(([r, , b]) => r > 0 && near(r, b)) &&
                    near(pixels[0][0], blended[1][0]) &&
                    pixels[3][0] === 255 &&
                    pixels[3][2] === 255
                );
            })
            .toBe(true);

        // Leaving the channel map returns to the blended single view.
        await page.getByTestId('image-view-header-channel-map-button').click();
        await expect(labels(page)).toHaveCount(0);
        await expect
            .poll(async () => {
                const [r, g, b] = await centerPixel(page);
                return r > 0 && g === 0 && near(r, b);
            })
            .toBe(true);
        const before = await centerPixel(page);
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-next-button').click();
        await expect
            .poll(async () => (await centerPixel(page))[0])
            .toBeGreaterThan(before[0]);
    });

    test('Leaves panels without a matched channel empty and repeats an unmatched layer', async ({
        page,
    }) => {
        // matching-cube.fits is shifted two channels along the spectral axis.
        const carta = await openBlend(
            page,
            ['cube.fits', 'matching-cube.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 16],
            ],
        );
        await showBlendMap(carta, page);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        const matchedChannels = [null, null, 0, 1];
        await expect
            .poll(async () =>
                (await settledPanels(page)).map(
                    ([r, g], i) =>
                        r > 0 &&
                        (matchedChannels[i] === null ? g === 0 : g > 0),
                ),
            )
            .toEqual([true, true, true, true]);

        // Without spectral matching the layer shows its own channel everywhere.
        await imageList(page).getByTestId('image-list-1-matching-z').click();
        await expect
            .poll(async () => {
                const pixels = await settledPanels(page);
                return (
                    pixels.every(([, g]) => g > 0 && near(g, pixels[0][1])) &&
                    pixels[3][0] > pixels[0][0]
                );
            })
            .toBe(true);
    });

    test('Adds and removes blend layers while the channel map is shown', async ({
        page,
    }) => {
        // Q and U have the cube's grid at twice and three times its values.
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits', 'stokes.U.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
                ['#0000ff', 48],
            ],
        );
        await showBlendMap(carta, page);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        const allLayers = async () =>
            (await settledPanels(page)).every(
                ([r, g, b]) => r > 0 && near(r, g) && near(r, b),
            );
        await expect.poll(allLayers).toBe(true);

        // Remove the U layer from the blend.
        await blendConfig(page)
            .getByRole('button')
            .filter({ has: page.locator('[data-icon="small-cross"]') })
            .last()
            .click();
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(
                    ([r, g, b]) => r > 0 && near(r, g) && b === 0,
                ),
            )
            .toBe(true);

        // Add it back.
        await blendConfig(page)
            .getByRole('button', { name: /Add layer/ })
            .click();
        await page.getByRole('menuitem', { name: 'stokes.U.fits' }).click();
        await expect.poll(allLayers).toBe(true);
    });

    // Guard the single-frame behavior shared by dev and the blending branch.
    test('Keeps the previous image while the tiles of a new channel load', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = new PlaywrightDevPage(page);
        await carta.goto();
        await carta.loadImage('cube.fits');
        await carta.loadImage('stokes.Q.fits', true);
        await imageList(page).getByTestId('image-list-1-matching-xy').click();
        await imageList(page).getByTestId('image-list-1-matching-z').click();
        await page.evaluate(() => {
            const app = (window as any).app;
            app.preferenceStore.preferences.set('pixelGridVisible', false);
            app.frames.forEach((frame: any, index: number) => {
                frame.renderConfig.setColorMap('gray');
                frame.renderConfig.setScaling(0);
                frame.renderConfig.setCustomScale(0, 16 * (index + 1));
            });
            app.widgetsStore.setImageMultiPanelEnabled(true);
        });
        const canvases = page.locator('#raster-canvas');
        await expect(canvases).toHaveCount(2);
        const centers = () =>
            canvases.evaluateAll((list: HTMLCanvasElement[]) =>
                list.map((canvas) =>
                    Array.from(
                        canvas
                            .getContext('2d')!
                            .getImageData(
                                Math.floor(canvas.width / 2),
                                Math.floor(canvas.height * 0.45),
                                1,
                                1,
                            ).data,
                    ),
                ),
            );
        await expect
            .poll(async () =>
                (await centers()).every(([v, , , a]) => v > 0 && a === 255),
            )
            .toBe(true);
        const before = await centers();

        watch.hold(0);
        watch.hold(1);
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-next-button').click();
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (frame: any) => frame.requiredChannel,
                    ),
                ),
            )
            .toEqual([1, 1]);
        // Redraw both panels while their new tiles are held back.
        await page.evaluate(() =>
            (window as any).app.frames.forEach((frame: any) =>
                frame.renderConfig.setGamma(1.0001),
            ),
        );
        await expect
            .poll(() => [watch.heldTiles(0), watch.heldTiles(1)])
            .toEqual([1, 1]);
        expect(await centers()).toEqual(before);

        watch.release();
        await expect
            .poll(async () =>
                (await centers()).every(([v], i) => v > before[i][0]),
            )
            .toBe(true);
    });

    test('Cancels a hidden blend layer in flight and skips it on the next page', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await expect
            .poll(async () => {
                const [r, g, b, a] = await centerPixel(page);
                return r > 0 && near(r, g) && b === 0 && a === 255;
            })
            .toBe(true);
        watch.hold(1);
        await showBlendMap(carta, page);
        const note = widget(page).getByTestId('channel-map-blend-note');
        await expect.poll(() => watch.heldTiles(1)).toBeGreaterThan(0);
        const hide = watch.requests.length;
        await rasterButtons(page).nth(1).click();
        await expect
            .poll(() => watch.requests.slice(hide))
            .toContainEqual({ fileId: 1, kind: 'cancel' });

        // Neither layer has seen channel 4. Only the red layer should request it.
        const nextPage = watch.requests.length;
        await setNumber(startChannel(page), 1);
        await expectChannels(page, [1, 2, 3, 4]);
        await expect
            .poll(async () => {
                const pixels = await panelPixels(page);
                return (
                    pixels.every(
                        ([r, g, b, a]) =>
                            r > 0 && g === 0 && b === 0 && a === 255,
                    ) && pixels[3][0] === 255
                );
            })
            .toBe(true);
        expect(watch.requests.slice(nextPage)).toEqual([
            { fileId: 0, kind: 'channels' },
        ]);

        watch.release();
        await rasterButtons(page).nth(1).click();
        await expect
            .poll(async () => {
                const pixels = await settledPanels(page);
                return (
                    pixels.every(([r, g]) => r > 0 && near(r, g)) &&
                    pixels[3][1] === 255
                );
            })
            .toBe(true);
        await expect
            .poll(() => watch.requests.slice(nextPage))
            .toContainEqual({ fileId: 1, kind: 'channels' });

        await expect(note).toContainText('Channels follow cube.fits');
        await widget(page)
            .getByTestId('image-dropdown')
            .selectOption({ label: '0: cube.fits' });
        await expect(note).toBeHidden();
        await expect(page.getByTestId('image-view-header-title')).toContainText(
            'cube.fits',
        );
        await expect
            .poll(async () =>
                (await panelPixels(page)).every(([r, g]) => r > 0 && g === 0),
            )
            .toBe(true);
    });

    test('Skips tile requests for an uncached page while the whole blend is hidden', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await showBlendMap(carta, page);
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(
                    ([r, g]) => r > 0 && near(r, g),
                ),
            )
            .toBe(true);
        const hide = watch.requests.length;
        await rasterButtons(page).nth(2).click();
        await expect(page.locator('#raster-canvas')).toHaveCount(0);

        // The debounced channel selection and histogram arrive after the tile
        // request throttle has run for the page with the uncached channel 4.
        await setNumber(startChannel(page), 4);
        await expectChannels(page, [4]);
        expect(
            watch.requests.slice(hide).filter(({ kind }) => kind !== 'cancel'),
        ).toEqual([]);

        const show = watch.requests.length;
        await rasterButtons(page).nth(2).click();
        await expect
            .poll(async () => (await panelPixels(page))[0])
            .toEqual([255, 255, 0, 255]);
        expect(watch.requests.slice(show)).toEqual(
            expect.arrayContaining([
                { fileId: 0, kind: 'channels' },
                { fileId: 1, kind: 'channels' },
            ]),
        );
    });

    test('Cancels in-flight map streams on exit and requests only missing single-view tiles', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await showBlendMap(carta, page);
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(
                    ([r, g]) => r > 0 && near(r, g),
                ),
            )
            .toBe(true);

        watch.hold(1);
        await setNumber(startChannel(page), 4);
        await expect(labels(page)).toHaveText(['4']);
        await expect.poll(() => watch.heldTiles(1)).toBeGreaterThan(0);
        await waitForChannelTiles(page, [4]);
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as any).app.frames.map(
                        (frame: any) => frame.channel,
                    ),
                ),
            )
            .toEqual([4, 4]);
        await expect.poll(() => remainingTiles(page)).toBeGreaterThan(0);

        const exit = watch.requests.length;
        await page.getByTestId('image-view-header-channel-map-button').click();
        await expect(labels(page)).toHaveCount(0);
        await expect
            .poll(() => watch.requests.slice(exit))
            .toEqual([
                { fileId: 0, kind: 'cancel' },
                { fileId: 1, kind: 'cancel' },
                { fileId: 1, kind: 'tiles' },
            ]);
        watch.release();
        await expect.poll(() => centerPixel(page)).toEqual([255, 255, 0, 255]);
        await expect.poll(() => remainingTiles(page)).toBe(0);
        await expect(page.getByTestId('progress-cloud')).toBeHidden();
    });

    test('Keeps the previous blend until every layer of a new channel is ready', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await expect
            .poll(async () => {
                const [r, g] = await centerPixel(page);
                return r > 0 && near(r, g);
            })
            .toBe(true);
        const before = await centerPixel(page);

        // Deliver red for channel 1 while green's tiles and histogram are held.
        watch.hold(1);
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => watch.heldTiles(1)).toBeGreaterThan(0);
        await waitForChannelTiles(page, [1]);
        expect(await centerPixel(page)).toEqual(before);

        watch.release();
        await expect
            .poll(async () => {
                const [r, g] = await centerPixel(page);
                return r > before[0] && near(r, g);
            })
            .toBe(true);
    });

    test('Advances the normal blend while the hidden layer is held back', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await expect
            .poll(async () => {
                const [r, g] = await centerPixel(page);
                return r > 0 && near(r, g);
            })
            .toBe(true);
        const [before] = await centerPixel(page);

        watch.hold(1);
        await page.getByTestId('animator-0-header-title').click();
        const next = page.getByTestId('animator-next-button');
        await next.click();
        await expect.poll(() => watch.heldTiles(1)).toBeGreaterThan(0);
        await page.getByTestId('layer-list-0-header-title').click();
        await rasterButtons(page).nth(1).click();
        const expectRedBrighterThan = (red: number) =>
            expect
                .poll(async () => {
                    const [r, g, b, a] = await centerPixel(page);
                    return r > red && g === 0 && b === 0 && a === 255;
                })
                .toBe(true);
        await expectRedBrighterThan(before);
        const [redAtChannelOne] = await centerPixel(page);

        await page.getByTestId('animator-0-header-title').click();
        await next.click();
        await expectRedBrighterThan(redAtChannelOne);
        watch.release();
    });

    test('Restores a color blending channel map after the connection drops', async ({
        page,
        baseURL,
    }) => {
        const watch = await watchTiles(page, baseURL!);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await showBlendMap(carta, page);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(
                    ([r, g]) => r > 0 && near(r, g),
                ),
            )
            .toBe(true);
        const before = await panelPixels(page);

        watch.tiles.clear();
        watch.drop();
        await retryConnection(page);
        await expect(labels(page)).toHaveCount(4);
        await expect.poll(() => settledPanels(page)).toEqual(before);

        // The resumed session streams both layers for a new page.
        await carta.selectMenuItem('Widgets', 'Channel Map Control');
        await setNumber(startChannel(page), 1);
        await expect(labels(page)).toHaveText(['1', '2', '3', '4']);
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => {
                const pixels = await settledPanels(page);
                return (
                    pixels.every(([r, g]) => r > 0 && near(r, g)) &&
                    near(pixels[0][0], before[1][0])
                );
            })
            .toBe(true);
        expect(watch.tiles.get(0)).toBeGreaterThan(0);
        expect(watch.tiles.get(1)).toBeGreaterThan(0);
    });
});
