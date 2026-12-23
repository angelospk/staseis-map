// Same-name stops remain separate; saving a busy stop never depends on its line count.
import { expect, test } from './net';

const stops = [
  ['ΙΠΠΟΚΡΑΤΟΥΣ', 37.98832, 23.74753, '10179'],
  ['ΙΠΠΟΚΡΑΤΟΥΣ', 37.98932, 23.74744, '60617'],
  ['ΙΠΠΟΚΡΑΤΟΥΣ', 37.98885, 23.74825, '60071'],
] as const;

test('same-name platforms keep separate favourites and lines after reload', async ({ page, net }) => {
  await net.replay('athens-line');
  await page.route('**/trips.json', r => r.fulfill({ json: {
    v: 'platform-feedback', s: stops,
    l: { '025': { a: [0] }, 'Α7': { a: [1], b: [2] }, '230': { a: [2] } },
  } }));
  for (const [i, s] of stops.entries()) {
    net.answer(new RegExp(`/v1/stops/${s[3]}(?:\\?|$)`), {
      stop: { id: s[3], name: s[0], lat: s[1], lon: s[2] },
      lines: i === 0 ? ['025'] : i === 1 ? ['Α7'] : ['Α7', '230'], arrivals: [],
    });
  }
  const card = page.getByRole('region', { name: 'Στάση Ιπποκράτους', exact: true });
  const star = card.locator('button.starbtn');
  await page.goto('/athens/stop/oasa-10179');
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(card.getByText('025', { exact: true })).toBeVisible();
  await expect(card.getByText('Α7', { exact: true })).toHaveCount(0);
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');

  await card.getByRole('button', { name: /Αντίθετη κατεύθυνση/ }).click();
  await expect(page).toHaveURL(/oasa-60071/);
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(card.getByText('025', { exact: true })).toHaveCount(0);
  await expect(card.getByText('Α7', { exact: true })).toBeVisible();
  await expect(card.getByText('230', { exact: true })).toBeVisible();
  await star.click();
  await page.reload();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await star.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('fav.v2')!).stops.map((s: { id: string }) => s.id))).toEqual(['oasa:10179']);
  await page.goto('/athens/stop/oasa-60617');
  await expect(star).toHaveAttribute('aria-pressed', 'false');
});

test('a stop with 29 lines saves from its visible header on a small screen', async ({ page, net }) => {
  await net.replay('athens-line');
  await page.setViewportSize({ width: 360, height: 640 });
  const lines = Array.from({ length: 29 }, (_, k) => String(k + 1).padStart(3, '0'));
  await page.route('**/trips.json', r => r.fulfill({ json: {
    v: 'busy-stop', s: [['ΠΟΛΛΕΣ ΓΡΑΜΜΕΣ', 37.98, 23.73, 'busy']],
    l: Object.fromEntries(lines.map(l => [l, { a: [0] }])),
  } }));
  net.answer(/\/v1\/stops\/busy(?:\?|$)/, {
    stop: { id: 'busy', name: 'ΠΟΛΛΕΣ ΓΡΑΜΜΕΣ', lat: 37.98, lon: 23.73 }, lines, arrivals: [],
  });
  await page.goto('/athens/stop/oasa-busy');
  const card = page.getByRole('region', { name: /^Στάση Πολλες/ });
  const star = card.locator('button.starbtn');
  await expect(card.getByText('029', { exact: true })).toHaveCount(1);
  await expect(star).toBeInViewport();
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
});

test('an empty stop board confirms no buses only with current coverage', async ({ page, net }) => {
  await net.replay('athens-line');
  await page.route('**/trips.json', r => r.fulfill({ json: {
    v: 'coverage', s: [stops[0]], l: { '025': { a: [0] } },
  } }));
  const [name, lat, lon, id] = stops[0];
  const endpoint = /\/v1\/stops\/10179(?:\?|$)/;
  const board = { stop: { id, name, lat, lon }, lines: ['025'], arrivals: [] };
  net.answer(endpoint, { ...board, refreshing: true });

  await page.goto('/athens/stop/oasa-10179');
  const card = page.getByRole('region', { name: 'Στάση Ιπποκράτους', exact: true });
  const unknown = card.getByText('Δεν υπάρχουν στοιχεία αφίξεων.');
  const noBus = card.getByText('Κανένα λεωφορείο καθ’ οδόν τώρα.');
  await expect(unknown).toBeVisible();
  await expect(noBus).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Γραμμή 025/ })).toBeVisible();

  net.answer(endpoint, board);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(noBus).toBeVisible();

  net.fail(endpoint);
  await page.clock.fastForward(20_001);
  await expect(unknown).toBeVisible();
  await expect(noBus).toHaveCount(0);
});
