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
  await expect(page.getByTestId("catalog-status")).toContainText(
    "3 cached residents",
  );
  const canvas = page.getByTestId("aviary-webgl");
  await expect(canvas).toHaveAttribute("data-render-ready", "true");
  await expect(canvas).toHaveAttribute("data-catalog-birds", "3");
  await expect(canvas).toHaveAttribute("data-bird-roots", "3");
  await expect(canvas).toHaveAttribute("data-fallback-birds", "0");
  await expect(canvas).toHaveAttribute("data-catalog-rigged-birds", "3");
  await expect(canvas).toHaveAttribute("data-habitat", "living");
  await expect(canvas).toHaveAttribute("data-habitat-draw-calls", "16");
  await expect(canvas).toHaveAttribute("data-camera-mode", "overview");
}

async function expectActiveSkeletalBirds(page: Page) {
  const canvas = page.getByTestId("aviary-webgl");
  await expect(canvas).toHaveAttribute("data-rigged-birds", "3", {
    timeout: 60_000,
  });
  await expect(canvas).toHaveAttribute("data-rig-profiled-birds", "3");
  await expect(canvas).toHaveAttribute("data-rig-channels", "29");
  await expect(canvas).toHaveAttribute(
    "data-animation-system",
    "avian-skeletal-v1",
  );
}

async function selectSceneQuality(
  page: Page,
  target: "high" | "balanced" | "lite",
) {
  const canvas = page.getByTestId("aviary-webgl");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await canvas.getAttribute("data-quality");
    if (current === target) return;
    expect(current).toMatch(/^(lite|balanced|high)$/);
    await page.getByTestId("quality-toggle").click();
    await expect(canvas).not.toHaveAttribute("data-quality", current!, {
      timeout: 15_000,
    });
  }
  await expect(canvas).toHaveAttribute("data-quality", target);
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
    test.slow();
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    // The first dev-client navigation can be reloaded by Vite while it
    // optimizes Three.js dependencies. Warm that client-only path under the
    // default bundled fixture so the API-precedence assertion is not coupled
    // to a development-server reload that cannot occur in the built runtime.
    await page.goto("/");
    await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
      "data-catalog-source",
      "bundled",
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

    await page.reload();
    await expectHealthyScene(page, "api");
    await selectSceneQuality(page, "balanced");
    await expectActiveSkeletalBirds(page);
    expect(apiRequests).toBe(1);
  });

  test("keeps a sixth selected resident inside the five-bird scene window", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    const bundledCatalog = JSON.parse(
      await readFile(
        new URL("../../public/birds/catalog.json", import.meta.url),
        "utf8",
      ),
    ) as {
      version: string;
      generatedAt: string;
      birds: Array<
        Record<string, unknown> & {
          id: string;
          slug: string;
          commonName: string;
          scientificName: string;
          assets: Record<string, unknown> & {
            model: Record<string, unknown> & { url: string };
          };
          animation: Record<string, unknown>;
        }
      >;
    };
    const growthBirds = Array.from({ length: 6 }, (_, index) => {
      const source = bundledCatalog.birds[index % bundledCatalog.birds.length];
      const number = index + 1;
      return {
        ...source,
        id: `growth-bird-${number}`,
        slug: `growth-bird-${number}`,
        commonName: `Growth Bird ${number}`,
        scientificName: `Avis incrementum ${number}`,
        featured: index === 0,
        assets: {
          ...source.assets,
          model: { ...source.assets.model, url: "" },
          riggedModel: undefined,
          lods: [],
        },
        animation: {
          ...source.animation,
          capabilities: ["perch"],
          rig: undefined,
        },
      };
    });

    await page.unroute("**/api-e2e/v1/catalog");
    await page.route("**/api-e2e/v1/catalog", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify({
          version: "growth-window-e2e",
          generatedAt: bundledCatalog.generatedAt,
          birds: growthBirds,
        }),
      });
    });

    await page.goto("/");
    await expect(page.getByTestId("canopy-slice-app")).toHaveAttribute(
      "data-catalog-source",
      "api",
    );
    await expect(page.getByTestId("catalog-status")).toContainText(
      "6 cached residents",
    );
    const canvas = page.getByTestId("aviary-webgl");
    await expect(canvas).toHaveAttribute("data-render-ready", "true");
    await expect(canvas).toHaveAttribute("data-catalog-birds", "6");
    await expect(canvas).toHaveAttribute("data-bird-roots", "5");
    await expect(canvas).toHaveAttribute("data-catalog-rigged-birds", "0");
    await expect(canvas).toHaveAttribute(
      "data-scene-birds",
      "growth-bird-1,growth-bird-2,growth-bird-3,growth-bird-4,growth-bird-5",
    );
    const cameraBefore = await canvas.getAttribute("data-camera-position");
    expect(cameraBefore).toBeTruthy();

    await page.getByTestId("bird-card-growth-bird-6").click();
    await expect(page.getByTestId("selected-bird-name")).toHaveText(
      "Growth Bird 6",
    );
    await expect(canvas).toHaveAttribute("data-selected-bird", "growth-bird-6");
    await expect(canvas).toHaveAttribute("data-camera-mode", "focus");
    await expect(canvas).toHaveAttribute("data-focused-scene-slot", "4");

    const expectedSceneBirds =
      "growth-bird-1,growth-bird-2,growth-bird-3,growth-bird-4,growth-bird-6";
    await expect(canvas).toHaveAttribute(
      "data-scene-birds",
      expectedSceneBirds,
    );
    await expect(canvas).toHaveAttribute(
      "data-habitat-birds",
      expectedSceneBirds,
    );
    await expect(canvas).toHaveAttribute(
      "data-scene-slots",
      "0:growth-bird-1,1:growth-bird-2,2:growth-bird-3,3:growth-bird-4,4:growth-bird-6",
    );
    await expect(canvas).not.toHaveAttribute(
      "data-camera-position",
      cameraBefore!,
    );

    const slots = (await canvas.getAttribute("data-scene-slots"))!
      .split(",")
      .map((entry) => entry.split(":"));
    expect(slots).toHaveLength(5);
    expect(new Set(slots.map(([slot]) => slot)).size).toBe(5);
    expect(new Set(slots.map(([, id]) => id)).size).toBe(5);
  });

  test("renders all verified birds and supports the primary controls", async ({
    page,
  }, testInfo) => {
    test.slow();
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
    await selectSceneQuality(page, "balanced");
    await expectActiveSkeletalBirds(page);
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
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-camera-mode",
      "focus",
    );
    const focusedCamera = await page
      .getByTestId("aviary-webgl")
      .getAttribute("data-camera-position");
    expect(focusedCamera).toBeTruthy();
    await page
      .getByTestId("aviary-webgl")
      .click({ force: true, position: { x: 12, y: 12 } });
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-camera-mode",
      "overview",
    );
    await expect(page.getByTestId("aviary-webgl")).not.toHaveAttribute(
      "data-camera-position",
      focusedCamera!,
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
      "data-camera-mode",
      "overview",
    );

    await page.keyboard.press("]");
    await expect(page.getByTestId("selected-bird-name")).toBeVisible();
    await page.keyboard.press("r");
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-camera-mode",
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

  test("falls through a bad rig to quality-specific cached LODs", async ({
    page,
  }, testInfo) => {
    test.slow();
    test.skip(
      testInfo.project.name.startsWith("mobile"),
      "Desktop project only.",
    );
    const requestedModels: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(".glb")) requestedModels.push(request.url());
    });
    await page.route("**/*-rigged.glb", async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "text/plain",
        body: "Intentional rig-only failure fixture",
      });
    });

    await page.goto("/");
    const canvas = page.getByTestId("aviary-webgl");
    await expect(canvas).toHaveAttribute("data-render-ready", "true");
    await selectSceneQuality(page, "balanced");
    await expect(canvas).toHaveAttribute("data-fallback-birds", "0");
    await expect(canvas).toHaveAttribute("data-rigged-birds", "0");
    await expect(canvas).toHaveAttribute("data-rig-profiled-birds", "0");
    await expect(canvas).toHaveAttribute("data-rig-channels", "0");
    await expect(canvas).toHaveAttribute("data-animation-system", "static-lod");
    await expect
      .poll(
        () => requestedModels.filter((url) => url.includes("-lod1.glb")).length,
      )
      .toBe(3);
    await expect(canvas).toHaveAttribute("data-fallback-birds", "0");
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
    await expect(canvas).toHaveAttribute("data-habitat-profile", "lite");
    await expect(canvas).toHaveAttribute("data-rigged-birds", "0");
    await expect(canvas).toHaveAttribute("data-rig-profiled-birds", "0");
    await expect(canvas).toHaveAttribute("data-rig-channels", "0");
    await expect(canvas).toHaveAttribute("data-animation-system", "static-lod");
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
    await expect(page.getByTestId("aviary-webgl")).toHaveAttribute(
      "data-habitat-motion",
      "static",
    );
    const canvas = page.getByTestId("aviary-webgl");
    const cameraBefore = await canvas.getAttribute("data-camera-position");
    const pixelsBefore = await canvas.screenshot();
    await page.keyboard.press("ArrowRight");
    await expect(canvas).not.toHaveAttribute(
      "data-camera-position",
      cameraBefore!,
    );
    const pixelsAfter = await canvas.screenshot();
    expect(pixelsAfter.equals(pixelsBefore)).toBe(false);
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

test("curator must reconfirm a calibrated rig before publishing", async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name.startsWith("mobile"),
    "Desktop project only.",
  );

  const candidateId = "83a6f1fd-597a-4c06-bf79-5452d7b69682";
  const token = "e2e-curator-token";
  const inspectedRigChannels = {
    head: [] as string[],
    spine: ["tripo::Spine_0", "tripo::Spine_1"],
    leftLimb: [
      "tripo::0_Left_Limb_0",
      "tripo::0_Left_Limb_1",
      "tripo::0_Left_Limb_2",
    ],
    rightLimb: [
      "tripo::0_Right_Limb_0",
      "tripo::0_Right_Limb_1",
      "tripo::0_Right_Limb_2",
    ],
  };
  const jointNames = [
    "tripo::Head_0",
    "tripo::Head_1",
    "tripo::Head_2",
    ...Object.values(inspectedRigChannels).flat(),
  ];
  const reviewedRigChannels = {
    ...inspectedRigChannels,
    head: ["tripo::Head_0"],
  };
  const inspection = {
    candidateId,
    status: "review_required",
    species: {
      slug: "lilac-breasted-roller",
      commonName: "Lilac-breasted Roller",
      personality: "calm",
      displayScale: 1,
    },
    technicalPassed: true,
    silhouettePassed: true,
    gates: [
      {
        name: "rig_runtime_channels",
        passed: false,
        message: "Curator assignment is required for opaque head joints.",
      },
    ],
    rigging: {
      passed: false,
      runtimeChannelsPassed: false,
      jointNames,
      channels: inspectedRigChannels,
      placement: {
        restYaw: -2.33,
        perchAnchor: 0.131,
        perchOffset: [0, 0, 0],
        gripRadius: 0.075,
      },
      curatorReviewRequired: true,
      curatorReviewReasons: [
        "Verify toe contact and model orientation on the review perch.",
        "Watch the conservative head and spine pose for deformation.",
      ],
    },
    rawAssets: [],
    derivatives: [
      {
        role: "rigged_model",
        sha256:
          "e4c52f95442d086031890280159af893e4e2f3ee41265c7f87911e3280be9da0",
        bytes: 1_421_324,
        filename: "lilac-breasted-roller-rigged.glb",
        mediaType: "model/gltf-binary",
        url: "/birds/e4c52f95442d086031890280159af893e4e2f3ee41265c7f87911e3280be9da0/lilac-breasted-roller-rigged.glb",
      },
    ],
  };
  let approvalBody: Record<string, unknown> | null = null;
  let releaseRigLoad!: () => void;
  const rigLoadGate = new Promise<void>((resolve) => {
    releaseRigLoad = resolve;
  });

  await page.route(
    "**/birds/e4c52f95442d086031890280159af893e4e2f3ee41265c7f87911e3280be9da0/lilac-breasted-roller-rigged.glb",
    async (route) => {
      await rigLoadGate;
      await route.continue();
    },
  );
  let approvalRestYaw = Number.NaN;

  await page.route("**/api-e2e/v1/admin/**", async (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe(`Bearer ${token}`);
    const path = new URL(request.url()).pathname.replace(
      "/api-e2e/v1/admin",
      "",
    );
    let response: unknown;

    if (request.method() === "GET" && path === "/runs") {
      response = { runs: [] };
    } else if (request.method() === "GET" && path === "/catalog/releases") {
      response = { releases: [] };
    } else if (request.method() === "GET" && path === "/publications") {
      response = { publications: [] };
    } else if (
      request.method() === "GET" &&
      path === `/candidates/${candidateId}`
    ) {
      response = inspection;
    } else if (
      request.method() === "POST" &&
      path === `/candidates/${candidateId}/approve`
    ) {
      approvalBody = request.postDataJSON() as Record<string, unknown>;
      approvalRestYaw = Number(
        (approvalBody.rigPlacement as Record<string, unknown>).restYaw,
      );
      response = { candidate: { id: candidateId, status: "published" } };
    } else {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: { message: `Unmocked ${path}` } }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await page.goto("/admin", { waitUntil: "networkidle" });
  const tokenInput = page.getByLabel("Curator token");
  const unlock = page.getByRole("button", { name: "Unlock" });
  await tokenInput.fill(token);
  await expect(unlock).toBeEnabled();
  await unlock.click();
  await expect(page.getByTestId("curator-console")).toBeVisible();

  await page.getByLabel("Candidate UUID").fill(candidateId);
  await page.getByTestId("inspect-candidate").click();
  await expect(page.getByTestId("candidate-inspection")).toBeVisible();

  await expect(page.getByTestId("rig-channel-map")).toBeVisible();
  await expect(
    page.getByText(/Assign at least one unique Head joint/),
  ).toBeVisible();
  await page
    .getByLabel("Motion channel for tripo::Head_0")
    .selectOption("head");

  const preview = page.getByTestId("rig-review-preview");
  await expect(preview).toBeVisible();
  await expect(preview.locator("canvas")).toBeVisible();

  const approve = page.getByRole("button", { name: "Approve & publish" });
  const rigConfirmation = page.getByLabel(
    /I orbited around the bind pose, verified toe contact/,
  );
  const restYaw = page.locator("#rig-rest-yaw");

  await expect(approve).toBeDisabled();
  await expect(rigConfirmation).toBeDisabled();
  await expect(page.getByTestId("rig-preview-status")).toContainText(
    "Loading and verifying",
  );
  releaseRigLoad();
  await expect(page.getByTestId("rig-preview-status")).toContainText(
    "Verified skinned rig loaded",
  );
  await expect(rigConfirmation).toBeEnabled();
  await expect(rigConfirmation).not.toBeChecked();
  await rigConfirmation.check();
  await expect(approve).toBeEnabled();

  const yawOutput = page.locator('label[for="rig-rest-yaw"] output');
  const initialYaw = await restYaw.inputValue();
  const initialYawOutput = await yawOutput.textContent();
  await restYaw.press("ArrowRight");
  await expect(restYaw).not.toHaveValue(initialYaw);
  await expect(yawOutput).not.toHaveText(initialYawOutput!);
  const calibratedYaw = Number(await restYaw.inputValue());
  await expect(rigConfirmation).not.toBeChecked();
  await expect(approve).toBeDisabled();

  await rigConfirmation.check();
  await approve.click();
  await expect.poll(() => approvalBody).not.toBeNull();
  expect(approvalBody).toMatchObject({
    confirmRigReview: true,
    rigPlacement: {
      perchAnchor: 0.131,
      perchOffset: [0, 0, 0],
      gripRadius: 0.075,
    },
    rigChannels: reviewedRigChannels,
  });
  expect(approvalRestYaw).toBeCloseTo(calibratedYaw);
});
