import assert from 'node:assert/strict';
import {eligibleSymbolLookup} from './retrieval-qualified-lookup.mjs';
import {HOP_LIMITS, preciseSignals} from './retrieval-one-hop.mjs';
import {sha256} from './retrieval-reach-evaluator.mjs';

export const COMBINATION_HOOK = 'alpha.lab.combination';

/** Instrument only the disposable emitted engine; an absent hook uses the original calls. */
export function instrumentCombinationEngine(source) {
  const beforeExpansion = 'if (expand && candidates.length) {';
  const references = 'referenceSignals(deterministicOrder(candidates), this.recordsById, this.limits.max_reference_expansion, new Set(eligibleIds))';
  const pool = 'candidatePool(candidates.filter((candidate) => candidate.has_retrieval_signal), this.limits)';
  for (const seam of [beforeExpansion, references, pool]) {
    assert.equal(source.split(seam).length, 2, 'unexpected emitted combination seam: ' + seam);
  }
  assert.ok(!source.includes('__alphaCombination') && !source.includes(COMBINATION_HOOK), 'engine already instrumented');
  return source.replace(beforeExpansion,
    `const __alphaCombination = globalThis[Symbol.for(${JSON.stringify(COMBINATION_HOOK)})];\n` +
    '        if (__alphaCombination) __alphaCombination.observeEligible(candidates, new Set(eligibleIds));\n' +
    '        ' + beforeExpansion)
    .replace(references, '(__alphaCombination ? __alphaCombination.referenceSignals(deterministicOrder(candidates), ' +
      'this.recordsById, this.limits.max_reference_expansion, new Set(eligibleIds), referenceSignals) : ' + references + ')')
    .replace(pool, '(__alphaCombination ? __alphaCombination.candidatePool(' +
      'candidates.filter((candidate) => candidate.has_retrieval_signal), this.limits, candidatePool) : ' + pool + ')');
}

/** Compose existing exact admission and precise links after the engine's permission/scope gates. */
export function createCombinationSession(query, {qualified = false, expand = false} = {}) {
  assert.equal(typeof query, 'string', 'query must be a string');
  assert.equal(typeof qualified, 'boolean', 'qualified must be boolean');
  assert.equal(typeof expand, 'boolean', 'expand must be boolean');
  let eligible = null, eligibleById = null, allowedIds = null, decision = null, pool = null;
  let observations = 0, expansions = 0, signals = new Map(), expansionTrace = null;

  function assertEligible(values, allowed, complete) {
    assert.ok(eligibleById && allowedIds, 'eligible observation missing');
    assert.equal(new Set(values.map(value => value.record.id)).size, values.length, 'duplicate eligible IDs');
    assert.deepEqual([...allowed].sort(), [...allowedIds].sort(), 'eligible allowed set changed');
    if (complete) assert.equal(values.length, allowedIds.size, 'eligible set count mismatch');
    for (const value of values) {
      const original = eligibleById.get(value.record.id);
      assert.ok(original && allowedIds.has(value.record.id), 'excluded record reached combination');
      assert.deepEqual(value.record, original.record, 'eligible record changed');
    }
  }

  return {
    observeEligible(candidates, allowed) {
      assert.equal(++observations, 1, 'eligible observation repeated');
      eligible = [...candidates];
      eligibleById = new Map(eligible.map(value => [value.record.id, value]));
      allowedIds = new Set(allowed);
      assertEligible(eligible, allowed, true);
      decision = qualified ? eligibleSymbolLookup(query, eligible, allowedIds)
        : {status: 'disabled', symbols: [], eligible_match_ids: []};
    },

    referenceSignals(ordered, _records, maximum, allowed, _original) {
      assert.equal(expand, true, 'disabled expansion invoked');
      assert.equal(++expansions, 1, 'expansion repeated');
      assert.equal(maximum, HOP_LIMITS.targets, 'existing expansion cap changed');
      assertEligible(ordered, allowed, true);
      const exactRoute = qualified && decision.status !== 'unqualified';
      if (exactRoute && decision.status !== 'unique') {
        expansionTrace = {arm: 'precise_one_hop', calls: 1, status: 'qualified_' + decision.status,
          eligible_count: eligible.length, anchor_ids: [], attempts: [], signals: []};
        return signals;
      }
      let anchors = ordered;
      if (exactRoute) {
        const seedId = decision.eligible_match_ids[0];
        const seed = eligibleById.get(seedId);
        assert.ok(seed, 'eligible exact seed disappeared');
        // Resolver sees every eligible record, but only the explicit exact seed can initiate a hop.
        anchors = [{...seed, has_retrieval_signal: true}, ...ordered.filter(value => value.record.id !== seedId)
          .map(value => ({...value, has_retrieval_signal: false}))];
      }
      const result = preciseSignals(anchors, allowedIds, maximum);
      signals = result.signals;
      expansionTrace = result.trace;
      return signals;
    },

    candidatePool(results, limits, original) {
      assert.equal(pool, null, 'candidate pool repeated');
      assert.ok(decision, 'eligible observation missing');
      assert.equal(limits.durable_candidate_limit, 48, 'lab candidate cap changed');
      const values = [...results];
      assertEligible(values, allowedIds, false);
      if (expand && eligible.length) assert.equal(expansions, 1, 'expansion observation missing');
      else assert.equal(expansions, 0, 'unexpected expansion observation');
      const exactRoute = qualified && decision.status !== 'unqualified';
      let admitted = values;
      if (exactRoute) {
        admitted = [];
        if (decision.status === 'unique') {
          const seedId = decision.eligible_match_ids[0];
          const postExpansion = new Map(values.map(value => [value.record.id, value]));
          const ids = [seedId, ...signals.keys()];
          assert.ok(ids.length <= HOP_LIMITS.targets + 1, 'exact route target cap exceeded');
          assert.equal(new Set(ids).size, ids.length, 'exact route contains duplicate seed or targets');
          admitted = ids.map(id => {
            const value = postExpansion.get(id) ?? (id === seedId ? eligibleById.get(id) : null);
            assert.ok(value, 'resolved target missing from post-expansion results');
            assert.ok(allowedIds.has(id), 'excluded exact route record');
            return value;
          });
        }
      }
      const result = original(admitted, limits);
      const admittedById = new Map(admitted.map(value => [value.record.id, value]));
      for (const value of result.values) {
        assert.deepEqual(value, admittedById.get(value.record.id), 'candidate pool changed a result');
      }
      pool = {broad_signal_positive_count: values.length, admission_input_count: admitted.length,
        exact_route: exactRoute, admitted_ids_summary: {count: admitted.length,
          sha256_of_compact_json: sha256(JSON.stringify(admitted.map(value => value.record.id)))},
        candidate_ids: result.values.map(value => value.record.id),
        durable_candidate_limit: limits.durable_candidate_limit,
        candidate_scores: result.values.map(value => ({id: value.record.id, score_micro: value.score_micro,
          keyword_micro: value.keyword_micro, cross_reference_micro: value.cross_reference_micro,
          has_retrieval_signal: value.has_retrieval_signal}))};
      return result;
    },

    snapshot() {
      assert.ok(decision && pool, 'combination did not reach candidate boundary');
      return structuredClone({qualified, expand, eligible_count: eligible.length, eligible_observations: observations,
        decision, expansion_calls: expansions, expansion: expansionTrace, pool});
    },
  };
}
