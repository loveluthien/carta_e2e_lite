import { test, expect, type Locator, type Page } from '@playwright/test';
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

async function openSteppedMap(page: Page) {
    const carta = await openMap(page);
    // Channel step comes from carta-frontend#2863; skip on a frontend without it.
    test.skip(
        (await channelStep(page).count()) === 0,
        'Needs the Channel step control (carta-frontend#2863)',
    );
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
    spectral = true,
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
        if (spectral) {
            await imageList(page)
                .getByTestId(`image-list-${row}-matching-z`)
                .click();
        }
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
    await carta.selectMenuItem('Widgets', 'Channel Map Control');
    await toggle(page, 'Enable channel map mode');
    await expect(labels(page)).toHaveCount(4);
    await toggle(page, 'Show channel string');
    return carta;
}

// Wait until every requested tile has arrived, then read the four panels.
async function settledPanels(page: Page) {
    await expect
        .poll(() =>
            page.evaluate(() => (window as any).app.tileService.remainingTiles),
        )
        .toBe(0);
    return panelPixels(page);
}

const near = (a: number, b: number, tolerance = 2) =>
    Math.abs(a - b) <= tolerance;

// Count raster tiles per file, hold a file's tiles and histograms, and drop the connection.
async function watchTiles(page: Page) {
    const tiles = new Map<number, number>();
    const holdFiles = new Set<number>();
    const held: Array<() => void> = [];
    let drop = () => {};
    await page.routeWebSocket(
        (url) => url.port === (process.env.CARTA_PORT ?? '3102'),
        (ws) => {
            const server = ws.connectToServer();
            drop = () => {
                ws.close({ code: 1012, reason: 'Injected connection loss' });
                server.close();
            };
            ws.onMessage((message) => server.send(message));
            server.onMessage((message) => {
                const event =
                    Buffer.isBuffer(message) && message.length >= 8
                        ? message.readUInt16LE(0)
                        : undefined;
                // CARTA EventType: REGION_HISTOGRAM_DATA=23, RASTER_TILE_DATA=32,
                // RASTER_TILE_SYNC=49. Each starts with file_id, an sfixed32 field 1
                // that protobuf leaves out when it is 0.
                if (event === 23 || event === 32 || event === 49) {
                    const data = message as Buffer;
                    const fileId =
                        data.length >= 13 && data[8] === 0x0d
                            ? data.readInt32LE(9)
                            : 0;
                    if (event === 32) {
                        tiles.set(fileId, (tiles.get(fileId) ?? 0) + 1);
                    }
                    if (holdFiles.has(fileId)) {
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
        hold: (fileId: number) => holdFiles.add(fileId),
        held: () => held.length,
        release() {
            holdFiles.clear();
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
        await expect(image.locator('option')).toHaveCount(2);
        await image.selectOption({ label: '0: cube.fits' });
        await expect(labels(page)).toHaveCount(4);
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
        await expect
            .poll(() => panelPixels(page))
            .toEqual(
                blended.map(([r]) => [r, 0, expect.closeTo(r, -0.5), 255]),
            );

        // Hiding the whole blend raster empties every panel.
        await rasterButtons(page).nth(2).click();
        await expect(page.locator('#raster-canvas')).toHaveCount(0);
        await rasterButtons(page).nth(2).click();
        await expect.poll(() => panelPixels(page)).not.toEqual(blended);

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
        const center = () =>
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
        await expect
            .poll(async () => {
                const [r, g, b] = await center();
                return r > 0 && g === 0 && near(r, b);
            })
            .toBe(true);
        const before = await center();
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-next-button').click();
        await expect
            .poll(async () => (await center())[0])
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
        await carta.closeWidget('channel-map-control');
        await page.mouse.move(0, 0);
        const cells = await page.evaluate(() => {
            const map = (window as any).app.channelMapStore;
            return map.displayedFrames.map((frame: any) =>
                map.getChannelsForFrame(frame),
            );
        });
        expect(cells[0]).toEqual([0, 1, 2, 3]);
        await expect
            .poll(async () =>
                (await settledPanels(page)).map(
                    ([r, g], i) =>
                        r > 0 && (cells[1][i] === null ? g === 0 : g > 0),
                ),
            )
            .toEqual([true, true, true, true]);
        expect(
            cells[1].filter((c: number | null) => c === null).length,
        ).toBeGreaterThan(0);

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

    test('Keeps the previous image while the tiles of a new channel load', async ({
        page,
    }) => {
        // Hold back tile data and sync messages from the backend.
        let hold = false;
        const held: Array<() => void> = [];
        await page.routeWebSocket(
            (url) => url.port === (process.env.CARTA_PORT ?? '3102'),
            (ws) => {
                const server = ws.connectToServer();
                ws.onMessage((message) => server.send(message));
                server.onMessage((message) => {
                    // CARTA EventType: RASTER_TILE_DATA=32, RASTER_TILE_SYNC=49.
                    const event =
                        Buffer.isBuffer(message) && message.length >= 8
                            ? message.readUInt16LE(0)
                            : undefined;
                    if (hold && (event === 32 || event === 49)) {
                        held.push(() => ws.send(message));
                        return;
                    }
                    ws.send(message);
                });
            },
        );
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

        hold = true;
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
        await page.waitForTimeout(500);
        expect(held.length).toBeGreaterThan(0);
        expect(await centers()).toEqual(before);

        hold = false;
        held.splice(0).forEach((send) => send());
        await expect
            .poll(async () =>
                (await centers()).every(([v], i) => v > before[i][0]),
            )
            .toBe(true);
    });

    test('Streams tiles only for the visible blend layers and names the channel reference', async ({
        page,
    }) => {
        const watch = await watchTiles(page);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await expect(
            widget(page).getByTestId('channel-map-blend-note'),
        ).toContainText('Channels follow cube.fits');
        const both = await settledPanels(page);
        expect(both.every(([r, g]) => r > 0 && near(r, g))).toBe(true);

        // A hidden layer gets no tiles for the next page.
        await rasterButtons(page).nth(1).click();
        watch.tiles.clear();
        await setNumber(startChannel(page), 1);
        await expect(labels(page)).toHaveText(['1', '2', '3', '4']);
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(([r, g]) => r > 0 && g === 0),
            )
            .toBe(true);
        expect(watch.tiles.get(0)).toBeGreaterThan(0);
        expect(watch.tiles.get(1)).toBeUndefined();

        // Showing it again requests its tiles.
        await rasterButtons(page).nth(1).click();
        await expect
            .poll(async () =>
                (await settledPanels(page)).every(
                    ([r, g]) => r > 0 && near(r, g),
                ),
            )
            .toBe(true);
        expect(watch.tiles.get(1)).toBeGreaterThan(0);

        // A hidden blend raster gets no tiles at all.
        await page.mouse.move(0, 0);
        await rasterButtons(page).nth(2).click();
        await expect(page.locator('#raster-canvas')).toHaveCount(0);
        watch.tiles.clear();
        await setNumber(startChannel(page), 0);
        await expect(labels(page)).toHaveText(['0', '1', '2', '3']);
        await page.waitForTimeout(1000);
        expect([...watch.tiles.values()]).toEqual([]);
        await carta.closeWidget('channel-map-control');
        await rasterButtons(page).nth(2).click();
        await page.mouse.move(0, 0);
        await expect.poll(() => settledPanels(page)).toEqual(both);
    });

    test('Keeps the previous blend until every layer of a new channel is ready', async ({
        page,
    }) => {
        const watch = await watchTiles(page);
        await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
        await toggle(page, 'Enable channel map mode');
        await expect(labels(page)).toHaveCount(0);
        const center = () =>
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
        await expect
            .poll(async () => {
                const [r, g] = await center();
                return r > 0 && near(r, g);
            })
            .toBe(true);
        const before = await center();

        // Hold the green layer's tiles and histogram; the red layer's arrive.
        watch.hold(1);
        await page.getByTestId('animator-0-header-title').click();
        await page.getByTestId('animator-next-button').click();
        await expect.poll(() => watch.held()).toBeGreaterThan(0);
        await expect
            .poll(() =>
                page.evaluate(
                    () =>
                        (window as any).app.frames[0].renderConfig.histChannel,
                ),
            )
            .toBe(1);
        await page.waitForTimeout(500);
        expect(await center()).toEqual(before);

        watch.release();
        await expect
            .poll(async () => {
                const [r, g] = await center();
                return r > before[0] && near(r, g);
            })
            .toBe(true);
    });

    test('Restores a color blending channel map after the connection drops', async ({
        page,
    }) => {
        const watch = await watchTiles(page);
        const carta = await openBlend(
            page,
            ['cube.fits', 'stokes.Q.fits'],
            [
                ['#ff0000', 16],
                ['#00ff00', 32],
            ],
        );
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
