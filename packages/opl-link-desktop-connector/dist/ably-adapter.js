import * as Ably from 'ably';
const GENERIC_REFRESH_PUSH_EXTRAS = {
    push: {
        data: {
            opl_link: 'refresh',
        },
        apns: {
            aps: {
                'content-available': 1,
            },
            'apns-headers': {
                'apns-push-type': 'background',
                'apns-priority': '5',
            },
        },
    },
};
/** The only module allowed to import the Ably SDK. */
export class AblyTransport {
    provider = 'ably';
    realtimeFactory;
    connectTimeoutMs;
    realtime = null;
    inboundChannel = null;
    outboundChannel = null;
    statusListeners = new Set();
    connectionListener = null;
    constructor(options = {}) {
        this.realtimeFactory = options.realtimeFactory ?? ((clientOptions) => new Ably.Realtime(clientOptions));
        this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    }
    async connect(credential) {
        await this.disconnect();
        const realtime = this.realtimeFactory({
            token: credential.capability_token,
            clientId: credential.transport_client_id,
            autoConnect: false,
            echoMessages: false,
            queueMessages: false,
            logLevel: 0,
        });
        this.realtime = realtime;
        this.connectionListener = (change) => {
            if (change.current === 'connected')
                this.notifyStatus('connected');
            else if (change.current === 'disconnected' || change.current === 'suspended')
                this.notifyStatus('disconnected');
            else if (change.current === 'failed' || change.current === 'closed')
                this.notifyStatus('attention');
        };
        realtime.connection.on(this.connectionListener);
        realtime.connect();
        await this.waitForConnected(realtime);
        this.inboundChannel = realtime.channels.get(credential.subscribe_channel);
        this.outboundChannel = realtime.channels.get(credential.publish_channel);
    }
    async disconnect() {
        const realtime = this.realtime;
        if (!realtime)
            return;
        if (this.inboundChannel)
            this.inboundChannel.unsubscribe();
        if (this.outboundChannel && this.outboundChannel !== this.inboundChannel)
            this.outboundChannel.unsubscribe();
        if (this.connectionListener)
            realtime.connection.off(this.connectionListener);
        realtime.close();
        this.inboundChannel = null;
        this.outboundChannel = null;
        this.connectionListener = null;
        this.realtime = null;
        this.notifyStatus('disconnected');
    }
    async publish(body) {
        if (!this.outboundChannel)
            throw new Error('Ably transport is not connected.');
        await this.outboundChannel.publish({
            name: 'opl-remote-transport.v1',
            data: body,
            extras: GENERIC_REFRESH_PUSH_EXTRAS,
        });
    }
    subscribe(listener) {
        const channel = this.inboundChannel;
        if (!channel)
            throw new Error('Ably transport is not connected.');
        const messageListener = (message) => {
            const data = typeof message.data === 'string' ? message.data : JSON.stringify(message.data);
            void listener({ name: message.name ?? '', body: data ?? '' });
        };
        const subscription = channel.subscribe(messageListener);
        void subscription.catch(() => this.notifyStatus('attention'));
        return () => channel.unsubscribe(messageListener);
    }
    onStatus(listener) {
        this.statusListeners.add(listener);
        return () => this.statusListeners.delete(listener);
    }
    async waitForConnected(realtime) {
        if (realtime.connection.state === 'connected')
            return;
        let timer;
        try {
            await Promise.race([
                realtime.connection.whenState('connected'),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('Ably connection timed out.')), this.connectTimeoutMs);
                }),
            ]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    notifyStatus(status) {
        for (const listener of this.statusListeners)
            listener(status);
    }
}
export function createAblyTransport(options) {
    return new AblyTransport(options);
}
