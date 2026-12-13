// Requires Playwright and a local Travel Planner server. No external requests.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const host = 'http://127.0.0.1:' + (process.env.TRAVEL_PORT || '8865');
const failures = [];
async function main() {
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1138,height:522},serviceWorkers:'block'});
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>failures.push(e.message));
    await page.route('**/*', route=>{
      const url = new URL(route.request().url());
      if (url.origin !== host || url.pathname.startsWith('/api/rail/')) return route.abort();
      return route.continue();
    });
    await page.goto(host,{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForSelector('.city-tile');
    // Use an isolated browser context; never write server settings or a cart.
    await page.evaluate(()=>{
      document.querySelector('.mode-dialog[open]')?.close();
      state.workbench = {plan:{departure_city:'天津',destination_city:'重庆'}};
      TravelRail.open({scope:'workbench'});
    });
    const frame = page.frameLocator('iframe');
    const el = selector => frame.locator(selector).first();
    const click = selector => el(selector).click();
    const shot = async name=>{
      if (process.env.RAIL_SHOTS) await page.screenshot({path:'output/rail-'+process.env.RAIL_SHOTS+'-'+name+'.png'});
    };
    const check = async label=>{
      const sizes = await el('body').evaluate(body=>{
        const doc=body.ownerDocument;
        const rect=s=>doc.querySelector(s).getBoundingClientRect();
        const hit=s=>{
          const r=rect(s);
          return doc.querySelector(s).contains(doc.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        };
        const map=rect('.map-stage'),panel=rect('.metro-panel');
        return {height:map.height,overlap:map.bottom-panel.top,width:doc.documentElement.scrollWidth-body.clientWidth,
          mapTools:hit('#reset-map'),play:hit('#metro-play'),toggle:hit('#toggle-metro')};
      });
      console.log(label,sizes);
      if (sizes.overlap>1 || sizes.width>1 || sizes.height<180 || !sizes.toggle || !sizes.play || !sizes.mapTools)
        failures.push(label+': route map or controls clipped');
    };
    await el('.route-option.selected').waitFor({timeout:30000});
    await shot('initial');
    await click('#toggle-conditions');
    await el('#date').fill('2026-12-23');
    await click('#search');
    await el('.route-option.selected').waitFor({timeout:30000});
    assert.equal(await el('#query-section').isVisible(),false);
    await click('#toggle-conditions');
    await shot('open');
    if(await el('#query-section').evaluate(el=>getComputedStyle(el).position!=='fixed' && getComputedStyle(el).position!=='absolute')) await check('open');
    await click('#toggle-conditions');
    await shot('short');
    await check('short');
    await click('#toggle-metro');
    await shot('expanded');
    await click('#toggle-metro');
    await page.setViewportSize({width:1450,height:875});
    await shot('desktop');
    await check('desktop');
    await click('#map-focus');
    assert.equal(await el('.sidebar').isVisible(),false);
    await click('#map-focus');
    await click('.plan-saver summary');
    assert.ok(await el('#save-plan').isVisible());
    await click('#save-plan');
    await click('.plan-saver summary');
    await click('#compare-tab');
    assert.ok(await el('[data-finalize-plan]').isVisible());
    await click('.plan-more summary');
    await click('[data-edit-plan]');
    await el('#picked-journey').waitFor();
    assert.ok(await el('#save-picked').isVisible(), 'manual save must not require opening the drawer');
    const saved = () => page.evaluate(()=>JSON.parse(localStorage.getItem('rail-atlas-plans-v1')).plans);
    const original = await saved();
    assert.ok(original[0].legs.length);
    await click('#save-picked');
    assert.deepEqual((await saved()).map(p=>p.legs),original.map(p=>p.legs));
    await click('#explore-tab');
    assert.ok(await el('#explorer-panel').isVisible());
    await shot('manual');
    await click('#planner-tab');
    await click('#compare-tab');
    assert.ok(await el('#comparison-page').isVisible());
    page.once('dialog',d=>d.dismiss());
    await click('[data-finalize-plan]');
    assert.equal((await saved()).length,1);
    page.once('dialog',d=>d.accept());
    await click('[data-finalize-plan]');
    await el('#final-content').waitFor();
    assert.equal((await saved()).length,0);
    await click('#planner-tab');
    await page.setViewportSize({width:390,height:844});
    await shot('mobile');
    assert.equal(await el('body').evaluate(b=>b.ownerDocument.documentElement.scrollWidth<=b.clientWidth),true);
    if (await el('#view-selection').isVisible()) {
      await click('#view-selection');
      await shot('mobile-map');
      await click('#back-to-choices');
    }
    await click('#toggle-conditions');
    await shot('mobile-options');
    assert.deepEqual(failures,[]);
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
