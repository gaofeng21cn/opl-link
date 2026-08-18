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
const service = readJson('contracts/opl-link-service-contract.json');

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
  product_model_ref: 'https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json#surface_boundary.conversation_model',
  primary_object: 'canonical_codex_conversation',
  canonical_identity: 'canonical_thread_id',
  canonical_authority: 'codex_app_server_and_desktop_opl_app',
  client_role: 'read_only_projection_and_allowlisted_conversation_actions',
  task_control_plane: false,
  provider_history_is_conversation_truth: false,
});
assert.deepEqual(profile.wire_compatibility, {
  status: 'v1_aliases_supported_at_adapter_boundary',
  protocol: 'opl_remote_transport.v1',
  action_ids: [
    'canonical_task.list',
    'canonical_task.read',
    'canonical_task.refresh',
    'canonical_task.start',
    'canonical_task.send_text',
  ],
  event_types: ['task.snapshot', 'task.list_snapshot'],
  payload_keys: ['task', 'tasks'],
  product_model_uses_task_aliases: false,
  source_paths: [
    'Sources/OPLLink/Domain/RemoteWire.swift',
    'Sources/OPLLink/Persistence/ProtectedAppStorage.swift',
  ],
});
assert.equal(profile.distribution.testflight_is_capacity_authority, false);
assert.equal(profile.distribution.app_install_creates_provider_identity, false);
assert.equal(profile.implementation_status.xcode_project_created, true);
assert.equal(profile.implementation_status.ios_source_implemented, true);
assert.equal(profile.implementation_status.deterministic_demo_verified, true);
assert.equal(profile.implementation_status.simulator_unit_and_ui_verified, true);
assert.equal(profile.implementation_status.full_pairing_payload_paste_fallback_implemented, true);
assert.equal(profile.implementation_status.short_manual_code_implemented, true);
assert.equal(profile.implementation_status.tencent_adapter_boundary_implemented, true);
assert.equal(profile.implementation_status.tencent_adapter_implemented, true);
assert.equal(profile.implementation_status.tencent_sdk_source_integrated, true);
assert.equal(profile.implementation_status.canonical_conversation_contract_migrated, true);
assert.equal(profile.implementation_status.legacy_task_product_aliases_present, false);
assert.equal(profile.implementation_status.v1_task_named_wire_aliases_supported, true);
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
assert.deepEqual(transport.payload_semantics, {
  product_model_ref: 'https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json#surface_boundary.conversation_model',
  primary_object: 'canonical_codex_conversation',
  canonical_identity: 'canonical_thread_id',
  canonical_identity_location: 'inside_the_encrypted_payload_only',
  v1_wire_aliases: {
    action_ids: [
      'canonical_task.list',
      'canonical_task.read',
      'canonical_task.refresh',
      'canonical_task.start',
      'canonical_task.send_text',
    ],
    event_types: ['task.snapshot', 'task.list_snapshot'],
    payload_keys: ['task', 'tasks'],
  },
  legacy_alias_policy: 'v1_wire_compatibility_only_at_adapter_boundary_not_product_or_task_control_plane_authority',
});
assert.equal(transport.envelope.provider_plaintext_conversation_content, false);
assert.equal(transport.envelope.provider_history_is_conversation_truth, false);
assert.equal(transport.envelope.offline_command_queue, false);
assert.equal(transport.state, 'source_implemented_tencent_sdk_integrated_unconfigured');
assert.equal(transport.adapters.tencent_cloud_im.status, 'source_integrated_sdk_unconfigured');
assert.equal(transport.adapters.tencent_cloud_im.official_sdk_source_integrated, true);
assert.equal(transport.adapters.tencent_cloud_im.app_credentials_configured, false);
assert.equal(transport.adapters.tencent_cloud_im.live_provider_readback_verified, false);
assert.equal(transport.adapters.tencent_cloud_im.secret_key_in_client, false);
assert.equal(transport.adapters.ably.status, 'replacement_candidate_not_implemented');
assert.equal(transport.adapters.ably.production_enabled, false);

assert.equal(pairing.schema, 'opl_link_pairing_client.v1');
assert.equal(pairing.authority.client_allocates_or_reclaims_seats, false);
assert.equal(pairing.conversation_binding.canonical_identity, 'canonical_thread_id');
assert.equal(
  pairing.conversation_binding.pairing_does_not_grant,
  'conversation_history_or_task_control_plane_authority',
);
assert.equal(pairing.entry.provider_identity_created_on_install, false);
assert.equal(pairing.entry.fallback_method, 'enter_short_manual_code_or_paste_full_pairing_payload');
assert.equal(pairing.entry.short_manual_code, 'implemented_via_configured_link_service_origin_then_normal_claim');
assert.equal(pairing.verification.short_manual_code_source_verified, true);
assert.equal(pairing.state, 'source_implemented_conversation_model_demo_verified_live_service_integration_pending');
assert.equal(pairing.verification.deterministic_fake_pairing_and_revoke_verified, true);
assert.equal(pairing.verification.service_pairing_verified, false);
assert.equal(pairing.verification.provider_identity_readback_verified, false);
assert(pairing.states.includes('capacity_unavailable'));
assert(pairing.states.includes('revoking'));
assert(pairing.local_persistence.encrypted_app_storage.includes('read_only_conversation_projection'));
assert(pairing.local_persistence.forbidden.includes('offline_command_queue'));
assert(pairing.local_persistence.forbidden.includes('task_control_plane_or_task_lifecycle_state'));

assert.equal(service.schema, 'opl_link_service.v1');
assert.equal(service.owner, 'opl-link/service');
assert.equal(service.runtime.cloud_runtime_dependency, false);
assert.equal(service.runtime.cloud_session_dependency, false);
assert.deepEqual(service.configuration.public_base_url, {
  env: 'OPL_LINK_PUBLIC_BASE_URL',
  type: 'https_origin',
  required: true,
  purpose: 'base_url_embedded_in_one_time_pairing_payload',
});
assert.equal(service.configuration.operator_invitation_authentication, 'Authorization_Bearer_OPL_LINK_OPERATOR_TOKEN');
assert.equal(service.pairing.seat.active_limit, 40);
assert.equal(service.pairing.seat.warning_threshold, 35);
const capacityRoute = service.http.routes.find(
  (route) => route.method === 'GET' && route.path === '/v1/remote-companion/capacity',
);
assert.deepEqual(capacityRoute, {
  method: 'GET',
  path: '/v1/remote-companion/capacity',
  auth: 'operator_bearer',
  response: ['protocol_version', 'seat_count', 'seat_limit', 'warning_threshold', 'warning'],
});
assert.equal(service.provider.automatic_fallback, false);
assert.equal(service.provider.dual_write, false);

for (const ref of [
  profile.authority_refs.client_transport_contract,
  profile.authority_refs.client_pairing_contract,
  profile.authority_refs.link_service_contract,
]) {
  assert(fs.existsSync(path.join(root, ref)), 'Missing contract reference: ' + ref);
}

for (const sourcePath of profile.wire_compatibility.source_paths) {
  assert(fs.existsSync(path.join(root, sourcePath)), 'Missing compatibility source: ' + sourcePath);
}

const markdownFiles = ['README.md', 'docs/product.md', 'docs/architecture.md', 'docs/delivery-plan.md', 'docs/service.md'];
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
  'contracts/opl-link-service-contract.json',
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
