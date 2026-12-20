// Validates, blocks bots (honeypot), then emails the enquiry via Resend. Lead storage is still to be decided with the client.
export async function POST(req){let d;try{d=await req.json()}catch{return Response.json({ok:false},{status:400})}
if(d.website)return Response.json({ok:true}); // honeypot filled: bot
const s=v=>String(v??"").slice(0,2000);
if(!s(d.name).trim()||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s(d.email))||!s(d.biz).trim()||!d.pv)return Response.json({ok:false},{status:422});
const body=["name","email","biz","type","loc","phone","interest","msg"].map(k=>`${k}: ${s(d[k])}`).join("\n");
const {RESEND_API_KEY:key,ENQUIRY_TO_EMAIL:to,ENQUIRY_FROM_EMAIL:from}=process.env;
if(!key||!to){console.log("ENQUIRY (email not configured):\n"+body);return Response.json({ok:true})}
const r=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify({from,to,reply_to:s(d.email),subject:`Tavoryn enquiry: ${s(d.interest)}`,text:body})});
if(!r.ok){console.error("Email failed",r.status,await r.text());return Response.json({ok:false},{status:502})}
return Response.json({ok:true})}
