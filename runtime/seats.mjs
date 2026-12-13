import { selectReviewTeam } from '../shared/adlc/review-diversity.mjs';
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
      const related = s.judgeVendorNotIn || [];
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
  function* candidates(i = 0, rows = []) {
    if (i === group.length) {
      yield rows;
      return;
    }
    const n = group[i],
      prior = state.assignments?.[n.id]?.seat;
    for (const row of trust.models || []) {
      if ((councilGraph(graph) || graph.id === prJuries) && councilSeats.includes(n.id) && councilAuthors(state).has(row.agentId)) continue;
      if (!row.agentId || !row.model || !row.seats?.includes(n.seat.name)) continue;
      if (
        prior &&
        ['agentId', 'model', 'vendor', 'identity'].some(
          (k) => JSON.stringify(row[k]) !== JSON.stringify(prior[k]),
        )
      )
        continue;
      yield* candidates(i + 1, [...rows, { ...row, name: n.seat.name }]);
    }
  }
  const valid = (rows) =>
    group.every(({ seat: s }, i) =>
      (s.judgeVendorNotIn || []).every((name) => {
        const other = rows.find((r) => r.name === name);
        return other && other.vendor.trim().toLowerCase() !== rows[i].vendor.trim().toLowerCase();
      }),
    );
  const team = selectReviewTeam(candidates(), valid);
  if (!team)
    throw Error(
      'No verified independent team for ' + node.seat.name + '. Pause and obtain the missing capability.',
    );
  const chosen = team.find((r) => r.name === node.seat.name);
  if (!payload) return chosen;
  if (
    payload.actor !== chosen.agentId ||
    payload.model !== chosen.model ||
    !payload.isolationEvidence ||
    group.some((n) => n.id !== node.id && state.assignments?.[n.id]?.session === payload.session)
  )
    throw Error(
      'Use a separate execution with isolation evidence for ' +
        chosen.name +
        ' assigned to ' +
        chosen.agentId +
        ' / ' +
        chosen.model,
    );
  return chosen;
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
