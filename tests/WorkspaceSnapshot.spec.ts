import { expect, test, type Page } from '@playwright/test';
import { load, PlaywrightDevPage } from '../utilities';
import {
    BackendGate,
    catalog,
    importCatalog,
    openWorkspace,
    save,
    start,
    WorkspaceDatabase,
    workspaceWarnings,
} from './helpers/workspace';

// Each test changes the session, saves a workspace, changes the session again, opens the workspace
// and checks that the session is as it was saved.
let database: WorkspaceDatabase;
let gate: BackendGate;
function useWorkspace() {
    test.setTimeout(90_000);
    test.beforeEach(async ({ page }) => {
        page.setDefaultTimeout(10_000);
        database = new WorkspaceDatabase();
        await database.install(page);
        gate = new BackendGate();
        await gate.install(page);
        await start(page);
    });
    test.afterEach(() => gate.release());
}

/** Runs a function on the app of the page. */
function onApp<T, A = undefined>(
    page: Page,
    run: (app: any, arg: A) => T | Promise<T>,
    arg?: A,
): Promise<T> {
    return page.evaluate(
        ({ source, arg }) =>
            new Function('app', 'arg', `return (${source})(app, arg);`)(
                (window as any).app,
                arg,
            ),
        { source: run.toString(), arg },
    ) as Promise<T>;
}

test.describe('Workspace snapshot of widgets', () => {
    useWorkspace();

    test('Saves the spectral range of the PV generator with its image after a PV image is made', async ({
        page,
    }) => {
        await load(page, 'HD163296_13CO_2-1_subimage.fits');
        const chosen = await onApp(page, async (app) => {
            app.widgetsStore.createFloatingWidgetOfType('pv-generator');
            const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
            const frame = app.frames[0];
            const values = [...frame.channelValues].sort(
                (a: number, b: number) => a - b,
            );
            const range = { min: values[3], max: values[10] };
            pv.setSpectralRange(range);
            const cut = await frame.regionSet.addRegionAsync(
                1,
                [
                    { x: 5, y: 5 },
                    { x: 30, y: 25 },
                ],
                0,
                'PV cut',
            );
            await app.requestPV(
                {
                    fileId: frame.frameInfo.fileId,
                    regionId: cut.regionId,
                    width: 3,
                    reverse: false,
                    keep: false,
                },
                frame,
                false,
            );
            return range;
        });
        const range = () =>
            onApp(page, (app) => {
                const pv = [...app.widgetsStore.pvGeneratorWidgets.values()][0];
                return { min: pv.range.min, max: pv.range.max };
            });
        await expect
            .poll(() => onApp(page, (app) => app.frames.length))
            .toBe(2);
        // The PV image is in front, and it has no spectral axis of its own.
        expect(await onApp(page, (app) => app.activeFrame.isPVImage)).toBe(
            true,
        );
        expect(await range()).toEqual(chosen);

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'pv-generator',
        );
        expect(saved.channelRange).toEqual([chosen.min, chosen.max]);
        expect(saved.channelRangeImageId).toBe(workspace.files[0].id);
    });

    test('Queries the spectral lines again, and restores the column widths, filter, sorting and selected lines', async ({
        page,
    }) => {
        let requests = 0;
        await page.route('https://splatalogue.online/**', async (route) => {
            requests++;
            await route.fulfill({
                json: ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
                    species_id: index + 1,
                    name,
                    chemical_name: name,
                    orderedFreq: `${999.99 + index * 0.005}`,
                    resolved_QNs: '1-0',
                    linelist: 'Mock',
                })),
            });
        });
        await new PlaywrightDevPage(page).selectMenuItem(
            'Widgets',
            'Spectral Line Query',
        );
        const widget = page.locator('.spectral-line-query-widget');
        await page
            .getByTestId('spectral-line-query-mode-dropdown')
            .selectOption('Range');
        await page
            .getByTestId('spectral-line-query-unit-dropdown')
            .selectOption('MHz');
        const from = page.getByTestId('spectral-line-query-from-input');
        const to = page.getByTestId('spectral-line-query-to-input');
        await from.fill('999.98');
        await from.press('Tab');
        await to.fill('1000.01');
        await to.press('Tab');
        await widget
            .getByRole('button', { name: 'Query', exact: true })
            .click();
        const info = page.getByTestId('spectral-line-query-result-info');
        await expect(info).toContainText('3');
        expect(requests).toBe(1);

        await onApp(page, (app) => {
            const query = [
                ...app.widgetsStore.spectralLineQueryWidgets.values(),
            ][0];
            query.setResultTableColumnWidth(180, 'Species');
            query.setHeaderDisplay(false, 'Chemical Name');
            // Sort by the shifted frequency, from high to low.
            query.setSortingInfo('Shifted Frequency', 1);
            query.selectSingleLine(1);
            query.setColumnFilter('Beta|Gamma', 'Species');
            query.filter();
        });
        const state = () =>
            onApp(page, (app) => {
                const query = [
                    ...app.widgetsStore.spectralLineQueryWidgets.values(),
                ][0];
                const header = (name: string) => query.controlHeader.get(name);
                return {
                    shown: query.numVisibleRows,
                    filtered: query.isDataFiltered,
                    speciesWidth: header('Species')?.columnWidth,
                    chemicalNameShown: header('Chemical Name')?.display,
                    speciesFilter: header('Species')?.filter,
                    sort: { ...query.sortingInfo },
                    selected: (
                        (query.queryResult.get(0)?.data ?? []) as boolean[]
                    ).flatMap((isSelected, row) => (isSelected ? [row] : [])),
                };
            });
        const before = await state();
        expect(before).toMatchObject({
            filtered: true,
            speciesWidth: 180,
            chemicalNameShown: false,
            speciesFilter: 'Beta|Gamma',
            sort: { columnName: 'Shifted Frequency', sortingType: 1 },
            selected: [1],
        });
        const shownText = await info.textContent();

        const workspace = await save(page, database);
        const saved: any = Object.values(workspace.plotWidgets).find(
            (config: any) => config.type === 'spectral-line-query',
        );
        expect(saved.result).toMatchObject({
            frequencyRange: [999.98, 1000.01],
            rowCount: 3,
            filtered: true,
            sort: { columnName: 'Shifted Frequency', sortingType: 1 },
            selectedRows: [1],
        });

        await onApp(page, (app) =>
            [
                ...app.widgetsStore.spectralLineQueryWidgets.values(),
            ][0].resetQueryContents(),
        );
        expect(await state()).not.toEqual(before);
        await openWorkspace(page);
        await expect.poll(state).toEqual(before);
        expect(requests).toBe(2);
        await expect(info).toHaveText(shownText!);
        expect(await workspaceWarnings(page)).toEqual([]);

        // A query that fails is reported, and the rest of the workspace opens.
        await page.unroute('https://splatalogue.online/**');
        await page.route('https://splatalogue.online/**', (route) =>
            route.fulfill({ status: 503, body: 'Injected query failure' }),
        );
        await openWorkspace(page);
        expect(
            (await workspaceWarnings(page)).some((warning: string) =>
                warning.includes('could not query the spectral lines again'),
            ),
        ).toBe(true);
    });

    test('Restores the log level and the hidden tags of the Log widget', async ({
        page,
    }) => {
        await onApp(page, (app) => app.widgetsStore.createFloatingLogWidget());
        const level = page.locator('.log-level select');
        await level.selectOption({ label: 'Warning' });
        await onApp(page, (app) => app.logStore.setHiddenTags(['render']));
        const state = () =>
            onApp(page, (app) => ({
                level: app.logStore.logLevel,
                hidden: [...app.logStore.hiddenTags],
            }));
        const before = await state();
        expect(before.hidden).toEqual(['render']);

        const workspace = await save(page, database);
        expect(workspace.log).toEqual({
            level: before.level,
            hiddenTags: ['render'],
        });

        await level.selectOption({ label: 'Debug' });
        await onApp(page, (app) => app.logStore.setHiddenTags([]));
        await openWorkspace(page);
        expect(await state()).toEqual(before);
        await expect(level.locator('option:checked')).toHaveText('Warning');
    });

    test('Shows the Show header switch of a catalog off when the restored header is hidden', async ({
        page,
    }) => {
        await importCatalog(page);
        const group = catalog(page)
            .locator('.bp6-form-group')
            .filter({ hasText: 'Show header' });
        const toggle = group.locator('input[type="checkbox"]');
        await expect(toggle).toBeChecked();
        await group.locator('.bp6-switch').click();
        await expect(toggle).not.toBeChecked();

        await save(page, database);
        await group.locator('.bp6-switch').click();
        await expect(toggle).toBeChecked();
        await openWorkspace(page);
        await expect(toggle).not.toBeChecked();
        expect(
            await onApp(
                page,
                (app) =>
                    [...app.widgetsStore.catalogWidgets.values()][0]
                        .tableSeparatorPosition,
            ),
        ).toBe('100%');
    });

    test('Restores the open Bias / Contrast section of the Render Configuration widget', async ({
        page,
    }) => {
        const widget = page.locator('.render-config-container').first();
        const button = widget.locator('.bias-contrast-button');
        await expect(button).toBeVisible();
        const isOpen = () =>
            onApp(page, (app) =>
                [...app.widgetsStore.renderConfigWidgets.values()].map(
                    (store: any) => store.isBiasContrastOpen,
                ),
            );
        expect(await isOpen()).toEqual([false]);
        await button.click();
        expect(await isOpen()).toEqual([true]);
        await expect(
            button.locator('[data-icon="double-chevron-up"]'),
        ).toBeVisible();

        await save(page, database);
        await button.click();
        expect(await isOpen()).toEqual([false]);
        await openWorkspace(page);
        expect(await isOpen()).toEqual([true]);
        await expect(
            button.locator('[data-icon="double-chevron-up"]'),
        ).toBeVisible();
    });
});
