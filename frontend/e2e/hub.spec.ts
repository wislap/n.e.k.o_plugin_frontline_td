// Browser E2E checks for the Command Hub (ADR 0071):
// - 800x600 viewport fit (deploy button above the fold, TopBar truncation with 40-char save name)
// - SaveManagerModal full CRUD (create, rename via Enter, manual backup, switch, restore, delete + reload)
// - MailDrawer unread badge & mark read
// - Standalone Hub Settings (Back / Esc straight to Hub without Pause underneath)
// - DirectiveOfferModal Tab focus trap & Esc non-dismissibility
import { expect, test, type Page } from '@playwright/test';
import { collectFailures, enterHubFromTitle, MAIN_STAGE_CANVAS_SELECTOR } from './helpers';

test.use({ locale: 'zh-CN' });

test('800x600 Title fits cleanly and Hub keeps deploy button visible above the fold and TopBar unclipped with 40-char save name', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('/');
  await expect(page.getByTestId('title-screen')).toBeVisible();

  const titleMetrics = await page.evaluate(() => {
    const enterBtn = document.querySelector('[data-testid="title-enter-btn"]');
    const r = enterBtn?.getBoundingClientRect() ?? null;
    return {
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
      enter: r
        ? {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          }
        : null,
    };
  });
  expect(titleMetrics.scrollW).toBeLessThanOrEqual(titleMetrics.innerW);
  expect(titleMetrics.scrollH).toBeLessThanOrEqual(titleMetrics.innerH);
  expect(titleMetrics.enter).not.toBeNull();
  if (titleMetrics.enter !== null) {
    expect(titleMetrics.enter.top).toBeGreaterThanOrEqual(0);
    expect(titleMetrics.enter.bottom).toBeLessThanOrEqual(600);
  }

  await enterHubFromTitle(page);

  const longSaveName = 'Commander-Alpha-Sector-Operations-40Char';
  expect(longSaveName.length).toBe(40);

  await page.getByTestId('hub-save-btn').click();
  const saveModal = page.getByTestId('hub-save-manager-modal');
  await expect(saveModal).toBeVisible();
  await saveModal.getByRole('button', { name: '重命名' }).first().click();
  const renameInput = saveModal.getByRole('textbox', { name: '存档显示名称' });
  await renameInput.fill(longSaveName);
  await renameInput.press('Enter');
  await expect(saveModal).toContainText(longSaveName);
  await page.keyboard.press('Escape');
  await expect(saveModal).toHaveCount(0);
  await expect(page.getByTestId('hub-sector-proto_01')).toHaveCount(0);

  await page.getByTestId('hub-wartable-btn').click();
  await expect(page.getByTestId('wt-mode-galaxy')).toBeVisible();

  const metrics = await page.evaluate(() => {
    const deployBtn = document.querySelector('[data-testid="hub-deploy-btn"]');
    const r = deployBtn?.getBoundingClientRect() ?? null;
    return {
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
      deploy: r
        ? {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          }
        : null,
    };
  });

  expect(metrics.scrollW).toBeLessThanOrEqual(metrics.innerW);
  expect(metrics.scrollH).toBeLessThanOrEqual(metrics.innerH);
  expect(metrics.deploy).not.toBeNull();
  if (metrics.deploy !== null) {
    expect(metrics.deploy.top).toBeGreaterThanOrEqual(0);
    expect(metrics.deploy.bottom).toBeLessThanOrEqual(600);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('wt-mode-galaxy')).toHaveCount(0);

  const roamMetrics = await page.evaluate(() => {
    const saveBtn = document.querySelector('[data-testid="hub-save-btn"]');
    const mailBtn = document.querySelector('[data-testid="hub-mail-btn"]');
    const settingsBtn = document.querySelector('[data-testid="hub-settings-btn"]');
    const rectOf = (el: Element | null) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    };
    return {
      save: rectOf(saveBtn),
      mail: rectOf(mailBtn),
      settings: rectOf(settingsBtn),
    };
  });
  for (const btn of [roamMetrics.save, roamMetrics.mail, roamMetrics.settings]) {
    expect(btn).not.toBeNull();
    if (btn !== null) {
      expect(btn.left).toBeGreaterThanOrEqual(0);
      expect(btn.right).toBeLessThanOrEqual(800);
      expect(btn.bottom).toBeLessThanOrEqual(600);
      expect(btn.width).toBeGreaterThan(20);
    }
  }

  expect(failures).toEqual([]);
});

test('SaveManagerModal supports create, Enter rename, manual backup, switch, restore, delete, and reload persistence', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  await page.getByTestId('hub-save-btn').click();
  const modal = page.getByTestId('hub-save-manager-modal');
  await expect(modal).toBeVisible();

  // Create slot_2
  const createInput = modal.getByPlaceholder(/输入新存档名称/);
  await createInput.fill('Bravo Team');
  await modal.getByRole('button', { name: '新建存档' }).click();
  await expect(modal).toContainText('Bravo Team');
  await expect(page.getByTestId('hub-save-btn')).toContainText('Bravo Team');

  // Rename active slot (slot_2) via Enter
  const slot2Card = modal.locator('article', { hasText: 'Bravo Team' });
  await slot2Card.getByRole('button', { name: '重命名' }).click();
  const renameInput = modal.getByRole('textbox', { name: '存档显示名称' });
  await renameInput.fill('Bravo Command');
  await renameInput.press('Enter');
  await expect(modal).toContainText('Bravo Command');
  await expect(page.getByTestId('hub-save-btn')).toContainText('Bravo Command');

  // Manual backup on slot_2 and expand its backups drawer
  const renamedCard = modal.locator('article', { hasText: 'Bravo Command' });
  await renamedCard.getByRole('button', { name: '立即备份' }).click();
  await expect(renamedCard).toContainText('备份 (1)');
  await renamedCard.getByRole('button', { name: /备份 \(1\)/ }).click();
  await expect(renamedCard).toContainText('手动');

  // Switch to slot_1, then restore slot_2's backup after switching back
  const slot1Card = modal.locator('article', { hasText: 'slot_1' });
  await slot1Card.getByRole('button', { name: '切换' }).click();
  await expect(slot1Card).toContainText('当前使用');
  await expect(page.getByTestId('hub-save-btn')).toContainText('存档 1');

  await renamedCard.getByRole('button', { name: '切换' }).click();
  await expect(renamedCard).toContainText('当前使用');
  await renamedCard.getByRole('button', { name: '恢复' }).first().click();
  await renamedCard.getByRole('button', { name: '确认恢复' }).click();
  await expect(renamedCard).toContainText('备份 (2)');
  await expect(renamedCard).toContainText('恢复前');

  // Reload and verify slot_2 remains active and persisted
  await page.reload();
  await enterHubFromTitle(page);
  await expect(page.getByTestId('hub-save-btn')).toContainText('Bravo Command');

  // Delete slot_2, verify fallback to slot_1 persists across reload
  await page.getByTestId('hub-save-btn').click();
  const modalAfterReload = page.getByTestId('hub-save-manager-modal');
  await expect(modalAfterReload).toBeVisible();
  const cardToDelete = modalAfterReload.locator('article', { hasText: 'Bravo Command' });
  await cardToDelete.getByRole('button', { name: '删除' }).click();
  await cardToDelete.getByRole('button', { name: '确认删除' }).click();
  await expect(modalAfterReload.locator('article', { hasText: 'Bravo Command' })).toHaveCount(0);
  await expect(page.getByTestId('hub-save-btn')).toContainText('存档 1');

  await page.reload();
  await enterHubFromTitle(page);
  await expect(page.getByTestId('hub-save-btn')).toContainText('存档 1');

  expect(failures).toEqual([]);
});

test('MailDrawer shows unread badge, marks mail read, and persists across reload', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  const mailBtn = page.getByTestId('hub-mail-btn');
  await expect(mailBtn).toContainText('1');
  await mailBtn.click();

  const drawer = page.getByTestId('hub-mail-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('1 封未读');

  await drawer.getByRole('button', { name: '标为已读' }).click();
  await expect(drawer).not.toContainText('1 封未读');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(mailBtn).not.toContainText('1');

  await page.reload();
  await enterHubFromTitle(page);
  await expect(page.getByTestId('hub-mail-btn')).not.toContainText('1');

  expect(failures).toEqual([]);
});

test('Hub standalone Settings returns straight to Hub via Back button and Escape without Pause underneath', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  await page.getByTestId('hub-settings-btn').click();
  const settings = page.locator('[data-system-overlay="settings"]');
  await expect(settings).toBeVisible();
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);

  const backBtn = settings.getByRole('button', { name: /返回/ });
  await expect(backBtn).not.toContainText('暂停');
  await backBtn.click();
  await expect(settings).toHaveCount(0);
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(page.getByTestId('hub-screen')).toBeVisible();

  await page.getByTestId('hub-settings-btn').click();
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(page.locator('[data-system-overlay="pause"]')).toHaveCount(0);
  await expect(page.getByTestId('hub-screen')).toBeVisible();

  expect(failures).toEqual([]);
});

test('DirectiveOfferModal traps Tab focus, ignores Escape, and resolves selection cleanly', async ({
  page,
}) => {
  const failures = collectFailures(page);

  // Seed ONLY the pendingOffer fixture since a full E2E win takes several minutes.
  await page.addInitScript(() => {
    const now = '2026-12-03T10:00:00.000Z';
    const meta = {
      storageFormat: 1,
      saveId: 'slot_1',
      displayName: '存档 1',
      revision: 1,
      createdAt: now,
      updatedAt: now,
      schemaVersion: 1,
      summary: {
        activeProjectId: 'frontline_td:project_red_ridge',
        conqueredCount: 1,
        matchesWon: 1,
        totalTicksPlayed: 1200,
      },
    };
    const profile = {
      schemaVersion: 1,
      permanent: {
        simUnlocks: [],
        metaUnlocks: [],
        currencies: { credits: 100 },
        equippedDoctrines: [],
        records: {
          'frontline_td:sector_proto_01': {
            attempts: 1,
            wins: 1,
            bestTicks: 1200,
            lastPlayedAt: now,
          },
        },
        mailInbox: [
          {
            instanceId: 'frontline_td:mail_onboarding:2026-12-03T10:00:00.000Z:1',
            mailId: 'frontline_td:mail_onboarding',
            receivedAt: now,
            read: false,
          },
        ],
        stats: {
          matchesPlayed: 1,
          matchesWon: 1,
          campaignsCompleted: 0,
          totalTicksPlayed: 1200,
        },
      },
      activeCampaign: {
        campaignId: 'campaign_1',
        projectId: 'frontline_td:project_red_ridge',
        seed: 1,
        startedAt: now,
        conqueredSectors: ['frontline_td:sector_proto_01'],
        activeDirectives: [],
        pendingOffer: {
          scenarioId: 'frontline_td:sector_proto_01',
          choices: [
            'frontline_td:directive_emergency_material',
            'frontline_td:directive_rapid_fabrication',
            'frontline_td:directive_overclock_turbines',
          ],
        },
        sectorHistory: [
          {
            scenarioId: 'frontline_td:sector_proto_01',
            outcome: 'victory',
            tick: 1200,
            playedAt: now,
          },
        ],
      },
    };
    localStorage.setItem('frontline_td.v2.saves', JSON.stringify(['slot_1']));
    localStorage.setItem('frontline_td.v2.active_save', 'slot_1');
    localStorage.setItem('frontline_td.v2.save.slot_1.meta', JSON.stringify(meta));
    localStorage.setItem('frontline_td.v2.save.slot_1.profile', JSON.stringify(profile));
  });

  await page.goto('/');
  await enterHubFromTitle(page);
  const offerModal = page.getByTestId('hub-directive-offer-modal');
  await expect(offerModal).toBeVisible();
  await expect(page.getByTestId('hub-screen')).toHaveAttribute('inert', '');

  // Escape must NOT dismiss the mandatory directive offer.
  await page.keyboard.press('Escape');
  await expect(offerModal).toBeVisible();

  // Tab and Shift+Tab must remain trapped inside the modal.
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => {
      const modal = document.querySelector('[data-testid="hub-directive-offer-modal"]');
      return (
        modal !== null && document.activeElement !== null && modal.contains(document.activeElement)
      );
    });
    expect(inside).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  const insideAfterShift = await page.evaluate(() => {
    const modal = document.querySelector('[data-testid="hub-directive-offer-modal"]');
    return (
      modal !== null && document.activeElement !== null && modal.contains(document.activeElement)
    );
  });
  expect(insideAfterShift).toBe(true);

  // Adopt first directive -> modal closes, Hub becomes interactive, directive appears active in War Table.
  await offerModal.getByRole('button', { name: '采纳指令' }).first().click();
  await expect(offerModal).toHaveCount(0);
  await expect(page.getByTestId('hub-screen')).not.toHaveAttribute('inert', '');
  await page.getByTestId('hub-wartable-btn').click();
  await page.getByTestId('wt-mode-tactical').click();
  await expect(page.getByTestId('hub-screen')).toContainText('紧急材料空投');

  expect(failures).toEqual([]);
});

test('corrupted-.meta save surfaces recovery row with backup list and restores cleanly across reload', async ({
  page,
}) => {
  const failures = collectFailures(page);

  await page.addInitScript(() => {
    if (sessionStorage.getItem('__ftd_seeded_corrupt_meta') === '1') return;
    sessionStorage.setItem('__ftd_seeded_corrupt_meta', '1');

    const now = '2026-12-03T11:00:00.000Z';
    const goodMeta = {
      storageFormat: 1,
      saveId: 'slot_1',
      displayName: 'Alpha Recovery',
      revision: 3,
      createdAt: now,
      updatedAt: now,
      schemaVersion: 1,
      summary: {
        activeProjectId: 'frontline_td:project_red_ridge',
        conqueredCount: 1,
        matchesWon: 1,
        totalTicksPlayed: 2400,
      },
    };
    const goodProfile = {
      schemaVersion: 1,
      permanent: {
        simUnlocks: [],
        metaUnlocks: [],
        currencies: { credits: 250 },
        equippedDoctrines: [],
        records: {},
        mailInbox: [
          {
            instanceId: 'frontline_td:mail_onboarding:2026-12-03T11:00:00.000Z:1',
            mailId: 'frontline_td:mail_onboarding',
            receivedAt: now,
            read: true,
          },
        ],
        stats: {
          matchesPlayed: 1,
          matchesWon: 1,
          campaignsCompleted: 0,
          totalTicksPlayed: 2400,
        },
      },
      activeCampaign: {
        campaignId: 'campaign_recover',
        projectId: 'frontline_td:project_red_ridge',
        seed: 7,
        startedAt: now,
        conqueredSectors: ['frontline_td:sector_proto_01'],
        activeDirectives: [],
        pendingOffer: null,
        sectorHistory: [],
      },
    };
    const backups = [
      {
        record: {
          backupId: 'slot_1-20261203T110000Z-manual',
          saveId: 'slot_1',
          createdAt: now,
          reason: 'manual',
          revision: 3,
        },
        meta: goodMeta,
        profile: goodProfile,
      },
    ];

    localStorage.setItem('frontline_td.v2.saves', JSON.stringify(['slot_1']));
    localStorage.setItem('frontline_td.v2.active_save', 'slot_1');
    localStorage.setItem('frontline_td.v2.save.slot_1.meta', '{corrupted-meta-json');
    localStorage.setItem('frontline_td.v2.save.slot_1.profile', JSON.stringify(goodProfile));
    localStorage.setItem('frontline_td.v2.save.slot_1.backups', JSON.stringify(backups));
  });

  await page.goto('/');
  await expect(page.getByTestId('title-screen')).toBeVisible();
  const banner = page.getByTestId('hub-readonly-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('已损坏');
  await expect(page.getByTestId('title-enter-btn')).toBeDisabled();

  await page.getByTestId('hub-recovery-save-btn').click();
  const modal = page.getByTestId('hub-save-manager-modal');
  await expect(modal).toBeVisible();

  const corruptedCard = modal.locator('article[data-save-corrupted="true"]');
  await expect(corruptedCard).toHaveCount(1);
  await expect(corruptedCard).toContainText('已损坏');
  await expect(corruptedCard).toContainText('备份 (1)');
  await expect(corruptedCard).toContainText('手动');

  await corruptedCard.getByRole('button', { name: '恢复' }).click();
  await corruptedCard.getByRole('button', { name: '确认恢复' }).click();

  await expect(modal.locator('article[data-save-corrupted="true"]')).toHaveCount(0);
  await expect(modal).toContainText('Alpha Recovery');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  await expect(page.getByTestId('hub-readonly-banner')).toHaveCount(0);
  await expect(page.getByTestId('title-enter-btn')).toBeEnabled();
  await enterHubFromTitle(page);

  await expect(page.getByTestId('hub-save-btn')).toContainText('Alpha Recovery');
  await page.getByTestId('hub-wartable-btn').click();
  await expect(page.getByTestId('hub-deploy-btn')).toBeEnabled();
  await page.keyboard.press('Escape');

  await page.reload();
  await enterHubFromTitle(page);
  await expect(page.getByTestId('hub-readonly-banner')).toHaveCount(0);
  await expect(page.getByTestId('hub-save-btn')).toContainText('Alpha Recovery');

  expect(failures).toEqual([]);
});

test('future schemaVersion (99) save shows future_version warning banner and locks Title entry', async ({
  page,
}) => {
  const failures = collectFailures(page);

  await page.addInitScript(() => {
    const now = '2026-12-03T12:00:00.000Z';
    const meta = {
      storageFormat: 1,
      saveId: 'slot_1',
      displayName: 'Future Slot',
      revision: 5,
      createdAt: now,
      updatedAt: now,
      schemaVersion: 99,
      summary: {
        activeProjectId: 'frontline_td:project_red_ridge',
        conqueredCount: 0,
        matchesWon: 0,
        totalTicksPlayed: 0,
      },
    };
    const profile = {
      schemaVersion: 99,
      permanent: {
        simUnlocks: [],
        metaUnlocks: [],
        currencies: { credits: 0 },
        equippedDoctrines: [],
        records: {},
        mailInbox: [],
        stats: {
          matchesPlayed: 0,
          matchesWon: 0,
          campaignsCompleted: 0,
          totalTicksPlayed: 0,
        },
      },
      activeCampaign: null,
    };
    localStorage.setItem('frontline_td.v2.saves', JSON.stringify(['slot_1']));
    localStorage.setItem('frontline_td.v2.active_save', 'slot_1');
    localStorage.setItem('frontline_td.v2.save.slot_1.meta', JSON.stringify(meta));
    localStorage.setItem('frontline_td.v2.save.slot_1.profile', JSON.stringify(profile));
  });

  await page.goto('/');
  await expect(page.getByTestId('title-screen')).toBeVisible();
  const banner = page.getByTestId('hub-readonly-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('v99');
  await expect(banner).toContainText('更高版本');
  await expect(page.getByTestId('title-enter-btn')).toBeDisabled();

  expect(failures).toEqual([]);
});

test('WardrobeModal shows built-in sensei avatar preference and persists across reload', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  await page.getByTestId('hub-wardrobe-btn').click();
  const wardrobe = page.getByTestId('hub-wardrobe-modal');
  await expect(wardrobe).toBeVisible();
  await expect(wardrobe.getByTestId('wardrobe-builtin-sister')).toHaveCount(0);
  await expect(wardrobe.getByTestId('wardrobe-builtin-sensei')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(wardrobe.getByTestId('wardrobe-pick-btn')).toBeVisible();
  await wardrobe.getByTestId('wardrobe-builtin-sensei').click();
  await expect(wardrobe.getByTestId('wardrobe-builtin-sensei')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(wardrobe).toHaveCount(0);

  await page.reload();
  await enterHubFromTitle(page);
  await page.getByTestId('hub-wardrobe-btn').click();
  await expect(page.getByTestId('wardrobe-builtin-sensei')).toHaveAttribute('aria-pressed', 'true');

  expect(failures).toEqual([]);
});

test.describe('en-US Hub layout', () => {
  test.use({ locale: 'en-US' });

  test('800x600 populated en-US Hub displays Frontline TD and keeps sticky Deploy CTA visible inside viewport', async ({
    page,
  }) => {
    const failures = collectFailures(page);
    await page.setViewportSize({ width: 800, height: 600 });

    await page.addInitScript(() => {
      const now = '2026-12-03T12:30:00.000Z';
      const meta = {
        storageFormat: 1,
        saveId: 'slot_1',
        displayName: 'Commander Vanguard',
        revision: 4,
        createdAt: now,
        updatedAt: now,
        schemaVersion: 1,
        summary: {
          activeProjectId: 'frontline_td:project_red_ridge',
          conqueredCount: 1,
          matchesWon: 2,
          totalTicksPlayed: 3600,
        },
      };
      const profile = {
        schemaVersion: 1,
        permanent: {
          simUnlocks: [],
          metaUnlocks: ['frontline_td:doctrine_fortified_line'],
          currencies: { credits: 320 },
          equippedDoctrines: ['frontline_td:doctrine_fortified_line'],
          records: {
            'frontline_td:sector_proto_01': {
              attempts: 2,
              wins: 2,
              bestTicks: 1800,
              lastPlayedAt: now,
            },
          },
          mailInbox: [
            {
              instanceId: 'frontline_td:mail_onboarding:2026-12-03T12:30:00.000Z:1',
              mailId: 'frontline_td:mail_onboarding',
              receivedAt: now,
              read: false,
            },
          ],
          stats: {
            matchesPlayed: 2,
            matchesWon: 2,
            campaignsCompleted: 0,
            totalTicksPlayed: 3600,
          },
        },
        activeCampaign: {
          campaignId: 'campaign_en_populated',
          projectId: 'frontline_td:project_red_ridge',
          seed: 42,
          startedAt: now,
          conqueredSectors: ['frontline_td:sector_proto_01'],
          activeDirectives: [
            'frontline_td:directive_emergency_material',
            'frontline_td:directive_rapid_fabrication',
          ],
          pendingOffer: null,
          sectorHistory: [
            {
              scenarioId: 'frontline_td:sector_proto_01',
              outcome: 'victory',
              tick: 1800,
              playedAt: now,
            },
          ],
        },
      };
      localStorage.setItem('frontline_td.v2.saves', JSON.stringify(['slot_1']));
      localStorage.setItem('frontline_td.v2.active_save', 'slot_1');
      localStorage.setItem('frontline_td.v2.save.slot_1.meta', JSON.stringify(meta));
      localStorage.setItem('frontline_td.v2.save.slot_1.profile', JSON.stringify(profile));
    });

    await page.goto('/');
    await expect(page.getByTestId('title-screen')).toBeVisible();
    await expect(page.getByTestId('title-screen').getByRole('heading', { level: 1 })).toHaveText(
      'FRONTLINE TD',
    );
    await enterHubFromTitle(page);
    const hub = page.getByTestId('hub-screen');
    await expect(hub).toBeVisible();
    await expect(hub.getByRole('heading', { level: 1 })).toHaveText('Frontline TD');

    await page.getByTestId('hub-wartable-btn').click();
    const deployBtn = page.getByTestId('hub-deploy-btn');
    await expect(deployBtn).toBeVisible();
    await expect(deployBtn).toBeEnabled();

    const layout = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="hub-deploy-btn"]');
      const r = btn?.getBoundingClientRect() ?? null;
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        scrollW: document.documentElement.scrollWidth,
        scrollH: document.documentElement.scrollHeight,
        deploy: r
          ? {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
            }
          : null,
      };
    });

    expect(layout.scrollW).toBeLessThanOrEqual(layout.innerW);
    expect(layout.scrollH).toBeLessThanOrEqual(layout.innerH);
    expect(layout.deploy).not.toBeNull();
    if (layout.deploy !== null) {
      expect(layout.deploy.left).toBeGreaterThanOrEqual(0);
      expect(layout.deploy.top).toBeGreaterThanOrEqual(0);
      expect(layout.deploy.right).toBeLessThanOrEqual(800);
      expect(layout.deploy.bottom).toBeLessThanOrEqual(600);
      expect(layout.deploy.height).toBeGreaterThan(24);
    }

    expect(failures).toEqual([]);
  });

  test('Engineering Foundry and Command Academy modals open and dismiss via Escape', async ({
    page,
  }) => {
    const failures = collectFailures(page);
    await page.goto('/');
    await enterHubFromTitle(page);

    await page.getByTestId('hub-foundry-btn').click();
    const foundryModal = page.getByTestId('hub-foundry-modal');
    await expect(foundryModal).toBeVisible();
    await expect(foundryModal.getByTestId('foundry-research-balance')).toBeVisible();
    await expect(
      foundryModal.getByTestId('foundry-node-frontline_td:foundry.aa_battery'),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(foundryModal).toHaveCount(0);

    await page.getByTestId('hub-academy-btn').click();
    const academyModal = page.getByTestId('hub-academy-modal');
    await expect(academyModal).toBeVisible();
    await expect(academyModal.getByTestId('academy-practice-balance')).toBeVisible();
    await expect(
      academyModal.getByTestId('academy-doctrine-frontline_td:doctrine_sky_shield'),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(academyModal).toHaveCount(0);

    await page.getByTestId('hub-contracts-btn').click();
    const contractsModal = page.getByTestId('hub-contracts-modal');
    await expect(contractsModal).toBeVisible();
    await expect(
      contractsModal.getByTestId('contract-card-frontline_td:project_star_belt'),
    ).toBeVisible();
    await expect(
      contractsModal.getByTestId('contract-card-frontline_td:project_sector_citadel'),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(contractsModal).toHaveCount(0);

    expect(failures).toEqual([]);
  });
});

// Allow the same travel time for a stuck key and a deliberate hold, even at low frame rates.
const BACKWARD_TRAVEL_MS = 5_000;

async function approachWarTable(page: Page) {
  await page.goto('/');
  await enterHubFromTitle(page);
  const interactPrompt = page.getByTestId('hub-interact-prompt');
  await expect(interactPrompt).toBeVisible();
  // Wait for the 750ms camera transition, then leave room for movement during input dispatch.
  await page.waitForTimeout(850);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(300);
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(250);
  await expect(interactPrompt).toBeVisible();
  return interactPrompt;
}

async function expectBackwardMovement(page: Page): Promise<void> {
  // A blocked movement handler would also leave the prompt visible.
  await page.keyboard.down('KeyS');
  await expect(page.getByTestId('hub-interact-prompt')).toHaveCount(0, {
    timeout: BACKWARD_TRAVEL_MS,
  });
  await page.keyboard.up('KeyS');
}

test('Hub clears held movement on window blur', async ({ page }) => {
  const failures = collectFailures(page);
  // Start fresh so time spent holding S during a right-drag cannot affect this check.
  const interactPrompt = await approachWarTable(page);
  await page.keyboard.down('KeyS');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
  });
  await page.waitForTimeout(BACKWARD_TRAVEL_MS);
  await expect(interactPrompt).toBeVisible();
  await page.keyboard.up('KeyS');

  await expectBackwardMovement(page);
  expect(failures).toEqual([]);
});

test('Hub suppresses context menus outside inputs and releases movement after right-drag', async ({
  page,
}) => {
  const failures = collectFailures(page);
  const interactPrompt = await approachWarTable(page);

  const ctxResult = await page.evaluate((canvasSelector) => {
    const canvas = document.querySelector(canvasSelector);
    const stationBtn = document.querySelector('[data-testid="hub-wartable-btn"]');
    const dispatchCtx = (el: Element | null) => {
      if (el === null) return false;
      const ev = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 400,
        clientY: 300,
      });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    return {
      canvasPrevented: dispatchCtx(canvas),
      hudPrevented: dispatchCtx(stationBtn),
    };
  }, MAIN_STAGE_CANVAS_SELECTOR);
  expect(ctxResult.canvasPrevented).toBe(true);
  expect(ctxResult.hudPrevented).toBe(true);

  await page.mouse.move(400, 300);
  // Opposing inputs cancel during the drag regardless of browser latency.
  // Release W last so a missed S keyup still walks away from the table.
  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyS');
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(460, 310, { steps: 2 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.up('KeyS');
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(BACKWARD_TRAVEL_MS);
  await expect(interactPrompt).toBeVisible();

  await expectBackwardMovement(page);

  // Text inputs inside SaveManagerModal must still allow native right-click context menus.
  await page.getByTestId('hub-save-btn').click();
  const saveModal = page.getByTestId('hub-save-manager-modal');
  await saveModal.getByRole('button', { name: '重命名' }).first().click();
  const inputPrevented = await page.evaluate(() => {
    const inp = document.querySelector('[data-testid="hub-save-manager-modal"] input');
    if (inp === null) return null;
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    inp.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(inputPrevented).toBe(false);

  expect(failures).toEqual([]);
});

test('War Table hierarchy: Roam hides right briefing, Contracts Esc/Close stays in E focus, and mode persists across exit/re-entry', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  // Roam keeps right briefing hidden and shows anime E interact prompt near War Table.
  await expect(page.getByTestId('hub-sector-proto_01')).toHaveCount(0);
  const interactBtn = page.getByTestId('hub-interact-prompt');
  await expect(interactBtn).toBeVisible();

  // Default War Table focus mode is 3D Galaxy.
  await interactBtn.click();
  await expect(page.getByTestId('wt-mode-galaxy')).toHaveAttribute('aria-pressed', 'true');

  // Opening Contracts from War Table and dismissing via Esc OR Close returns ONLY 1 level to War Table.
  await page.getByTestId('wt-open-contracts-btn').click();
  const contractsModal = page.getByTestId('hub-contracts-modal');
  await expect(contractsModal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(contractsModal).toHaveCount(0);
  await expect(page.getByTestId('wt-mode-galaxy')).toBeVisible();

  await page.getByTestId('wt-open-contracts-btn').click();
  await expect(contractsModal).toBeVisible();
  await page.getByTestId('contracts-close-btn').click();
  await expect(contractsModal).toHaveCount(0);
  await expect(page.getByTestId('wt-mode-galaxy')).toBeVisible();

  // Switching to Tactical mode, exiting via button to Roam, and pressing E remembers Tactical mode.
  await page.getByTestId('wt-mode-tactical').click();
  await expect(page.getByTestId('wt-mode-tactical')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('wt-layer-threat').click();
  await expect(page.getByTestId('wt-layer-threat')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('hub-exit-focus-btn').click();
  await expect(page.getByTestId('wt-mode-tactical')).toHaveCount(0);
  await expect(page.getByTestId('hub-interact-prompt')).toBeVisible();

  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('wt-mode-tactical')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('wt-layer-threat')).toHaveAttribute('aria-pressed', 'true');

  // Escape steps back strictly 1 level at a time: Tactical -> Galaxy -> Free Roam.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('wt-mode-galaxy')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('war-table-focus-hud')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('war-table-focus-hud')).toHaveCount(0);
  await expect(page.getByTestId('hub-interact-prompt')).toBeVisible();

  expect(failures).toEqual([]);
});

test('Returning to Title and re-entering Hub restores E interact prompt immediately while standing in War Table radius', async ({
  page,
}) => {
  const failures = collectFailures(page);
  await page.goto('/');
  await enterHubFromTitle(page);

  await expect(page.getByTestId('hub-interact-prompt')).toBeVisible();

  await page.getByTestId('hub-back-title-btn').click();
  await expect(page.getByTestId('title-screen')).toBeVisible();
  await enterHubFromTitle(page);

  await expect(page.getByTestId('hub-interact-prompt')).toBeVisible();
  await page.keyboard.press('KeyE');
  await expect(page.getByTestId('war-table-focus-hud')).toBeVisible();

  expect(failures).toEqual([]);
});
