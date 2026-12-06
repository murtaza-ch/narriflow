import {createHash} from 'node:crypto';
import type {Prisma} from '@prisma/client';
import {isRetentionNoticeMilestone,retentionNoticeSuperseded} from './retention-notice';
import {endedPlanName} from './retention-plan-ended';
/** The Projects that make a cohort: one Workspace, one shared paid-access-ended
 * deadline, none purging and none expired. */
export function retentionCohortWhere(workspaceId:string,deadline:Date,at:Date){
 return{workspaceId,retentionPolicyKey:'downgrade_to_free_v1',purgeStartedAt:null,expiresAt:{equals:deadline,gt:at}} satisfies Prisma.ProjectWhereInput;
}
/** Read under the Workspace lock at the final send marker. A rescue or a purge
 * empties the cohort, so the notice becomes unavailable and is skipped. The
 * fingerprint binds recipient, deadline and milestone; counts are display facts
 * frozen with the first prepared body. */
export async function readRetentionNoticeContext(tx:Prisma.TransactionClient,id:string,at:Date){
 const row=await tx.retentionNoticeLedger.findUnique({where:{id},include:{workspace:{include:{owner:{select:{id:true,primaryEmail:true,emailVerifiedAt:true,deletedAt:true}}}}}});
 if(!row||!['active','restricted'].includes(row.workspace.status)||!isRetentionNoticeMilestone(row.milestone)||row.deadline<=at||retentionNoticeSuperseded({deadline:row.deadline,milestone:row.milestone,now:at}))return null;
 const cohort=retentionCohortWhere(row.workspaceId,row.deadline,at);
 const projectCount=await tx.project.count({where:cohort});
 if(!projectCount)return null;
 const recipient=row.workspace.owner;
 if(recipient.deletedAt||!recipient.primaryEmail||!recipient.emailVerifiedAt)return null;
 // The tier that ended is the Free transition that started this deadline's clock.
 const planName=await endedPlanName(tx,row.workspaceId,row.deadline);
 const postCount=row.milestone==='start'?await tx.socialPost.count({where:{status:{in:['scheduled','preparing_video']},project:cohort}}):0;
 return{workspaceId:row.workspaceId,deadline:row.deadline,milestone:row.milestone,workspaceName:row.workspace.name,planName,projectCount,postCount,to:recipient.primaryEmail,
  contextFingerprint:createHash('sha256').update(JSON.stringify(['retention-notice-recipient-v1',row.workspaceId,row.deadline.toISOString(),row.milestone,recipient.id,recipient.primaryEmail,recipient.emailVerifiedAt.toISOString()])).digest('hex')};
}
