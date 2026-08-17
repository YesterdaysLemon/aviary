import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

async function expectHealthyScene(
  page: Page,
  catalogSource: "api" | "bundled" = "bundled",
) {
  await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
    "data-catalog-source",
    catalogSource,
  );
  await expect(page.getByRole("link", { name: "Portfolio" })).toHaveAttribute(
    "href",
    "https://alirezaafshan.com",
  );
  await expect(page.getByTestId("catalog-status")).toContainText(
    "3 cached residents",
  );
  const canvas = page.getByTestId("aviary-webgl");
  await expect(canvas).toHaveAttribute("data-render-ready", "true");
  await expect(canvas).toHaveAttribute("data-catalog-birds", "3");
  await expect(canvas).toHaveAttribute("data-bird-roots", "3");
  await expect(canvas).toHaveAttribute("data-fallback-birds", "0");
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api-e2e/v1/catalog", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ unsupportedFixture: true }),
    });
  });
});

test.describe("public aviary", () => {
  test("loads the typed API catalog before the bundled last-good copy", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    const catalog = await readFile(
      new URL("../../public/birds/catalog.json", import.meta.url),
      "utf8",
    );
    let apiRequests = 0;
    await page.unroute("**/api-e2e/v1/catalog");
    await page.route("**/api-e2e/v1/catalog", async (route) => {
      apiRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: catalog,
      });
    });

    await page.goto("/");
    await expectHealthyScene(page, "api");
    expect(apiRequests).toBe(1);
  });

  test("renders all verified birds and supports the primary controls", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    const errors: string[] = [];
    const failedBirdAssets: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().includes("/birds/") && response.status() >= 400) {
        failedBirdAssets.push(`${response.status()} ${response.url()}`);
      }
    });

    await page.goto("/");
    await expectHealthyScene(page);
    await expect(
      page.getByRole("heading", { name: "The aviary grows itself." }),
    ).toBeVisible();
    await expect(page.getByTestId("selected-bird-name")).toHaveText(
      "Lilac-breasted Roller",
    );

    await page.getByTestId("bird-card-keel-billed-toucan").click();
    await expect(page.getByTestId("selected-bird-name")).toHaveText(
      "Keel-billed Toucan",
    );
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-selected-bird",
      "seed-keel-billed-toucan",
    );

    await page.getByRole("tab", { name: "Archive" }).click();
    await page.getByTestId("archive-bird-gouldian-finch").click();
    await expect(page.getByTestId("selected-bird-name")).toHaveText(
      "Gouldian Finch",
    );

    await page.getByTestId("motion-toggle").click();
    await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
      "data-reduced-motion",
      "true",
    );
    const canvas = page.getByTestId("aviary-webgl");
    const initialQuality = await canvas.getAttribute("data-quality");
    expect(initialQuality).toMatch(/^(lite|balanced|high)$/);
    await page.getByTestId("quality-toggle").click();
    await expect(canvas).not.toHaveAttribute("data-quality", initialQuality!);
    await page.getByTestId("reset-camera").click();
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-selected-bird",
      "overview",
    );

    await page.keyboard.press("]");
    await expect(page.getByTestId("selected-bird-name")).toBeVisible();
    await page.keyboard.press("r");
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-selected-bird",
      "overview",
    );

    await testInfo.attach("desktop-aviary", {
      body: await page.screenshot({
        animations: "disabled",
        fullPage: true,
      }),
      contentType: "image/png",
    });
    expect(failedBirdAssets).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("exposes provenance for cached AI models", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    await page.goto("/");
    await expectHealthyScene(page);
    await page.locator("details.provenance > summary").click();
    await expect(page.getByText("P1-20260311", { exact: true })).toBeVisible();
    await expect(page.getByText("tripo", { exact: true })).toBeVisible();
    await expect(page.getByText(/tris$/)).toBeVisible();
  });

  test("keeps the aviary usable when every generated model fails to load", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    await page.route("**/birds/**/*.glb", async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "text/plain",
        body: "Intentional model failure fixture",
      });
    });
    await page.goto("/");
    const canvas = page.getByTestId("aviary-webgl");
    await expect(canvas).toHaveAttribute("data-render-ready", "true");
    await expect(canvas).toHaveAttribute("data-catalog-birds", "3");
    await expect(canvas).toHaveAttribute("data-bird-roots", "3");
    await expect(canvas).toHaveAttribute("data-fallback-birds", "3");
    await expect(page.getByTestId("selected-bird-name")).toBeVisible();
  });
});

test.describe("responsive and reduced-motion behavior", () => {
  test("keeps the mobile interface usable without horizontal overflow", async ({
    page,
  }, testInfo) => {
    test.skip(
      !testInfo.project.name.startsWith("mobile"),
      "Mobile project only.",
    );
    await page.goto("/");
    await expectHealthyScene(page);
    await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
      "data-reduced-motion",
      "false",
    );
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    const guide = page.getByTestId("catalog-panel");
    await expect(guide).toHaveClass(/is-closed/);
    await page.getByRole("button", { name: "Toggle field guide" }).click();
    await expect(guide).toHaveClass(/is-open/);
    await expect(page.getByTestId("selected-bird-name")).toBeVisible();
    await page.getByRole("button", { name: "Close field guide" }).click();
    await expect(guide).toHaveClass(/is-closed/);

    const canvas = page.getByTestId("aviary-webgl");
    await expect(canvas).toHaveAttribute("data-touch-controls", "orbit-dolly");
    await expect(canvas).toHaveAttribute("data-lod-level", "2");
    await expect
      .poll(async () =>
        canvas.evaluate((element) => getComputedStyle(element).touchAction),
      )
      .toBe("none");
    const initialCamera = await canvas.getAttribute("data-camera-position");
    expect(initialCamera).toBeTruthy();
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    const start = {
      x: bounds!.x + bounds!.width * 0.43,
      y: bounds!.y + bounds!.height * 0.43,
    };
    // Chromium's native input path verifies that OrbitControls is attached to
    // the same mobile surface whose touch policy and touch mapping are asserted
    // above. Pointer Events use that shared path for mouse, pen, and touch.
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 90, start.y + 24, { steps: 5 });
    await page.mouse.up();
    await expect(canvas).not.toHaveAttribute(
      "data-camera-position",
      initialCamera!,
    );
    await testInfo.attach("mobile-aviary", {
      body: await page.screenshot({
        animations: "disabled",
        fullPage: true,
      }),
      contentType: "image/png",
    });
  });

  test("honors the operating system reduced-motion preference", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expectHealthyScene(page);
    await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
      "data-reduced-motion",
      "true",
    );
  });

  test("matches the reviewed reduced-motion WebGL baseline", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expectHealthyScene(page);
    await expect(page.getByTestId("aviary-webgl")).toHaveScreenshot(
      "aviary-canvas.png",
    );
  });
});

test("curator route starts locked and never persists a token", async ({
  page,
}) => {
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "Curator console" }),
  ).toBeVisible();
  await expect(page.getByLabel("Curator token")).toHaveAttribute(
    "type",
    "password",
  );
  expect(
    await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
    })),
  ).toEqual({ local: 0, session: 0 });
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex/,
  );
});
