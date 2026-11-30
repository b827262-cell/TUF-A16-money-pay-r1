import { getPortfolioAsOf, listAppliedDates, comparePortfolioAsOf, parseAsOfDate, type SqlDatabase } from "./portfolio";
import { fromPosition } from "./holding-analysis";
import { callMarketTool, marketTools } from "./market-mcp";
import { callAnalyticsTool, analyticsTools } from "./analytics-mcp";
import type { SnapshotBucket } from "./market-readonly";
import type { CalendarSet } from "./market-freshness";

const date = {type:"string", format:"date", description:"統計日期 YYYY-MM-DD；未提供則查最新庫存"};
const readOnly = {readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false};
const tools = [
  {name:"get_portfolio_summary",description:"查詢私人全資產總覽、持倉數、基金與 ETF 數、成本、市值、損益及配息（TWD）。",inputSchema:{type:"object",properties:{asOf:date},additionalProperties:false},annotations:readOnly},
  {name:"list_holdings",description:"查詢有效庫存及分類；可篩選基金、股票、ETF 或標的代碼。金額均以 TWD 表示，估值日期依原始資料。",inputSchema:{type:"object",properties:{asOf:date,kind:{type:"string",enum:["all","fund","stock","etf","security","other"]},code:{type:"string"}},additionalProperties:false},annotations:readOnly},
  {name:"get_asset_allocation",description:"按資產類型或分類計算市值與投資成本配置比例。",inputSchema:{type:"object",properties:{asOf:date,groupBy:{type:"string",enum:["kind","category"]}},additionalProperties:false},annotations:readOnly},
  {name:"list_snapshot_dates",description:"列出已匯入、可供歷史持倉分析的統計日期。",inputSchema:{type:"object",properties:{},additionalProperties:false},annotations:readOnly},
  {name:"compare_snapshots",description:"比較兩個統計日期的資產總額、成本、損益及配息變化。",inputSchema:{type:"object",properties:{from:date,to:date},required:["from","to"],additionalProperties:false},annotations:readOnly},
  ...marketTools,
  ...analyticsTools,
];

const content = (value:unknown,isError=false) => ({content:[{type:"text",text:JSON.stringify(value)}],...(isError?{isError:true}:{})});
const rpc=(id:unknown,result:unknown)=>Response.json({jsonrpc:"2.0",id:id??null,result},{headers:{"Cache-Control":"no-store"}});
const error=(id:unknown,code:number,message:string)=>Response.json({jsonrpc:"2.0",id:id??null,error:{code,message}},{headers:{"Cache-Control":"no-store"}});
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

export async function handleMcp(request:Request, db:SqlDatabase, bucket?:SnapshotBucket, options:{now?:Date;calendars?:CalendarSet}={}):Promise<Response> {
  if(request.method!=="POST") return new Response("Method Not Allowed",{status:405,headers:{Allow:"POST","Cache-Control":"no-store"}});
  let input: unknown;
  try{input=await request.json();}catch{return error(null,-32700,"Parse error");}
  const call = record(input);
  if(!call||call.jsonrpc!=="2.0"||typeof call.method!=="string") return error(call?.id,-32600,"Invalid request");
  const params = record(call.params);
  if(call.method==="server/discover") return rpc(call.id,{supportedVersions:["2026-07-28"],capabilities:{tools:{}},serverInfo:{name:"lianxin-investment-office",version:"1.0.0"}});
  if(call.method==="initialize") return rpc(call.id,{protocolVersion:params?.protocolVersion??"2026-07-28",capabilities:{tools:{}},serverInfo:{name:"lianxin-investment-office",version:"1.0.0"}});
  if(call.method==="notifications/initialized") return new Response(null,{status:202});
  if(call.method==="ping") return rpc(call.id,{});
  if(call.method==="tools/list") return rpc(call.id,{tools});
  if(call.method!=="tools/call") return error(call.id,-32601,"Method not found");
  const name=params?.name;
  const args=record(params?.arguments??{});
  const def=tools.find(t=>t.name===name);
  if(typeof name!=="string"||!def||!args) return rpc(call.id,content({error:"未知工具或參數格式錯誤"},true));
  if(Object.keys(args).some(k=>!Object.hasOwn(def.inputSchema.properties,k))) return rpc(call.id,content({error:"未知參數"},true));
  try {
    const market=await callMarketTool(name,args,bucket,options);
    if(market) return rpc(call.id,content(market.ok?market.value:{error:market.error},!market.ok));
    const analytics=await callAnalyticsTool(name,args,db,bucket);
    if(analytics) return rpc(call.id,content(analytics.ok?analytics.value:{error:analytics.error},!analytics.ok));
    if(name==="list_snapshot_dates") return rpc(call.id,content({dates:await listAppliedDates(db)}));
    if(name==="compare_snapshots") {
      const from=parseAsOfDate(args.from,{required:true}),to=parseAsOfDate(args.to,{required:true});
      if(from>to) throw new Error("起始日期不可晚於結束日期");
      const c=await comparePortfolioAsOf(db,from,to);
      return rpc(call.id,content({from:{date:c.from.dataAsOf,totals:c.from.totals},to:{date:c.to.dataAsOf,totals:c.to.totals},metrics:c.metrics,currency:"TWD"}));
    }
    const p=await getPortfolioAsOf(db,parseAsOfDate(args.asOf));
    const rows=p.positions.map(fromPosition);
    const base={asOf:p.asOfDate,dataAsOf:p.dataAsOf,currency:"TWD"};
    if(name==="get_portfolio_summary") {
      const counts=Object.fromEntries(["fund","stock","etf","security","other"].map(k=>[k,rows.filter(r=>r.kind===k).length]));
      return rpc(call.id,content({...base,...p.totals,counts}));
    }
    if(name==="list_holdings") {
      const kind=args.kind??"all";
      if(typeof kind!=="string"||!["all","fund","stock","etf","security","other"].includes(kind)||args.code!==undefined&&typeof args.code!=="string") throw new Error("篩選參數不合法");
      const code=typeof args.code==="string" ? args.code.trim().toUpperCase() : undefined;
      const holdings=rows.filter(r=>(kind==="all"||r.kind===kind)&&(!code||r.code.toUpperCase()===code));
      return rpc(call.id,content({...base,count:holdings.length,holdings}));
    }
    const by=args.groupBy??"kind";
    if(by!=="kind"&&by!=="category") throw new Error("分類參數不合法");
    const grouped=new Map<string,{name:string,count:number,marketValueTwd:number,costBasisTwd:number}>();
    for(const r of rows){const k=by==="kind"?r.kind:r.category;const g=grouped.get(k)??{name:k,count:0,marketValueTwd:0,costBasisTwd:0};g.count++;g.marketValueTwd+=r.value;g.costBasisTwd+=p.positions.find(x=>String(x.id)===r.id)?.costBasisTwd??0;grouped.set(k,g);}
    const allocation=[...grouped.values()].sort((a,b)=>b.marketValueTwd-a.marketValueTwd).map(g=>({...g,marketValuePct:p.totals.marketValueTwd?g.marketValueTwd/p.totals.marketValueTwd*100:0,costPct:p.totals.costBasisTwd?g.costBasisTwd/p.totals.costBasisTwd*100:0}));
    return rpc(call.id,content({...base,groupBy:by,allocation}));
  }catch(e){return rpc(call.id,content({error:e instanceof Error && !/D1|SQL|database/i.test(e.message)?e.message:"查詢失敗"},true));}
}
