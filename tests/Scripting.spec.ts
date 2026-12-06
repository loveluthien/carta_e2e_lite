import { expect, test } from '../fixtures';
import { PlaywrightDevPage } from '../utilities';

test('Applies a return path to map entries through the scripting API', async ({
    page,
    request,
}) => {
    await new PlaywrightDevPage(page).goto();
    await page.waitForFunction(
        () => (window as any).app.backendService.sessionId > 0,
    );
    const sessionId = await page.evaluate(() => {
        const app = (window as any).app;
        let reads = 0;
        app.scriptingResponseFixture = new Map<string, { samples: unknown }>([
            ['toJSON', { samples: () => 'unexpected hook' }],
            [
                'profile',
                {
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
                return_path: 'samples',
            },
        },
    );

    expect(response.ok()).toBe(true);
    expect(await response.json()).toEqual({
        success: true,
        response: { profile: [1, 2] },
    });
});
