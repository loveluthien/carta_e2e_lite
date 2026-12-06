import { expect, test } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

const cases = [
    {
        title: 'Applies a return path to map entries through the scripting API',
        returnPath: 'samples',
        expected: { success: true, response: { profile: [1, 2] } },
    },
    {
        title: 'Reports a missing literal return path with an unmatched bracket',
        returnPath: 'samples[',
        expected: {
            success: false,
            message: 'Response path not found: samples[',
        },
    },
    {
        title: 'Preserves fields alongside a toJSON alias in a map projection',
        returnPath: { id: 'id', toJSON: 'samples' },
        expected: {
            success: true,
            response: { toJSON: { id: 1 }, profile: { id: 2, toJSON: [1, 2] } },
        },
    },
];

for (const { title, returnPath, expected } of cases) {
    test(title, async ({ page, request }) => {
        await new PlaywrightDevPage(page).goto();
        await page.waitForFunction(
            () => (window as any).app.backendService.sessionId > 0,
        );
        const sessionId = await page.evaluate(() => {
            const app = (window as any).app;
            let reads = 0;
            app.scriptingResponseFixture = new Map<
                string,
                { id: number; samples: unknown }
            >([
                ['toJSON', { id: 1, samples: () => 'unexpected hook' }],
                [
                    'profile',
                    {
                        id: 2,
                        get samples() {
                            return new Float32Array([++reads, 2]);
                        },
                    },
                ],
            ]);
            return app.backendService.sessionId;
        });

        const response = await request.post(
            new URL('/api/scripting/action', page.url()).href,
            {
                data: {
                    session_id: sessionId,
                    path: '',
                    action: 'fetchParameter',
                    parameters: [
                        {
                            macroTarget: '',
                            macroVariable: 'scriptingResponseFixture',
                        },
                    ],
                    async: false,
                    return_path: returnPath,
                },
            },
        );

        expect(response.ok()).toBe(true);
        expect(await response.json()).toEqual(expected);
    });
}
