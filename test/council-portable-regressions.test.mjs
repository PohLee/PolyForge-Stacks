import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { schedulingRoot, writeDocument } from '../runtime/scheduler-store.mjs';
import { schedulerStatus } from '../runtime/scheduler-host.mjs';

test('portable host freezes on missing policy without losing occupancy', () => {
  const dir=mkdtempSync(path.join(tmpdir(),'scheduler-proof-'));
  try {
    execFileSync('git',['init','-q',dir]);
    const root=schedulingRoot(dir);
    writeDocument(path.join(root,'capacity','entries','e.json'),{entryId:'e',deliveryKey:'d',state:'running',scopes:['company','project:p','pool:x']});
    writeDocument(path.join(root,'deliveries','d','state.json'),{revision:1,writerLease:true,legacyDispatchers:'drained',requests:[{requestId:'r',ticketId:'t',projectId:'p',deliveryKey:'d',role:'development',pool:'x'}],verifiedEligibility:{r:{trusted:true,dependenciesSatisfied:true,baselineReport:{status:'accept'},seatResolvable:true}}});
    const status=schedulerStatus({project:dir,deliveryKey:'d'});
    assert.equal(status.dispatched.length,0); assert.equal(status.unsettled.length,1);
    assert.equal(status.blocks[0].cause,'policy_unverifiable');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
