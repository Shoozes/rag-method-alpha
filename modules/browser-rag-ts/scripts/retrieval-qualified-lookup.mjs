import assert from 'node:assert/strict';

export const LAB_HOOK = 'alpha.lab.qualifiedLookup';

/** Lab grammar only. Keep complete identifier chains so A.B.C cannot become A.B. */
export function qualifiedSymbols(query) {
  const found = new Map();
  for (const match of query.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+/gu)) {
    const before = Array.from(query.slice(0, match.index)).at(-1) ?? '';
    const after = Array.from(query.slice(match.index + match[0].length))[0] ?? '';
    if (/[\p{L}\p{N}_$./\\]/u.test(before) || /[\p{L}\p{N}_$/\\]/u.test(after)) continue;
    const parts = match[0].split('.');
    if (parts.length === 2) found.set(match[0], { owner: parts[0], member: parts[1] });
  }
  return [...found.values()];
}

export function recordSymbol(record) {
  const filename = record.path.replaceAll('\\', '/').split('/').at(-1);
  const member = /^\.([A-Za-z_$][A-Za-z0-9_$]*)(?=\s*(?::|\())/u.exec(String(record.metadata.heading ?? ''));
  return filename?.endsWith('.md') && member ? { owner: filename.slice(0, -3), member: member[1] } : null;
}

/** Input is the real engine's already-filtered set, never the unfiltered store. */
export function eligibleSymbolLookup(query, candidates, allowedIds) {
  assert.equal(new Set(candidates.map(value => value.record.id)).size, candidates.length, 'duplicate eligible IDs');
  assert.equal(allowedIds.size, candidates.length, 'eligible set mismatch');
  for (const value of candidates) assert.ok(allowedIds.has(value.record.id), 'lookup received an excluded record');
  const symbols = qualifiedSymbols(query);
  if (!symbols.length) return { status: 'unqualified', symbols, eligible_match_ids: [] };
  if (symbols.length !== 1) return { status: 'ambiguous', reason: 'multiple_query_symbols', symbols, eligible_match_ids: [] };
  const symbol = symbols[0];
  const ids = candidates.filter(value => {
    const actual = recordSymbol(value.record);
    return actual?.owner === symbol.owner && actual.member === symbol.member;
  }).map(value => value.record.id).sort();
  return { status: ids.length === 1 ? 'unique' : ids.length ? 'ambiguous' : 'no_match',
    ...(ids.length > 1 ? { reason: 'multiple_eligible_records' } : {}), symbols, eligible_match_ids: ids };
}

/** Active only in the lab's temporary emitted modules; production exports stay untouched. */
export function createQualifiedLookup(query, enabled) {
  let eligible = null, decision = null, pool = null, observations = 0;
  return {
    observeEligible(candidates, allowedIds) {
      assert.equal(++observations, 1, 'eligible observation repeated');
      eligible = [...candidates];
      decision = enabled ? eligibleSymbolLookup(query, eligible, allowedIds)
        : { status: 'disabled', symbols: [], eligible_match_ids: [] };
    },
    candidatePool(results, limits, original) {
      assert.equal(pool, null, 'candidate pool repeated');
      assert.equal(limits.durable_candidate_limit, 48, 'lab candidate cap changed');
      const values = [...results];
      // With expansion on, the real engine skips referenceSignals only for an empty eligible set.
      if (eligible === null) {
        assert.equal(values.length, 0, 'post-eligibility observation missing');
        eligible = [];
        decision = enabled ? eligibleSymbolLookup(query, [], new Set())
          : { status: 'disabled', symbols: [], eligible_match_ids: [] };
      }
      const qualified = enabled && decision.status !== 'unqualified';
      let admitted = values;
      if (qualified) {
        const id = decision.status === 'unique' ? decision.eligible_match_ids[0] : null;
        // Prefer the post-expansion score. Preserve a zero-keyword-signal exact candidate too.
        const exact = id ? values.find(value => value.record.id === id)
          ?? eligible.find(value => value.record.id === id) : null;
        assert.ok(!id || exact, 'eligible exact candidate disappeared');
        admitted = exact ? [exact] : [];
      }
      const result = original(admitted, limits);
      const exactScores = qualified ? admitted.map(value => {
        const retained = result.values.find(item => item.record.id === value.record.id);
        assert.equal(retained?.score_micro, value.score_micro, 'candidate pool changed the exact score');
        return { id: value.record.id, before_pool_micro: value.score_micro, after_pool_micro: retained.score_micro,
          keyword_micro: value.keyword_micro, has_retrieval_signal: value.has_retrieval_signal };
      }) : [];
      pool = { broad_signal_positive_count: values.length, admission_input_count: admitted.length,
        exact_admitted_ids: qualified ? admitted.map(value => value.record.id) : [],
        candidate_ids: result.values.map(value => value.record.id), durable_candidate_limit: limits.durable_candidate_limit,
        broad_pool_replaced: qualified, exact_scores: exactScores };
      return result;
    },
    snapshot() {
      assert.ok(pool && decision, 'lookup did not reach the candidate boundary');
      return structuredClone({ enabled, eligible_count: eligible.length, eligible_observations: observations, decision, pool });
    },
  };
}
