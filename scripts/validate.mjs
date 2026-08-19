import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const releaseCohort = readJson('release-cohort.json');
const marketplace = readJson('.agents/plugins/marketplace.json');
const connectorManifest = readJson('packages/opl-link-desktop-connector/opl-package.json');
const wranglerConfig = read('worker/wrangler.toml');

assert.equal(marketplace.name, 'opl-link');
assert.deepEqual(marketplace.interface, { displayName: 'OPL Link' });
assert.deepEqual(marketplace.plugins, [{
  name: 'opl-link-desktop-connector',
  source: {
    source: 'local',
    path: './packages/opl-link-desktop-connector',
  },
  policy: {
    installation: 'AVAILABLE',
    authentication: 'ON_INSTALL',
  },
  category: 'Developer Tools',
}]);
const connectorPlugin = marketplace.plugins[0];
const connectorRoot = path.resolve(
  root,
  connectorPlugin.source.path,
);
assert.equal(connectorRoot, path.join(root, 'packages/opl-link-desktop-connector'));
assert.equal(connectorManifest.package_id, connectorPlugin.name);
assert.equal(
  connectorManifest.codex_surface.configured_codex_plugin_carrier.plugin_selector,
  `${connectorPlugin.name}@${marketplace.name}`,
);

assert.equal(releaseCohort.provider, 'ably');
assert.equal(releaseCohort.protocol_version, 'opl_remote_transport.v1');
assert.equal(releaseCohort.config_summary.active_pair_limit, 20);
assert.equal(releaseCohort.config_summary.warning_threshold, 15);
assert.equal(releaseCohort.deployment_state, 'not_live_qualified');
const releaseCohortDigest = `sha256:${createHash('sha256').update(canonicalJson({
  environment: releaseCohort.environment,
  cohort_id: releaseCohort.cohort_id,
  protocol_version: releaseCohort.protocol_version,
  provider: releaseCohort.provider,
  service_origin: releaseCohort.service_origin,
  config_summary: releaseCohort.config_summary,
})).digest('hex')}`;
assert.equal(releaseCohort.config_digest, releaseCohortDigest);

assert.equal(profile.schema, 'opl_link_ios_client_profile.v2');
assert.equal(profile.owner, 'opl-link');
assert.equal(
  profile.state,
  'conversation_client_and_serverless_target_source_present_not_live_qualified',
);
assert.deepEqual(profile.product_identity, {
  app_store_name: 'OPL Link',
  home_screen_name: 'OPL Link',
  in_app_brand_name: 'One Person Lab',
  internal_surface_id: 'remote_companion',
  product_role: 'native_ios_conversation_connector',
});
assert.deepEqual(profile.conversation_model, {
  product_model_ref:
    'https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json#surface_boundary.conversation_model',
  primary_object: 'canonical_codex_conversation',
  canonical_identity: 'canonical_thread_id',
  canonical_authority: 'codex_app_server_and_desktop_opl_app',
  client_role: 'read_only_projection_and_allowlisted_conversation_actions',
  task_control_plane: false,
  provider_history_is_conversation_truth: false,
});
assert.deepEqual(profile.target_architecture, {
  realtime_provider: 'ably_free',
  control_plane: 'cloudflare_workers_free',
  persistence: 'cloudflare_d1_free',
  selection_status: 'pending_mainland_china_probe',
  public_desktop_address_required: false,
  user_managed_server_required: false,
  local_resident_service_required: false,
  cloudflare_tunnel_required: false,
  opl_cloud_dependency: false,
});
assert.deepEqual(profile.wire_compatibility, {
  protocol: 'opl_remote_transport.v1',
  target_status: 'provider_neutral_control_plane_and_credential_wire_source_implemented_not_live_verified',
  legacy_action_aliases_remain_adapter_only: true,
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
assert.equal(profile.distribution.app_install_creates_transport_authorization, false);
assert.equal(profile.distribution.successful_pairing_activates_short_lived_transport_authorization, true);
assert.equal(profile.distribution.carrier_build_proves_product_usability, false);
assert.equal(profile.implementation_status.xcode_project_created, true);
assert.equal(profile.implementation_status.conversation_first_ios_source_implemented, true);
assert.equal(profile.implementation_status.legacy_tencent_adapter_implemented, true);
assert.equal(profile.implementation_status.legacy_tencent_sdk_source_integrated, true);
assert.equal(profile.implementation_status.legacy_broker_wire_present, true);
assert.equal(profile.implementation_status.ably_adapter_implemented, true);
assert.equal(profile.implementation_status.worker_d1_pairing_wire_implemented, true);
assert.equal(profile.implementation_status.target_credential_wire_implemented, true);
assert.equal(profile.implementation_status.mainland_china_probe_completed, false);
assert.equal(profile.implementation_status.real_cross_device_pair_verified, false);
assert.equal(profile.implementation_status.real_message_round_trip_verified, false);
assert.equal(profile.implementation_status.testflight_carrier_build_evidence_exists, true);
assert.equal(profile.implementation_status.testflight_product_qualification_completed, false);
assert.equal(profile.implementation_status.release_ready, false);

assert.equal(transport.schema, 'opl_link_transport_adapter.v2');
assert.equal(transport.protocol, 'opl_remote_transport.v1');
assert.equal(transport.state, 'ably_target_source_implemented_pending_probe_and_live_cutover');
assert.equal(transport.decision.selected_provider, 'ably');
assert.equal(transport.decision.selected_plan, 'free');
assert.equal(transport.decision.selection_status, 'pending_mainland_china_probe');
assert.equal(transport.decision.conditional_alternative, 'tencent_cloud_im');
assert.equal(transport.decision.conditional_alternative_status, 'not_selected');
assert.equal(transport.decision.single_provider_per_release_cohort, true);
assert.equal(transport.decision.runtime_dual_write, false);
assert.equal(transport.decision.automatic_provider_fallback, false);
assert.equal(transport.decision.switch_requires_explicit_decision_and_pair_repair, true);
assert.deepEqual(transport.selection_probe.networks, [
  'china_mobile',
  'china_unicom',
  'china_telecom',
  'representative_wifi',
]);
assert.equal(transport.selection_probe.status, 'not_run');
assert.equal(transport.strategy.desktop_public_address_required, false);
assert.equal(transport.strategy.lan_or_vpn_setup_required, false);
assert.equal(transport.strategy.user_managed_always_on_server_required, false);
assert.deepEqual(transport.payload_semantics, {
  product_model_ref:
    'https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion.json#surface_boundary.conversation_model',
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
  legacy_alias_policy:
    'v1_wire_compatibility_only_at_adapter_boundary_not_product_or_task_control_plane_authority',
});
assert.equal(transport.target_credential.provider, 'release_cohort_selected_provider');
assert.equal(transport.target_credential.selected_provider, 'ably');
assert.equal(transport.target_credential.format, 'provider_neutral_opaque_transport_credential');
assert.equal(transport.target_credential.issuer, 'opl-link_service_cloudflare_worker');
assert.deepEqual(transport.target_credential.fields, [
  'transport_provider',
  'transport_credential',
  'key_epoch',
  'credential_expires_at',
  'push_recipient_id',
]);
assert.deepEqual(transport.target_credential.provider_adapter_payloads.ably, {
  format: 'strict_json_string',
  fields: ['transport_client_id', 'publish_channel', 'subscribe_channel', 'capability_token'],
});
assert.equal(transport.target_credential.maximum_ttl_minutes, 60);
assert.equal(transport.target_credential.provider_api_key_in_client, false);
assert.equal(transport.envelope.provider_plaintext_conversation_content, false);
assert.equal(transport.envelope.provider_history_is_conversation_truth, false);
assert.equal(transport.envelope.offline_command_queue, false);
assert.equal(transport.adapters.ably.role, 'selected_target');
assert.equal(transport.adapters.ably.status, 'source_implemented_not_live_verified');
assert.equal(transport.adapters.ably.production_enabled, false);
assert.equal(transport.adapters.tencent_cloud_im.role, 'legacy_source_and_conditional_alternative');
assert.equal(transport.adapters.tencent_cloud_im.production_enabled, false);
assert.equal(transport.adapters.tencent_cloud_im.must_not_run_in_parallel_with_ably, true);
assert.equal(transport.implementation_gap.target_source_implemented, true);
assert.equal(transport.implementation_gap.caller_cutover_complete, false);
assert.equal(transport.implementation_gap.legacy_removal_allowed, false);

assert.equal(pairing.schema, 'opl_link_pairing_client.v2');
assert.equal(pairing.state, 'worker_d1_target_source_implemented_not_live_verified');
assert.equal(
  pairing.authority.invite_and_pair_admission_owner,
  'opl-link/service_on_cloudflare_workers_and_d1',
);
assert.equal(pairing.authority.client_allocates_or_reclaims_capacity, false);
assert.equal(pairing.conversation_binding.canonical_identity, 'canonical_thread_id');
assert.equal(
  pairing.conversation_binding.pairing_does_not_grant,
  'conversation_history_or_task_control_plane_authority',
);
assert.equal(pairing.entry.install_creates_transport_authorization, false);
assert.equal(pairing.entry.fallback_method, 'enter_short_manual_code_or_paste_full_pairing_payload');
assert.equal(
  pairing.entry.target_short_manual_code,
  'resolve_through_configured_worker_origin_then_use_the_same_claim',
);
assert.equal(pairing.target_wire.service_url_field, 'service_url');
assert.equal(pairing.target_wire.pairing_state_owner, 'cloudflare_d1');
assert.equal(pairing.verification.worker_d1_pairing_verified, false);
assert.equal(pairing.verification.ably_jwt_readback_verified, false);
assert.equal(pairing.verification.real_cross_device_pair_verified, false);
assert(pairing.states.includes('capacity_unavailable'));
assert(pairing.states.includes('revoking'));
assert(pairing.local_persistence.encrypted_app_storage.includes('read_only_conversation_projection'));
assert(pairing.local_persistence.forbidden.includes('offline_command_queue'));
assert(pairing.local_persistence.forbidden.includes('task_control_plane_or_task_lifecycle_state'));
assert.equal(pairing.implementation_gap.legacy_source_uses_broker_url_and_tencent_credentials, true);
assert.equal(pairing.implementation_gap.target_worker_wire_implemented, true);
assert.equal(pairing.implementation_gap.target_ably_transport_activation_implemented, true);
assert.equal(pairing.implementation_gap.caller_cutover_complete, false);

assert.equal(service.schema, 'opl_link_service.v2');
assert.equal(service.owner, 'opl-link/service');
assert.equal(service.state, 'workers_d1_validation_source_present_not_live_qualified');
assert.deepEqual(service.target_runtime, {
  compute: 'cloudflare_workers_free',
  persistence: 'cloudflare_d1_free',
  request_model: 'serverless_request_driven',
  public_endpoint: 'https_custom_domain_or_workers_route',
  desktop_connector_owner: 'opl-link/packages/opl-link-desktop-connector',
  desktop_connector_module: 'opl_connect.remote_companion_connector',
  desktop_connector_runtime_host: 'one-person-lab-framework_single_cordis_host',
  shell_role: 'framework_projection_renderer_and_canonical_app_state_action_bridge_only',
  desktop_connector_target_package_implemented: true,
  legacy_shell_connector_migration_required: true,
  mobile_client_owner: 'opl-link',
  always_on_server_required: false,
  user_managed_server_required: false,
  local_resident_service_required: false,
  cloudflare_tunnel_required: false,
  opl_cloud_dependency: false,
  tke_dependency: false,
  periodic_manual_renewal_required: false,
});
assert.deepEqual(service.configuration.cloudflare_secret_bindings, [
  'OPL_LINK_TOKEN_HASH_KEY',
  'OPL_LINK_IDEMPOTENCY_ENCRYPTION_KEY',
  'OPL_LINK_OPERATOR_TOKEN',
  'ABLY_API_KEY',
]);
assert.equal(service.configuration.d1_binding, 'OPL_LINK_DB');
assert.equal(service.configuration.public_service_url.type, 'https_origin');
assert.equal(service.configuration.provider_secret_in_client, false);
assert.equal(service.configuration.push_admin_capability_in_client, false);
assert.equal(
  service.configuration.service_origin_generation,
  'repository_root_release_cohort_generated_from_OPL_LINK_SERVICE_ORIGIN_or_explicit_validation_placeholder',
);
assert.equal(fs.existsSync(path.join(root, 'worker/release-cohort.json')), false);
assert.equal(/^\[vars\]$/m.test(wranglerConfig), false);
for (const duplicatedField of [
  'OPL_LINK_ENVIRONMENT',
  'OPL_LINK_COHORT_ID',
  'OPL_LINK_SERVICE_ORIGIN',
  'OPL_LINK_ACTIVE_PAIR_LIMIT',
  'OPL_LINK_WARNING_THRESHOLD',
]) {
  assert.equal(
    new RegExp(`^${duplicatedField}\\s*=`, 'm').test(wranglerConfig),
    false,
    `${duplicatedField} must come from the repository release cohort lock`,
  );
}

const findRoute = (method, routePath) =>
  service.http.routes.find((route) => route.method === method && route.path === routePath);
assert.deepEqual(findRoute('GET', '/v1/remote-companion/capacity'), {
  method: 'GET',
  path: '/v1/remote-companion/capacity',
  auth: 'operator_bearer',
  response: [
    'protocol_version',
    'active_pair_count',
    'active_pair_limit',
    'warning_threshold',
    'warning',
  ],
});
assert.equal(findRoute('GET', '/metadata').auth, 'none');
assert.equal(findRoute('PATCH', '/v1/remote-companion/pairings/{pairing_id}/devices/{device_id}').auth, 'own_device_bearer');
assert.equal(findRoute('PUT', '/v1/remote-companion/pairings/{pairing_id}/devices/{device_id}/push-registration').auth, 'own_device_bearer');
assert.equal(findRoute('POST', '/v1/remote-companion/revocations/{revocation_receipt_id}/desktop-detach').auth, 'revoked_desktop_bearer_only');
assert.equal(findRoute('POST', '/v1/remote-companion/pairings').auth, 'one_time_invitation');
assert(findRoute('POST', '/v1/remote-companion/pairings').response.includes('service_url'));
assert.deepEqual(
  findRoute('POST', '/v1/remote-companion/pairings/{pairing_id}/credentials').response,
  [
    'protocol_version',
    'transport_provider',
    'transport_credential',
    'key_epoch',
    'credential_expires_at',
    'push_recipient_id',
  ],
);
assert.deepEqual(
  findRoute('GET', '/v1/remote-companion/revocations/{revocation_receipt_id}').response,
  [
    'protocol_version',
    'pairing_id',
    'state',
    'device_authorization_revoked',
    'token_renewal_denied',
    'desktop_connector_detached',
    'pair_admission_released',
  ],
);
assert.equal(service.pairing.manual_code.length, 12);
assert.equal(
  service.pairing.manual_code.resolution_eligibility,
  'reserved_pairing_before_first_claim_only',
);
assert.equal(service.pairing.activation, 'only_after_desktop_confirmation');
assert.equal(service.admission.authority, 'cloudflare_d1');
assert.equal(service.admission.active_pair_limit, 20);
assert.equal(service.admission.warning_threshold, 15);
assert.equal(service.admission.active_pair_limit_source, 'fixed_validation_cohort_limit');
assert.equal(service.admission.limit_scope, 'validation_cohort_not_provider_seat_limit');
assert.equal(service.admission.fixed_provider_seat_limit, false);
assert.equal(service.admission.testflight_is_capacity_authority, false);
assert.equal(service.admission.client_allocates_or_reclaims_capacity, false);
assert.equal(service.credentials.provider, 'ably');
assert.equal(service.credentials.format, 'ably_jwt');
assert.equal(service.credentials.maximum_ttl_minutes, 60);
assert.equal(service.credentials.raw_capability_token_persisted, false);
assert.equal(service.credentials.api_key_in_client, false);
assert.equal(service.provider.selected, 'ably');
assert.equal(service.provider.plan, 'free');
assert.equal(service.provider.automatic_fallback, false);
assert.equal(service.provider.dual_write, false);
assert.equal(service.provider.conditional_alternative_status, 'not_selected');
assert.equal(
  service.provider.switch_requires_explicit_probe_failure_decision_and_pair_repair,
  true,
);
assert.equal(service.free_quota_snapshot.checked_on, '2026-08-19');
assert.equal(service.free_quota_snapshot.ably_monthly_messages, 6000000);
assert.equal(service.free_quota_snapshot.ably_peak_connections, 200);
assert.equal(service.free_quota_snapshot.ably_peak_channels, 200);
assert.equal(service.free_quota_snapshot.ably_messages_per_second, 500);
assert.equal(service.free_quota_snapshot.workers_requests_per_day, 100000);
assert.equal(service.free_quota_snapshot.workers_cpu_milliseconds_per_http_request, 10);
assert.equal(service.free_quota_snapshot.workers_subrequests_per_invocation, 50);
assert.equal(service.free_quota_snapshot.d1_rows_read_per_day, 5000000);
assert.equal(service.free_quota_snapshot.d1_rows_written_per_day, 100000);
assert.equal(service.free_quota_snapshot.d1_storage_per_account_gb, 5);
assert.equal(service.free_quota_snapshot.d1_maximum_database_size_mb, 500);
assert.equal(service.free_quota_snapshot.d1_databases_per_free_account, 10);
assert.equal(service.free_quota_snapshot.d1_queries_per_worker_invocation, 50);
assert.deepEqual(service.free_quota_snapshot.official_refs, [
  'https://ably.com/docs/platform/pricing/free',
  'https://ably.com/docs/auth/token',
  'https://ably.com/docs/push/configure/device',
  'https://developers.cloudflare.com/workers/platform/limits/',
  'https://developers.cloudflare.com/workers/platform/pricing/',
  'https://developers.cloudflare.com/d1/platform/pricing/',
  'https://developers.cloudflare.com/d1/platform/limits/',
  'https://developer.apple.com/help/app-store-connect/reference/export-compliance-documentation-for-encryption',
]);
assert.equal(service.free_quota_snapshot.recheck_before_beta_and_public_release, true);
assert.equal(service.operations.persistent_volume_required, false);
assert.equal(service.operations.always_on_process_monitoring_required, false);
assert.equal(service.implementation_gap.legacy_source_is_target_runtime, false);
assert.equal(service.implementation_gap.worker_source_implemented, true);
assert.equal(service.implementation_gap.d1_schema_implemented, true);
assert.equal(service.implementation_gap.ably_jwt_issuer_implemented, true);
assert.equal(service.implementation_gap.real_endpoint_deployed, false);
assert.equal(service.implementation_gap.legacy_source_release_prerequisite, false);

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

const markdownFiles = [
  'README.md',
  'docs/product.md',
  'docs/architecture.md',
  'docs/delivery-plan.md',
  'docs/service.md',
];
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
  'release-cohort.json',
  '.agents/plugins/marketplace.json',
  'scripts/validate.mjs',
]
  .map((relativePath) => read(relativePath))
  .join('\n');
const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /AKID[A-Za-z0-9]{20,}/,
  /(?:secret|token|api[_-]?key)\s*[:=]\s*["'][A-Za-z0-9_\-]{24,}["']/i,
];
for (const pattern of secretPatterns) {
  assert.equal(pattern.test(trackedText), false, 'Possible secret matched ' + pattern);
}

console.log('OPL Link serverless target contracts, links, and secret boundary: ok');

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
