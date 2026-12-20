"use client";
import {useState} from "react";import {useSearchParams} from "next/navigation";
export default function ContactForm(){const sp=useSearchParams();const plan=sp.get("plan");const [st,setSt]=useState("idle");const [er,setEr]=useState({});
async function sub(e){e.preventDefault();const f=e.currentTarget,d=Object.fromEntries(new FormData(f));const x={};
if(!d.name?.trim())x.name="Enter your full name.";if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email||""))x.email="Enter a valid business email.";if(!d.biz?.trim())x.biz="Enter your business name.";if(!d.pv)x.pv="Please confirm the privacy acknowledgement.";
setEr(x);if(Object.keys(x).length)return;setSt("sending");
try{const r=await fetch("/api/enquiry",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(d)});setSt(r.ok?"done":"fail")}catch{setSt("fail")}}
if(st==="done")return <div role="status" className="card">Thanks. Your enquiry has been sent and the Tavoryn team will be in touch.</div>;
const E=({k})=><span className="min-h-4 text-sm text-red-400">{er[k]}</span>;
return <form onSubmit={sub} noValidate className="card grid gap-4"><input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden"/>
<label className="grid gap-1 font-semibold">Full name<input name="name" autoComplete="name" className="field"/><E k="name"/></label>
<label className="grid gap-1 font-semibold">Business email<input name="email" type="email" autoComplete="email" className="field"/><E k="email"/></label>
<label className="grid gap-1 font-semibold">Business name<input name="biz" autoComplete="organization" className="field"/><E k="biz"/></label>
<div className="grid gap-4 sm:grid-cols-2"><label className="grid gap-1 font-semibold">Business type<select name="type" className="field">{["Restaurant","Cafe","Takeaway","Other"].map(o=><option key={o}>{o}</option>)}</select></label>
<label className="grid gap-1 font-semibold">Number of locations<input name="loc" type="number" min="1" className="field"/></label></div>
<div className="grid gap-4 sm:grid-cols-2"><label className="grid gap-1 font-semibold">Phone (optional)<input name="phone" type="tel" autoComplete="tel" className="field"/></label>
<label className="grid gap-1 font-semibold">Area of interest<select name="interest" defaultValue={plan?"Pricing":"Pilot programme"} className="field">{["Pilot programme","Product demo","Pricing","Food safety and compliance","General enquiry"].map(o=><option key={o}>{o}</option>)}</select></label></div>
<label className="grid gap-1 font-semibold">Message (optional)<textarea name="msg" rows={4} defaultValue={plan?`I would like to enquire about the ${plan} plan.`:""} className="field"/></label>
<label className="flex items-start gap-2 font-normal"><input type="checkbox" name="pv" className="mt-1"/><span>I have read the <a href="/privacy" className="underline">Privacy Policy</a>.</span></label><E k="pv"/>
<button className="btn" disabled={st==="sending"}>{st==="sending"?"Sending...":"Send enquiry"}</button>
{st==="fail"&&<p role="alert" className="text-red-400">Something went wrong. Please try again or email us directly.</p>}</form>}
