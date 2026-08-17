import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const readJson = (relativePath) => JSON.parse(read(relativePath));

const profile = readJson('contracts/opl-link-client-profile.json');
const transport = readJson('contracts/opl-link-transport.json');
const pairing = readJson('contracts/opl-link-pairing-client.json');

assert.equal(profile.schema, 'opl_link_ios_client_profile.v1');
assert.equal(profile.owner, 'opl-link');
assert.deepEqual(profile.product_identity, {
  app_store_name: 'OPL Link',
  home_screen_name: 'OPL Link',
  in_app_brand_name: 'One Person Lab',
  internal_surface_id: 'remote_companion',
  product_role: 'native_ios_conversation_connector',
});
assert.deepEqual(profile.conversation_model, {
  canonical_object: 'codex_conversation_thread',
  canonical_identity: 'canonical_thread_id',
  canonical_authority: 'codex_app_server_and_desktop_opl_app',
  task_role: ['conversation_metadata', 'virtual_grouping', 'optional_external_references'],
  optional_external_reference_domains: ['opl_flow', 'ledger', 'linear'],
  task_control_plane: false,
  task_fields_not_managed: ['owner', 'deadline', 'dependency', 'stage', 'lifecycle'],
  provider_history_is_conversation_truth: false,
});
assert.equal(profile.implementation_gap.status, 'active_gap');
assert.deepEqual(profile.implementation_gap.legacy_implementation_aliases, [
  'TaskListView',
  'TaskSummary',
  'canonical_task.*',
]);
assert.equal(profile.implementation_gap.source_migration_in_this_change, false);
assert.equal(profile.distribution.testflight_is_capacity_authority, false);
assert.equal(profile.distribution.app_install_creates_provider_identity, false);
assert.equal(profile.implementation_status.xcode_project_created, true);
assert.equal(profile.implementation_status.ios_source_implemented, true);
assert.equal(profile.implementation_status.deterministic_demo_verified, true);
assert.equal(profile.implementation_status.simulator_unit_and_ui_verified, true);
assert.equal(profile.implementation_status.full_pairing_payload_paste_fallback_implemented, true);
assert.equal(profile.implementation_status.short_manual_code_implemented, false);
assert.equal(profile.implementation_status.tencent_adapter_boundary_implemented, true);
assert.equal(profile.implementation_status.tencent_adapter_implemented, true);
assert.equal(profile.implementation_status.tencent_sdk_source_integrated, true);
assert.equal(profile.implementation_status.canonical_conversation_contract_migrated, false);
assert.equal(profile.implementation_status.legacy_task_aliases_present, true);
assert.equal(profile.implementation_status.task_control_plane_implemented, false);
assert.equal(profile.implementation_status.tencent_app_credentials_configured, false);
assert.equal(profile.implementation_status.tencent_live_provider_readback_verified, false);
assert.equal(profile.implementation_status.testflight_available, false);

assert.equal(transport.schema, 'opl_link_transport_adapter.v1');
assert.equal(transport.protocol, 'opl_remote_transport.v1');
assert.equal(transport.strategy.production_provider, 'tencent_cloud_im');
assert.equal(transport.strategy.single_provider_per_release_cohort, true);
assert.equal(transport.strategy.runtime_dual_write, false);
assert.equal(transport.strategy.automatic_provider_fallback, false);
assert.deepEqual(transport.conversation_model, {
  canonical_object: 'codex_conversation_thread',
  canonical_identity: 'canonical_thread_id',
  canonical_authority: 'codex_app_server_and_desktop_opl_app',
  task_role: 'metadata_virtual_grouping_or_optional_external_reference_only',
  optional_external_reference_domains: ['opl_flow', 'ledger', 'linear'],
  task_control_plane: false,
  task_fields_not_managed: ['owner', 'deadline', 'dependency', 'stage', 'lifecycle'],
  legacy_implementation_aliases: ['TaskListView', 'TaskSummary', 'canonical_task.*'],
  migration_status: 'active_gap',
});
assert.equal(transport.envelope.provider_plaintext_conversation_content, false);
assert.equal(transport.envelope.provider_history_is_conversation_truth, false);
assert.equal(transport.envelope.offline_command_queue, false);
assert.equal(transport.state, 'source_implemented_tencent_sdk_integrated_conversation_migration_pending_unconfigured');
assert.equal(transport.adapters.tencent_cloud_im.status, 'source_integrated_sdk_unconfigured');
assert.equal(transport.adapters.tencent_cloud_im.official_sdk_source_integrated, true);
assert.equal(transport.adapters.tencent_cloud_im.app_credentials_configured, false);
assert.equal(transport.adapters.tencent_cloud_im.cloud_broker_configured, false);
assert.equal(transport.adapters.tencent_cloud_im.live_provider_readback_verified, false);
assert.equal(transport.adapters.tencent_cloud_im.secret_key_in_client, false);
assert.equal(transport.adapters.ably.status, 'replacement_candidate_not_implemented');
assert.equal(transport.adapters.ably.production_enabled, false);

assert.equal(pairing.schema, 'opl_link_pairing_client.v1');
assert.equal(pairing.authority.client_allocates_or_reclaims_seats, false);
assert.equal(pairing.conversation_binding.canonical_identity, 'canonical_thread_id');
assert.equal(pairing.conversation_binding.task_control_plane, false);
assert.deepEqual(pairing.conversation_binding.task_fields_not_managed, [
  'owner',
  'deadline',
  'dependency',
  'stage',
  'lifecycle',
]);
assert.equal(pairing.conversation_binding.migration_status, 'active_gap');
assert.equal(pairing.entry.provider_identity_created_on_install, false);
assert.equal(pairing.entry.fallback_method, 'paste_full_pairing_payload');
assert.equal(pairing.entry.short_manual_code, 'deferred_not_implemented');
assert.equal(pairing.verification.deterministic_fake_pairing_and_revoke_verified, true);
assert.equal(pairing.verification.cloud_pairing_verified, false);
assert.equal(pairing.verification.provider_identity_readback_verified, false);
assert(pairing.states.includes('capacity_unavailable'));
assert(pairing.states.includes('revoking'));
assert(pairing.local_persistence.encrypted_app_storage.includes('read_only_conversation_projection'));
assert(pairing.local_persistence.forbidden.includes('offline_command_queue'));
assert(pairing.local_persistence.forbidden.includes('task_control_plane_or_task_lifecycle_state'));

for (const ref of [
  profile.authority_refs.client_transport_contract,
  profile.authority_refs.client_pairing_contract,
]) {
  assert(fs.existsSync(path.join(root, ref)), 'Missing contract reference: ' + ref);
}

for (const sourcePath of profile.implementation_gap.source_paths) {
  assert(fs.existsSync(path.join(root, sourcePath)), 'Missing implementation gap source: ' + sourcePath);
}

const markdownFiles = ['README.md', 'docs/product.md', 'docs/architecture.md', 'docs/delivery-plan.md'];
const localLink = /\[[^\]]+\]\((?!https?:\/\/|#)([^)]+)\)/g;
for (const relativePath of markdownFiles) {
  const source = read(relativePath);
  for (const match of source.matchAll(localLink)) {
    const target = match[1].split('#', 1)[0];
    const resolved = path.resolve(path.dirname(path.join(root, relativePath)), target);
    assert(
      resolved.startsWith(root + path.sep) || resolved === root,
      'Unsafe link in ' + relativePath + ': ' + target,
    );
    assert(fs.existsSync(resolved), 'Broken link in ' + relativePath + ': ' + target);
  }
}

const trackedText = [
  ...markdownFiles,
  'AGENTS.md',
  'contracts/opl-link-client-profile.json',
  'contracts/opl-link-transport.json',
  'contracts/opl-link-pairing-client.json',
  'scripts/validate.mjs',
].map((relativePath) => read(relativePath)).join('\n');
const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /AKID[A-Za-z0-9]{20,}/,
  /(?:secret|token|api[_-]?key)\s*[:=]\s*["'][A-Za-z0-9_\-]{24,}["']/i,
];
for (const pattern of secretPatterns) {
  assert.equal(pattern.test(trackedText), false, 'Possible secret matched ' + pattern);
}

console.log('OPL Link contracts, links, and secret boundary: ok');
