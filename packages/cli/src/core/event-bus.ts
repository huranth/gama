// EVENT BUS -------------------------------------------------------------------

import { EventEmitter } from "node:events";

// event bus

export interface EventBus {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
}

// bus controller

export interface EventBusController extends EventBus {
	clear(): void;
}

// event bus

export function createEventBus(): EventBusController {
	const emitter = new EventEmitter();

	return {
		emit: (channel, data) => {
			emitter.emit(channel, data);
		},

		on: (channel, handler) => {
			const safeHandler = async (data: unknown) => {
				try {
					await handler(data);
				} catch (error) {
					console.error(`Event handler error (${channel}):`, error);
				}
			};

			emitter.on(channel, safeHandler);

			return () => emitter.off(channel, safeHandler);
		},

		clear: () => {
			emitter.removeAllListeners();
		},
	};
}
