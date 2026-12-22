import {reviewImpact} from "../../../../../lib/server/review-impact";
import {z} from "zod";
import {authorisedWorkspaceContext,workspaceConfigured} from "../../../../../lib/server/ai-auth";
import {decideCandidate,IntelligenceError} from "../../../../../lib/server/intelligence-service";
import {failure,readBody,reply} from "../../../../../lib/server/intelligence-http";
export const runtime="nodejs";export const dynamic="force-dynamic";
const decision=z.object({organizationId:z.string().uuid(),candidateKey:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(["ACCEPTED","DISMISSED"]),rationale:z.string().min(20).max(800),ownerName:z.string().max(80).optional(),assigneeId:z.string().uuid().optional(),title:z.string().max(160).optional(),dueDate:z.string().max(10).optional(),mapping:z.object({controlId:z.uuid(),version:z.number().int().positive(),rationale:z.string().trim().min(40).max(1200)}).strict().optional()});
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  if(!workspaceConfigured())return reply({error:"Private workspace not configured"},503);
  try{
    const body=decision.safeParse(await readBody(request,12288));
    if(!body.success)throw new IntelligenceError("Check the recommendation, decision and required review fields");
    const ctx=await authorisedWorkspaceContext(request,body.data.organizationId,["OWNER","ADMIN"]);
    return reply({decision:await decideCandidate(ctx,(await params).id,body.data)});
  }catch(e){return failure(e);}
}

export async function GET(request:Request,{params}:{params:Promise<{id:string}>}){
  if(!workspaceConfigured())return reply({error:"Private workspace not configured"},503);
  try{
    const query=new URL(request.url).searchParams;
    const ctx=await authorisedWorkspaceContext(request,query.get("organizationId")||"");
    return reply(await reviewImpact(ctx,(await params).id,query.get("candidateKey")||""));
  }catch(e){return failure(e);}
}
