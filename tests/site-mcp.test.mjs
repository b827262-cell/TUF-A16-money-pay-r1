import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createBuiltWorker } from './helpers/built-worker.mjs';

test('MCP advertises twelve read-only tools (five portfolio plus four market plus three analytics) and queries live D1 bindings without writing', async()=>{
  const mf=createBuiltWorker();
  try {
    const db=await mf.getD1Database('DB');
    for(const file of ['0000_sudden_punisher.sql','0001_living_miss_america.sql','0002_as_of_import_status.sql','0003_glorious_puppet_master.sql','0004_fund_risk_reward.sql']){
      for(const sql of readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8').split('--> statement-breakpoint'))if(sql.trim())await db.prepare(sql.trim()).run();
    }
    await db.prepare("INSERT INTO imports(filename,file_hash,source_kind,row_count,as_of_date,status) VALUES ('sample.csv','sample','full_asset_csv',1,'2026-01-01','applied')").run();
    await db.prepare("INSERT INTO positions(import_id,asset_code,asset_name,asset_type,units,cost_basis_twd,market_value_twd,source_kind) VALUES (1,'EXAMPLE','Sample ETF','ETF',10,100,120,'full_asset_csv')").run();
    const rpc=async(method,params)=>{const r=await mf.dispatchFetch('http://localhost/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});assert.equal(r.status,200);return (await r.json()).result;};
    const discover=await rpc('server/discover');assert.deepEqual(discover.supportedVersions,['2026-07-28']);
    const list=await rpc('tools/list');assert.equal(list.tools.length,12);assert.ok(list.tools.every(t=>t.annotations.readOnlyHint));
    assert.deepEqual(list.tools.slice(0,5).map(t=>t.name),['get_portfolio_summary','list_holdings','get_asset_allocation','list_snapshot_dates','compare_snapshots']);
    assert.deepEqual(list.tools.slice(5,9).map(t=>t.name),['get_market_indices','get_institutional_flows','get_futures_positions','get_vix_indices']);
    assert.deepEqual(list.tools.slice(9).map(t=>t.name),['get_etf_exposure','get_portfolio_risk','get_macro_indicators']);
    const invoke=async(name,args={})=>{const result=await rpc('tools/call',{name,arguments:args});assert.ok(!result.isError);return JSON.parse(result.content[0].text);};
    const summary=await invoke('get_portfolio_summary');assert.equal(summary.positionCount,1);assert.equal(summary.marketValueTwd,120);assert.equal(summary.counts.etf,1);
    const holdings=await invoke('list_holdings',{kind:'etf',code:'EXAMPLE'});assert.equal(holdings.count,1);
    assert.equal((await invoke('get_asset_allocation')).allocation[0].marketValuePct,100);
    assert.deepEqual((await invoke('list_snapshot_dates')).dates,['2026-01-01']);
    assert.equal((await invoke('compare_snapshots',{from:'2026-01-01',to:'2026-01-01'})).metrics[0].delta,0);
    assert.equal((await rpc('tools/call',{name:'delete_holdings',arguments:{}})).isError,true);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM positions').first()).n,1);
  }finally{await mf.dispose();}
});
