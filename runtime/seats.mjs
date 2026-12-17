import { reviewAssignments, selectReviewTeam } from '../shared/adlc/review-diversity.mjs';
import { councilGraph, councilSeats } from '../shared/adlc/runtime/code-council.mjs';
import { councilAuthors, prJuries } from './code-council.mjs';
import { absenceElapsed } from '../shared/adlc/scheduling/clocks.mjs';
import { proveTeamIndependence } from '../shared/adlc/efficiency/routing.mjs';

// Capacity and cooldown preserve a seat: they are not evidence of absence.
export function seatAvailability(seat, pool = {}, waits = []) {
  const eligible = seat?.eligible === true;
  const present = eligible && seat?.present === true;
  const causes = new Set(waits.map((wait) => typeof wait === 'string' ? wait : wait?.cause));
  const blockedBy = causes.has('cooldown') || pool.status === 'frozen' ? 'cooldown' :
    causes.has('capacity') || causes.has('pool_cap') ? 'capacity' :
      !present ? 'seat_absent' : null;
  return { eligible, present, blockedBy };
}

export function seatAbsenceElapsed(firstAbsentAt, now, controlledWaits = []) {
  return absenceElapsed(firstAbsentAt, now, controlledWaits);
}

// The operator maintains an inventory of eligible executions outside the project.
// Compare complete assignments before pinning any member of the group.
export function checkSeat({ graph, state }, node, payload, trust) {
  const seats = graph.nodes.filter((n) => n.seat);
  const names = new Set([node.seat.name]);
  for (let size = 0; size !== names.size;) {
    size = names.size;
    for (const { seat: s } of seats) {
      const related = [...s.judgeVendorNotIn ?? [], ...s.preferVendorOutside ?? []];
      if (
        names.has(s.name) ||
        related.some((x) => names.has(x)) ||
        (s.distinctVendor &&
          seats.some(
            (n) =>
              names.has(n.seat.name) &&
              n.seat.distinctVendor &&
              n.seat.name.startsWith(s.name.split('-')[0] + '-'),
          ))
      ) {
        names.add(s.name);
        for (const x of related) names.add(x);
      }
    }
  }
  const group = seats.filter((n) => names.has(n.seat.name));
  // Existing inventories may authorize a pool of judges without naming the new peer seat.
  const sharedJudges = group.some(n => n.seat.name === 'judge-peer') &&
    !trust.models?.some(row => row.seats?.includes('judge-peer'));
  const options = group.map(n => {
    const eligibleSeat = sharedJudges && n.seat.name === 'judge-peer' ? 'judge' : n.seat.name;
    const prior = state.assignments?.[n.id]?.seat;
    if (trust.discovered && prior) return [prior];
    const eligible = [];
    for (const row of trust.models || []) {
      if ((councilGraph(graph) || graph.id === prJuries) && councilSeats.includes(n.id) && councilAuthors(state).has(row.agentId)) continue;
      if (!row.agentId || !row.model || !row.seats?.includes(eligibleSeat)) continue;
      if (
        prior &&
        ['agentId', 'model', 'vendor', 'identity'].some(
          (k) => JSON.stringify(row[k]) !== JSON.stringify(prior[k]),
        )
      )
        continue;
      const { reviewTier, diversity, diversityReason, vendorCount, discovered, ...model } = row;
      eligible.push({ ...model, name: n.seat.name, ...(trust.discovered && { discovered: true }) });
    }
    return eligible;
  });
  const optionalPeer = group.findIndex(n => n.seat.name === 'judge-peer' && n.id !== node.id);
  const valid = rows => group.every(({ seat }) => {
    const chosen = rows.find(row => row.name === seat.name);
    if (!chosen) return seat.name === 'judge-peer';
    if (rows.length < (seat.minSeats ?? 1)) return false;
    if (seat.preferVendorOutside?.some(name => !rows.some(row => row.name === name))) return false;
    return (seat.judgeVendorNotIn ?? []).every(name => {
      const other = rows.find(row => row.name === name);
      return other && other.vendor.trim().toLowerCase() !== chosen.vendor.trim().toLowerCase();
    });
  });
  const team = selectReviewTeam(reviewAssignments(options, optionalPeer), valid, {
    strictReviewVendors: trust.strictReviewVendors || state.inputs?.strictReviewVendors,
    vendorLimit: new Set(options.flat().map(row => row.vendor)).size,
  });
  if (!team) {
    const error = Error('No verified independent team for ' + node.seat.name + '. Pause and obtain the missing capability.');
    if (names.has('judge')) error.reviewTier = 'P6';
    throw error;
  }
  const chosen = team.find((r) => r.name === node.seat.name);
  if (!payload) return chosen;
  if (
    (!trust.discovered && payload.actor !== chosen.agentId) ||
    payload.model !== chosen.model ||
    (payload.vendor !== undefined && payload.vendor.trim().toLowerCase() !== chosen.vendor.trim().toLowerCase()) ||
    !payload.isolationEvidence ||
    group.some((n) => n.id !== node.id && (state.assignments?.[n.id]?.session === payload.session ||
      state.assignments?.[n.id]?.actor === payload.actor))
  )
    throw Error(
      'Use a separate execution with isolation evidence for ' +
        chosen.name +
        ' assigned to ' +
        (trust.discovered ? chosen.vendor : chosen.agentId) +
        ' / ' +
        chosen.model,
    );
  return trust.discovered ? { ...chosen, agentId: payload.actor } : chosen;
}

// Capabilities are supplied by the host, not inferred from the execution claim.
export function proveSeatIndependence(state, group, capabilities = {}, declarations = {}) {
  const assignments = group.map(node => state.assignments?.[typeof node === 'string' ? node : node.id]);
  const sessions = assignments.map(assignment => assignment?.session);
  const isolated = assignments.every(assignment => assignment?.session && assignment?.isolationEvidence) && new Set(sessions).size === sessions.length;
  const seats = group.map(node => {
    const id = typeof node === 'string' ? node : node.id;
    const seat = state.assignments?.[id]?.seat;
    const executed = seat?.provenance?.executed;
    const permitted = executed?.source === 'harness-receipt'
      ? capabilities.executedModelReceipt === true
      : executed?.source === 'operator-binding' && capabilities.acceptOperatorBinding === true;
    return { seat: seat?.name ?? (typeof node === 'string' ? node : node.seat?.name),
      agentId: state.assignments?.[id]?.actor, executionId: state.assignments?.[id]?.executionId,
      sessionId: state.assignments?.[id]?.session, isolationEvidence: state.assignments?.[id]?.isolationEvidence,
      executed: permitted ? executed : { state: 'unknown', reasons: ['identity_missing'] } };
  });
  if (!seats.length) return { status: 'unproven', seats: [], team: { checkedWith: 'executed' }, canPromote: false };
  const proof = proveTeamIndependence(seats, declarations, {
    allowOperatorBinding: capabilities.acceptOperatorBinding === true,
    executionReceiptsVerified: capabilities.executionReceiptsVerified === true,
    currentExecution: capabilities.currentExecution,
    authorAgentId: capabilities.authorAgentId,
  });
  return isolated || proof.status !== 'proven' ? proof : { ...proof, status: 'unproven', canPromote: false }; 
}
