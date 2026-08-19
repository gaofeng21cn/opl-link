import { PACKAGE_ID, PROVIDER, SAFE_ACCESS_ACTIONS } from './constants.js';
function actionRefs(status) {
    if (status === 'unavailable')
        return [];
    if (status === 'unpaired')
        return ['pair.start'];
    if (status === 'reserving') {
        return ['pair.refresh', 'pair.cancel'];
    }
    if (status === 'qr_ready' || status === 'awaiting_confirmation') {
        return ['pair.refresh', 'pair.confirm', 'pair.cancel'];
    }
    if (status === 'revoking')
        return ['pair.refresh'];
    if (status === 'active')
        return SAFE_ACCESS_ACTIONS.filter((action) => action !== 'pair.start' && action !== 'pair.confirm' && action !== 'pair.cancel');
    return ['pair.refresh', 'pair.revoke'];
}
export class AccessProjectionStore {
    projection = this.build({ status: 'unavailable', reason: 'not_ready' });
    listeners = new Set();
    constructor(_access) { }
    read() {
        return this.projection;
    }
    onChange(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    async update(input) {
        this.projection = this.build(input);
        for (const listener of this.listeners)
            listener(this.projection);
        return this.projection;
    }
    build(input) {
        return {
            schema: 'opl_remote_companion_access.v1',
            package_id: PACKAGE_ID,
            provider: PROVIDER,
            status: input.status,
            pair_id: input.pairId ?? null,
            device_id: input.deviceId ?? null,
            display_name: input.displayName ?? null,
            reason: input.reason ?? null,
            stale: input.stale ?? false,
            action_refs: actionRefs(input.status),
            updated_at: new Date().toISOString(),
        };
    }
}
