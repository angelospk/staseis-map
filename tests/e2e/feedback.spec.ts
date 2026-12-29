import { expect, test, geocoder } from './net';

const feature = (name: string, coordinates = [23.7414, 37.9773]) => ({ type: 'Feature',
  geometry: { type: 'Point', coordinates }, properties: { name, city: 'Αθήνα', osm_key: 'place', osm_value: 'square' } });

async function search(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /Στάση, γραμμή ή μέρος/ }).click();
}

test('a searched address saves as home, survives reload and stays in its city', async ({ page, net }) => {
  await net.replay('athens-search');
  net.answer(geocoder, { features: [feature('Πλατεία Κολωνακίου')] });
  await page.goto('/athens/');
  await search(page);
  await page.getByLabel('Αναζήτηση γραμμής, στάσης ή μέρους').fill('Κολωνάκι');
  await page.getByRole('button', { name: /Πλατεία Κολωνακίου/ }).first().click();
  await page.getByRole('button', { name: 'Αποθήκευση μέρους' }).click();
  await page.getByRole('button', { name: 'Σπίτι', exact: true }).click();
  await page.getByRole('button', { name: 'Αποθήκευση', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Αφαίρεση αποθηκευμένου μέρους' })).toBeVisible();
  await page.reload();
  await search(page);
  await expect(page.getByRole('columnheader', { name: 'Αποθηκευμένα μέρη' })).toBeVisible();
  await page.getByRole('button', { name: /^Πλατεία Κολωνακίου.*Σπίτι/ }).click();
  await page.getByRole('button', { name: 'Αφαίρεση αποθηκευμένου μέρους' }).click();
  await page.getByRole('button', { name: 'Αποθήκευση μέρους' }).click();
  await page.getByRole('button', { name: 'Σπίτι', exact: true }).click();
  await page.getByRole('button', { name: 'Αποθήκευση', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('places.v1.athens')!)[0].place.hint)).toBe('Αθήνα');
  await page.getByRole('button', { name: 'Διαδρομή προς εδώ' }).click();
  await expect(page.getByRole('combobox', { name: 'Προς' })).toHaveValue('Πλατεία Κολωνακίου');
  await page.goto('/volos/');
  await search(page);
  await expect(page.getByRole('columnheader', { name: 'Αποθηκευμένα μέρη' })).toHaveCount(0);
});

test('rail tracks start hidden and work with trains off after reload', async ({ page, net }) => {
  await net.replay('athens-search');
  await page.addInitScript(() => localStorage.setItem('trainsOn', 'false'));
  await page.route('**/metro.json', route => route.fulfill({ json: { source: 'test', stations: [], lines: [
    { id: 'M1', name: 'Test metro', color: '#ff00ff', paths: [[[23.68, 37.97], [23.79, 37.97]]] },
  ] } }));
  await page.route('**/suburban.json', route => route.fulfill({ json: { stations: [], corridors: {
    test: { name: 'Test suburban', color: '#00ffff', stations: [], path: [[37.99, 23.68], [37.99, 23.79]] },
  } } }));
  await page.goto('/athens/');
  const nearby = page.getByRole('navigation', { name: 'Κύρια' }).getByRole('button', { name: 'Κοντά σου', exact: true });
  if (await nearby.getAttribute('aria-pressed') === 'true') await nearby.click();
  const colours = async () => {
    const png = (await page.locator('.maplibregl-canvas').screenshot()).toString('base64');
    return page.evaluate(async png => {
      const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let metro = 0, suburban = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 220 && pixels[i+1] < 80 && pixels[i+2] > 220) metro++;
        if (pixels[i] < 80 && pixels[i+1] > 220 && pixels[i+2] > 220) suburban++;
      }
      return { metro, suburban };
    }, png);
  };
  expect(await colours()).toEqual({ metro: 0, suburban: 0 });
  await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
  const tracks = page.getByRole('checkbox', { name: /Γραμμές στον χάρτη/ });
  await expect(tracks).not.toBeChecked();
  await tracks.check();
  await page.getByRole('button', { name: 'Πίσω στον χάρτη' }).click();
  await expect.poll(async () => (await colours()).metro).toBeGreaterThan(100);
  await expect.poll(async () => (await colours()).suburban).toBeGreaterThan(100);
  await page.reload();
  await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
  await expect(tracks).toBeChecked();
  await page.getByRole('button', { name: 'Πίσω στον χάρτη' }).click();
  if (await nearby.getAttribute('aria-pressed') === 'true') await nearby.click();
  await expect.poll(async () => (await colours()).suburban).toBeGreaterThan(100);
});

test('favourites use the same GPS stop board as the stop card', async ({ page, net }) => {
  await net.replay('athens-line');
  await page.addInitScript(() => localStorage.setItem('fav.v2', JSON.stringify({
    stops: [{ id: 'oasa:123', name: 'Δημαρχείο', lat: 37.98, lon: 23.73 }],
    lines: [{ id: 'oasa:040', label: '040' }],
  })));
  await page.route('**/trips.json', r => r.fulfill({ json: {
    v: 'fav-code', s: [['Δημαρχείο', 37.98, 23.73, '123']], l: { '040': { a: [0] } },
  } }));
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000));
  net.answer(/\/v1\/stops\/123(?:\?|$)/, { stop: { id: '123', name: 'Δημαρχείο', lat: 37.98, lon: 23.73, code: '00123' },
    lines: ['040'], arrivals: [{ line: '040', headsign: 'Πειραιάς', variant: 'v', vehicle: 'bus1', at: now + 300,
      eta_s: 300, delay_s: 0, position_at: now }], updated_at: now });
  await page.goto('/athens/');
  const favs = page.getByRole('navigation', { name: 'Κύρια' }).getByRole('button', { name: 'Αγαπημένα', exact: true });
  if (await favs.getAttribute('aria-pressed') !== 'true') await favs.click();
  const stop = page.getByRole('region', { name: 'Στάση Δημαρχείο' });
  await expect(stop.locator('.etachip.live')).toBeVisible();
  await expect(stop).not.toContainText('Κωδ.');
  await expect(stop).not.toContainText('Καμία άφιξη τώρα');
  await stop.locator('.name').click();
  await expect(page).toHaveURL(/oasa-123/);
  const card = page.locator('section.card');
  await expect(card.locator('.code b')).toHaveText('00123');
});


test('Volos ignores Athens addresses returned by the geocoder', async ({ page, net }) => {
  await net.replay('athens-search');
  net.answer(geocoder, { features: [feature('Αθηνάς Αθήνα'), feature('Ιάσονος Βόλος', [22.95, 39.367])] });
  await page.goto('/volos/');
  await search(page);
  await page.getByLabel('Αναζήτηση γραμμής, στάσης ή μέρους').fill('Ιάσονος');
  await expect(page.getByRole('button', { name: /^Ιάσονος Βόλος/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Αθηνάς Αθήνα/ })).toHaveCount(0);
});
