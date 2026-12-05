import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const distDir = resolve('dist');
const chromiumPath = spawnSync('which', ['chromium'], { encoding: 'utf8' }).stdout.trim();

if (!chromiumPath) {
  console.warn('Chromium executable not found; UI checks skipped.');
  process.exit(0);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function addGroup(page, name) {
  await page.getByRole('button', { name: '+', exact: true }).click();
  await page.getByRole('menuitem', { name: 'new group' }).click();
  await page.getByLabel('name').fill(name);
  await page.getByRole('button', { name: 'save' }).click();
}

async function addPin(page, label, url, categoryId = 'uncategorized') {
  const section =
    categoryId === 'uncategorized'
      ? page.locator('[aria-labelledby="pins-heading"] > div').first()
      : page.locator(`[data-group-id="${categoryId}"]`);

  const addButton = categoryId === 'uncategorized'
    ? section.getByRole('button', { name: 'add +' })
    : section.getByRole('button', { name: /^Add pin to / });
  await addButton.click();
  await page.getByLabel('label').fill(label);
  await page.getByLabel('url').fill(url);
  assert((await page.getByLabel('group', { exact: true }).inputValue()) === categoryId, `Add pin did not preselect ${categoryId}.`);
  await page.getByRole('button', { name: 'save' }).click();
}

async function dragBetween(page, source, target) {
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  assert(sourceBox && targetBox, 'Drag elements must be visible.');

  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
}

async function pinLabels(collection) {
  return collection.locator(':scope > [data-pin-id]').evaluateAll((elements) =>
    elements.map((element) => element.firstElementChild?.textContent?.trim().toLowerCase() ?? ''),
  );
}

async function layoutPositions(page) {
  return page.evaluate(() => ({
    pinsHeadingTop: document.querySelector('#pins-heading')?.getBoundingClientRect().top ?? null,
    uncategorizedTop: document.querySelector('[data-pin-category="uncategorized"]')?.getBoundingClientRect().top ?? null,
    groups: [...document.querySelectorAll('[data-group-id]')].map((group) => ({
      id: group.getAttribute('data-group-id'),
      top: group.getBoundingClientRect().top,
      pinsTop: group.querySelector('[data-pin-category]')?.getBoundingClientRect().top ?? null,
    })),
  }));
}

function assertSameLayout(before, after) {
  assert(before.pinsHeadingTop !== null && after.pinsHeadingTop !== null && Math.abs(before.pinsHeadingTop - after.pinsHeadingTop) <= 1, 'Pins heading shifted when layout mode changed.');
  assert(before.uncategorizedTop !== null && after.uncategorizedTop !== null && Math.abs(before.uncategorizedTop - after.uncategorizedTop) <= 1, 'Uncategorized pins shifted when layout mode changed.');
  assert(before.groups.length === after.groups.length, 'Group count changed while checking layout spacing.');

  for (const beforeGroup of before.groups) {
    const afterGroup = after.groups.find((group) => group.id === beforeGroup.id);
    assert(afterGroup && Math.abs(beforeGroup.top - afterGroup.top) <= 1, `Group ${beforeGroup.id} shifted when layout mode changed.`);
    assert(beforeGroup.pinsTop !== null && afterGroup?.pinsTop !== null && Math.abs(beforeGroup.pinsTop - afterGroup.pinsTop) <= 1, `Pins in ${beforeGroup.id} shifted when layout mode changed.`);
  }
}

const profileDir = mkdtempSync(join(tmpdir(), 'new-tab-ui-'));

try {
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromiumPath,
    headless: true,
    viewport: { width: 1366, height: 768 },
    args: [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
    ],
  });

  const page = context.pages()[0] ?? (await context.newPage());

  const outboundHttpRequests = [];
  const consoleErrors = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http')) {
      outboundHttpRequests.push(request.url());
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      consoleErrors.push(`${message.type()}: ${message.text()}`);
    }
  });

  await page.goto('chrome://newtab/');
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'settings' }).waitFor();
  assert((await page.getByRole('search').count()) === 0, 'Search UI is still visible.');
  assert((await page.getByText("what's on your mind?").count()) === 0, 'Prompt text is still visible.');

  assert((await page.getByRole('button', { name: 'add +' }).count()) === 0, 'Add controls are visible while locked.');
  assert((await page.getByRole('button', { name: '+', exact: true }).count()) === 0, 'Dock add control is visible while locked.');
  await page.getByText('no pins yet').waitFor();
  await page.getByText('no groups yet').waitFor();
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: 'Lock layout' }).waitFor();

  await page.getByRole('button', { name: '+', exact: true }).click();
  await page.getByRole('menuitem', { name: 'new pin' }).waitFor();
  await page.keyboard.press('Escape');
  assert((await page.getByRole('menuitem', { name: 'new pin' }).count()) === 0, 'Escape did not close the add menu.');
  assert(await page.evaluate(() => document.activeElement?.getAttribute('aria-haspopup') === 'menu'), 'Add menu did not restore focus to its trigger.');

  await addPin(page, 'Example', 'example.com');
  await page.getByRole('button', { name: 'example', exact: true }).waitFor();
  assert((await page.getByText('UNCATEGORIZED').count()) === 0, 'Uncategorized heading should not be rendered.');

  await addGroup(page, 'Development');
  await addGroup(page, 'Work');
  await page.getByRole('heading', { name: 'development', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'work', exact: true }).waitFor();

  await addPin(page, 'GitHub', 'github.com', 'development');
  await addPin(page, 'Spring Docs', 'spring.io', 'development');
  await addPin(page, 'Postgres', 'postgresql.org', 'development');
  await addPin(page, 'Mail', 'mail.google.com', 'work');
  await page.getByRole('button', { name: 'github', exact: true }).waitFor();

  const pinText = await page.getByRole('button', { name: 'github', exact: true }).innerText();
  assert(pinText.includes('github'), 'Pin label was not normalized to lowercase.');

  await page.getByRole('button', { name: 'github', exact: true }).hover();
  await page.getByRole('button', { name: 'Actions for github' }).click();
  await page.getByRole('menuitem', { name: 'Edit github' }).waitFor();
  await page.getByRole('menuitem', { name: 'Move github' }).waitFor();
  await page.getByRole('menuitem', { name: 'Delete github' }).waitFor();
  await page.keyboard.press('Escape');
  assert((await page.getByRole('menuitem', { name: 'Edit github' }).count()) === 0, 'Escape did not close the pin menu.');
  assert(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Actions for github'), 'Pin menu did not restore focus to its trigger.');

  await addPin(page, 'Temporary', 'temporary.example');
  let temporaryPin = page.getByRole('button', { name: 'temporary', exact: true });
  await temporaryPin.hover();
  await page.getByRole('button', { name: 'Actions for temporary' }).click();
  await page.getByRole('menuitem', { name: 'Edit temporary' }).click();
  await page.getByRole('heading', { name: 'Edit Pin' }).waitFor();
  assert(await page.evaluate(() => document.activeElement?.id === 'pin-label'), 'Edit pin dialog did not focus the label.');
  await page.getByRole('button', { name: 'save' }).focus();
  await page.keyboard.press('Tab');
  assert(await page.evaluate(() => document.activeElement?.textContent?.trim() === 'close'), 'Dialog focus was not trapped on Tab.');
  await page.keyboard.press('Escape');
  assert((await page.getByRole('heading', { name: 'Edit Pin' }).count()) === 0, 'Escape did not close the pin dialog.');
  assert(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Actions for temporary'), 'Pin dialog did not restore focus.');

  await page.getByRole('button', { name: 'Actions for temporary' }).click();
  await page.getByRole('menuitem', { name: 'Edit temporary' }).click();
  await page.getByLabel('label').fill('Temporary Edited');
  await page.getByLabel('url').fill('https://example.net/docs');
  await page.getByLabel('group', { exact: true }).selectOption('work');
  await page.getByRole('button', { name: 'save' }).click();
  temporaryPin = page.locator('[data-pin-category="work"]').getByRole('button', { name: 'temporary edited', exact: true });
  await temporaryPin.waitFor();

  await temporaryPin.hover();
  await page.getByRole('button', { name: 'Actions for temporary edited' }).click();
  await page.getByRole('menuitem', { name: 'Move temporary edited' }).click();
  assert(await page.evaluate(() => document.activeElement?.id === 'pin-category'), 'Move action did not focus the group selector.');
  await page.getByLabel('group', { exact: true }).selectOption('development');
  await page.getByRole('button', { name: 'save' }).click();
  temporaryPin = page.locator('[data-pin-category="development"]').getByRole('button', { name: 'temporary edited', exact: true });
  await temporaryPin.hover();
  await page.getByRole('button', { name: 'Actions for temporary edited' }).click();
  await page.getByRole('menuitem', { name: 'Delete temporary edited' }).click();
  await page.getByRole('heading', { name: 'Delete Pin' }).waitFor();
  await page.getByRole('button', { name: 'cancel' }).click();
  await temporaryPin.waitFor();
  await page.getByRole('button', { name: 'Actions for temporary edited' }).click();
  await page.getByRole('menuitem', { name: 'Delete temporary edited' }).click();
  await page.getByRole('button', { name: 'delete pin' }).click();
  assert((await page.getByRole('button', { name: 'temporary edited', exact: true }).count()) === 0, 'Confirmed pin deletion did not remove the pin.');

  await addGroup(page, 'Archive');
  const archiveGroup = page.locator('[data-group-id="archive"]');
  await archiveGroup.getByText('no pins', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Edit archive group' }).click();
  await page.getByLabel('name').fill('Reference');
  await page.getByRole('button', { name: 'save' }).click();
  await page.getByRole('heading', { name: 'reference', exact: true }).waitFor();
  await addPin(page, 'Reference Pin', 'reference.example', 'archive');
  await page.getByRole('button', { name: 'Delete reference group' }).click();
  await page.getByLabel('move existing pins to').selectOption('work');
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'reference', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Delete reference group' }).click();
  await page.getByLabel('move existing pins to').selectOption('work');
  await page.getByRole('button', { name: 'delete group' }).click();
  assert((await page.getByRole('heading', { name: 'reference', exact: true }).count()) === 0, 'Group deletion did not remove the group.');
  await page.locator('[data-pin-category="work"]').getByRole('button', { name: 'reference pin', exact: true }).waitFor();

  await addPin(page, 'x'.repeat(100), 'long-label.example', 'work');
  const longPin = page.locator('[data-pin-category="work"] [data-pin-id]').filter({ hasText: 'x'.repeat(40) }).first();
  const longPinGeometry = await longPin.evaluate((element) => ({ width: element.getBoundingClientRect().width, pageWidth: document.documentElement.scrollWidth, viewportWidth: window.innerWidth }));
  assert(longPinGeometry.width <= 240 && longPinGeometry.pageWidth <= longPinGeometry.viewportWidth, 'Long pin label broke the wrapping layout.');
  await page.setViewportSize({ width: 320, height: 568 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Edit mode overflows a 320px viewport.');
  const editControlGeometry = await page.evaluate(() => [...document.querySelectorAll('[data-group-controls]')].map((controls) => {
    const bounds = controls.getBoundingClientRect();
    const heading = controls.parentElement?.querySelector('h3')?.getBoundingClientRect();
    const buttons = [...controls.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
    return {
      left: bounds.left,
      right: bounds.right,
      headingRight: heading?.right ?? null,
      buttonsOverlap: buttons.some((button, index) => index > 0 && button.left < buttons[index - 1].right),
    };
  }));
  assert(editControlGeometry.every((controls) => controls.left >= 0 && controls.right <= 320), 'Group edit controls exceed a 320px viewport.');
  assert(editControlGeometry.every((controls) => controls.headingRight !== null && controls.headingRight <= controls.left), 'Group heading overlaps edit controls at 320px.');
  assert(editControlGeometry.every((controls) => !controls.buttonsOverlap), 'Group edit controls overlap at 320px.');

  await page.getByRole('button', { name: '+', exact: true }).click();
  await page.getByRole('menuitem', { name: 'new pin' }).click();
  const shortDialog = page.locator('[aria-labelledby="dialog-title"]');
  const shortDialogGeometry = await shortDialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return {
      top: bounds.top,
      bottom: bounds.bottom,
      viewportHeight: window.innerHeight,
      overflowY: getComputedStyle(element).overflowY,
    };
  });
  assert(shortDialogGeometry.top >= 0 && shortDialogGeometry.bottom <= shortDialogGeometry.viewportHeight, 'Dialog exceeds a short viewport.');
  assert(shortDialogGeometry.overflowY === 'auto', 'Dialog does not scroll internally on short viewports.');
  await page.getByRole('button', { name: 'save' }).scrollIntoViewIfNeeded();
  const saveButton = await page.getByRole('button', { name: 'save' }).boundingBox();
  assert(saveButton && saveButton.y + saveButton.height <= 568, 'Dialog actions are unreachable on a short viewport.');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 360, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Edit mode overflows a narrow viewport.');
  await page.screenshot({ path: '/tmp/new-tab-editing-narrow.png', fullPage: true });
  await page.setViewportSize({ width: 1366, height: 768 });

  assert((await page.getByRole('heading', { name: 'Weather' }).count()) === 0, 'Weather UI is still visible.');

  await page.getByRole('button', { name: 'settings' }).click();
  assert((await page.getByRole('heading', { name: 'Weather' }).count()) === 0, 'Weather settings are still visible.');
  assert((await page.getByRole('heading', { name: 'Search' }).count()) === 0, 'Search settings are still visible.');

  await page.getByLabel('font', { exact: true }).selectOption('jetbrains');
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-family').includes('JetBrainsMono Nerd Font')), 'JetBrains font aliases were not applied.');
  await page.getByLabel('font', { exact: true }).selectOption('custom');
  await page.getByLabel('custom font-family').pressSequentially('Definitely Missing Mono');
  assert((await page.getByLabel('custom font-family').inputValue()) === 'Definitely Missing Mono', 'Custom font input lost spaces while typing.');

  const importedToml = `
accent = "#445566"
cursor = "#abcdef"
foreground = "#d0d0d0"
background = "#101820"
selection_foreground = "#101820"
selection_background = "#abcdef"
color0 = "#101820"
color1 = "#cc8866"
color2 = "#889977"
color3 = "#bbaa77"
color4 = "#445566"
color5 = "#778899"
color6 = "#99aabb"
color7 = "#eeeeee"
color8 = "#334455"
color9 = "#aa5533"
color10 = "#668899"
color11 = "#aa6677"
color12 = "#aabbcc"
color13 = "#bb99aa"
color14 = "#88aa99"
color15 = "#d0d0d0"
extra_key = "ignored"
`;
  const themeFile = page.locator('#theme-file');
  await themeFile.setInputFiles({ name: 'colors.toml', mimeType: 'application/toml', buffer: Buffer.from(importedToml) });
  await page.getByText('theme imported').waitFor();
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim() === '#101820'), 'Imported background token was not applied.');
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cursor').trim() === '#abcdef'), 'Imported cursor token was not applied.');

  await themeFile.setInputFiles({ name: 'colors.toml', mimeType: 'application/toml', buffer: Buffer.from('accent = "invalid"') });
  await page.getByText(/error: missing required key|error: invalid color/).waitFor();
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim() === '#101820'), 'Invalid theme partially changed the current theme.');

  const lockSetting = page.getByLabel('lock layout by default');
  await lockSetting.check();
  assert((await page.getByRole('button', { name: 'Edit layout' }).count()) === 1, 'Settings lock did not use the global layout lock.');
  await lockSetting.uncheck();
  assert((await page.getByRole('button', { name: 'Lock layout' }).count()) === 1, 'Settings unlock did not use the global layout lock.');

  await page.getByRole('button', { name: 'reset to default' }).click();
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim() === '#121212'), 'Theme reset did not restore the bundled background.');
  await themeFile.setInputFiles({ name: 'colors.toml', mimeType: 'application/toml', buffer: Buffer.from(importedToml) });
  await page.getByText('theme imported').waitFor();
  await page.getByRole('button', { name: 'close' }).click();

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'settings' }).click();
  assert((await page.getByLabel('font', { exact: true }).inputValue()) === 'custom', 'Font selection did not survive reload.');
  assert((await page.getByLabel('custom font-family').inputValue()) === 'Definitely Missing Mono', 'Custom font did not survive reload.');
  assert(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim() === '#101820'), 'Imported theme did not survive reload.');
  const appearance = await page.evaluate(() => ({
    font: getComputedStyle(document.body).fontFamily,
    selectionBackground: getComputedStyle(document.body, '::selection').backgroundColor,
  }));
  assert(appearance.font.includes('Definitely Missing Mono') && appearance.font.includes('ui-monospace'), 'Custom font does not include a safe monospace fallback.');
  assert(appearance.selectionBackground === 'rgb(171, 205, 239)', 'Imported selection color was not applied.');
  await page.screenshot({ path: '/tmp/new-tab-settings.png', fullPage: true });
  await page.setViewportSize({ width: 360, height: 800 });
  const narrowDrawer = await page.locator('[aria-labelledby="settings-title"]').evaluate((element) => ({
    left: element.getBoundingClientRect().left,
    right: element.getBoundingClientRect().right,
    viewport: window.innerWidth,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
  assert(narrowDrawer.left >= 0 && narrowDrawer.right <= narrowDrawer.viewport && !narrowDrawer.overflow, 'Settings drawer overflows a narrow viewport.');
  await page.screenshot({ path: '/tmp/new-tab-settings-narrow.png', fullPage: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.keyboard.press('Escape');
  assert((await page.getByRole('heading', { name: 'Settings' }).count()) === 0, 'Escape did not close the settings drawer.');
  assert(await page.evaluate(() => document.activeElement?.textContent?.trim() === 'settings'), 'Settings drawer did not restore focus to its trigger.');

  assert((await page.getByRole('button', { name: /Drag .* group/ }).count()) === 2, 'Group handles are not visible while editing.');

  const developmentPins = page.locator('[data-pin-category="development"]');
  const workPins = page.locator('[data-pin-category="work"]');
  const githubPin = developmentPins.getByRole('button', { name: 'github', exact: true });
  const postgresPin = developmentPins.getByRole('button', { name: 'postgres', exact: true });
  const mailPin = workPins.getByRole('button', { name: 'mail', exact: true });

  const pageUrlBeforeEditClick = page.url();
  await githubPin.click();
  assert(page.url() === pageUrlBeforeEditClick, 'Clicking a pin while editing caused navigation.');

  await dragBetween(page, githubPin, postgresPin);
  const reorderedDevelopmentPins = await pinLabels(developmentPins);
  assert(reorderedDevelopmentPins[2]?.includes('github'), 'Pins did not reorder within their category.');

  const beforeCrossGroupDrop = await pinLabels(developmentPins);
  await dragBetween(page, developmentPins.getByRole('button', { name: 'github', exact: true }), mailPin);
  assert(JSON.stringify(await pinLabels(developmentPins)) === JSON.stringify(beforeCrossGroupDrop), 'Cross-category drop changed pin order.');

  const workHandle = page.getByRole('button', { name: 'Drag work group' });
  const developmentHandle = page.getByRole('button', { name: 'Drag development group' });
  await dragBetween(page, workHandle, developmentHandle);
  const visibleGroupOrder = await page.locator('[data-group-id]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-group-id')));
  assert(visibleGroupOrder[0] === 'work', 'Groups did not reorder.');

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'Lock layout' }).waitFor();
  const persistedGroupOrder = await page.locator('[data-group-id]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-group-id')));
  assert(persistedGroupOrder[0] === 'work', 'Group order did not survive reload.');
  const persistedDevelopmentPins = await pinLabels(page.locator('[data-pin-category="development"]'));
  assert(persistedDevelopmentPins[2]?.includes('github'), 'Pin order did not survive reload.');

  const editingLayoutPositions = await layoutPositions(page);
  await page.getByRole('button', { name: 'Lock layout' }).click();
  await page.getByRole('button', { name: 'Edit layout' }).waitFor();
  assertSameLayout(editingLayoutPositions, await layoutPositions(page));
  await page.getByRole('link', { name: /github/i }).waitFor();
  assert((await page.getByRole('button', { name: 'add +' }).count()) === 0, 'Inline add controls are visible while locked.');
  assert((await page.getByRole('button', { name: '+', exact: true }).count()) === 0, 'Dock add control is visible while locked.');
  assert((await page.getByRole('button', { name: 'edit', exact: true }).count()) === 0, 'Edit controls are visible while locked.');
  assert((await page.getByRole('button', { name: 'delete', exact: true }).count()) === 0, 'Delete controls are visible while locked.');
  assert((await page.getByRole('button', { name: /Actions for/ }).count()) === 0, 'Pin action controls are visible while locked.');
  assert((await page.getByRole('button', { name: /Drag .* group/ }).count()) === 0, 'Group handles are visible while locked.');

  const dateText = await page.locator('header div').innerText();
  assert(/^[A-Z]+ · [A-Z]{3} \d{1,2}, \d{4}$/.test(dateText), 'Date does not match the reference format.');

  const pinStyles = await page.getByRole('link', { name: /github/i }).evaluate((element) => {
    const styles = getComputedStyle(element);
    const collection = element.parentElement?.parentElement;
    const collectionStyles = collection ? getComputedStyle(collection) : null;
    return {
      borderRadius: styles.borderRadius,
      collectionDisplay: collectionStyles?.display,
      collectionFlexWrap: collectionStyles?.flexWrap,
    };
  });
  assert(pinStyles.borderRadius === '4px', 'Pins are not using the requested compact rectangular radius.');
  assert(pinStyles.collectionDisplay === 'flex' && pinStyles.collectionFlexWrap === 'wrap', 'Pin collection is not using flex-wrap.');

  const viewports = [
    { width: 320, height: 568 },
    { width: 360, height: 800 },
    { width: 390, height: 844 },
    { width: 768, height: 900 },
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

    const geometry = await page.evaluate(() => {
      const header = document.querySelector('header')?.getBoundingClientRect();
      const pins = document.querySelector('[aria-labelledby="pins-heading"]')?.getBoundingClientRect();
      const dock = document.querySelector('[aria-label="New tab controls"]')?.getBoundingClientRect();
      const dockButtonHeights = [...document.querySelectorAll('[aria-label="New tab controls"] button')]
        .map((element) => element.getBoundingClientRect().height);
      const contentBottoms = [...document.querySelectorAll('[data-group-id], [data-pin-category="uncategorized"]')]
        .map((element) => element.getBoundingClientRect().bottom);

      return {
        hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        headerCenter: header ? header.left + header.width / 2 : null,
        pinsLeft: pins?.left ?? null,
        dockLeft: dock?.left ?? null,
        dockRight: dock?.right ?? null,
        dockTop: dock?.top ?? null,
        dockButtonMinHeight: dockButtonHeights.length > 0 ? Math.min(...dockButtonHeights) : null,
        lastContentBottom: contentBottoms.length > 0 ? Math.max(...contentBottoms) : null,
        viewportWidth: window.innerWidth,
      };
    });

    assert(!geometry.hasHorizontalOverflow, `Page overflows horizontally at ${viewport.width}x${viewport.height}.`);
    assert(geometry.headerCenter !== null && Math.abs(geometry.headerCenter - viewport.width / 2) < 2, `Header is not centered at ${viewport.width}x${viewport.height}.`);
    assert(geometry.pinsLeft !== null && geometry.pinsLeft < viewport.width / 2, `Pin content is not left-aligned at ${viewport.width}x${viewport.height}.`);
    assert(geometry.dockLeft !== null && geometry.dockLeft >= 0 && geometry.dockRight !== null && geometry.dockRight <= geometry.viewportWidth, `Dock is outside the viewport at ${viewport.width}x${viewport.height}.`);
    assert(geometry.dockButtonMinHeight !== null && geometry.dockButtonMinHeight >= 36, `Dock controls are too short at ${viewport.width}x${viewport.height}.`);
    assert(geometry.dockTop !== null && geometry.lastContentBottom !== null && geometry.dockTop - geometry.lastContentBottom >= 24, `Dock overlaps content at ${viewport.width}x${viewport.height}.`);

    await page.screenshot({ path: `/tmp/new-tab-${viewport.width}x${viewport.height}.png`, fullPage: true });
  }

  const navigationPage = await context.newPage();
  await navigationPage.goto('chrome://newtab/');
  await navigationPage.getByRole('link', { name: /github/i }).waitFor();
  await navigationPage.route('https://github.com/**', (route) => route.abort());
  const navigationRequest = navigationPage.waitForRequest((request) => request.isNavigationRequest() && request.url().startsWith('https://github.com/'));
  await navigationPage.getByRole('link', { name: /github/i }).click();
  await navigationRequest;
  await navigationPage.close();

  // Minimal favicon strategy: Chrome's _favicon/ API only. No page scraping,
  // no /favicon.ico, no cross-origin fetch. Validate that live here.
  const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  await page.evaluate(async (pngBase64) => {
    const pngBytes = Uint8Array.from(atob(pngBase64), (character) => character.charCodeAt(0));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('new-tab', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('favicons', 'readwrite');
    const store = tx.objectStore('favicons');
    store.put({ domain: 'cachedtest.test', blob: new Blob([pngBytes], { type: 'image/png' }), updatedAt: Date.now() });
    store.put({ domain: 'nofavtest.test', blob: new Blob([new Uint8Array([0])]), updatedAt: Date.now() });
    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, tinyPng);

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await page.getByRole('button', { name: 'Lock layout' }).waitFor();

  await addPin(page, 'reddit', 'reddit.com');
  await addPin(page, 'youtube', 'youtube.com');
  await addPin(page, 'maps', 'maps.google.com');
  await addPin(page, 'linkedin', 'linkedin.com');
  await addPin(page, 'github', 'github.com', 'development');
  await addPin(page, 'localhost', 'http://localhost:4173/');
  await addPin(page, 'Cached', 'cachedtest.test');
  await addPin(page, 'No Fav', 'nofavtest.test');

  const cachedPin = page.locator('[data-pin-id]').filter({ hasText: 'cached' }).first();
  const noFavPin = page.locator('[data-pin-id]').filter({ hasText: 'no fav' }).first();
  await cachedPin.waitFor();
  await noFavPin.waitFor();

  // Cached favicon renders immediately from IndexedDB, symmetric with the marker cache.
  await cachedPin.locator('img').waitFor();
  const cachedSrc = await cachedPin.locator('img').getAttribute('src');
  assert(cachedSrc && cachedSrc.startsWith('blob:'), 'Cached favicon did not render from a blob URL.');

  // Marker-cached domain renders the letter fallback, no fetch attempted.
  assert((await noFavPin.locator('img').count()) === 0, 'Marker-cached domain did not render the letter fallback.');

  const corsErrors = consoleErrors.filter((entry) => /access-control|cors|blocked by/i.test(entry));
  assert(corsErrors.length === 0, `CORS/blocked console errors present: ${corsErrors.join(' | ')}`);

  const scrapedUrls = outboundHttpRequests.filter((url) => {
    const host = new URL(url).host;
    return /(reddit|youtube|maps\.google|linkedin|github|localhost|cachedtest|nofavtest)\./.test(host) || url.endsWith('/favicon.ico');
  });
  assert(scrapedUrls.length === 0, `Extension made unwanted favicon/scrape requests: ${scrapedUrls.join(' | ')}`);

  // Real-domain pins render either a favicon or the fallback, never nothing.
  const realPins = ['reddit', 'youtube', 'maps', 'linkedin', 'github', 'localhost'];
  for (const label of realPins) {
    const pin = page.locator('[data-pin-id]').filter({ hasText: label }).first();
    const imgs = await pin.locator('img').count();
    const fallbacks = await pin.locator('span[aria-hidden="true"]').count();
    assert(imgs + fallbacks === 1, `Pin ${label} rendered neither a favicon nor a fallback.`);
  }

  // Offline: cached favicon must remain visible, page fully usable.
  await context.setOffline(true);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  const cachedPinOffline = page.locator('[data-pin-id]').filter({ hasText: 'cached' }).first();
  await cachedPinOffline.locator('img').waitFor();
  const cachedSrcOffline = await cachedPinOffline.locator('img').getAttribute('src');
  assert(cachedSrcOffline && cachedSrcOffline.startsWith('blob:'), 'Cached favicon did not render while offline.');
  await page.getByRole('button', { name: 'settings' }).waitFor();
  await context.setOffline(false);

  await page.evaluate(async () => {
    await chrome.storage.local.set({ newTabState: { version: 1, groups: 'bad', pins: [{ id: 'x', url: 'javascript:alert(1)' }] } });
  });
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  assert((await page.getByText('UNCATEGORIZED').count()) === 0, 'Malformed state recovery rendered an uncategorized heading.');
  await page.getByRole('heading', { name: 'Pins', exact: true }).waitFor();
  await page.getByText('no pins yet').waitFor();

  await page.getByRole('button', { name: 'settings' }).click();
  const backupFile = page.locator('#pin-backup-file');
  const emptyBackup = { format: 'new-tab-pins', version: 1, groups: [], pins: [] };
  const backup = {
    ...emptyBackup,
    groups: [{ id: 'second', name: 'second', order: 2 }, { id: 'first', name: 'first', order: 1 }],
    pins: [
      { id: 'later', label: 'later', url: 'https://later.test/', categoryId: 'first', order: 1 },
      { id: 'earlier', label: 'earlier', url: 'https://earlier.test/', categoryId: 'first', order: 0 },
      { id: 'other', label: 'other', url: 'https://other.test/', categoryId: 'uncategorized', order: 0 },
    ],
  };
  const pickBackup = (payload) => backupFile.setInputFiles({
    name: 'pins.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)),
  });
  await pickBackup({ ...backup, version: 2 });
  await page.getByRole('alert').filter({ hasText: 'unsupported' }).waitFor();
  await pickBackup(backup);
  await page.getByText('Backup contains 3 pins and 2 groups.').waitFor();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByText('Pin backup merged.').waitFor();
  await pickBackup(backup);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByText('Pin backup merged.').waitFor();
  assert(await page.locator('[data-pin-id]').count() === 3, 'Repeated merge duplicated pins.');
  assert(await page.locator('[data-group-id]').evaluateAll((elements) => elements.map((element) => element.dataset.groupId).join()) === 'first,second', 'Merge did not preserve backup group order.');
  assert((await pinLabels(page.locator('[data-pin-category="first"]'))).join() === 'earlier,later', 'Merge did not preserve backup pin order.');

  const downloadPending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export pins' }).click();
  const download = await downloadPending;
  assert(/^new-tab-pins-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()), 'Pin backup filename is missing a date.');
  const downloadPath = await download.path();
  const exported = JSON.parse(readFileSync(downloadPath, 'utf8'));
  assert(exported.pins.length === 3 && exported.groups.length === 3 && !('preferences' in exported), 'Pin backup did not contain just pins and groups.');
  await pickBackup(emptyBackup);
  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await page.getByText('Replace your current 3 pins and 2 groups with this backup containing 0 pins and 0 groups?').waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert(await page.locator('[data-pin-id]').count() === 3, 'Cancel changed current pins.');

  await pickBackup(emptyBackup);
  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await page.evaluate(() => {
    const storage = chrome.storage.local;
    const originalSet = storage.set;
    storage.set = () => {
      storage.set = originalSet;
      return Promise.reject(new Error('Simulated storage failure'));
    };
  });
  await page.getByRole('button', { name: 'Confirm replace' }).click();
  await page.getByRole('alert').filter({ hasText: 'Could not save the pin backup' }).waitFor();
  assert(await page.locator('[data-pin-id]').count() === 3, 'Failed replace changed current pins.');
  await page.getByRole('button', { name: 'Confirm replace' }).click();
  await page.getByText('Pin backup restored.').waitFor();
  await page.getByText('no pins yet').waitFor();

  await backupFile.setInputFiles(downloadPath);
  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm replace' }).click();
  await page.getByText('Pin backup restored.').waitFor();
  await page.reload();
  await page.locator('[data-pin-id]').first().waitFor();
  assert(await page.locator('[data-pin-id]').count() === 3, 'Imported pins did not survive reload.');
  assert((await pinLabels(page.locator('[data-pin-category="first"]'))).join() === 'earlier,later', 'Replacement did not preserve exported order.');

  await context.close();
} finally {
  rmSync(profileDir, { recursive: true, force: true });
}

console.log('Built extension UI checks passed.');
