import { test, expect, Browser, BrowserContext, Page } from '@playwright/test';

async function joinTable(page: Page, tableUrl: string, guestName: string) {
    await page.goto(tableUrl);
    await page.evaluate(() => localStorage.clear());
    await page.reload();

    const guestNameInput = page.locator('#guestName');
    await expect(guestNameInput).toBeVisible({ timeout: 15000 });
    await guestNameInput.fill(guestName);
    await page.getByRole('button', { name: /Join Table & Browse Menu/i }).click();
    await expect(guestNameInput).toBeHidden({ timeout: 10000 });
    await expect(page.getByPlaceholder('Search the menu…')).toBeVisible();
}

async function loginStaffFloor(page: Page) {
    await page.goto('/staff/garnish-annex/floor');
    const liveMap = page.getByText('Live Floor Map');
    if (await liveMap.isVisible({ timeout: 2000 }).catch(() => false)) {
        return;
    }
    const waiterPresetBtn = page.getByRole('button', { name: /waiter/i });
    await expect(waiterPresetBtn).toBeVisible({ timeout: 10000 });
    await waiterPresetBtn.click();
    await expect(liveMap).toBeVisible({ timeout: 10000 });
}

async function resetTableIfActive(browser: Browser, tableCode: string) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
        await loginStaffFloor(page);
        const floorMapSection = page.locator('section:has-text("Live Floor Map")');
        const tableTile = floorMapSection.getByRole('button', { name: new RegExp(`^${tableCode},`) });
        await expect(tableTile).toBeVisible({ timeout: 10000 });
        await tableTile.click();

        await expect(page.getByRole('button', { name: /Reset \/ Free This Table/i })).toBeVisible({ timeout: 5000 });
        page.once('dialog', (dialog) => dialog.accept());
        await page.getByRole('button', { name: /Reset \/ Free This Table/i }).click();
        await page.waitForTimeout(800);
    } finally {
        await context.close();
    }
}

test.describe('Host Mode (Mehmaan Mode) E2E Suite', () => {
    test.beforeEach(async ({ isMobile }) => {
        test.skip(isMobile, 'Host Mode multi-context and staff override suite runs on Desktop Chrome');
    });

    test('Multi-Phone Host Mode (Option A): privacy-first Host, Realtime hide on Guest, KOT lock, and Peek toggle', async ({
        browser,
    }) => {
        await resetTableIfActive(browser, 'T2');

        const contextA: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const contextB: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const hostPage = await contextA.newPage();
        const guestPage = await contextB.newPage();

        try {
            // 1. Both devices join Table T2
            await joinTable(hostPage, '/r/garnish-annex/t/T2', 'Aarav (Host)');
            await joinTable(guestPage, '/r/garnish-annex/t/T2', 'Rohan (Guest)');

            // Verify prices are initially visible on both phones
            await expect(hostPage.locator('main').getByText(/₹\d+/).first()).toBeVisible({ timeout: 10000 });
            await expect(guestPage.locator('main').getByText(/₹\d+/).first()).toBeVisible({ timeout: 10000 });

            // 2. Host activates Multi-Phone Host Mode (Option A)
            await hostPage.getByRole('button', { name: /^Host Mode$/i }).click();
            await expect(hostPage.getByRole('heading', { name: /Host Your Table/i })).toBeVisible({ timeout: 5000 });

            const multiPhoneOption = hostPage.getByRole('button', { name: /Multi-Phone Host Mode/i });
            if (await multiPhoneOption.isVisible().catch(() => false)) {
                await multiPhoneOption.click();
            }
            await hostPage.getByRole('button', { name: /Turn on Host Mode/i }).click();

            // 3. Context A (Host - Option A): prices hidden by default, Host Mode ON pill + Peek toggle visible
            await expect(hostPage.getByText('Host Mode ON')).toBeVisible({ timeout: 10000 });
            await expect(hostPage.locator('main').getByText(/₹\d+/)).toHaveCount(0);

            // Toggle Peek ₹ on Host screen
            await hostPage.getByRole('button', { name: /Peek prices on my screen/i }).click();
            await expect(hostPage.locator('main').getByText(/₹\d+/).first()).toBeVisible({ timeout: 5000 });

            // Toggle Hide back
            await hostPage.getByRole('button', { name: /Hide prices on my screen/i }).click();
            await expect(hostPage.locator('main').getByText(/₹\d+/)).toHaveCount(0);

            // 4. Context B (Guest): immediately hides prices & shows hospitality banner via Realtime
            await expect(guestPage.getByText(/You're being hosted today/i).first()).toBeVisible({ timeout: 10000 });
            await expect(guestPage.locator('main').getByText(/₹\d+/)).toHaveCount(0);

            // Guest adds a dish to Shared Cart -> prices hidden & KOT Place Table Order locked
            await guestPage.getByRole('button', { name: /ADD/i }).first().click();
            const addToCartBtn = guestPage.getByRole('button', { name: /Add to Table Cart/i });
            await expect(addToCartBtn).toBeVisible({ timeout: 5000 });
            await addToCartBtn.click();
            await expect(addToCartBtn).toBeHidden({ timeout: 5000 });

            const viewCartBar = guestPage.getByRole('complementary', { name: /Shared Table Cart/i });
            await expect(viewCartBar).toBeVisible({ timeout: 5000 });
            await expect(viewCartBar.getByText(/Prices hidden/i)).toBeVisible();
            await viewCartBar.getByText(/View Cart/i).click();

            await expect(guestPage.getByRole('heading', { name: 'Shared Table Cart' })).toBeVisible();
            await expect(guestPage.getByText(/Waiting for Host to send order to kitchen/i)).toBeVisible();
            await expect(guestPage.getByRole('button', { name: /Place Table Order/i })).toHaveCount(0);

            // Close guest cart, Host places the order so we can verify Split Bill is hidden in Host Mode
            await guestPage.getByRole('button', { name: /Close cart drawer/i }).click();

            const hostCartBar = hostPage.getByRole('complementary', { name: /Shared Table Cart/i });
            await expect(hostCartBar).toBeVisible({ timeout: 10000 });
            await hostCartBar.getByText(/View Cart/i).click();
            await hostPage.getByRole('button', { name: /Place Table Order/i }).click();

            // Live Order Tracker opens on Host -> open Review & Pay Bill -> Split Bill tabs must be hidden
            await expect(hostPage.getByRole('heading', { name: 'Live Status Tracker' })).toBeVisible({ timeout: 10000 });
            await hostPage.getByRole('button', { name: /Review & Pay Bill/i }).click();
            await expect(hostPage.getByRole('heading', { name: 'Review & Pay Bill' })).toBeVisible({ timeout: 5000 });
            await expect(hostPage.getByRole('button', { name: 'Split Equally' })).toHaveCount(0);
            await expect(hostPage.getByRole('button', { name: 'By Person' })).toHaveCount(0);
        } finally {
            await contextA.close();
            await contextB.close();
            await resetTableIfActive(browser, 'T2');
        }
    });

    test('Single-Phone Pass-Around Mode: 4-digit PIN locks prices, rejects wrong PIN, and unlocks bill on valid PIN', async ({
        browser,
    }) => {
        await resetTableIfActive(browser, 'T3');

        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();

        try {
            await joinTable(page, '/r/garnish-annex/t/T3', 'Vikram (Host)');

            // 1. Activate Pass-Around Mode with 4-digit PIN (4321)
            await page.getByRole('button', { name: /^Host Mode$/i }).click();
            await expect(page.getByRole('heading', { name: /Host Your Table/i })).toBeVisible({ timeout: 5000 });
            const passAroundOption = page.getByRole('button', { name: /Pass-Around Phone Mode/i });
            if (await passAroundOption.isVisible().catch(() => false)) {
                await passAroundOption.click();
            }
            const pinInput = page.getByLabel(/Set a 4-Digit Host PIN/i);
            await expect(pinInput).toBeVisible({ timeout: 5000 });
            await pinInput.fill('4321');
            await page.getByRole('button', { name: /Turn on Host Mode/i }).click();

            // Prices hide on the same phone
            await expect(page.getByText('Host Mode ON')).toBeVisible({ timeout: 10000 });
            await expect(page.locator('main').getByText(/₹\d+/)).toHaveCount(0);

            // 2. Add a dish and unlock with PIN to place order
            await page.getByRole('button', { name: /ADD/i }).first().click();
            await page.getByRole('button', { name: /Add to Table Cart/i }).click();

            const viewCartBar = page.getByRole('complementary', { name: /Shared Table Cart/i });
            await expect(viewCartBar).toBeVisible({ timeout: 5000 });
            await viewCartBar.getByText(/View Cart/i).click();

            await page.getByRole('button', { name: /Unlock & Send Order/i }).click();
            const modalPin = page.getByLabel(/4-digit Host PIN/i);
            await expect(modalPin).toBeVisible({ timeout: 5000 });
            await modalPin.fill('4321');
            await page.getByRole('button', { name: /Unlock & Continue/i }).click();

            const placeOrderBtn = page.getByRole('button', { name: /Place Table Order/i });
            await expect(placeOrderBtn).toBeVisible({ timeout: 5000 });
            await placeOrderBtn.click();
            await expect(page.getByRole('heading', { name: 'Live Status Tracker' })).toBeVisible({ timeout: 10000 });

            // 3. Reload so unlocked PIN state is cleared (simulating handing phone back) -> test Unlock Bill
            await page.reload();
            await expect(page.getByText('Host Mode ON')).toBeVisible({ timeout: 10000 });
            const trackerBar = page.getByRole('complementary', { name: /Live Order Status/i });
            await expect(trackerBar).toBeVisible({ timeout: 10000 });
            await trackerBar.click();

            await page.getByRole('button', { name: /Unlock Bill/i }).click();
            await expect(page.getByRole('heading', { name: 'Unlock Bill' })).toBeVisible({ timeout: 5000 });

            // Reject incorrect PIN
            const billPinInput = page.getByLabel(/4-digit Host PIN/i);
            await billPinInput.fill('9999');
            await page.getByRole('button', { name: /^Unlock Bill$/i }).click();
            await expect(page.getByRole('alert')).toBeVisible({ timeout: 5000 });

            // Accept valid PIN -> reveal itemized prices and payment controls
            await billPinInput.fill('4321');
            await page.getByRole('button', { name: /^Unlock Bill$/i }).click();
            await expect(page.getByText(/Total bill/i)).toBeVisible({ timeout: 10000 });
            await expect(page.getByRole('button', { name: /Pay via UPI/i })).toBeVisible();
        } finally {
            await context.close();
            await resetTableIfActive(browser, 'T3');
        }
    });

    test('Staff Override: Floor waiter disables Host Mode and guest screen immediately restores normal prices', async ({
        browser,
    }) => {
        await resetTableIfActive(browser, 'T4');

        const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const staffContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const guestPage = await guestContext.newPage();
        const staffPage = await staffContext.newPage();

        try {
            // 1. Guest joins T4 and activates Host Mode
            await joinTable(guestPage, '/r/garnish-annex/t/T4', 'Meera (Host)');
            await guestPage.getByRole('button', { name: /^Host Mode$/i }).click();
            await expect(guestPage.getByRole('heading', { name: /Host Your Table/i })).toBeVisible({ timeout: 5000 });
            const multiPhoneOption = guestPage.getByRole('button', { name: /Multi-Phone Host Mode/i });
            if (await multiPhoneOption.isVisible().catch(() => false)) {
                await multiPhoneOption.click();
            }
            await guestPage.getByRole('button', { name: /Turn on Host Mode/i }).click();
            await expect(guestPage.getByText('Host Mode ON')).toBeVisible({ timeout: 10000 });
            await expect(guestPage.locator('main').getByText(/₹\d+/)).toHaveCount(0);

            // 2. Staff opens Floor Dashboard -> sees Host Mode ON badge -> disables Host Mode via Staff Override
            await loginStaffFloor(staffPage);
            const floorMapSection = staffPage.locator('section:has-text("Live Floor Map")');
            const table4Tile = floorMapSection.getByRole('button', { name: /^T4,/ });
            await expect(table4Tile).toBeVisible({ timeout: 10000 });
            await expect(table4Tile.getByText(/Host Mode ON/i)).toBeVisible({ timeout: 10000 });
            await table4Tile.click();

            const overrideBtn = staffPage.getByRole('button', { name: /Disable Host Mode \(Staff Override\)/i });
            await expect(overrideBtn).toBeVisible({ timeout: 5000 });
            await overrideBtn.click();
            await expect(staffPage.getByText(/Host Mode disabled\. Normal prices restored/i)).toBeVisible({ timeout: 10000 });

            // 3. Guest screen immediately restores normal prices
            await expect(guestPage.locator('main').getByText(/₹\d+/).first()).toBeVisible({ timeout: 10000 });
            await expect(guestPage.getByText('Host Mode ON')).toHaveCount(0);
        } finally {
            await guestContext.close();
            await staffContext.close();
            await resetTableIfActive(browser, 'T4');
        }
    });
});
